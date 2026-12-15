// The agent loop on a chat page: wait for the AI to finish a reply, run the
// tool calls in it through tether, paste the results back, send, repeat.
(() => {
  const T = globalThis.Tether;
  if (!T || T.started) return;
  T.started = true;

  const { sleep } = T.client;
  const site = T.siteFor(location.hostname, document.documentElement.dataset.tetherSite);
  const TICK_MS = 700;
  const QUIET_MS = site.reply ? 1500 : 2500; // a reply is done after this long without changes

  const prefs = { autoRun: true, autoSend: true, maxRounds: 25, maxChars: 30000 };
  const S = {
    armed: false, busy: false, ticking: false, tools: null, href: location.href,
    count: 0, text: '', textAt: 0, quietAt: 0, changes: 0, streamed: false,
    expect: false, countAtSend: 0, base: 0, rounds: 0, stopped: false, seen: new Set(),
    generic: null, noted: '', waitNoted: false, idAtSend: null,
  };

  const panel = T.panel.mount(site, {
    start: onStart, insertPrompt: onInsertPrompt, run: onRun, stop: onStop,
    prefs: savePrefs, saveSettings,
  });

  // ---- reading the page -------------------------------------------------

  function snapshot() {
    const els = site.reply ? T.dom.replies(site) : [];
    if (els.length) {
      const el = els[els.length - 1];
      return { count: els.length, index: els.length - 1, el, text: el.textContent, generic: false };
    }
    // No reply selector, or it matches nothing here (the site changed its
    // markup): treat every code block on the page as one stream.
    const el = document.querySelector('main') || document.body;
    const blocks = T.dom.codeTexts(el);
    return { count: blocks.length, index: 0, el, text: blocks.join('␞'), generic: true };
  }

  // Say once how replies are being read, so a silent panel never hides a
  // site whose markup Tether doesn't know.
  function noteMode(snap) {
    // An empty chat has no replies yet; only code blocks without replies
    // mean the site's reply markup is unknown.
    const mode = !snap.generic ? 'replies' : !site.reply ? 'generic' : snap.count ? 'fallback' : '';
    if (!mode || mode === S.noted) return;
    S.noted = mode;
    if (mode === 'replies') panel.log(`Watching ${site.name} replies.`);
    else if (mode === 'generic') panel.log('Watching every code block on this page.');
    else panel.log(`Can't find ${site.name}'s replies on this page, so Tether watches every code block instead.`, 'warn');
  }

  // Which reply is last: its key where the site has one, else the element.
  // After a message is sent, a different one is the answer, even when the
  // count stays the same (sites that unmount old replies) and it was written
  // too fast to see it stream.
  function lastId(snap) {
    if (snap.generic) return null;
    return (site.replyKey && site.replyKey(snap.el)) || snap.el;
  }

  const answered = (snap) => lastId(snap) != null && lastId(snap) !== S.idAtSend;

  // Remember what was on the page when a message went out (from Tether or
  // typed by the user), so its answer is noticed however it arrives.
  function sent() {
    const snap = snapshot();
    Object.assign(S, { expect: true, countAtSend: snap.count, idAtSend: lastId(snap) });
  }

  function callsIn(snap) {
    if (!snap.el) return [];
    let calls = T.parse.extractCalls(T.dom.codeTexts(snap.el), S.tools);
    // Some models forget the code fence; then look at the reply's plain text.
    if (!calls.length && !snap.generic) {
      calls = T.parse.extractCalls([snap.el.innerText || snap.el.textContent], S.tools);
    }
    const id = (site.replyKey && !snap.generic && site.replyKey(snap.el)) || snap.index;
    return calls.map((c, i) => ({ ...c, key: `${id}|${i}|${T.parse.hash(c.raw)}` }));
  }

  // Mark every call already on the page as handled, so opening an old chat
  // never re-runs its tool calls. `keepLast` spares a reply still streaming.
  function markSeen(keepLast = false) {
    const els = site.reply ? T.dom.replies(site) : [];
    if (!els.length) {
      if (!keepLast) callsIn(snapshot()).forEach((c) => S.seen.add(c.key));
      return;
    }
    els.forEach((el, index) => {
      if (keepLast && index === els.length - 1) return;
      callsIn({ el, index, generic: false }).forEach((c) => S.seen.add(c.key));
    });
  }

  function generating(now) {
    const stop = T.dom.stopShowing(site);
    // A site's own stop button is trusted; a generic "Stop" button only while
    // text is still arriving, in case it belongs to something else.
    return stop.own || (stop.generic && now - S.textAt < 90000);
  }

  // Wait for the page to finish loading the conversation, then start watching.
  async function arm() {
    S.armed = false;
    const t0 = Date.now();
    let last = -1;
    let stableAt = t0;
    while (Date.now() - t0 < 15000) {
      const n = snapshot().count;
      if (n !== last) {
        last = n;
        stableAt = Date.now();
      }
      if (Date.now() - stableAt > 1500 && Date.now() - t0 > 2000) break;
      await sleep(300);
    }
    const streaming = generating(Date.now());
    markSeen(streaming);
    const snap = snapshot();
    Object.assign(S, { count: snap.count, base: snap.count, text: snap.text, textAt: Date.now(), quietAt: Date.now(), changes: 0, streamed: streaming });
    S.armed = true;
    S.generic = snap.generic;
    noteMode(snap);
  }

  // ---- the loop ----------------------------------------------------------

  async function tick() {
    if (S.ticking) return;
    S.ticking = true;
    try {
      await step();
    } finally {
      S.ticking = false;
    }
  }

  async function step() {
    if (location.href !== S.href) {
      S.href = location.href;
      // A new chat gets its URL mid-reply; only re-arm when idle.
      if (!S.busy && !S.expect && !generating(Date.now())) return arm();
    }
    if (!S.armed || S.busy) return;
    const now = Date.now();
    const snap = snapshot();
    if (!snap.generic && snap.count - S.count > 1) markSeen(); // a batch of old messages loaded
    if (S.generic !== null && snap.generic !== S.generic) {
      // Switched how replies are read: what is on the page now is history,
      // except a reply that may be the one just arriving.
      S.base = snap.count;
      markSeen(!snap.generic);
    }
    S.generic = snap.generic;
    noteMode(snap);
    S.count = snap.count;
    if (snap.text !== S.text) {
      Object.assign(S, { text: snap.text, textAt: now, quietAt: now });
      S.changes++;
    }
    if (generating(now)) {
      S.streamed = true;
      S.quietAt = now;
      if (!S.waitNoted && now - S.textAt > 60000) {
        S.waitNoted = true;
        panel.log('Waiting for the reply to finish: the page still shows a Stop button.', 'warn');
      }
      return;
    }
    S.waitNoted = false;
    if (now - S.quietAt < QUIET_MS) return;
    // Evidence that this is a new reply and not old history: we saw it stream,
    // or (where there are no reply selectors) new code blocks appeared.
    const fresh =
      S.streamed || S.changes >= 2 || (S.expect && (snap.count > S.countAtSend || answered(snap))) || (snap.generic && snap.count > S.base);
    S.changes = 0;
    if (!fresh) return;
    S.base = snap.count;
    S.streamed = false;
    S.expect = false;
    await onReply(snap);
  }

  async function onReply(snap) {
    const calls = callsIn(snap);
    const todo = calls.filter((c) => !S.seen.has(c.key));
    if (!calls.length) {
      S.rounds = 0;
      panel.offer(0);
      if (!snap.generic) panel.log('Reply finished, with no tool calls in it.');
      return;
    }
    if (!todo.length) return;
    if (!prefs.autoRun || S.stopped) {
      S.pending = todo;
      panel.offer(todo.length);
      panel.log(`${todo.length} tool call${todo.length === 1 ? '' : 's'} waiting. Press Run.`, 'warn');
      return;
    }
    await runCalls(todo);
  }

  async function runCalls(calls) {
    S.busy = true;
    S.pending = null;
    panel.busy(true);
    panel.offer(0);
    const results = [];
    try {
      for (const c of calls) {
        S.seen.add(c.key);
        if (c.error) {
          panel.log(`✗ ${c.name}: not valid JSON`, 'err');
          results.push({ name: c.name, arguments: {}, ok: false, text: c.error });
          continue;
        }
        const item = panel.log(`▶ ${c.name} ${T.parse.label(c.name, c.arguments)}`, 'run');
        const r = await T.client.callTool(c.name, c.arguments, (w) => {
          if (w.approval) panel.note(item, w.vscode ? 'approve in VS Code' : 'approve in the tether terminal');
        });
        panel.finish(item, r.ok);
        results.push({ name: c.name, arguments: c.arguments, ...r });
      }
      await T.dom.insert(site, T.parse.formatResults(results, prefs.maxChars));
      S.rounds++;
      if (prefs.autoSend && !S.stopped && S.rounds <= prefs.maxRounds) {
        await sleep(400);
        sent();
        await T.dom.send(site);
        panel.log('↩ results sent', 'ok');
      } else if (S.rounds > prefs.maxRounds) {
        panel.log(`Paused after ${prefs.maxRounds} rounds. Check the chat, then press Send.`, 'warn');
      } else {
        panel.log('Results are in the chat box. Press Send.', 'warn');
      }
    } catch (e) {
      panel.log(`✗ ${e.message}`, 'err');
    } finally {
      S.busy = false;
      panel.busy(false);
    }
  }

  // ---- panel actions -----------------------------------------------------

  async function setupPrompt() {
    const p = await T.client.send({ type: 'prompt' });
    if (!p.ok) {
      panel.log(`✗ ${p.message || p.error}`, 'err');
      return null;
    }
    return p.data;
  }

  async function onStart(task) {
    const prompt = await setupPrompt();
    if (prompt == null) return;
    if (!task.trim()) panel.log('Tip: type the task first, or insert the prompt and type it in the chat.', 'warn');
    Object.assign(S, { rounds: 0, stopped: false });
    try {
      await T.dom.insert(site, prompt + task.trim());
      await sleep(400);
      sent();
      await T.dom.send(site);
      panel.clearTask();
      panel.log('▶ task sent', 'ok');
    } catch (e) {
      panel.log(`✗ ${e.message}`, 'err');
    }
  }

  async function onInsertPrompt() {
    const prompt = await setupPrompt();
    if (prompt == null) return;
    await T.dom.insert(site, prompt).catch((e) => panel.log(`✗ ${e.message}`, 'err'));
    panel.log('Setup prompt inserted. Add your task at the end and send.', 'ok');
  }

  async function onRun() {
    if (S.busy) return;
    S.stopped = false;
    const todo = S.pending || callsIn(snapshot()).filter((c) => !S.seen.has(c.key));
    if (!todo.length) return panel.log('No new tool calls in the last reply.', 'warn');
    await runCalls(todo);
  }

  function onStop() {
    S.stopped = true;
    S.expect = false;
    panel.log('Stopped. New tool calls wait for Run.', 'warn');
  }

  async function savePrefs(p) {
    Object.assign(prefs, p);
    await chrome.storage.local.set(p);
  }

  async function saveSettings({ token, port }) {
    await chrome.storage.local.set({ token, port });
    S.tools = null;
    await refresh();
  }

  async function refresh() {
    const r = await T.client.send({ type: 'health' });
    panel.server(r, r.ok ? null : await chrome.storage.local.get(['token', 'port']));
    if (r.ok && !S.tools) {
      const t = await T.client.send({ type: 'tools' });
      if (t.ok) S.tools = new Set(t.data.tools.map((x) => x.name));
    }
  }

  // A message the user sends from the chat's own box (Enter or the send
  // button) is watched for its answer like one Tether sends. Tether's own
  // clicks and key presses aren't trusted events; it calls sent() itself.
  const userSent = () => S.armed && !S.busy && sent();
  document.addEventListener('keydown', (e) => {
    if (e.isTrusted && e.key === 'Enter' && !e.shiftKey && !e.isComposing && T.dom.inComposer(site, e.target)) userSent();
  }, true);
  document.addEventListener('click', (e) => {
    if (e.isTrusted && T.dom.onSendButton(site, e.target)) userSent();
  }, true);

  (async () => {
    const stored = await chrome.storage.local.get([...Object.keys(prefs), 'collapsed', 'panelPos']);
    for (const k of Object.keys(prefs)) if (stored[k] !== undefined) prefs[k] = stored[k];
    panel.showPrefs(prefs);
    panel.restore(stored);
    await refresh();
    setInterval(refresh, 5000);
    await arm();
    setInterval(() => tick().catch((e) => console.warn('[tether]', e)), TICK_MS);
  })();
})();
