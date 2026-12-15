// End-to-end: real tether server + the real browser extension in headless
// Chromium, driving a mock chat site through whole agent loops.
//   cargo build && NODE_PATH=<dir with playwright> node tests/e2e/run.cjs
const { chromium } = require('playwright');
const assert = require('assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const TETHER_PORT = 7723;
const SITE_PORT = 7731;
const work = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'tether-e2e-'));
const ws = path.join(work, 'my-app');
const shots = process.env.SHOTS || work;
fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');
// Read along with app.js, it makes results too long for ChatGPT to take as a paste.
fs.writeFileSync(path.join(ws, 'src', 'words.txt'), Array.from({ length: 700 }, (_, i) => `word ${i}`).join('\n') + '\n');

// Installed where the VS Code extension puts it, in a home of the test's own,
// so the server hands it the token. It only runs on chat sites; let this copy
// run on the mock too.
const home = path.join(work, 'home');
const ext = path.join(home, '.tether', 'browser-extension');
fs.cpSync(path.join(ROOT, 'browser-extension'), ext, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
manifest.content_scripts[0].matches.push('http://127.0.0.1/*');
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

const site = http
  .createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(fs.readFileSync(path.join(__dirname, 'mock-chat.html')));
  })
  .listen(SITE_PORT, '127.0.0.1');

const bin = path.join(ROOT, 'target', 'debug', 'tether');
const env = { ...process.env, HOME: home, USERPROFILE: home };
const token = execFileSync(bin, ['token'], { env }).toString().trim();
const server = spawn(bin, ['--root', ws, '--port', String(TETHER_PORT), '--approve', 'never'], {
  stdio: ['ignore', 'ignore', 'pipe'],
  env,
});
let serverLog = '';
server.stderr.on('data', (d) => (serverLog += d));
const toolCalls = () => (serverLog.match(/→ /g) || []).length;

// Stand in for the VS Code extension (it long-polls the server), so the panel
// shows "VS Code connected" like it would for a real user.
const vscodeLink = new AbortController();
async function fakeVsCode() {
  while (!vscodeLink.signal.aborted) {
    await fetch(`http://127.0.0.1:${TETHER_PORT}/vscode/poll`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: vscodeLink.signal,
    }).catch(() => new Promise((r) => setTimeout(r, 300)));
  }
}

async function activity() {
  const r = await fetch(`http://127.0.0.1:${TETHER_PORT}/activity`, { headers: { Authorization: `Bearer ${token}` } });
  return r.json();
}

// Heights of the rows in the panel's log. The panel is in a closed shadow
// root, which only the DevTools protocol can see into.
async function panelRows(page) {
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const find = (n) => (n.attributes?.join(' ').includes('tether-host') ? n : [...(n.children || [])].map(find).find(Boolean));
  const shadow = find(root).shadowRoots[0];
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: shadow.nodeId, selector: 'ol' });
  const { nodeIds: rows } = await cdp.send('DOM.querySelectorAll', { nodeId: shadow.nodeId, selector: 'ol > li' });
  const height = async (nodeId) => (await cdp.send('DOM.getBoxModel', { nodeId })).model.height;
  const list = await height(nodeIds[0]);
  const heights = [];
  for (const id of rows) heights.push(await height(id));
  await cdp.detach();
  return { list, heights };
}

async function runChat(ctx, mode, task, replies = 3, instant = false) {
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${SITE_PORT}/?mode=${mode}${instant ? '&instant' : ''}`);
  await page.waitForSelector('#tether-host', { state: 'attached', timeout: 10000 });
  await page.waitForTimeout(4000); // the extension watches for history to settle first

  // The user pastes the setup prompt and a task, and sends it themselves.
  const prompt = await (await fetch(`http://127.0.0.1:${TETHER_PORT}/prompt`, { headers: { Authorization: `Bearer ${token}` } })).text();
  if (mode.startsWith('chatgpt')) {
    await page.locator('#prompt-textarea').evaluate((el, t) => {
      el.textContent = t;
      el.dispatchEvent(new Event('input'));
    }, prompt + task);
    await page.click('[data-testid="send-button"]');
  } else {
    await page.fill('textarea', prompt + task);
    await page.click('button[aria-label="Send"]');
  }
  try {
    await page.waitForFunction((n) => transcript.filter((m) => m.role === 'assistant').length >= n, replies, { timeout: 90000 });
  } catch (e) {
    console.error(logs.join('\n'));
    console.error(await page.evaluate(() => JSON.stringify(transcript, null, 1)));
    throw e;
  }
  const t = await page.evaluate(() => transcript);
  const unexpected = t.find((m) => m.text.startsWith('UNEXPECTED'));
  assert.ok(!unexpected, unexpected?.text);
  assert.equal(t.filter((m) => m.role === 'user').length, replies, `task + ${replies - 1} rounds of results`);
  await page.waitForTimeout(500);
  const name = mode + (instant ? '-instant' : '');
  await page.screenshot({ path: path.join(shots, `e2e-${name}.png`) });
  await page.locator('#tether-host').screenshot({ path: path.join(shots, `panel-${name}.png`) });
  // A full log scrolls; its rows never shrink to fit.
  const rows = await panelRows(page);
  assert.ok(Math.min(...rows.heights) >= 20, `log rows ${rows.heights.join(', ')}px tall`);
  return { page, transcript: t, rows };
}

// Reopening a chat whose last reply holds a tool call must not run it again.
async function reloadDoesNotRerun(page) {
  await page.evaluate(() => {
    transcript.push({
      role: 'assistant',
      text: 'Old reply.\n\n```tool\n{"name": "run_command", "arguments": {"command": "touch SHOULD_NOT_EXIST"}}\n```',
    });
    localStorage.setItem(`mock-chat-${new URLSearchParams(location.search).get('mode')}`, JSON.stringify(transcript));
  });
  const before = toolCalls();
  await page.reload();
  await page.waitForTimeout(8000);
  assert.equal(toolCalls(), before, 'no tool calls after reload');
  assert.equal(fs.existsSync(path.join(ws, 'SHOULD_NOT_EXIST')), false);
}

let ctx;
(async () => {
  await new Promise((r) => setTimeout(r, 500));
  fakeVsCode();
  ctx = await chromium.launchPersistentContext(path.join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  let [worker] = ctx.serviceWorkers();
  worker ??= await ctx.waitForEvent('serviceworker');
  const extId = worker.url().split('/')[2];

  // Once added, the extension opens its welcome page by itself. It finds the
  // server with nothing pasted, and counts as the extension checking in (what
  // VS Code's guided setup waits for), not as a chat tab.
  let welcome;
  for (let i = 0; i < 50 && !welcome; i++, await new Promise((r) => setTimeout(r, 100))) {
    welcome = ctx.pages().find((p) => p.url().endsWith('/welcome/welcome.html'));
  }
  assert.ok(welcome, 'the welcome page opened');
  await welcome.waitForFunction(() => /Running for the folder my-app/.test(document.getElementById('serverText').textContent), null, { timeout: 5000 });
  assert.equal(await welcome.locator('#sites a').count(), 8);
  await welcome.setViewportSize({ width: 900, height: 720 });
  await welcome.screenshot({ path: path.join(shots, 'e2e-welcome.png') });
  let seen = await activity();
  assert.equal(seen.extension, true);
  assert.equal(seen.browser, false, 'no chat tab yet');
  console.log('✓ the welcome page opened by itself, found tether, and checked in as the extension');

  // Nothing pasted: the server left its token and port beside the extension.
  const popup = await ctx.newPage();
  const connected = () =>
    popup.waitForFunction(() => document.getElementById('status').textContent.startsWith('Connected'), null, { timeout: 5000 });
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  await connected();
  assert.match(await popup.textContent('#status'), /workspace my-app · VS Code connected/);
  assert.ok(await popup.isVisible('#auto'), 'popup says the token is shared');
  assert.ok(!(await popup.isVisible('#token')), 'no token field to fill');
  await popup.screenshot({ path: path.join(shots, 'e2e-popup-auto.png') });
  console.log('✓ the extension connected by itself, with no token pasted');

  const a = await runChat(ctx, 'chatgpt', 'Change the greeting.');
  seen = await activity();
  assert.equal(seen.browser, true, 'the chat tab checked in as a chat');
  assert.match(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), /"hello from the web AI"/);
  assert.match(a.transcript[2].text, /### 2\. read_file src\/app\.js → ok/);
  console.log('✓ ChatGPT-style site: list → read → edit → summary, all automatic');
  await reloadDoesNotRerun(a.page);
  console.log('✓ reloading an old chat does not re-run its tool calls');

  // Logged-in ChatGPT, late 2026: code blocks without <pre>, the user's own
  // message (with the prompt's example call) shown as Markdown, and old
  // replies unmounted, while the AI runs the same command twice.
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');
  const callsBefore = toolCalls();
  const b = await runChat(ctx, 'chatgpt-new', 'Change the greeting and run it before and after.', 5);
  assert.match(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), /"hello from the web AI"/);
  assert.equal(toolCalls() - callsBefore, 5, "five calls, none of them the prompt's example");
  assert.ok(!b.transcript.some((m) => m.text.includes('[pasted.txt]')), 'no results sent as an attachment');
  console.log("✓ logged-in ChatGPT markup: the same command ran twice, the prompt's example never ran");
  console.log('✓ results too long to paste were typed into the chat, not turned into pasted.txt');
  const sum = b.rows.heights.reduce((x, y) => x + y + 3, 0);
  assert.ok(sum > b.rows.list, `the log (${b.rows.heights.length} rows) overflowed and scrolls`);
  console.log(`✓ the panel's log scrolls with ${b.rows.heights.length} rows, each full height`);

  // Replies that appear whole between two looks, with no Stop button, while
  // old ones unmount (so the count stays the same): each is still a new reply.
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');
  const callsBeforeInstant = toolCalls();
  await runChat(ctx, 'chatgpt-new', 'Change the greeting and run it before and after.', 5, true);
  assert.equal(toolCalls() - callsBeforeInstant, 5);
  console.log('✓ logged-in ChatGPT, replies shown at once: every reply still noticed');

  // Loaded from any other folder there is no connection.json: paste the token.
  fs.rmSync(path.join(ext, 'connection.json'));
  await popup.waitForTimeout(2500); // past the background's 2 s cache
  await popup.reload();
  // Its status depends on whether some other tether answers on the default
  // port (as on a developer's machine), so wait for the token form instead.
  await popup.waitForFunction(
    () => !document.getElementById('manual').classList.contains('hidden') && !/^(Connected|Checking)/.test(document.getElementById('status').textContent),
    null,
    { timeout: 5000 }
  );
  await popup.fill('#token', token);
  await popup.fill('#port', String(TETHER_PORT));
  await popup.click('#save');
  await connected();
  assert.ok(!(await popup.isVisible('#auto')));
  await popup.screenshot({ path: path.join(shots, 'e2e-popup.png') });
  console.log('✓ without connection.json, the popup takes a pasted token');

  await runChat(ctx, 'generic', 'Write NOTES.md.');
  assert.equal(fs.readFileSync(path.join(ws, 'NOTES.md'), 'utf8'), '# Notes\n- written by the web AI\n');
  console.log('✓ unknown site (textarea, no stop button): write with raw newlines repaired, then command');

  console.log(`all browser checks passed (screenshots in ${shots})`);
})()
  .catch((e) => {
    console.error(e);
    console.error('--- tether log ---\n' + serverLog);
    process.exitCode = 1;
  })
  .finally(async () => {
    await ctx?.close().catch(() => {});
    vscodeLink.abort();
    server.kill();
    site.close();
  });
