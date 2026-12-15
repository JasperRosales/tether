# Changelog

## Unreleased

- Tool results reach ChatGPT as text again. ChatGPT turns a paste over 5,000 characters into a `pasted.txt`
  attachment, and the AI then said the results never arrived; Tether now types long results (and a long setup prompt)
  into ChatGPT instead of pasting them.
- The panel's log scrolls when many tool calls have run, instead of squeezing every row until none can be read.

## 0.1.4

- **Tether: Get Started** is a guided setup that carries on by itself. It starts the server, asks which browser you
  chat in, opens a page there with the steps and the address and folder to paste, and waits until the extension checks
  in, then until a chat tab connects. If no folder is open, it carries on once you open one. The walkthrough's steps
  tick off as tether sees each one done, instead of when a button is clicked.
- The browser extension opens a welcome tab when it is added, showing whether tether is running and linking to the chat
  sites.
- The sidebar has a **Guided setup** button until a chat is connected, and remembers that the extension was added.
- Reads logged-in ChatGPT's replies (code blocks without `<pre>`, turns that unmount), so tool calls there run by
  themselves again, and never runs the setup prompt's example from your own message.
- A reply that appears all at once is no longer missed on logged-in ChatGPT (or any chat that unloads old replies),
  so the loop doesn't stall waiting for you. A follow-up you type in the chat's own box is watched for its answer
  too.

## 0.1.3

- The browser extension connects by itself: no access token to copy and paste. When the server starts, it leaves its
  token and port in `~/.tether/browser-extension`, where the extension installed by **Set Up Browser Extension** reads
  them. A browser extension loaded from another folder still takes a pasted token.
- Works with ChatGPT's redesigned page: Tether found no replies there, so tool calls never ran.
- The setup prompt says plainly that tool calls are text the AI writes, so web AIs stop waiting for tools to appear.

## 0.1.2

- A Tether sidebar in the Activity Bar: server, VS Code and chat-tab status, setup steps, links to the chat sites, the
  approval setting, and a live list of the AI's tool calls
- Accept or reject a waiting change from the sidebar; the Tether icon shows a badge while the AI waits for you
- Fixed: the Marketplace only had the Alpine ARM package of 0.1.1, so VS Code on other platforms couldn't install it

## 0.1.1

First Marketplace release. The extension ID is `jasperrosales.tether-web-ai` (`tether-vscode` was already taken).

## 0.1.0

First release (GitHub only).

- Server bundled for Windows, macOS and Linux (x64 and ARM), with file, search and command tools sandboxed to the workspace
- Browser extension for ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat, set up from VS Code
- Proposed edits open as diffs with accept/reject buttons; commands ask before they run; a note on a rejection goes back to the AI
- `get_diagnostics`, `get_editor_state` and `open_file` let the AI see what VS Code sees
- Files that usually hold secrets (`.env`, keys) are never sent to the chat
