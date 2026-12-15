// The page the guided setup opens in the browser: how to load the extension
// there, with the folder path and the browser's own extensions page to copy.
// A plain file, so it needs nothing running to show.

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const copyable = (text) =>
  `<div class="copy"><code>${esc(text)}</code><button type="button" data-copy="${esc(text)}">Copy</button></div>`;

// How to paste a path into the system's file picker (the folder is hidden).
function pickerTip(platform) {
  if (platform === 'darwin') return 'In the file picker, press <kbd>⌘</kbd><kbd>⇧</kbd><kbd>G</kbd>, paste the path and press Return.';
  if (platform === 'win32') return 'In the file picker, click the address bar at the top, paste the path and press Enter.';
  return 'In the file picker, press <kbd>Ctrl</kbd><kbd>L</kbd>, paste the path and press Enter.';
}

function chromiumSteps(browser, folder, platform, key) {
  const pages = browser ? [browser.page] : ['chrome://extensions', 'edge://extensions', 'brave://extensions'];
  const name = browser ? esc(browser.name) : 'your browser';
  return [
    `<b>Open ${name}'s extensions page.</b> Pages can't link there, so press <kbd>${key}</kbd><kbd>L</kbd>,
     paste the address and press Enter.${browser ? ' VS Code already copied it for you.' : ''}
     ${pages.map(copyable).join('')}`,
    `<b>Turn on Developer mode</b>: a switch at the top right of that page${browser && browser.id !== 'edge' ? '' : ' (in Edge, on the left)'}.`,
    `<b>Click Load unpacked and choose this folder.</b> ${copyable(folder)}
     <span class="tip">Its name starts with a dot, so the picker hides it. ${pickerTip(platform)}</span>`,
    '<b>A Tether welcome tab opens.</b> That means it worked: VS Code notices and goes on to the next step by itself.',
  ];
}

function firefoxSteps(folder, platform, key, sep) {
  return [
    `<b>Open Firefox's debugging page.</b> Press <kbd>${key}</kbd><kbd>L</kbd>, paste the address and press Enter.
     VS Code already copied it for you. ${copyable('about:debugging#/runtime/this-firefox')}`,
    `<b>Click Load Temporary Add-on… and choose <code>manifest.json</code> in this folder.</b>
     ${copyable(folder + sep + 'manifest.json')}
     <span class="tip">Its folder's name starts with a dot, so the picker hides it. ${pickerTip(platform)}</span>`,
    `<b>A Tether welcome tab opens.</b> That means it worked: VS Code notices and goes on to the next step by itself.
     <span class="tip">Firefox removes add-ons loaded this way when it quits. After a restart, run
     "Tether: Set Up Browser Extension" in VS Code again.</span>`,
  ];
}

function setupPage({ browser, folder, platform }) {
  const key = platform === 'darwin' ? '⌘' : 'Ctrl';
  const sep = platform === 'win32' ? '\\' : '/';
  const steps = browser?.firefox ? firefoxSteps(folder, platform, key, sep) : chromiumSteps(browser, folder, platform, key);
  const title = `Add Tether to ${browser ? browser.name : 'your browser'}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
* { box-sizing: border-box; }
body { margin: 0; background: #16151b; color: #ece9f2; font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 52px 24px; }
h1 { margin: 0 0 6px; font-size: 26px; letter-spacing: -.3px; }
.lead { margin: 0 0 26px; color: #9c98a6; }
ol { margin: 0; padding: 0; list-style: none; counter-reset: s; display: grid; gap: 12px; }
li { counter-increment: s; position: relative; padding: 16px 18px 16px 58px; border: 1px solid #26232e; border-radius: 12px; background: #1c1a22; color: #b9b5c3; }
li::before { content: counter(s); position: absolute; left: 18px; top: 15px; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: #f0a43a; color: #1a1408; font-weight: 700; font-size: 14px; }
li b { color: #ece9f2; }
.copy { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
.copy code { flex: 1; min-width: 0; overflow-wrap: anywhere; padding: 8px 10px; border-radius: 8px; background: #0f0e13; border: 1px solid #2d2a35; color: #ece9f2; font: 13px/1.4 ui-monospace, Menlo, monospace; }
button { border: 1px solid #f0a43a; background: #f0a43a; color: #1a1408; border-radius: 8px; padding: 8px 14px; font: inherit; font-weight: 650; cursor: pointer; }
button:focus-visible { outline: 2px solid #ece9f2; outline-offset: 2px; }
.tip { display: block; margin-top: 8px; font-size: 13px; color: #9c98a6; }
kbd { display: inline-block; min-width: 1.6em; padding: 0 5px; margin: 0 1px; border: 1px solid #3a3644; border-bottom-width: 2px; border-radius: 5px; background: #221f29; color: #ece9f2; font: 12px/1.6 ui-monospace, Menlo, monospace; text-align: center; }
p.foot { margin-top: 22px; font-size: 13px; color: #7d7987; }
</style>
</head>
<body>
<main>
<h1>${esc(title)}</h1>
<p class="lead">It isn't in an extension store yet, so it's loaded from the folder VS Code set up.</p>
<ol>
${steps.map((s) => `<li>${s}</li>`).join('\n')}
</ol>
<p class="foot">Made by Tether's guided setup in VS Code. You can close this tab once the welcome tab opens.</p>
</main>
<script>
for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(b.previousElementSibling);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.execCommand('copy');
    }
    b.textContent = 'Copied';
    setTimeout(() => (b.textContent = 'Copy'), 1500);
  });
}
</script>
</body>
</html>
`;
}

module.exports = { setupPage };
