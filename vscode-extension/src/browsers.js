// The browsers on this machine that can load the Tether extension, and opening
// a page in one of them. Browsers refuse their own pages (chrome://extensions)
// from the command line, so the guide opens a steps page instead.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { onPath } = require('./setup');

// win: paths under %LOCALAPPDATA%, %ProgramFiles% or %ProgramFiles(x86)%.
const BROWSERS = [
  {
    id: 'chrome', name: 'Google Chrome', page: 'chrome://extensions', mac: 'Google Chrome',
    linux: ['google-chrome', 'google-chrome-stable'], win: ['Google/Chrome/Application/chrome.exe'],
  },
  {
    id: 'brave', name: 'Brave', page: 'brave://extensions', mac: 'Brave Browser',
    linux: ['brave-browser', 'brave', 'brave-browser-stable'], win: ['BraveSoftware/Brave-Browser/Application/brave.exe'],
  },
  {
    id: 'edge', name: 'Microsoft Edge', page: 'edge://extensions', mac: 'Microsoft Edge',
    linux: ['microsoft-edge', 'microsoft-edge-stable'], win: ['Microsoft/Edge/Application/msedge.exe'],
  },
  {
    id: 'vivaldi', name: 'Vivaldi', page: 'vivaldi://extensions', mac: 'Vivaldi',
    linux: ['vivaldi', 'vivaldi-stable'], win: ['Vivaldi/Application/vivaldi.exe'],
  },
  {
    id: 'opera', name: 'Opera', page: 'opera://extensions', mac: 'Opera',
    linux: ['opera'], win: ['Programs/Opera/opera.exe', 'Programs/Opera/launcher.exe'],
  },
  {
    id: 'chromium', name: 'Chromium', page: 'chrome://extensions', mac: 'Chromium',
    linux: ['chromium', 'chromium-browser'], win: ['Chromium/Application/chrome.exe'],
  },
  {
    id: 'firefox', name: 'Firefox', page: 'about:debugging#/runtime/this-firefox', mac: 'Firefox', firefox: true,
    linux: ['firefox', 'firefox-esr'], win: ['Mozilla Firefox/firefox.exe'],
  },
];

function locate(b) {
  if (process.platform === 'darwin') {
    const dirs = ['/Applications', path.join(os.homedir(), 'Applications')];
    return dirs.map((d) => path.join(d, `${b.mac}.app`)).find((app) => fs.existsSync(app)) || null;
  }
  if (process.platform === 'win32') {
    const roots = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    for (const root of roots) {
      for (const rel of b.win) {
        const exe = path.join(root, ...rel.split('/'));
        if (fs.existsSync(exe)) return exe;
      }
    }
    return null;
  }
  for (const name of b.linux) {
    const exe = onPath(name);
    if (exe) return exe;
  }
  return null;
}

// [{ id, name, page, firefox?, where }] for each browser that is installed.
function detect() {
  return BROWSERS.map((b) => ({ ...b, where: locate(b) })).filter((b) => b.where);
}

// Opens a URL or a file in the browser (a new tab if it is already running).
// Resolves false if it couldn't be started.
function launch(browser, target) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', ['-a', browser.where, target]] : [browser.where, [target]];
  // VS Code's extension host sets this; it must not reach another program.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { detached: true, stdio: 'ignore', env });
    } catch {
      return resolve(false);
    }
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}

module.exports = { BROWSERS, detect, launch };
