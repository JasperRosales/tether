// Runs in the chat page's own JavaScript world, not the extension's.
// Firefox hides the text of a paste event built by an extension from the page,
// so editors like ProseMirror would paste nothing. A paste built here belongs
// to the page. dom.js asks for one with a "tether:paste" event and hears back
// on "tether:pasted" whether the editor took it.
(() => {
  if (window.__tetherPage) return;
  window.__tetherPage = true;
  document.addEventListener('tether:paste', (e) => {
    const target = document.activeElement;
    let handled = false;
    if (target && target !== document.body) {
      const text = String(e.detail ?? '');
      const data = new DataTransfer();
      data.setData('text/plain', text);
      // Chrome reads clipboardData; Firefox ignores it and reads its own
      // dataType and data fields instead.
      const init = { clipboardData: data, dataType: 'text/plain', data: text, bubbles: true, cancelable: true };
      const paste = new ClipboardEvent('paste', init);
      target.dispatchEvent(paste);
      handled = paste.defaultPrevented;
    }
    document.dispatchEvent(new CustomEvent('tether:pasted', { detail: handled ? 'handled' : 'ignored' }));
  });
})();
