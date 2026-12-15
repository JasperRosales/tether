// The floating Tether panel on chat pages. Built with DOM calls (no innerHTML,
// which pages with Trusted Types reject) inside a closed shadow root, so the
// page's CSS and scripts can't touch it.
(() => {
  const T = (globalThis.Tether = globalThis.Tether || {});

  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
.card { width: 312px; background: #16151b; color: #ece9f2; border: 1px solid #2d2a35; border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0,0,0,.45); overflow: hidden; }
header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: grab; user-select: none;
  background: linear-gradient(180deg, #1d1b23, #16151b); border-bottom: 1px solid #26232e; }
header b { font-weight: 650; letter-spacing: .2px; }
.mark { flex: none; border-radius: 5px; box-shadow: -1px -1px 2px rgba(255,255,255,.07), 2px 2px 4px rgba(0,0,0,.6); }
.site { color: #9c98a6; font-size: 12px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #5d5967; margin-left: auto; }
.dot.ok { background: #4cc38a; box-shadow: 0 0 8px #4cc38a88; } .dot.bad { background: #ef5f6b; } .dot.busy { background: #f0a43a; }
.icon { background: none; border: 0; color: #9c98a6; cursor: pointer; padding: 0 2px; font-size: 16px; line-height: 1; }
.icon:hover { color: #ece9f2; }
.body { padding: 10px 12px 12px; display: grid; gap: 10px; }
.status { color: #b9b5c3; font-size: 12px; }
.status.err { color: #ff9aa2; }
.setup { display: grid; gap: 6px; padding: 10px; border: 1px dashed #4a3a24; border-radius: 10px; background: #1d1913; }
.setup p { margin: 0; color: #d9c7a8; font-size: 12px; }
.setup code { font-family: ui-monospace, monospace; font-size: 12px; color: #f0a43a; }
.row { display: flex; gap: 6px; align-items: center; }
input[type=text], input[type=number], textarea { width: 100%; background: #0f0e13; color: #ece9f2; border: 1px solid #2d2a35;
  border-radius: 8px; padding: 7px 9px; outline: none; }
input:focus, textarea:focus { border-color: #f0a43a; }
textarea { resize: vertical; min-height: 54px; }
button.btn { border: 1px solid #2d2a35; background: #221f29; color: #ece9f2; border-radius: 8px; padding: 6px 10px; cursor: pointer; white-space: nowrap; }
button.btn:hover { background: #2a2632; }
button.primary { background: #f0a43a; border-color: #f0a43a; color: #1a1408; font-weight: 650; }
button.primary:hover { background: #f5b55a; }
button.warn { border-color: #5a2a2f; color: #ff9aa2; }
button.offer { border-color: #f0a43a; color: #f0a43a; }
button:disabled { opacity: .5; cursor: default; }
.link { background: none; border: 0; color: #9c98a6; cursor: pointer; text-decoration: underline; padding: 0; font-size: 12px; }
.toggles { display: flex; gap: 14px; color: #b9b5c3; font-size: 12px; }
.toggles label { display: flex; gap: 5px; align-items: center; cursor: pointer; }
input[type=checkbox] { accent-color: #f0a43a; }
ol { list-style: none; margin: 0; padding: 0; max-height: min(240px, 40vh); overflow: auto; display: flex; flex-direction: column; gap: 3px; }
li { flex: none; font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #b9b5c3; padding: 3px 6px; border-radius: 6px;
  background: #1c1a22; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
li.ok { color: #8fe0b8; } li.err { color: #ff9aa2; } li.warn { color: #f3cf7a; } li.run { color: #ece9f2; }
.pill { display: flex; align-items: center; gap: 7px; background: #16151b; color: #ece9f2; border: 1px solid #2d2a35;
  border-radius: 999px; padding: 7px 12px 7px 8px; cursor: pointer; box-shadow: 0 10px 30px rgba(0,0,0,.4); }
.hidden { display: none !important; }
`;

  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (typeof v === 'boolean') el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid);
    return el;
  }

  // The Tether mark (assets/icon-small.svg): white node tied to a red one.
  let marks = 0;
  function mark(size) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, ...kids) => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      e.append(...kids);
      return e;
    };
    const id = `tether-cord-${++marks}`;
    return el('svg', { viewBox: '0 0 32 32', width: size, height: size, class: 'mark', 'aria-hidden': 'true' },
      el('defs', {}, el('linearGradient', { id, x1: 0, y1: 1, x2: 1, y2: 0 },
        el('stop', { offset: 0.15, 'stop-color': '#f4f4f6' }), el('stop', { offset: 0.85, 'stop-color': '#e5232f' }))),
      el('rect', { width: 32, height: 32, rx: 7.5, fill: '#121215' }),
      el('path', { d: 'M 9.5 22.5 C 6.5 16, 25.5 16, 22.5 9.5', fill: 'none', stroke: `url(#${id})`, 'stroke-width': 2.6, 'stroke-linecap': 'round' }),
      el('circle', { cx: 9.5, cy: 22.5, r: 4.4, fill: '#f4f4f6' }),
      el('circle', { cx: 22.5, cy: 9.5, r: 4.4, fill: '#e5232f' }));
  }

  function mount(site, on) {
    const host = h('div', { id: 'tether-host' });
    host.style.cssText = 'position:fixed;z-index:2147483646;right:16px;top:64px;';
    const root = host.attachShadow({ mode: 'closed' });
    root.append(h('style', {}, CSS));

    const dot = h('span', { class: 'dot', title: 'tether server' });
    const status = h('div', { class: 'status' }, 'Connecting to tether…');
    const token = h('input', { type: 'text', placeholder: 'tth_… (from `tether token`)' });
    const port = h('input', { type: 'number', min: '1', max: '65535', style: 'width:84px' });
    const setup = h(
      'div',
      { class: 'setup hidden' },
      h('p', {}, 'Paste the token from ', h('code', {}, 'tether token'), ':'),
      token,
      h('div', { class: 'row' }, h('span', { class: 'site' }, 'Port'), port,
        h('button', { class: 'btn primary', style: 'margin-left:auto', onclick: () => on.saveSettings({ token: token.value.trim(), port: Number(port.value) || 7720 }) }, 'Save'))
    );
    const task = h('textarea', { placeholder: 'What should the AI do in your project?', rows: '2' });
    const start = h('button', { class: 'btn primary', onclick: () => on.start(task.value) }, 'Start task');
    task.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start.click();
      e.stopPropagation();
    });
    const autoRun = h('input', { type: 'checkbox', onchange: () => on.prefs({ autoRun: autoRun.checked }) });
    const autoSend = h('input', { type: 'checkbox', onchange: () => on.prefs({ autoSend: autoSend.checked }) });
    const runBtn = h('button', { class: 'btn', onclick: () => on.run() }, 'Run last reply');
    const stopBtn = h('button', { class: 'btn warn', onclick: () => on.stop() }, 'Stop');
    const log = h('ol');

    const card = h(
      'div',
      { class: 'card' },
      h('header', {}, mark(20), h('b', {}, 'Tether'), h('span', { class: 'site' }, `· ${site.name}`), dot,
        h('button', { class: 'icon', title: 'Minimise', onclick: () => collapse(true) }, '–')),
      h('div', { class: 'body' },
        status,
        setup,
        h('div', { style: 'display:grid;gap:6px' }, task,
          h('div', { class: 'row' }, start, h('button', { class: 'link', onclick: () => on.insertPrompt() }, 'or insert the setup prompt only'))),
        h('div', { class: 'toggles' },
          h('label', { title: 'Run tool calls as soon as a reply finishes' }, autoRun, 'Run tool calls'),
          h('label', { title: 'Send the results back automatically' }, autoSend, 'Auto-send')),
        h('div', { class: 'row' }, runBtn, stopBtn),
        log)
    );
    const pillDot = h('span', { class: 'dot', style: 'margin:0' });
    const pill = h('button', { class: 'pill hidden', onclick: () => collapse(false) }, mark(20), 'Tether', pillDot);
    root.append(card, pill);
    document.documentElement.append(host);

    function collapse(yes) {
      card.classList.toggle('hidden', yes);
      pill.classList.toggle('hidden', !yes);
      chrome.storage.local.set({ collapsed: yes });
    }

    // Drag by the header; remember where it was left.
    card.querySelector('header').addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const r = host.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (ev) => {
        host.style.right = `${Math.max(0, innerWidth - ev.clientX - (r.width - dx))}px`;
        host.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy))}px`;
      };
      const up = () => {
        removeEventListener('mousemove', move);
        removeEventListener('mouseup', up);
        chrome.storage.local.set({ panelPos: { right: host.style.right, top: host.style.top } });
      };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    });

    let serverOk = false;
    let isBusy = false;
    const setDot = () => {
      const cls = isBusy ? 'busy' : serverOk ? 'ok' : 'bad';
      for (const d of [dot, pillDot]) d.className = `dot ${cls}`;
    };

    return {
      restore({ collapsed, panelPos }) {
        if (panelPos?.top) Object.assign(host.style, { right: panelPos.right, top: panelPos.top });
        if (collapsed) collapse(true);
      },
      showPrefs(p) {
        autoRun.checked = !!p.autoRun;
        autoSend.checked = !!p.autoSend;
      },
      server(r, settings) {
        const needsSetup = !r.ok && ['no-token', 'token'].includes(r.error);
        setup.classList.toggle('hidden', !needsSetup);
        if (needsSetup && settings) {
          if (!token.value) token.value = settings.token || '';
          port.value = settings.port || 7720;
        }
        serverOk = r.ok;
        setDot();
        status.classList.toggle('err', !r.ok);
        if (r.ok) {
          const vs = r.data.vscode ? 'VS Code connected' : 'VS Code not connected';
          status.textContent = `Workspace ${r.data.workspace} · ${vs}`;
        } else status.textContent = r.message || r.error;
      },
      busy(yes) {
        isBusy = yes;
        setDot();
        start.disabled = yes;
        runBtn.disabled = yes;
      },
      offer(n) {
        runBtn.textContent = n ? `Run ${n} tool call${n === 1 ? '' : 's'}` : 'Run last reply';
        runBtn.classList.toggle('offer', n > 0);
      },
      clearTask() {
        task.value = '';
      },
      log(text, kind = '') {
        const item = h('li', { class: kind, title: text }, text);
        log.append(item);
        while (log.children.length > 60) log.firstChild.remove();
        log.scrollTop = log.scrollHeight;
        return item;
      },
      finish(item, ok, note) {
        item.className = ok ? 'ok' : 'err';
        item.textContent = `${ok ? '✓' : '✗'} ${item.textContent.slice(2).split('  ⟵')[0]}${note ? `  ${note}` : ''}`;
      },
      note(item, text) {
        item.className = 'warn';
        item.title = text;
        item.textContent = `⏳ ${item.textContent.slice(2).split('  ⟵')[0]}  ⟵ ${text}`;
      },
    };
  }

  T.panel = { mount };
})();
