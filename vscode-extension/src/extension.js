const vscode = require('vscode');
const { Client, readToken } = require('./client');
const { Handlers } = require('./handlers');
const { findBinary, refreshBrowserCopy, REPO } = require('./setup');
const { Sidebar } = require('./sidebar');
const { Guide } = require('./guide');

let terminal = null;
let sidebar = null;

// Returns the server's terminal, or null when it can't be started.
async function startServer(context) {
  const cfg = vscode.workspace.getConfiguration('tether');
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) {
    vscode.window.showErrorMessage('Tether: open a folder first.');
    return null;
  }
  if (terminal && terminal.exitStatus === undefined) {
    terminal.show(true);
    return terminal;
  }
  const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick();
  if (!folder) return null;
  const bin = findBinary(context);
  if (!bin) {
    const pick = await vscode.window.showErrorMessage(
      'Tether: no tether binary for this platform. Build it from the GitHub repository (cargo install --path .), or set tether.binaryPath.',
      'Open GitHub',
      'Open Settings'
    );
    if (pick === 'Open GitHub') vscode.env.openExternal(vscode.Uri.parse(REPO));
    if (pick === 'Open Settings') vscode.commands.executeCommand('workbench.action.openSettings', 'tether.binaryPath');
    return null;
  }
  terminal = vscode.window.createTerminal({
    name: 'Tether',
    shellPath: bin,
    shellArgs: ['serve', '--root', folder.uri.fsPath, '--port', String(cfg.get('port')), '--approve', cfg.get('approve')],
    cwd: folder.uri,
    iconPath: new vscode.ThemeIcon('plug'),
  });
  terminal.show(true);
  sidebar?.set({ ownServer: true });
  return terminal;
}

function activate(context) {
  const output = vscode.window.createOutputChannel('Tether');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40);
  status.command = 'tether.menu';
  status.show();

  let state = { kind: 'starting' };
  let pending = false;
  const render = () => {
    status.backgroundColor = pending ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    if (pending) {
      status.text = '$(bell-dot) Tether: approve?';
      status.tooltip = 'The AI is waiting for your approval';
      return;
    }
    const views = {
      starting: ['$(sync~spin) Tether', 'Looking for the tether server…'],
      offline: ['$(debug-disconnect) Tether', 'tether is not running. Click to start it for this folder.'],
      token: ['$(warning) Tether', 'tether rejected the token in ~/.tether/token'],
      other: ['$(plug) Tether: other folder', `tether is serving ${state.root}`],
      connected: ['$(plug) Tether', `Connected: the web AI works in ${state.root}`],
    };
    [status.text, status.tooltip] = views[state.kind] || views.offline;
  };
  render();

  const log = (line) => output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);
  const handlers = new Handlers({
    log,
    onPending: (on, titles) => {
      pending = on;
      render();
      sidebar.set({ pending: titles });
    },
  });
  const client = new Client({
    output,
    handlers,
    onState: (s) => {
      state = s;
      render();
      sidebar.set({ server: s });
      vscode.commands.executeCommand('setContext', 'tether.serverRunning', s.kind === 'connected');
    },
  });
  sidebar = new Sidebar(context, client);
  const guide = new Guide(context, client, {
    startServer: () => startServer(context),
    onSeen: () => sidebar.set({ extensionSeen: true }),
  });
  sidebar.set({ extensionSeen: guide.seen.extension });

  const copy = async (what, get) => {
    try {
      await vscode.env.clipboard.writeText(await get());
      vscode.window.showInformationMessage(`Tether: ${what} copied.`);
    } catch (e) {
      vscode.window.showErrorMessage(`Tether: couldn't copy the ${what}: ${e.message}`);
    }
  };

  const commands = {
    'tether.start': () => startServer(context),
    'tether.setup': () => guide.run(),
    'tether.setupBrowser': () => guide.run({ install: true }),
    'tether.stop': () => {
      if (terminal) return terminal.dispose();
      if (state.kind === 'connected') {
        vscode.window.showInformationMessage(
          'Tether: this server was started outside VS Code. Stop it where it runs (Ctrl+C in its terminal).'
        );
      }
    },
    // "Get Started": the walkthrough beside the editor, ticking itself off
    // while the guided setup does the steps.
    'tether.walkthrough': async () => {
      await vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`, true);
      guide.run();
    },
    'tether.openWalkthrough': () =>
      vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`, false),
    'tether.copyPrompt': () => copy('setup prompt', () => client.prompt()),
    'tether.copyToken': () =>
      copy('token', async () => readToken() || Promise.reject(new Error('run tether once to create it'))),
    'tether.showLog': () => output.show(),
    'tether.accept': () => handlers.settle('allow'),
    'tether.reject': () => handlers.settle('deny'),
    'tether.menu': async () => {
      const items = [
        state.kind === 'connected' || (terminal && terminal.exitStatus === undefined)
          ? { label: '$(debug-stop) Stop server', cmd: 'tether.stop' }
          : { label: '$(play) Start server for this folder', cmd: 'tether.start' },
        { label: '$(rocket) Guided setup', description: 'server, browser extension and a chat, step by step', cmd: 'tether.setup' },
        { label: '$(globe) Set up browser extension', cmd: 'tether.setupBrowser' },
        { label: '$(copy) Copy setup prompt', description: 'for manual use in any chat', cmd: 'tether.copyPrompt' },
        { label: '$(key) Copy access token', description: 'only for a browser extension installed another way', cmd: 'tether.copyToken' },
        { label: '$(output) Show log', cmd: 'tether.showLog' },
      ];
      const pick = await vscode.window.showQuickPick(items, { title: status.tooltip });
      if (pick) vscode.commands.executeCommand(pick.cmd);
    },
  };
  for (const [id, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  }
  context.subscriptions.push(
    output,
    status,
    handlers,
    client,
    sidebar,
    guide,
    vscode.window.registerWebviewViewProvider('tether.panel', sidebar),
    vscode.window.onDidCloseTerminal((t) => {
      if (t !== terminal) return;
      terminal = null;
      sidebar.set({ ownServer: false });
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('tether.approve')) {
        sidebar.set({ policy: vscode.workspace.getConfiguration('tether').get('approve') });
      }
    })
  );

  client.start();
  refreshBrowserCopy(context);
  guide.resume();
  if (!context.globalState.get('welcomed')) {
    context.globalState.update('welcomed', true);
    vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`, false);
  }
  if (vscode.workspace.getConfiguration('tether').get('autoStart')) {
    setTimeout(async () => {
      if ((await client.health()).kind === 'offline') startServer(context);
    }, 1500);
  }
}

function deactivate() {}

module.exports = { activate, deactivate };
