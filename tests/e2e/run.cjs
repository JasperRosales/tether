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

// The extension only runs on chat sites; let this copy run on the mock too.
const ext = path.join(work, 'ext');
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
const token = execFileSync(bin, ['token']).toString().trim();
const server = spawn(bin, ['--root', ws, '--port', String(TETHER_PORT), '--approve', 'never'], {
  stdio: ['ignore', 'ignore', 'pipe'],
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

async function runChat(ctx, mode, task) {
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  await page.goto(`http://127.0.0.1:${SITE_PORT}/?mode=${mode}`);
  await page.waitForSelector('#tether-host', { state: 'attached', timeout: 10000 });
  await page.waitForTimeout(4000); // the extension watches for history to settle first

  // The user pastes the setup prompt and a task, and sends it themselves.
  const prompt = await (await fetch(`http://127.0.0.1:${TETHER_PORT}/prompt`, { headers: { Authorization: `Bearer ${token}` } })).text();
  if (mode === 'chatgpt') {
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
    await page.waitForFunction(() => transcript.filter((m) => m.role === 'assistant').length >= 3, null, { timeout: 60000 });
  } catch (e) {
    console.error(logs.join('\n'));
    console.error(await page.evaluate(() => JSON.stringify(transcript, null, 1)));
    throw e;
  }
  const t = await page.evaluate(() => transcript);
  const unexpected = t.find((m) => m.text.startsWith('UNEXPECTED'));
  assert.ok(!unexpected, unexpected?.text);
  assert.equal(t.filter((m) => m.role === 'user').length, 3, 'task + two rounds of results');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(shots, `e2e-${mode}.png`) });
  await page.locator('#tether-host').screenshot({ path: path.join(shots, `panel-${mode}.png`) });
  return { page, transcript: t };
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

  // Settings through the popup, as a user would.
  const popup = await ctx.newPage();
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  await popup.fill('#token', token);
  await popup.fill('#port', String(TETHER_PORT));
  await popup.click('#save');
  await popup.waitForFunction(() => document.getElementById('status').textContent.startsWith('Connected'), null, { timeout: 5000 });
  assert.match(await popup.textContent('#status'), /workspace my-app · VS Code connected/);
  await popup.screenshot({ path: path.join(shots, 'e2e-popup.png') });
  console.log('✓ popup saved the token and reached tether');

  const a = await runChat(ctx, 'chatgpt', 'Change the greeting.');
  assert.match(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), /"hello from the web AI"/);
  assert.match(a.transcript[2].text, /### 2\. read_file src\/app\.js → ok/);
  console.log('✓ ChatGPT-style site: list → read → edit → summary, all automatic');
  await reloadDoesNotRerun(a.page);
  console.log('✓ reloading an old chat does not re-run its tool calls');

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
