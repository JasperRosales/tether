// Opened once, right after the extension is added: shows whether tether is
// running and sends the user on to a chat site. Checking in here also tells
// VS Code's guided setup that the extension is installed.
const T = globalThis.Tether;
const $ = (id) => document.getElementById(id);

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

for (const [name, url] of SITES) {
  const a = document.createElement('a');
  a.className = 'chip';
  a.href = url;
  a.textContent = name;
  $('sites').append(a);
}

function show(r) {
  const server = $('server');
  server.className = `step ${r.ok ? 'done' : r.error === 'offline' ? 'wait' : 'bad'}`;
  server.querySelector('.num').textContent = r.ok ? '✓' : '2';
  $('serverText').textContent = r.ok
    ? `Running for the folder ${r.data.workspace}.`
    : r.error === 'offline'
      ? 'Not running yet. In VS Code, run "Tether: Guided Setup", or click Tether in the status bar and start the server. This page notices by itself.'
      : r.message || r.error;
  $('chat').classList.toggle('ready', r.ok);
  const vs = $('vscode');
  vs.classList.toggle('hidden', !r.ok);
  vs.textContent = r.ok && r.data.vscode
    ? 'VS Code is connected: the changes the AI proposes open there as diffs for you to accept or reject.'
    : 'VS Code is not connected, so approvals are asked in the tether terminal. Open the same folder in VS Code to approve changes there.';
}

async function check() {
  show(await T.client.send({ type: 'health' }));
}

check();
setInterval(check, 2000);
