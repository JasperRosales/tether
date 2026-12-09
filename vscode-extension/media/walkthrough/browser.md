# Add the browser extension

**Tether: Set Up Browser Extension** copies the extension to `~/.tether/browser-extension` and copies that path. Then:

1. Open your browser's Extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`)
2. Turn on **Developer mode**
3. Click **Load unpacked** and choose the folder

There is no token to paste. Each time the server starts, it leaves its access token and port in that folder for the
extension to read, so the panel on the chat site connects by itself.

It works on ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat.
For any other chat site, use **Enable Tether on this site** in the extension's popup.
