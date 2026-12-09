const T = globalThis.Tether;
const $ = (id) => document.getElementById(id);
const SCRIPTS = ['src/sites.js', 'src/parse.js', 'src/client.js', 'src/dom.js', 'src/panel.js', 'src/agent.js'];

async function check() {
  const r = await T.client.send({ type: 'health' });
  $('dot').className = `dot ${r.ok ? 'ok' : 'bad'}`;
  $('status').classList.toggle('err', !r.ok);
  $('status').textContent = r.ok
    ? `Connected to workspace ${r.data.workspace}${r.data.vscode ? ' · VS Code connected' : ''}`
    : r.message || r.error;
  // Installed by VS Code, the extension gets the token from tether itself.
  $('auto').classList.toggle('hidden', !r.auto);
  $('manual').classList.toggle('hidden', !!r.auto);
  return r;
}

async function load() {
  const s = await chrome.storage.local.get(['token', 'port']);
  $('token').value = s.token || '';
  $('port').value = s.port || 7720;
  await check();
  await describeTab();
}

$('save').onclick = async () => {
  await chrome.storage.local.set({ token: $('token').value.trim(), port: Number($('port').value) || 7720 });
  await check();
};

// ---- this site -----------------------------------------------------------

async function describeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let url;
  try {
    url = new URL(tab?.url || '');
  } catch {
    $('siteInfo').textContent = 'No web page in this tab.';
    return;
  }
  const builtIn = chrome.runtime.getManifest().content_scripts[0].matches.some((m) => m.includes(`//${url.hostname}/`));
  const registered = (await chrome.scripting.getRegisteredContentScripts()).some((s) =>
    s.matches.some((m) => m.includes(`//${url.hostname}/`))
  );
  if (url.protocol !== 'https:') {
    $('siteInfo').textContent = 'Tether works on https chat sites.';
  } else if (builtIn || registered) {
    $('siteInfo').textContent = `The Tether panel runs on ${url.hostname}.`;
  } else {
    $('siteInfo').textContent = `${url.hostname} isn't a known chat site. You can still try the panel here.`;
    $('enable').classList.remove('hidden');
    $('enable').onclick = () => enable(tab, url);
  }
}

async function enable(tab, url) {
  const origin = `https://${url.hostname}/*`;
  if (!(await chrome.permissions.request({ origins: [origin] }))) return;
  await chrome.scripting.registerContentScripts([
    { id: `tether-${url.hostname}`, matches: [origin], js: SCRIPTS, runAt: 'document_idle', persistAcrossSessions: true },
  ]);
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: SCRIPTS });
  $('enable').classList.add('hidden');
  $('siteInfo').textContent = `The Tether panel now runs on ${url.hostname}.`;
}

// ---- manual mode ---------------------------------------------------------

$('copyPrompt').onclick = async () => {
  const p = await T.client.send({ type: 'prompt' });
  if (!p.ok) return void ($('runInfo').textContent = p.message || p.error);
  await navigator.clipboard.writeText(p.data);
  $('runInfo').textContent = 'Setup prompt copied. Paste it into the chat, then add your task.';
};

$('run').onclick = async () => {
  const tools = await T.client.send({ type: 'tools' });
  const known = tools.ok ? new Set(tools.data.tools.map((t) => t.name)) : null;
  const calls = T.parse.extractCalls([$('reply').value], known);
  if (!calls.length) return void ($('runInfo').textContent = 'No tool calls found in that text.');
  $('run').disabled = true;
  const results = [];
  try {
    for (const [i, c] of calls.entries()) {
      $('runInfo').textContent = `Running ${i + 1}/${calls.length}: ${c.name}…`;
      if (c.error) {
        results.push({ name: c.name, arguments: {}, ok: false, text: c.error });
        continue;
      }
      const r = await T.client.callTool(c.name, c.arguments, (w) => {
        if (w.approval) $('runInfo').textContent = `Waiting for your approval (${c.name})…`;
      });
      results.push({ name: c.name, arguments: c.arguments, ...r });
    }
    const text = T.parse.formatResults(results);
    $('results').value = text;
    await navigator.clipboard.writeText(text);
    $('runInfo').textContent = `${results.length} result${results.length === 1 ? '' : 's'} copied. Paste them into the chat.`;
  } catch (e) {
    $('runInfo').textContent = e.message;
  } finally {
    $('run').disabled = false;
  }
};

load();
