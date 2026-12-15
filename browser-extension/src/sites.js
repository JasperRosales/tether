// Where each chat site keeps its replies, input box, send and stop buttons.
// Chat sites change their markup often: if Tether stops noticing replies or
// can't send on a site, this is the file to fix. Every selector is a CSS
// selector list; the first visible match (or the last, for replies) is used.
//
// reply: one element per AI reply. Leave it null to fall back to scanning every
//        code block on the page (works on most sites, but less precisely).
// replyKey (optional): a stable id for a reply element, for sites that unmount
//        old messages (positions then repeat, and a repeated call would look
//        already run).
// pasteMax (optional): the longest text to paste; longer text is typed, for
//        sites that turn a long paste into a file attachment.
// GENERIC.user: messages the user wrote; their code blocks are never run.
// stop:  present only while the AI is still writing.
(() => {
  const T = (globalThis.Tether = globalThis.Tether || {});

  T.SITES = [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      hosts: ['chatgpt.com', 'chat.openai.com'],
      // Older markup first, then the late-2026 pages: logged out
      // (data-message-role, a plain textarea, one submit button relabelled
      // Send/Stop) and logged in (data-chatgpt-assistant-response, code blocks
      // without <pre>, turns that unmount when scrolled away).
      reply: '[data-message-author-role="assistant"], [data-message-role="assistant"], [data-chatgpt-assistant-response]',
      replyKey: (el) => el.closest('[data-turn-key]')?.getAttribute('data-turn-key'),
      input: '#prompt-textarea, div.ProseMirror[contenteditable="true"], textarea[data-mobile-composer-prompt], textarea[name="prompt"]',
      send: 'button[data-testid="send-button"], #composer-submit-button, button[aria-label="Send prompt"], button[data-composer-submit][aria-label="Send message"]',
      stop: 'button[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label="Stop generating"]',
      // Logged in, a paste over 5,000 characters becomes a pasted.txt file.
      pasteMax: 4000,
    },
    {
      id: 'claude',
      name: 'Claude',
      hosts: ['claude.ai'],
      reply: '.font-claude-response, .font-claude-message, [data-testid="assistant-message"]',
      input: 'div.ProseMirror[contenteditable="true"], [data-testid="chat-input"]',
      send: 'button[aria-label="Send message"], button[aria-label="Send Message"]',
      stop: 'button[aria-label="Stop response"], [data-is-streaming="true"]',
    },
    {
      id: 'gemini',
      name: 'Gemini',
      hosts: ['gemini.google.com'],
      reply: 'model-response',
      input: 'rich-textarea .ql-editor, div.ql-editor[contenteditable="true"]',
      send: 'button.send-button:not(.stop), button[aria-label="Send message"]',
      stop: 'button.send-button.stop, button[aria-label="Stop response"]',
    },
    {
      id: 'aistudio',
      name: 'Google AI Studio',
      hosts: ['aistudio.google.com'],
      reply: 'ms-chat-turn:has([data-turn-role="Model"])',
      input: 'ms-prompt-input-wrapper textarea, ms-autosize-textarea textarea, footer textarea',
      send: 'ms-run-button button, button[aria-label="Run"]',
      stop: 'ms-run-button button.stoppable, button[aria-label*="Stop" i]',
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      hosts: ['chat.deepseek.com'],
      reply: '.ds-message:has(> .ds-markdown), .ds-markdown',
      input: 'textarea#chat-input, textarea',
      send: null,
      stop: null,
    },
    {
      id: 'grok',
      name: 'Grok',
      hosts: ['grok.com'],
      reply: null,
      input: 'div.ProseMirror[contenteditable="true"], textarea',
      send: 'button[type="submit"][aria-label], button[aria-label="Submit"]',
      stop: 'button[aria-label*="Stop" i]',
    },
    {
      id: 'qwen',
      name: 'Qwen',
      hosts: ['chat.qwen.ai'],
      reply: null,
      input: 'textarea#chat-input, textarea',
      send: 'button#send-message-button, button[type="submit"]',
      stop: 'button[aria-label*="Stop" i]',
    },
    {
      id: 'mistral',
      name: 'Le Chat',
      hosts: ['chat.mistral.ai'],
      reply: null,
      input: 'div.ProseMirror[contenteditable="true"], textarea',
      send: 'button[type="submit"], button[aria-label*="Send" i]',
      stop: 'button[aria-label*="Stop" i]',
    },
  ];

  // Used on any other site (enabled from the extension popup), and as a second
  // try when a site's own selectors find nothing.
  T.GENERIC = {
    id: 'generic',
    name: 'this site',
    hosts: [],
    reply: null,
    input: 'div.ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea, div[contenteditable="true"]',
    send: 'button[data-testid*="send" i], button[aria-label*="Send" i], button[type="submit"]',
    stop: 'button[data-testid*="stop" i], button[aria-label*="Stop" i]',
    user: '[data-message-author-role="user"], [data-message-role="user"], [data-user-message-bubble]',
  };

  // `override` lets a page (or a test page) pick an adapter by id.
  T.siteFor = (host, override) =>
    T.SITES.find((s) => s.id === override) ||
    T.SITES.find((s) => s.hosts.some((h) => host === h || host.endsWith(`.${h}`))) ||
    T.GENERIC;
})();
