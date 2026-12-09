// The Tether view in the Activity Bar: server and connection status, setup,
// approvals and a live list of the AI's tool calls. The page it shows is
// media/sidebar.js and media/sidebar.css; this side feeds it state.
const crypto = require('crypto');
const vscode = require('vscode');

const SITES = [
  ['ChatGPT', 'https://chatgpt.com/'],
  ['Claude', 'https://claude.ai/new'],
  ['Gemini', 'https://gemini.google.com/app'],
  ['AI Studio', 'https://aistudio.google.com/prompts/new_chat'],
  ['DeepSeek', 'https://chat.deepseek.com/'],
  ['Grok', 'https://grok.com/'],
  ['Qwen', 'https://chat.qwen.ai/'],
  ['Le Chat', 'https://chat.mistral.ai/chat'],
];
const COMMANDS = new Set([
  'tether.start',
  'tether.stop',
  'tether.setupBrowser',
  'tether.copyToken',
  'tether.copyPrompt',
  'tether.showLog',
  'tether.accept',
  'tether.reject',
  'tether.walkthrough',
]);
const POLICIES = ['ask', 'commands', 'never'];
const POLL_MS = 1500;

class Sidebar {
  constructor(context, client) {
    this.context = context;
    this.client = client;
    this.view = null;
    this.timer = null;
    this.state = {
      version: context.extension.packageJSON.version,
      server: { kind: 'starting' },
      ownServer: false,
      pending: [],
      events: [],
      browser: false,
      policy: vscode.workspace.getConfiguration('tether').get('approve'),
      serverPolicy: null,
      sites: SITES.map(([name, url]) => ({ name, url })),
    };
  }

  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.refresh());
    view.onDidDispose(() => {
      this.view = null;
      clearInterval(this.timer);
      this.timer = null;
    });
    this.timer = setInterval(() => this.refresh(), POLL_MS);
    this.badge();
  }

  set(partial) {
    Object.assign(this.state, partial);
    if (this.state.server.kind !== 'connected') {
      Object.assign(this.state, { events: [], browser: false, serverPolicy: null });
    }
    this.post();
    this.badge();
    if ('server' in partial) this.refresh();
  }

  post() {
    this.view?.webview.postMessage({ type: 'state', state: this.state });
  }

  badge() {
    if (!this.view) return;
    const n = this.state.pending.length;
    this.view.badge = n ? { value: n, tooltip: 'The AI is waiting for your approval' } : undefined;
  }

  async refresh() {
    if (!this.view?.visible || this.state.server.kind !== 'connected' || this.busy) return;
    this.busy = true;
    try {
      const a = await this.client.activity();
      if (a && this.state.server.kind === 'connected') {
        const next = { events: a.events, browser: a.browser, serverPolicy: a.approve };
        const changed = Object.entries(next).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(this.state[k]));
        if (changed) this.set(next);
      }
    } finally {
      this.busy = false;
    }
  }

  onMessage(m) {
    if (m?.type === 'ready') return this.post();
    if (m?.type === 'command' && COMMANDS.has(m.command)) return vscode.commands.executeCommand(m.command);
    if (m?.type === 'open' && SITES.some(([, url]) => url === m.url)) {
      return vscode.env.openExternal(vscode.Uri.parse(m.url));
    }
    if (m?.type === 'policy' && POLICIES.includes(m.value)) {
      return vscode.workspace.getConfiguration('tether').update('approve', m.value, vscode.ConfigurationTarget.Global);
    }
  }

  html(webview, media) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (f) => webview.asWebviewUri(vscode.Uri.joinPath(media, f));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri('sidebar.css')}">
</head>
<body data-mark="${uri('mark.svg')}">
<main id="app"></main>
<script nonce="${nonce}" src="${uri('sidebar.js')}"></script>
</body>
</html>`;
  }

  dispose() {
    clearInterval(this.timer);
  }
}

module.exports = { Sidebar };
