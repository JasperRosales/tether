// Runs the VS Code extension's client + handlers against a real tether server,
// with a stand-in `vscode` module that answers approval prompts from a script.
//   cargo build && node tests/vscode-harness.cjs
const Module = require('module');
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const PORT = 7722;
const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'tether-vscode-'));
// A home of its own, so the test server never touches the real ~/.tether.
process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'tether-home-'));
fs.mkdirSync(path.join(ws, 'src'));
fs.writeFileSync(path.join(ws, 'src', 'app.js'), 'const greeting = "hello";\nconsole.log(greeting);\n');

// ---- the fake vscode API ---------------------------------------------------
const answers = []; // queued replies for showInformationMessage / showWarningMessage
const seen = { diffs: [], messages: [], opened: [], context: {} };
class Uri {
  constructor(scheme, p) { this.scheme = scheme; this.path = p; this.fsPath = p; }
  static file(p) { return new Uri('file', p); }
  static from({ scheme, path: p }) { return new Uri(scheme, p); }
  toString() { return `${this.scheme}:${this.path}`; }
}
let provider;
const vscode = {
  Uri,
  Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
  Selection: class { constructor(a, b) { Object.assign(this, { start: a, end: b, active: b, isEmpty: true }); } },
  Range: class { constructor(a, b) { Object.assign(this, { start: a, end: b }); } },
  TextEditorRevealType: { InCenter: 2 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  TabInputTextDiff: class {},
  workspace: {
    workspaceFolders: [{ uri: Uri.file(ws) }],
    textDocuments: [],
    getConfiguration: () => ({ get: (k, d) => (k === 'port' ? PORT : d) }),
    registerTextDocumentContentProvider: (_scheme, p) => ((provider = p), { dispose() {} }),
    openTextDocument: async (uri) => ({ uri, lineCount: 2, isDirty: false }),
  },
  window: {
    tabGroups: { all: [], close: async () => {} },
    activeTextEditor: {
      document: { uri: Uri.file(path.join(ws, 'src', 'app.js')), isDirty: true, getText: () => 'greeting' },
      selection: { active: { line: 1, character: 12 }, start: { line: 1 }, end: { line: 1 }, isEmpty: false },
    },
    showInformationMessage: async (text) => (seen.messages.push(text), answers.shift()),
    showWarningMessage: async (text) => (seen.messages.push(text), answers.shift()),
    showInputBox: async () => 'keep the name greeting',
    showTextDocument: async (doc) => (seen.opened.push(doc.uri.fsPath), { selection: null, revealRange() {} }),
  },
  commands: {
    executeCommand: async (id, ...args) => {
      if (id === 'vscode.diff') {
        seen.diffs.push({ before: provider.provideTextDocumentContent(args[0]), after: provider.provideTextDocumentContent(args[1]), title: args[2] });
      }
      if (id === 'setContext') seen.context[args[0]] = args[1];
    },
  },
  languages: {
    getDiagnostics: () => [[Uri.file(path.join(ws, 'src', 'app.js')), [
      { severity: 0, message: 'Cannot find name "greting"', source: 'ts', range: { start: { line: 1, character: 12 } } },
      { severity: 3, message: 'unused', source: 'ts', range: { start: { line: 0, character: 0 } } },
    ]]],
  },
};
const load = Module._load;
Module._load = (req, ...rest) => (req === 'vscode' ? vscode : load(req, ...rest));

// ---- run -------------------------------------------------------------------
const bin = path.join(__dirname, '..', 'target', 'debug', 'tether');
const token = execFileSync(bin, ['token']).toString().trim();
const server = spawn(bin, ['--root', ws, '--port', String(PORT)], { stdio: ['pipe', 'ignore', 'pipe'] });
let serverLog = '';
server.stderr.on('data', (d) => (serverLog += d));

async function call(name, args) {
  const r = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const j = await r.json();
  return { error: j.result.isError, text: j.result.content[0].text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { Client } = require('../vscode-extension/src/client.js');
  const { Handlers } = require('../vscode-extension/src/handlers.js');
  const states = [];
  const handlers = new Handlers({ log: () => {}, onPending: () => {} });
  const client = new Client({ output: { appendLine() {} }, handlers, onState: (s) => states.push(s.kind) });
  await sleep(400);
  client.start();
  for (let i = 0; i < 40 && client.state.kind !== 'connected'; i++) await sleep(250);
  assert.equal(client.state.kind, 'connected', `states: ${states}`);
  await sleep(300); // let the first poll register

  answers.push('Allow');
  let r = await call('edit_file', { path: 'src/app.js', old_string: '"hello"', new_string: '"hi there"' });
  assert.equal(r.error, false, r.text);
  assert.equal(seen.diffs[0].before.includes('"hello"'), true);
  assert.equal(seen.diffs[0].after.includes('"hi there"'), true);
  assert.match(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), /hi there/);
  console.log('✓ edit shown as a diff, approved, applied');

  answers.push('Deny');
  r = await call('write_file', { path: 'src/new.js', content: 'x' });
  assert.equal(r.error, true);
  assert.match(r.text, /declined.*keep the name greeting/);
  assert.equal(fs.existsSync(path.join(ws, 'src/new.js')), false);
  console.log('✓ denied write returns the note to the AI and changes nothing');

  answers.push('Always allow run_command');
  r = await call('run_command', { command: 'echo one' });
  assert.match(r.text, /exit code 0[\s\S]*one/);
  const prompts = seen.messages.length;
  r = await call('run_command', { command: 'echo two' });
  assert.match(r.text, /two/);
  assert.equal(seen.messages.length, prompts, 'no second prompt after "always"');
  assert.match(seen.messages[prompts - 1], /AI wants to run: echo one/);
  console.log('✓ "always allow" stops further prompts for that tool');

  r = await call('get_diagnostics', {});
  assert.match(r.text, /1 problem:\nsrc\/app\.js:2:13 error: Cannot find name "greting" \[ts\]/);
  r = await call('get_editor_state', {});
  assert.match(r.text, /Active file: src\/app\.js \(line 2, column 13, unsaved changes\)/);
  r = await call('open_file', { path: 'src/app.js', line: 2 });
  assert.equal(seen.opened[0], path.join(ws, 'src', 'app.js'));
  console.log('✓ diagnostics, editor state and open_file answered by the extension');

  client.dispose();
  server.kill();
  console.log('all VS Code harness checks passed');
})().catch((e) => {
  console.error(e);
  console.error('--- server log ---\n' + serverLog);
  server.kill();
  process.exit(1);
});
