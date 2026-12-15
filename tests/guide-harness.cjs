// Runs the VS Code extension's guided setup (src/guide.js) against a real
// tether server, with a stand-in `vscode` module and a fake `brave-browser`
// that records what it was asked to open. The test plays the browser
// extension by checking in the way it does.
//   cargo build && node tests/guide-harness.cjs
const Module = require('module');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

if (process.platform === 'win32') {
  console.log('skipped: the fake browser is a shell script');
  process.exit(0);
}

const PORT = 7723;
const tmp = (name) => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `tether-guide-${name}-`));
const ws = path.join(tmp('ws'), 'my-app');
fs.mkdirSync(ws);
// A home of its own, so the test never touches the real ~/.tether.
const home = tmp('home');
process.env.HOME = process.env.USERPROFILE = home;

// The only browser on PATH: it notes each page it is asked to open.
const bin = tmp('bin');
const opened = path.join(bin, 'opened.log');
fs.writeFileSync(path.join(bin, 'brave-browser'), `#!/bin/sh\necho "$@" >> '${opened}'\n`, { mode: 0o755 });
process.env.PATH = bin;
const openedPages = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : []);

// The extension's own folder, with the browser extension inside as in a vsix.
const extensionPath = tmp('ext');
fs.cpSync(path.join(__dirname, '..', 'browser-extension'), path.join(extensionPath, 'browser-extension'), { recursive: true });

// ---- the fake vscode API ---------------------------------------------------
const seen = { messages: [], progress: [], picks: [], context: {}, clipboard: '' };
const answers = []; // replies to messages, in order
let pickAnswer = () => undefined;
class Uri {
  constructor(scheme, p) { Object.assign(this, { scheme, path: p, fsPath: p }); }
  static file(p) { return new Uri('file', p); }
  static parse(s) { return new Uri(s.split(':')[0], s); }
}
const message = async (text) => (seen.messages.push(text), answers.shift());
const vscode = {
  Uri,
  ProgressLocation: { Notification: 15 },
  workspace: {
    workspaceFolders: [{ uri: Uri.file(ws) }],
    getConfiguration: () => ({ get: (k, d) => (k === 'port' ? PORT : d) }),
  },
  window: {
    showInformationMessage: message,
    showWarningMessage: message,
    showErrorMessage: message,
    showQuickPick: async (items, opts) => (seen.picks.push(opts.title), pickAnswer(items)),
    withProgress: (_opts, task) => task({ report: ({ message: m }) => seen.progress.push(m) }, { isCancellationRequested: false }),
  },
  env: {
    clipboard: { writeText: async (t) => (seen.clipboard = t) },
    openExternal: async (uri) => (seen.messages.push(`openExternal ${uri.path}`), true),
  },
  commands: {
    executeCommand: async (id, ...args) => {
      if (id === 'setContext') seen.context[args[0]] = args[1];
    },
  },
};
const load = Module._load;
Module._load = (req, ...rest) => (req === 'vscode' ? vscode : load(req, ...rest));

// ---- the server, started the way the extension's Start Server does ----------
const tetherBin = path.join(__dirname, '..', 'target', 'debug', 'tether');
let server = null;
let serverLog = '';
function startServer() {
  server = spawn(tetherBin, ['serve', '--root', ws, '--port', String(PORT)], { stdio: ['pipe', 'ignore', 'pipe'] });
  server.stderr.on('data', (d) => (serverLog += d));
  const terminal = { exitStatus: undefined, show() {} };
  server.on('exit', (code) => (terminal.exitStatus = { code }));
  return Promise.resolve(terminal);
}

// The browser extension checking in: "browser" from a chat tab's panel,
// "browser-extension" from its welcome page.
async function checkIn(client) {
  const token = fs.readFileSync(path.join(home, '.tether', 'token'), 'utf8').trim();
  const r = await fetch(`http://127.0.0.1:${PORT}/health`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Tether-Client': client },
  });
  assert.equal(r.status, 200);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, test, ms = 15000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) if (test()) return;
  throw new Error(`timed out waiting for ${what}`);
}

(async () => {
  const { Client } = require('../vscode-extension/src/client.js');
  const { Guide } = require('../vscode-extension/src/guide.js');
  const state = new Map();
  const context = {
    extensionPath,
    globalState: { get: (k, d) => (state.has(k) ? state.get(k) : d), update: async (k, v) => state.set(k, v) },
  };
  const client = new Client({ output: { appendLine() {} }, handlers: {}, onState: () => {} });
  const sidebar = [];
  const guide = new Guide(context, client, { startServer, onSeen: (s) => sidebar.push(s) });

  // 1. Nothing set up: the guide starts the server, installs the extension in
  //    the only browser there is and waits for it, then for a chat tab.
  let run = guide.run();
  await until('the setup page to open in the browser', () => openedPages().length === 1);
  const dest = path.join(home, '.tether', 'browser-extension');
  const page = openedPages()[0];
  assert.equal(page, path.join(home, '.tether', 'setup.html'));
  const html = fs.readFileSync(page, 'utf8');
  assert.match(html, /Add Tether to Brave/);
  assert.ok(html.includes(dest), 'the page shows the folder to load');
  assert.ok(html.includes('brave://extensions'));
  assert.equal(seen.clipboard, 'brave://extensions', 'the extensions page address is copied');
  assert.ok(fs.existsSync(path.join(dest, 'welcome', 'welcome.html')), 'the extension was copied');
  const token = fs.readFileSync(path.join(home, '.tether', 'token'), 'utf8').trim();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, 'connection.json'), 'utf8')), { token, port: PORT });
  assert.equal(seen.picks.length, 0, 'one browser: no question asked');
  assert.match(seen.progress.at(-1), /Add the extension in Brave/);
  console.log('✓ server started, extension copied, steps page opened in Brave');

  await sleep(1500);
  assert.equal(guide.active, true, 'still waiting for the extension');
  await checkIn('browser-extension'); // the welcome tab opened
  await until('the chat step', () => /welcome tab in Brave/.test(seen.progress.at(-1)));
  assert.equal(seen.context['tether.extensionConnected'], true);
  assert.equal(state.get('extensionSeen'), true);
  assert.deepEqual(sidebar, [{ extension: true }]);
  assert.equal(seen.context['tether.chatConnected'], undefined);
  console.log('✓ the extension checking in moves the guide on to the chat');

  await checkIn('browser'); // a chat tab's panel
  await run;
  assert.match(seen.messages.at(-1), /^Tether is set up: the chat works in my-app/);
  assert.equal(seen.context['tether.chatConnected'], true);
  console.log('✓ a chat tab connecting finishes the guide');

  // 2. Set up before, server stopped: the guide restarts it and opens a chat
  //    in the same browser, without installing anything again.
  server.kill();
  await new Promise((r) => server.on('exit', r));
  pickAnswer = (items) => items.find((i) => i.label === 'Claude');
  run = guide.run();
  await until('the chat to open', () => openedPages().length === 2);
  assert.equal(openedPages()[1], 'https://claude.ai/new');
  assert.deepEqual(seen.picks, ['Tether: which chat should work in this folder?']);
  assert.match(seen.progress.at(-1), /Waiting for the Tether panel on Claude/);
  guide.run();
  assert.match(seen.messages.at(-1), /already running/);
  await checkIn('browser');
  await run;
  assert.match(seen.messages.at(-1), /^Tether is set up/);
  assert.equal(state.get('site'), 'https://claude.ai/new');
  console.log('✓ run again: server restarted, the chat picked opened in Brave, no second install');

  // 3. The server stopping mid-way ends the guide with a message.
  server.kill();
  await new Promise((r) => server.on('exit', r));
  pickAnswer = (items) => items[0];
  run = guide.run();
  await until('the chat to open', () => openedPages().length === 3);
  server.kill();
  await run;
  assert.match(seen.messages.at(-1), /server stopped, so the guided setup did too/);
  assert.equal(guide.active, false);
  console.log('✓ the server stopping while the guide waits ends it with a message');

  guide.dispose();
  client.dispose();
  console.log('all guided setup checks passed');
})()
  .catch((e) => {
    console.error(e);
    console.error('--- server log ---\n' + serverLog);
    process.exitCode = 1;
  })
  .finally(() => {
    server?.kill();
    process.exit(); // a guide that failed may still be waiting
  });
