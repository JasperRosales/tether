// Guided setup: start the server, add the browser extension, open a chat, and
// wait at each step until tether sees it done, so nothing is left half set
// up. The same signals tick off the walkthrough's steps (context keys
// tether.extensionConnected and tether.chatConnected).
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const browsers = require('./browsers');
const { setupPage } = require('./setup-page');
const { SITES } = require('./sites');
const { copyBrowserExtension, browserCopy, REPO } = require('./setup');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WATCH_MS = 2000;
const RESUME_MS = 5 * 60 * 1000;

// Thrown to run the guide again from the start ("Run Guided Setup").
class Retry extends Error {}

class Guide {
  // startServer() returns the server's terminal, or null if it couldn't start.
  constructor(context, client, { startServer, onSeen }) {
    this.context = context;
    this.client = client;
    this.startServer = startServer;
    this.onSeen = onSeen;
    this.active = false;
    this.seen = { extension: context.globalState.get('extensionSeen', false), chat: false };
    if (this.seen.extension) vscode.commands.executeCommand('setContext', 'tether.extensionConnected', true);
    this.timer = setInterval(() => this.watch(), WATCH_MS);
  }

  // ---- signals from the server -----------------------------------------

  async watch() {
    if (this.client.state.kind !== 'connected' || (this.seen.extension && this.seen.chat) || this.watching) return;
    this.watching = true;
    try {
      this.note(await this.client.activity());
    } finally {
      this.watching = false;
    }
  }

  // Records what /activity says. Before 0.1.4 the server only knew chat tabs.
  note(a) {
    if (!a) return;
    if ((a.extension || a.browser) && !this.seen.extension) {
      this.seen.extension = true;
      this.context.globalState.update('extensionSeen', true);
      vscode.commands.executeCommand('setContext', 'tether.extensionConnected', true);
      this.onSeen({ extension: true });
    }
    if (a.browser && !this.seen.chat) {
      this.seen.chat = true;
      vscode.commands.executeCommand('setContext', 'tether.chatConnected', true);
    }
  }

  // ---- the guide ---------------------------------------------------------

  // install: add the browser extension even if one has checked in before.
  async run({ install = false } = {}) {
    if (this.active) {
      return void vscode.window.showInformationMessage('Tether: the guided setup is already running. Its notification shows the step it waits for.');
    }
    this.active = true;
    try {
      for (;;) {
        try {
          await this.steps(install);
          break;
        } catch (e) {
          if (!(e instanceof Retry)) throw e;
        }
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Tether: the guided setup stopped: ${e.message}`);
    } finally {
      this.active = false;
    }
  }

  // After "Open Folder" reloads the window, carry on where the guide stopped.
  resume() {
    const at = this.context.globalState.get('resumeSetup');
    if (!at) return;
    this.context.globalState.update('resumeSetup', undefined);
    if (Date.now() - at < RESUME_MS && vscode.workspace.workspaceFolders?.length) this.run();
  }

  async steps(install) {
    if (!(await this.server())) return;
    const hadCopy = fs.existsSync(path.join(browserCopy(), 'manifest.json'));
    const dest = copyBrowserExtension(this.context, { share: true });
    if (!dest) {
      const pick = await vscode.window.showWarningMessage(
        'Tether: this build has no browser extension inside. Get it from the GitHub repository (browser-extension folder).',
        'Open GitHub'
      );
      if (pick) vscode.env.openExternal(vscode.Uri.parse(REPO));
      return;
    }
    this.note(await this.client.activity());

    let browser = null;
    let installed = false;
    // A copy that was there before means the extension was probably added
    // already; the chat step offers to add it again if not.
    if (install || (!this.seen.extension && !hadCopy)) {
      browser = await this.pickBrowser(install);
      if (browser === undefined) return;
      if (!(await this.addExtension(browser, dest))) return;
      installed = true;
    }

    if (!(await this.client.activity())?.browser) {
      let wait = `Waiting for a chat: pick one in the Tether welcome tab${browser ? ` in ${browser.name}` : ''}.`;
      if (!installed) {
        const site = await this.pickSite();
        if (!site) return;
        if (site.install) return this.steps(true);
        browser ??= this.savedBrowser();
        await this.open(browser, site.url);
        wait = `Waiting for the Tether panel on ${site.name}. Chat tabs opened before Tether was added need a reload.`;
      }
      if (!(await this.waitFor((a) => a.browser, wait))) return;
    }

    const name = (await this.client.health()).workspace || 'this folder';
    const pick = await vscode.window.showInformationMessage(
      `Tether is set up: the chat works in ${name}. Type a task in the Tether panel at the top right of the chat; changes the AI proposes open here for you to approve.`,
      'Show Tether Sidebar'
    );
    if (pick) vscode.commands.executeCommand('tether.panel.focus');
  }

  async server() {
    if (!vscode.workspace.workspaceFolders?.length) {
      const pick = await vscode.window.showInformationMessage(
        'Tether works in a folder. Open the folder the AI should work in, and the guided setup carries on there.',
        'Open Folder'
      );
      if (pick) {
        await this.context.globalState.update('resumeSetup', Date.now());
        vscode.commands.executeCommand('workbench.action.files.openFolder');
      }
      return false;
    }
    const h = await this.client.health();
    if (h.kind === 'ok' && this.client.matches(h.root)) return true;
    if (h.kind !== 'offline') {
      const why = h.kind === 'ok'
        ? `the tether server on port ${this.client.port} works in ${h.root}, not in this folder. Stop it there (Ctrl+C in its terminal)`
        : `the tether server on port ${this.client.port} didn't accept the token in ~/.tether/token. Restart it`;
      const pick = await vscode.window.showWarningMessage(`Tether: ${why}, then try again.`, 'Try Again');
      return pick ? this.server() : false;
    }
    const terminal = await this.startServer();
    if (!terminal) return false;
    const result = await this.progress('Starting the tether server…', async (cancel) => {
      const until = Date.now() + 30000;
      while (!cancel.isCancellationRequested) {
        if (terminal.exitStatus !== undefined || Date.now() > until) return 'failed';
        const now = await this.client.health();
        if (now.kind === 'ok' && this.client.matches(now.root)) {
          this.client.kick();
          return 'ok';
        }
        await sleep(500);
      }
      return 'cancelled';
    });
    if (result !== 'failed') return result === 'ok';
    const pick = await vscode.window.showErrorMessage('Tether: the server did not start. Its terminal says why.', 'Show Terminal', 'Try Again');
    if (pick === 'Show Terminal') terminal.show();
    return pick === 'Try Again' ? this.server() : false;
  }

  // undefined if dismissed; null for "another browser" (the default one).
  async pickBrowser(always) {
    const found = browsers.detect();
    const last = this.savedBrowser(found);
    if (!found.length) return null;
    if (!always && (last || found.length === 1)) {
      await this.context.globalState.update('browser', (last || found[0]).id);
      return last || found[0];
    }
    const items = found
      .sort((a, b) => (b === last) - (a === last))
      .map((b) => ({ label: b.name, description: b === last ? 'last used' : b.firefox ? 'until Firefox restarts' : '', b }));
    items.push({ label: 'Another browser', description: 'show the steps in your default browser', b: null });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Tether: which browser do you chat in?',
      placeHolder: 'The Tether extension goes into this browser',
      ignoreFocusOut: true,
    });
    if (!pick) return undefined;
    await this.context.globalState.update('browser', pick.b?.id ?? 'other');
    return pick.b;
  }

  // The browser picked last time, or the only one there is.
  savedBrowser(found = browsers.detect()) {
    const saved = this.context.globalState.get('browser');
    return found.find((b) => b.id === saved) || (found.length === 1 ? found[0] : null);
  }

  async addExtension(browser, dest) {
    const page = path.join(path.dirname(dest), 'setup.html');
    fs.writeFileSync(page, setupPage({ browser, folder: dest, platform: process.platform }));
    await vscode.env.clipboard.writeText(browser ? browser.page : dest);
    if (!(await this.open(browser, page))) return false;
    const where = browser ? browser.name : 'your browser';
    return this.waitFor(
      (a) => a.extension || a.browser,
      `Add the extension in ${where}: follow the steps on the page that just opened there. Waiting for it…`
    );
  }

  // Opens a page or URL in the chosen browser, else in the default one.
  async open(browser, target) {
    if (browser && (await browsers.launch(browser, target))) return true;
    const uri = /^https?:/.test(target) ? vscode.Uri.parse(target) : vscode.Uri.file(target);
    return vscode.env.openExternal(uri);
  }

  async pickSite() {
    const last = this.context.globalState.get('site');
    const items = [...SITES]
      .sort((a, b) => (b.url === last) - (a.url === last))
      .map((s) => ({ label: s.name, description: s.url === last ? 'last used' : '', site: s }));
    items.push({ label: '$(extensions) Tether isn\'t in my browser yet', description: 'add it first', site: { install: true } });
    const pick = await vscode.window.showQuickPick(items, {
      title: 'Tether: which chat should work in this folder?',
      placeHolder: 'It opens in your browser, with the Tether panel on it',
      ignoreFocusOut: true,
    });
    if (pick?.site.url) await this.context.globalState.update('site', pick.site.url);
    return pick?.site;
  }

  // Polls the server until done(activity) holds. False if cancelled or the
  // server went away.
  async waitFor(done, message) {
    const result = await this.progress(message, async (cancel) => {
      let misses = 0;
      while (!cancel.isCancellationRequested) {
        const a = await this.client.activity();
        misses = a ? 0 : misses + 1;
        if (misses >= 3) return 'offline';
        this.note(a);
        if (a && done(a)) return 'ok';
        await sleep(1000);
      }
      return 'cancelled';
    });
    if (result === 'offline') {
      const pick = await vscode.window.showErrorMessage('Tether: the server stopped, so the guided setup did too.', 'Run Guided Setup');
      if (pick) throw new Retry();
    }
    return result === 'ok';
  }

  progress(message, task) {
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Tether', cancellable: true },
      (p, cancel) => {
        p.report({ message });
        return task(cancel);
      }
    );
  }

  dispose() {
    clearInterval(this.timer);
  }
}

module.exports = { Guide };
