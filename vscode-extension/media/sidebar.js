// The page inside the Tether sidebar. src/sidebar.js sends it the state; this
// draws it and sends button presses back. DOM calls only, no innerHTML.
(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const send = (msg) => vscode.postMessage(msg);
  const run = (command) => () => send({ type: 'command', command });

  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  const POLICY = [
    ['ask', 'File changes and commands'],
    ['commands', 'Commands only'],
    ['never', 'Nothing (throwaway folders only)'],
  ];
  const ICON = { ok: '✓', declined: '⊘', error: '✕' };
  const parts = {};

  function skeleton(s) {
    parts.status = h('section', { class: 'card status' });
    parts.approval = h('section', { class: 'approval', hidden: true, role: 'alert' });
    parts.steps = h('div', { class: 'steps' });
    parts.count = h('span', { class: 'count' });
    parts.activity = h('ol', { class: 'activity' });
    parts.policy = h(
      'select',
      { id: 'policy', onchange: (e) => send({ type: 'policy', value: e.target.value }) },
      POLICY.map(([value, label]) => h('option', { value }, label))
    );
    parts.policyNote = h('p', { class: 'hint' });
    app.replaceChildren(
      h(
        'header',
        { class: 'brand' },
        h('img', { src: document.body.dataset.mark, alt: '', width: 30, height: 30 }),
        h('div', {}, h('h1', {}, 'Tether'), h('p', {}, 'Free web AI agent')),
        h('span', { class: 'version' }, 'v' + s.version)
      ),
      parts.status,
      parts.approval,
      h('h2', {}, 'Connect a chat'),
      parts.steps,
      h('h2', {}, 'Activity', parts.count),
      parts.activity,
      h('h2', {}, 'Approvals'),
      h('label', { class: 'field', for: 'policy' }, 'Ask me before'),
      parts.policy,
      parts.policyNote,
      h(
        'footer',
        {},
        link('Copy setup prompt', 'tether.copyPrompt', 'Use any chat by hand, without the browser extension'),
        link('Show log', 'tether.showLog'),
        link('Get started guide', 'tether.openWalkthrough')
      )
    );
  }

  function link(text, command, title) {
    return h('button', { class: 'link', title, onclick: run(command) }, text);
  }

  function row(label, tone, text, title) {
    return h(
      'div',
      { class: 'row', title },
      h('span', { class: `dot ${tone}` }),
      h('span', { class: 'label' }, label),
      h('span', { class: 'value' }, text)
    );
  }

  function status(s) {
    const k = s.server.kind;
    const on = k === 'connected';
    const name = s.server.workspace || (s.server.root || '').split(/[\\/]/).pop();
    const server = {
      starting: ['wait', 'Looking for it…'],
      token: ['warn', 'Wrong access token'],
      other: ['warn', 'Serving another folder'],
      connected: ['ok', `Running · ${name}`],
    }[k] || ['off', 'Not running'];
    parts.status.replaceChildren(
      row('Server', ...server, s.server.root),
      row('VS Code', on ? 'ok' : 'off', on ? 'Connected' : 'Waiting for the server'),
      row('Chat tab', s.browser ? 'ok' : 'off', s.browser ? 'Connected' : on ? 'Not open' : '—',
        s.browser ? '' : 'Open a chat site with the Tether browser extension'),
      on || s.ownServer
        ? h('button', { class: 'secondary', onclick: run('tether.stop') }, 'Stop server')
        : h('button', { class: 'primary', onclick: run('tether.start') }, 'Start server')
    );
  }

  function approval(s) {
    const n = s.pending.length;
    parts.approval.hidden = !n;
    if (!n) return parts.approval.replaceChildren();
    parts.approval.replaceChildren(
      h('p', { class: 'title' }, n > 1 ? `${n} requests are waiting for you` : 'The AI is waiting for you'),
      h('p', { class: 'what' }, s.pending[n - 1]),
      h(
        'div',
        { class: 'buttons' },
        h('button', { class: 'primary', onclick: run('tether.accept') }, 'Accept'),
        h('button', { class: 'secondary', onclick: run('tether.reject') }, 'Reject')
      )
    );
  }

  function step(n, done, title, hint, action) {
    return h(
      'div',
      { class: 'step' + (done ? ' done' : '') },
      h('span', { class: 'num' }, done ? '✓' : String(n)),
      h('div', { class: 'text' }, h('b', {}, title), h('span', {}, hint)),
      action
    );
  }

  function steps(s) {
    const chat = s.browser;
    const added = s.extensionSeen || chat;
    const small = (text, command) => h('button', { class: 'secondary small', onclick: run(command) }, text);
    const ready = s.server.kind === 'connected' && chat;
    parts.steps.replaceChildren(
      ...(ready
        ? []
        : [h('button', { class: 'primary', title: 'Starts the server, adds the browser extension and opens a chat, waiting at each step', onclick: run('tether.setup') }, 'Guided setup')]),
      step(1, added, 'Browser extension', added ? 'Added to your browser' : 'Puts the Tether panel on chat sites',
        small(added ? 'Add again' : 'Set up', 'tether.setupBrowser')),
      step(2, chat, 'Open a chat', 'The panel connects by itself. Type a task, press Start task'),
      h(
        'div',
        { class: 'sites' },
        s.sites.map((site) => h('button', { class: 'chip', onclick: () => send({ type: 'open', url: site.url }) }, site.name))
      )
    );
  }

  function duration(ms) {
    if (ms < 1000) return `${ms} ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
    return `${Math.round(ms / 60000)} min`;
  }

  function activity(s) {
    parts.count.textContent = s.events.length ? String(s.events.length) : '';
    parts.count.hidden = !s.events.length;
    if (!s.events.length) {
      const text = s.server.kind === 'connected'
        ? 'Each file the AI reads, search it runs and change it makes shows up here.'
        : 'Start the server to see what the AI does.';
      return parts.activity.replaceChildren(h('li', { class: 'empty' }, text));
    }
    parts.activity.replaceChildren(
      ...s.events.slice(0, 40).map((e) =>
        h(
          'li',
          {
            class: `event ${e.state}`,
            title: [new Date(e.at).toLocaleTimeString(), e.tool, e.detail, e.note].filter(Boolean).join('\n'),
          },
          h('span', { class: 'icon' }, ICON[e.state] || ''),
          h('span', { class: 'tool' }, e.tool),
          h('span', { class: 'time' }, e.state === 'running' ? 'running' : duration(e.ms)),
          h('span', { class: 'detail' }, e.state === 'declined' || e.state === 'error' ? e.note || e.detail : e.detail)
        )
      )
    );
  }

  function policy(s) {
    if (document.activeElement !== parts.policy) parts.policy.value = s.policy;
    const stale = s.serverPolicy && s.serverPolicy !== s.policy;
    parts.policyNote.textContent = stale
      ? 'Restart the server to apply this.'
      : s.policy === 'never'
        ? 'The AI changes files and runs commands without asking.'
        : 'Reading and searching never ask.';
    parts.policyNote.classList.toggle('warn', Boolean(stale) || s.policy === 'never');
  }

  let built = false;
  function render(s) {
    if (!built) {
      skeleton(s);
      built = true;
    }
    status(s);
    approval(s);
    steps(s);
    activity(s);
    policy(s);
  }

  window.addEventListener('message', (e) => {
    if (e.data?.type !== 'state') return;
    vscode.setState(e.data.state);
    render(e.data.state);
  });
  const saved = vscode.getState();
  if (saved) render(saved);
  send({ type: 'ready' });
})();
