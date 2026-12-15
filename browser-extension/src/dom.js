// Reading replies from the chat page and typing into its input box.
(() => {
  const T = (globalThis.Tether = globalThis.Tether || {});
  const { sleep } = T.client;

  function all(selector, root = document) {
    if (!selector) return [];
    try {
      return [...root.querySelectorAll(selector)];
    } catch {
      return [];
    }
  }

  const visible = (el) => !!el && el.isConnected && el.getClientRects().length > 0;

  function lastVisible(selector) {
    const els = all(selector).filter(visible);
    return els[els.length - 1] || null;
  }

  // Drop matches nested inside other matches, so each reply counts once.
  function outermost(els) {
    return els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
  }

  const isInput = (el) => !!el.closest('textarea, [contenteditable="true"]');
  // Pages that show the user's own message as Markdown turn the setup
  // prompt's example into a real code block; it is not the AI's.
  const isUsers = (el) => !!T.GENERIC?.user && !!el.closest(T.GENERIC.user);

  function replies(site) {
    return outermost(all(site.reply)).filter((el) => !isInput(el));
  }

  // Code blocks in a reply (or anywhere under `root`), as plain text: <pre>
  // blocks, and code blocks some pages render without a <pre>.
  function codeTexts(root) {
    const ok = (el) => !isInput(el) && !isUsers(el);
    const blocks = all('pre, code[data-language], [data-code-block] code', root)
      .filter((el) => ok(el) && !(el.tagName === 'CODE' && el.parentElement.closest('pre')));
    if (blocks.length) return blocks.map((b) => (b.tagName === 'PRE' ? b.querySelector('code') || b : b).textContent);
    return all('code', root)
      .filter(ok)
      .map((c) => c.textContent)
      .filter((t) => t.includes('{'));
  }

  const input = (site) => lastVisible(site.input) || lastVisible(T.GENERIC.input);

  const sendButton = (site) => lastVisible(site.send) || lastVisible(T.GENERIC.send);

  // Whether an event's target is in the chat's input box, or its send button.
  const inComposer = (site, target) => !!input(site)?.contains(target);
  const onSendButton = (site, target) => !!sendButton(site)?.contains(target);

  // { own: the site's stop button is showing, generic: some "Stop" button is }
  function stopShowing(site) {
    return { own: !!lastVisible(site.stop), generic: !!lastVisible(T.GENERIC.stop) };
  }

  function caretToEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  async function insert(site, text) {
    const el = input(site);
    if (!el) throw new Error("Couldn't find the chat's input box on this page.");
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setValue = Object.getOwnPropertyDescriptor(proto, 'value').set;
      const gap = el.value && !el.value.endsWith('\n') ? '\n\n' : '';
      setValue.call(el, el.value + gap + text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    caretToEnd(el);
    // Some sites turn a long paste into a file attachment (ChatGPT makes
    // anything over 5,000 characters a pasted.txt), and the AI then says the
    // results never arrived. Type long text into those instead.
    if (site.pasteMax && text.length > site.pasteMax) return void typeText(el, text);
    // Rich editors (ProseMirror, Quill, Lexical) handle a paste event best:
    // they keep the line breaks.
    const inPage = pasteInPage(text);
    if (inPage === 'handled') return;
    if (inPage === 'ignored') return void typeText(el, text);
    const data = new DataTransfer();
    data.setData('text/plain', text);
    const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    el.dispatchEvent(paste);
    await sleep(150);
    if (paste.defaultPrevented) return;
    typeText(el, text);
  }

  // Paste from the page's own world (src/page.js): in Firefox a paste built
  // here arrives empty. 'handled', 'ignored', or undefined without page.js.
  function pasteInPage(text) {
    let answer;
    const hear = (e) => (answer = String(e.detail));
    document.addEventListener('tether:pasted', hear);
    document.dispatchEvent(new CustomEvent('tether:paste', { detail: text }));
    document.removeEventListener('tether:pasted', hear);
    return answer;
  }

  function typeText(el, text) {
    if (document.execCommand('insertText', false, text)) return;
    el.textContent += text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }

  function pressEnter(el) {
    el.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(
        new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })
      );
    }
  }

  // Click send once it is enabled (pasted attachments can take a moment to
  // upload); fall back to pressing Enter in the input box.
  async function send(site) {
    const started = Date.now();
    while (Date.now() - started < 20000) {
      const b = sendButton(site);
      if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') {
        b.click();
        return;
      }
      if (!b && Date.now() - started > 1500) break;
      await sleep(250);
    }
    const el = input(site);
    if (!el) throw new Error("Couldn't find the chat's input box to send the results.");
    pressEnter(el);
  }

  T.dom = { all, visible, replies, codeTexts, input, inComposer, onSendButton, stopShowing, insert, send };
})();
