// Finding the tether binary, and giving Marketplace users the browser
// extension that ships inside this one (src/guide.js walks them through it).
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { readToken } = require('./client');

const REPO = 'https://github.com/JasperRosales/tether';
const EXE = process.platform === 'win32' ? 'tether.exe' : 'tether';

function onPath(name) {
  const exe = process.platform === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name;
  const dirs = [...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.cargo', 'bin')];
  for (const dir of dirs) {
    const candidate = dir && path.join(dir, exe);
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// The tether.binaryPath setting, else the binary bundled with this extension,
// else one on PATH (e.g. from `cargo install`).
function findBinary(context) {
  const configured = (vscode.workspace.getConfiguration('tether').get('binaryPath') || '').trim();
  if (configured) {
    if (!path.isAbsolute(configured)) return onPath(configured);
    return fs.existsSync(configured) ? configured : null;
  }
  const bundled = path.join(context.extensionPath, 'bin', EXE);
  if (fs.existsSync(bundled)) {
    if (process.platform !== 'win32') {
      try {
        fs.accessSync(bundled, fs.constants.X_OK);
      } catch {
        fs.chmodSync(bundled, 0o755);
      }
    }
    return bundled;
  }
  return onPath('tether');
}

// The browser loads the extension from a stable folder, because this
// extension's own folder changes with every update.
const browserCopy = () => path.join(os.homedir(), '.tether', 'browser-extension');
const browserBundled = (context) => path.join(context.extensionPath, 'browser-extension');

function versionOf(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

// Copies the bundled browser extension to the folder the browser loads.
// `share` also writes connection.json even if one is there: the guide passes
// it once it knows the server on the configured port accepts our token.
function copyBrowserExtension(context, { share = false } = {}) {
  const src = browserBundled(context);
  if (!fs.existsSync(src)) return null;
  const dest = browserCopy();
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
  shareConnection(dest, share);
  return dest;
}

// The browser extension reads the token and port from connection.json in its
// own folder, so nothing has to be pasted. tether rewrites the file each time
// it starts; writing it here also covers a server that is already running.
function shareConnection(dest, force) {
  const file = path.join(dest, 'connection.json');
  const token = readToken();
  if (!token || (!force && fs.existsSync(file))) return;
  const port = vscode.workspace.getConfiguration('tether').get('port', 7720);
  fs.writeFileSync(file, JSON.stringify({ token, port }, null, 2) + '\n', { mode: 0o600 });
}

// After this extension updates, refresh the copy the browser loads.
function refreshBrowserCopy(context) {
  const have = versionOf(browserCopy());
  const shipped = versionOf(browserBundled(context));
  if (!have || !shipped || have === shipped) return;
  copyBrowserExtension(context);
  vscode.window.showInformationMessage(
    `Tether's browser extension was updated to ${shipped}. Click its reload button on your browser's Extensions page.`
  );
}

module.exports = { findBinary, onPath, copyBrowserExtension, browserCopy, refreshBrowserCopy, REPO };
