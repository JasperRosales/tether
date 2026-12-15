// The chat sites the browser extension knows, for the sidebar and the guide.
const SITES = [
  ['ChatGPT', 'https://chatgpt.com/'],
  ['Claude', 'https://claude.ai/new'],
  ['Gemini', 'https://gemini.google.com/app'],
  ['AI Studio', 'https://aistudio.google.com/prompts/new_chat'],
  ['DeepSeek', 'https://chat.deepseek.com/'],
  ['Grok', 'https://grok.com/'],
  ['Qwen', 'https://chat.qwen.ai/'],
  ['Le Chat', 'https://chat.mistral.ai/chat'],
].map(([name, url]) => ({ name, url }));

module.exports = { SITES };
