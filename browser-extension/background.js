// The only part of the extension that talks to the tether server. Content
// scripts and the popup send it messages; it adds the token and fetches.
const DEFAULTS = { port: 7720, token: '' };

async function settings() {
  const s = await chrome.storage.local.get(['port', 'token']);
  return { ...DEFAULTS, ...s };
}

async function request(path, { method = 'GET', body } = {}) {
  const { port, token } = await settings();
  if (!token) {
    return { ok: false, error: 'no-token', message: 'Paste the token from `tether token` into the Tether panel.' };
  }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Tether-Client': 'browser',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return {
      ok: false,
      error: 'offline',
      message: `tether isn't running on port ${port}. Start it in your project folder: tether`,
    };
  }
  if (res.status === 401) {
    return { ok: false, error: 'token', message: 'Wrong token. Run `tether token` and paste it again.' };
  }
  if (!res.ok) return { ok: false, error: 'http', message: `${res.status}: ${await res.text()}` };
  const type = res.headers.get('content-type') || '';
  return { ok: true, data: type.includes('json') ? await res.json() : await res.text() };
}

function route(msg) {
  switch (msg?.type) {
    case 'health':
      return request('/health');
    case 'tools':
      return request('/bridge/tools');
    case 'prompt':
      return request('/prompt');
    case 'call':
      return request('/bridge/call', { method: 'POST', body: { name: msg.name, arguments: msg.arguments ?? {} } });
    case 'job':
      return request(`/bridge/job/${Number(msg.id)}`);
    default:
      return Promise.resolve({ ok: false, error: 'internal', message: `unknown message ${msg?.type}` });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  route(msg).then(reply, (e) => reply({ ok: false, error: 'internal', message: String(e?.message || e) }));
  return true;
});
