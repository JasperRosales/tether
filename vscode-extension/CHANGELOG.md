# Changelog

## 0.1.1

First Marketplace release. The extension ID is `jasperrosales.tether-web-ai` (`tether-vscode` was already taken).

## 0.1.0

First release (GitHub only).

- Server bundled for Windows, macOS and Linux (x64 and ARM), with file, search and command tools sandboxed to the workspace
- Browser extension for ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat, set up from VS Code
- Proposed edits open as diffs with accept/reject buttons; commands ask before they run; a note on a rejection goes back to the AI
- `get_diagnostics`, `get_editor_state` and `open_file` let the AI see what VS Code sees
- Files that usually hold secrets (`.env`, keys) are never sent to the chat
