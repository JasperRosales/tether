// The only part of the extension that talks to the tether server. Content
// scripts and the popup send it messages; it adds the token and fetches.
const DEFAULTS = { port: 7720, token: '' };
const SETUP_CMD = '"Tether: Set Up Browser Extension"';

// Installed by the VS Code extension (in ~/.tether/browser-extension), this
// extension finds connection.json beside it: tether writes its token and port
// there when it starts. Loaded from anywhere else, it uses what was pasted.
let shared = { at: 0, value: null };
async function sharedSettings() {
  if (Date.now() - shared.at < 2000) return shared.value;
  let value = null;
  try {
    const r = await fetch(chrome.runtime.getURL('connection.json'), { cache: 'no-store' });
    const c = r.ok ? await r.json() : null;
    if (c?.token) value = { port: Number(c.port) || DEFAULTS.port, token: String(c.token), auto: true };
  } catch {
    // no connection.json: not installed by VS Code, or tether never started
  }
  shared = { at: Date.now(), value };
  return value;
}

async function settings() {
  const auto = await sharedSettings();
  if (auto) return auto;
  const s = await chrome.storage.local.get(['port', 'token']);
  return { ...DEFAULTS, ...s, auto: false };
}

function unauthorized(token, auto) {
  if (auto) {
    return { error: 'stale', message: "tether didn't accept the token it shared. Restart tether to share it again." };
  }
  if (token) return { error: 'token', message: 'Wrong token. Run `tether token` and paste it again.' };
  return {
    error: 'no-token',
    message: `tether is running. Install this extension with ${SETUP_CMD} in VS Code and it connects by itself, or paste the token from \`tether token\`.`,
  };
}

// `client` tells tether who asks: "browser" is the panel on a chat tab,
// "browser-extension" the popup, the welcome page or this worker.
async function request(path, { method = 'GET', body } = {}, client = 'browser-extension') {
  const { port, token, auto } = await settings();
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Tether-Client': client,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return {
      ok: false,
      auto,
      error: 'offline',
      message: `tether isn't running on port ${port}. Start it from Tether in VS Code's status bar, or run tether in your project folder.`,
    };
  }
  if (res.status === 401) return { ok: false, auto, ...unauthorized(token, auto) };
  if (!res.ok) return { ok: false, auto, error: 'http', message: `${res.status}: ${await res.text()}` };
  const type = res.headers.get('content-type') || '';
  return { ok: true, auto, data: type.includes('json') ? await res.json() : await res.text() };
}

// Content scripts run in chat tabs; extension pages have our own URL.
const fromChatTab = (sender) => Boolean(sender?.tab) && !String(sender.url || '').startsWith(chrome.runtime.getURL(''));

function route(msg, sender) {
  const client = fromChatTab(sender) ? 'browser' : 'browser-extension';
  switch (msg?.type) {
    case 'health':
      return request('/health', {}, client);
    case 'tools':
      return request('/bridge/tools', {}, client);
    case 'prompt':
      return request('/prompt', {}, client);
    case 'call':
      return request('/bridge/call', { method: 'POST', body: { name: msg.name, arguments: msg.arguments ?? {} } }, client);
    case 'job':
      return request(`/bridge/job/${Number(msg.id)}`, {}, client);
    default:
      return Promise.resolve({ ok: false, error: 'internal', message: `unknown message ${msg?.type}` });
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  route(msg, sender).then(reply, (e) => reply({ ok: false, error: 'internal', message: String(e?.message || e) }));
  return true;
});

// Right after "Load unpacked": tell tether (VS Code's guided setup waits for
// this) and open the welcome page, which takes the user on to a chat.
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason !== 'install') return;
  request('/health');
  chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') });
});
