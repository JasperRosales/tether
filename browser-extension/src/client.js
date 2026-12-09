// Talks to the tether server through the extension's background worker
// (pages can't reach 127.0.0.1 themselves). Used by the panel and the popup.
(() => {
  const T = (globalThis.Tether = globalThis.Tether || {});
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function send(msg) {
    try {
      const r = await chrome.runtime.sendMessage(msg);
      return r || { ok: false, error: 'internal', message: 'No answer from the extension' };
    } catch (e) {
      const text = String(e?.message || e);
      if (/context invalidated|receiving end/i.test(text)) {
        return { ok: false, error: 'reload', message: 'Tether was updated. Reload this page.' };
      }
      return { ok: false, error: 'internal', message: text };
    }
  }

  // Starts the call as a server job and polls it, so an approval that takes
  // minutes never depends on one long request. onWait gets {approval, vscode}.
  async function callTool(name, args, onWait) {
    const start = await send({ type: 'call', name, arguments: args });
    if (!start.ok) throw new Error(start.message || start.error);
    for (;;) {
      await sleep(500);
      const r = await send({ type: 'job', id: start.data.job });
      if (!r.ok) throw new Error(r.message || r.error);
      if (r.data.done) return { ok: !r.data.is_error, text: r.data.text };
      onWait?.(r.data);
    }
  }

  T.client = { send, callTool, sleep };
})();
