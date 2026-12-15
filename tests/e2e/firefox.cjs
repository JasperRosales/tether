// End-to-end in Firefox: the real browser extension in headless Firefox,
// driven over WebDriver BiDi (built into Firefox, no extra tools), through a
// whole agent loop on the mock chat site. The extension connects by itself
// from connection.json; the popup's token form is covered by run.cjs, since
// BiDi can't run scripts in extension pages on newer Firefox.
//   cargo build && node tests/e2e/firefox.cjs
// Env: FIREFOX (default: firefox), TETHER_BIN, EXT_SRC (extension folder), SHOTS.
const assert = require('assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const TETHER_PORT = 7725;
const SITE_PORT = 7733;
const BIDI_PORT = 9233;
const ADDON_ID = 'tether-web-ai@jasperrosales';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const work = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'tether-ff-'));
const shots = process.env.SHOTS || work;
fs.mkdirSync(shots, { recursive: true });
const ws = path.join(work, 'my-app');
fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');
// Read along with app.js, it makes results too long for ChatGPT to take as a paste.
fs.writeFileSync(path.join(ws, 'src', 'words.txt'), Array.from({ length: 700 }, (_, i) => `word ${i}`).join('\n') + '\n');

// Installed where the VS Code extension puts it, in a home of the test's own,
// so the server hands it the token and never touches the real one. It only
// runs on chat sites; let this copy run on the mock too.
const home = path.join(work, 'home');
const ext = path.join(home, '.tether', 'browser-extension');
fs.cpSync(process.env.EXT_SRC || path.join(ROOT, 'browser-extension'), ext, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
for (const scripts of manifest.content_scripts) scripts.matches.push('http://127.0.0.1/*');
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest, null, 2));

const profile = path.join(work, 'profile');
fs.mkdirSync(profile);
const prefs = {
  'remote.prefs.recommended': true,
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'devtools.console.stdout.content': true,
};
fs.writeFileSync(
  path.join(profile, 'user.js'),
  Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')
);

const site = http
  .createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(fs.readFileSync(path.join(__dirname, 'mock-chat.html')));
  })
  .listen(SITE_PORT, '127.0.0.1');

const bin = process.env.TETHER_BIN || path.join(ROOT, 'target', 'debug', 'tether');
const env = { ...process.env, HOME: home, USERPROFILE: home };
const token = execFileSync(bin, ['token'], { env }).toString().trim();
const server = spawn(bin, ['serve', '--root', ws, '--port', String(TETHER_PORT), '--approve', 'never'], {
  stdio: ['ignore', 'ignore', 'ignore'],
  env,
});

// Stand in for the VS Code extension, which long-polls the server.
const vscodeLink = new AbortController();
async function fakeVsCode() {
  while (!vscodeLink.signal.aborted) {
    await fetch(`http://127.0.0.1:${TETHER_PORT}/vscode/poll`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: vscodeLink.signal,
    }).catch(() => sleep(300));
  }
}

// ---- a minimal WebDriver BiDi client --------------------------------------

let socket;
let nextId = 0;
const waiting = new Map();
function bidi(method, params = {}) {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject, method }));
}
async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      socket = await new Promise((resolve, reject) => {
        const s = new WebSocket(`ws://127.0.0.1:${BIDI_PORT}/session`);
        s.onopen = () => resolve(s);
        s.onerror = reject;
      });
      break;
    } catch {
      await sleep(500);
    }
  }
  assert.ok(socket, 'Firefox WebDriver BiDi did not come up');
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.type === 'error') w.reject(new Error(`${w.method}: ${msg.error}: ${msg.message}`));
    else w.resolve(msg.result);
  };
  await bidi('session.new', { capabilities: {} });
}

let context;
async function evaluate(fn, ...args) {
  // Results come back as JSON text: BiDi's own encoding of objects is verbose.
  const expression = `(async () => JSON.stringify(await (${fn})(...${JSON.stringify(args)})) ?? 'null')()`;
  const r = await bidi('script.evaluate', { expression, target: { context }, awaitPromise: true });
  if (r.type === 'exception') throw new Error(`in page: ${r.exceptionDetails.text}`);
  return JSON.parse(r.result.value);
}
async function until(fn, what, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await evaluate(fn).catch(() => false)) return;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
}
async function go(url) {
  await bidi('browsingContext.navigate', { context, url, wait: 'complete' });
}
async function shot(name) {
  const { data } = await bidi('browsingContext.captureScreenshot', { context });
  fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64'));
}

// A whole agent loop: the user sends the setup prompt and a task, then the
// panel runs the AI's tool calls and sends the results, round after round.
async function runChat(mode, task, replies = 3) {
  await go(`http://127.0.0.1:${SITE_PORT}/?mode=${mode}`);
  await until(() => !!document.getElementById('tether-host'), 'the Tether panel');
  await sleep(4000); // the extension watches for history to settle first
  const prompt = await (
    await fetch(`http://127.0.0.1:${TETHER_PORT}/prompt`, { headers: { Authorization: `Bearer ${token}` } })
  ).text();
  await evaluate((text) => {
    const box = document.getElementById('prompt-textarea');
    if (box) {
      box.textContent = text;
      box.dispatchEvent(new Event('input'));
      document.querySelector('[data-testid="send-button"]').click();
    } else {
      const area = document.querySelector('textarea');
      area.value = text;
      area.dispatchEvent(new Event('input'));
      document.querySelector('button[aria-label="Send"]').click();
    }
  }, prompt + task);
  try {
    const done = `() => transcript.filter((m) => m.role === 'assistant').length >= ${replies}`;
    await until(done, `${replies} AI replies`, 90000);
  } catch (e) {
    await shot(`firefox-${mode}-failed.png`);
    for (const m of await evaluate(() => transcript)) console.error(`--- ${m.role}: ${m.text.slice(-400)}`);
    throw e;
  }
  const t = await evaluate(() => transcript);
  const unexpected = t.find((m) => m.text.startsWith('UNEXPECTED'));
  assert.ok(!unexpected, unexpected?.text);
  assert.equal(t.filter((m) => m.role === 'user').length, replies, `task + ${replies - 1} rounds of results`);
  await sleep(500);
  await shot(`firefox-${mode}.png`);
  return t;
}

// ---- the test ----------------------------------------------------------------

let firefox;
(async () => {
  fakeVsCode();
  firefox = spawn(
    process.env.FIREFOX || 'firefox',
    ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', String(BIDI_PORT), 'about:blank'],
    { stdio: ['ignore', process.env.FF_LOG ? fs.openSync(process.env.FF_LOG, 'w') : 'ignore', 'ignore'] }
  );
  await connect();
  const { extension } = await bidi('webExtension.install', { extensionData: { type: 'path', path: ext } });
  assert.equal(extension, ADDON_ID);
  console.log(`✓ Firefox loaded the extension (${extension})`);

  // Nothing pasted: the server left its token and port beside the extension.
  const shared = JSON.parse(fs.readFileSync(path.join(ext, 'connection.json'), 'utf8'));
  assert.deepEqual(shared, { token, port: TETHER_PORT });
  // Added, it opens its welcome page in a tab of its own; chat in the first tab.
  let tree = [];
  for (let i = 0; i < 50 && !tree.some((c) => c.url.endsWith('/welcome/welcome.html')); i++) {
    await new Promise((r) => setTimeout(r, 100));
    ({ contexts: tree } = await bidi('browsingContext.getTree', {}));
  }
  assert.ok(tree.some((c) => c.url.endsWith('/welcome/welcome.html')), `welcome page opened: ${tree.map((c) => c.url)}`);
  ({ context } = tree.find((c) => c.url === 'about:blank'));
  console.log('✓ Firefox opened the welcome page');
  await bidi('browsingContext.setViewport', { context, viewport: { width: 1100, height: 760 } });

  await runChat('chatgpt', 'Change the greeting.');
  assert.match(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), /"hello from the web AI"/);
  console.log('✓ ChatGPT-style editor in Firefox, connected with no token pasted: list → read → edit → summary');

  fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');
  const t = await runChat('chatgpt-new', 'Change the greeting and run it before and after.', 5);
  assert.ok(!t.some((m) => m.text.includes('[pasted.txt]')), 'no results sent as an attachment');
  console.log('✓ logged-in ChatGPT in Firefox: results too long to paste were typed in');

  await runChat('generic', 'Write NOTES.md.');
  assert.equal(fs.readFileSync(path.join(ws, 'NOTES.md'), 'utf8'), '# Notes\n- written by the web AI\n');
  console.log('✓ plain text box in Firefox: write with raw newlines repaired, then command');
  console.log(`all Firefox checks passed (screenshots in ${shots})`);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await bidi('session.end').catch(() => {});
    socket?.close();
    firefox?.kill();
    vscodeLink.abort();
    server.kill();
    site.close();
  });
