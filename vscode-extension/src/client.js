// Connection to the tether server: find it, check it serves this window's
// folder, then long-poll for requests and post the replies.
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function readToken() {
  try {
    return fs.readFileSync(path.join(os.homedir(), '.tether', 'token'), 'utf8').trim();
  } catch {
    return '';
  }
}

class Client {
  constructor({ output, handlers, onState }) {
    this.output = output;
    this.handlers = handlers;
    this.onState = onState;
    this.state = { kind: 'starting' };
    this.life = new AbortController();
  }

  get port() {
    return vscode.workspace.getConfiguration('tether').get('port', 7720);
  }

  log(line) {
    this.output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);
  }

  async request(pathname, { method = 'GET', body, timeoutMs = 10000 } = {}) {
    return fetch(`http://127.0.0.1:${this.port}${pathname}`, {
      method,
      headers: { Authorization: `Bearer ${readToken()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([this.life.signal, AbortSignal.timeout(timeoutMs)]),
    });
  }

  async health() {
    try {
      const r = await this.request('/health', { timeoutMs: 3000 });
      if (r.status === 401) return { kind: 'token' };
      if (!r.ok) return { kind: 'offline' };
      return { kind: 'ok', ...(await r.json()) };
    } catch {
      return { kind: 'offline' };
    }
  }

  async activity() {
    try {
      const r = await this.request('/activity', { timeoutMs: 3000 });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }

  async prompt() {
    const r = await this.request('/prompt');
    if (!r.ok) throw new Error(`tether answered ${r.status}`);
    return r.text();
  }

  // The server's folder is this window's folder, or inside it, or around it.
  matches(root) {
    const r = real(root);
    return (vscode.workspace.workspaceFolders || []).some((f) => {
      const dir = real(f.uri.fsPath);
      return r === dir || r.startsWith(dir + path.sep) || dir.startsWith(r + path.sep);
    });
  }

  set(state) {
    const changed = JSON.stringify(state) !== JSON.stringify(this.state);
    this.state = state;
    if (!changed) return;
    if (state.kind === 'connected') this.log(`connected to tether for ${state.root}`);
    if (state.kind === 'offline') this.log(`tether is not running on port ${this.port}`);
    if (state.kind === 'other') this.log(`tether on port ${this.port} serves ${state.root}, not this window's folder`);
    if (state.kind === 'token') this.log('tether rejected the token in ~/.tether/token');
    this.onState(state);
  }

  start() {
    this.loop().catch((e) => this.log(`stopped: ${e.message}`));
  }

  async loop() {
    while (!this.life.signal.aborted) {
      const h = await this.health();
      if (h.kind !== 'ok') {
        this.set({ kind: h.kind });
        await this.nap(4000);
      } else if (!this.matches(h.root)) {
        this.set({ kind: 'other', root: h.root });
        await this.nap(8000);
      } else {
        this.set({ kind: 'connected', root: h.root, workspace: h.workspace });
        await this.poll();
      }
    }
  }

  // A wait between health checks that kick() cuts short, so a server the
  // guided setup just started is picked up at once.
  nap(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  kick() {
    this.wake?.();
  }

  async poll() {
    while (!this.life.signal.aborted) {
      let res;
      try {
        res = await this.request('/vscode/poll', { timeoutMs: 35000 });
      } catch (e) {
        if (!this.life.signal.aborted) this.log(`lost the connection: ${e.message}`);
        return;
      }
      if (res.status === 204) continue;
      if (!res.ok) return;
      this.dispatch(await res.json());
    }
  }

  async dispatch(req) {
    let body;
    try {
      body = { id: req.id, result: (await this.handlers.handle(req.method, req.params || {})) ?? null };
    } catch (e) {
      body = { id: req.id, error: String(e?.message || e) };
    }
    try {
      await this.request('/vscode/reply', { method: 'POST', body });
    } catch (e) {
      this.log(`could not answer ${req.method}: ${e.message}`);
    }
  }

  dispose() {
    this.life.abort();
  }
}

module.exports = { Client, readToken };
