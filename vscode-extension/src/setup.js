// Finding the tether binary, and giving Marketplace users the browser
// extension that ships inside this one.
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

function copyBrowserExtension(context) {
  const src = browserBundled(context);
  if (!fs.existsSync(src)) return null;
  const dest = browserCopy();
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
  shareConnection(dest);
  return dest;
}

// The browser extension reads the token and port from connection.json in its
// own folder, so nothing has to be pasted. tether rewrites the file each time
// it starts; writing it here also covers a server that is already running.
function shareConnection(dest) {
  const file = path.join(dest, 'connection.json');
  const token = readToken();
  if (!token || fs.existsSync(file)) return;
  const port = vscode.workspace.getConfiguration('tether').get('port', 7720);
  fs.writeFileSync(file, JSON.stringify({ token, port }, null, 2) + '\n', { mode: 0o600 });
}

async function setupBrowser(context) {
  const dest = copyBrowserExtension(context);
  if (!dest) {
    const pick = await vscode.window.showWarningMessage(
      'This build of Tether has no browser extension inside. Get it from the GitHub repository (browser-extension folder).',
      'Open GitHub'
    );
    if (pick) vscode.env.openExternal(vscode.Uri.parse(REPO));
    return;
  }
  await vscode.env.clipboard.writeText(dest);
  const pick = await vscode.window.showInformationMessage(
    'Add the Tether browser extension',
    {
      modal: true,
      detail:
        `It is in ${dest} (the path is copied).\n\n` +
        '1. In Chrome, Edge, Brave or another Chromium browser, open the Extensions page (chrome://extensions).\n' +
        '2. Turn on Developer mode.\n' +
        '3. Click "Load unpacked" and choose that folder.\n\n' +
        'Then open ChatGPT, Claude or Gemini: the Tether panel appears at the top right and connects to tether by itself.',
    },
    'Show Folder'
  );
  if (pick === 'Show Folder') vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dest));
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

module.exports = { findBinary, setupBrowser, refreshBrowserCopy, REPO };
