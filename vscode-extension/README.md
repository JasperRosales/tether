# Tether: Free Web AI Agent for VS Code

Use the **free web version** of ChatGPT, Claude, Gemini, DeepSeek, Grok and other chats as a **coding agent in your
workspace**, with no API key and no subscription. Give the AI a task. It explores your project, edits files and runs
commands through Tether, and you approve every change in a VS Code diff.

![The Tether panel on a chat site, running tool calls](https://raw.githubusercontent.com/JasperRosales/tether/main/vscode-extension/media/panel.png)

## How it works

1. **Tether's server** (bundled with this extension) runs locally for the open folder and gives the AI its tools.
2. **Tether's browser extension** puts a small panel on the chat site. You type a task there. When the AI replies with
   tool calls, the panel runs them and pastes the results back into the chat, round after round, until the task is
   done.
3. **This extension** shows each proposed edit as a diff to accept (✓) or reject (✕). It asks before any command
   runs, and it lets the AI see VS Code's errors and what you have open.

## The Tether sidebar

Click the Tether icon in the Activity Bar. The sidebar shows whether the server, VS Code and a chat tab are connected,
walks you through setup, and lists every tool call the AI makes as it happens. When the AI is waiting for you, the
icon shows a badge and the sidebar has **Accept** and **Reject** buttons.

![The Tether sidebar in VS Code, with an edit waiting for approval](https://raw.githubusercontent.com/JasperRosales/tether/main/vscode-extension/media/sidebar.png)

## Get started

Open the folder the AI should work in and run **Tether: Get Started** (or **Guided setup** in the Tether sidebar).
It does each step and waits until it sees it done, so you only do what VS Code can't do for you:

1. **Server**: started for this folder.
2. **Browser extension**: pick your browser (Chrome, Edge, Brave, Vivaldi, Opera, Chromium or Firefox). A page opens
   there with the steps and the things to paste: the extensions page, **Developer mode**, **Load unpacked** and the
   folder `~/.tether/browser-extension`. When the extension is added, it opens a welcome tab, and VS Code moves on.
3. **Chat**: pick ChatGPT, Claude, Gemini or another chat in the welcome tab. The Tether panel there connects to the
   server by itself, with no token to paste. Type a task and press **Start task**.

The **Get started with Tether** walkthrough ticks off each step as it happens.

## What the AI can do

| Tool | What it does | Asks you first |
| --- | --- | --- |
| `read_file`, `list_files`, `find_files`, `search` | Look around the workspace (respects `.gitignore`) | no |
| `edit_file`, `write_file` | Change or create files: you see a diff first | **yes** |
| `run_command` | Build, test, lint (non-interactive, with a timeout) | **yes** |
| `get_diagnostics` | Errors and warnings from VS Code's language servers | no |
| `get_editor_state`, `open_file` | Your open files and selection; show you a file | no |

Choose **Always allow** to stop the questions for one tool until the server restarts. When you reject a change, you
can type a note ("use the helper in utils.ts instead"). The note goes back to the AI.

## Supported chat sites

ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat work out of the box. On any other site,
click **Enable Tether on this site** in the browser extension's popup. The popup also has a **manual mode** that
works with any chat: you copy and paste the prompt and the results yourself.

## Privacy and safety

- Everything runs on your computer. The server listens on `127.0.0.1` only. It refuses requests from web pages and
  needs your access token. The server hands the token only to the browser extension, through a file in the
  extension's own folder that web pages can't read.
- The AI can only touch the open folder; paths that escape it (`..`, symlinks) are refused.
- Files that usually hold secrets (`.env`, `*.pem`, `*.key`, SSH keys, `.npmrc`) are never sent to the chat.
- Tether doesn't work in Restricted Mode: the folder must be trusted.
- **Whatever the AI reads is sent to the chat provider you use**, under that provider's terms and privacy policy.
  Don't use Tether on code you may not share with them. Automating a chat website may also go against its terms of
  service, and you are using your own account.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `tether.approve` | `ask` | `ask` (file changes and commands), `commands` (commands only), `never` |
| `tether.port` | `7720` | Port of the local server |
| `tether.autoStart` | `false` | Start the server when a folder opens |
| `tether.binaryPath` | (bundled) | Use your own `tether` build instead |

## Commands

**Tether: Get Started** (the guided setup), **Start Server for This Workspace**, **Stop Server**, **Set Up Browser
Extension**, **Copy Access Token**,
**Copy Setup Prompt** (for manual use), **Show Log**, and **Accept / Reject Proposed Change** (also the ✓ / ✕
buttons on the diff).

## Also an MCP server

The bundled server speaks the Model Context Protocol, so other MCP clients can use the same tools: see the
[project README](https://github.com/JasperRosales/tether#as-a-regular-mcp-server).

## Feedback

Chat sites change their pages often. If Tether stops noticing replies on a site, please
[open an issue](https://github.com/JasperRosales/tether/issues) and name the site.

Tether is an independent open-source project. It is not affiliated with or endorsed by OpenAI, Anthropic, Google,
DeepSeek, xAI, Alibaba, Mistral AI or Microsoft.
