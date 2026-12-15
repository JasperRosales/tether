# Add the browser extension

**Tether: Set Up Browser Extension** asks which browser you chat in, copies the extension to
`~/.tether/browser-extension`, and opens a page in that browser with the steps:

1. Open the browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`). Browsers
   don't let anything link there, so VS Code copies the address for you to paste
2. Turn on **Developer mode**
3. Click **Load unpacked** and choose the folder. It is hidden (its name starts with a dot), so paste its path into the
   file picker

A Tether welcome tab then opens in the browser, and this step ticks itself off: VS Code waits for the extension to
check in. There is no token to paste. Each time the server starts, it leaves its access token and port in that folder
for the extension to read.

Firefox works too, as a temporary add-on (**Load Temporary Add-on…** on `about:debugging`) until Firefox restarts.

It works on ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat.
For any other chat site, use **Enable Tether on this site** in the extension's popup.
