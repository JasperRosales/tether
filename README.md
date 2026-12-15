# Tether

Use a **free web AI chat** (ChatGPT, Claude, Gemini, AI Studio, DeepSeek, Grok, …) as a coding agent in your
**VS Code workspace**, the way Claude Code works, with no API key. The AI writes tool calls in the chat. Tether runs
them on your machine (reading, editing, searching, running commands) and sends the results back. This repeats until
the task is done. You approve each file change in a VS Code diff view and each command before it runs.

```
  browser tab (ChatGPT, Claude, …)               your machine
 ┌───────────────────────────────┐  tool calls  ┌──────────────────────────┐  diffs · approvals
 │ AI replies with ```tool blocks │ ───────────▶ │ tether  (Rust)           │ ◀─────────────────▶  VS Code
 │ Tether panel runs them, pastes │ ◀─────────── │ 127.0.0.1:7720           │  diagnostics ·       extension
 │ the results, presses Send      │   results    │ files · search · shell   │  open files
 └───────────────────────────────┘              │ also an MCP server       │
        browser extension                       └──────────────────────────┘
```

| Part | Folder | What it does |
| --- | --- | --- |
| `tether` server | `src/` (Rust) | The tools, sandboxed to one workspace folder; approvals; an MCP server (`/mcp` over HTTP, or `tether stdio`) |
| Browser extension | `browser-extension/` | Floating panel on chat sites: sends the setup prompt and task, detects tool calls in replies, runs them, pastes the results back |
| VS Code extension | `vscode-extension/` | Shows each proposed edit as a diff with ✓ / ✕; asks before commands; gives the AI diagnostics and the editor state; starts the server |

## Install

**From the VS Code Marketplace:** search for **Tether: Free Web AI Agent** (publisher `jasperrosales`). It bundles the
server for Windows, macOS and Linux, and the browser extension. Open the folder the AI should work in and run
**Tether: Get Started**: it starts the server, opens a page in your browser with the steps to add the extension, and
waits at each step until it sees it done, ending with a connected chat tab.

**From source:**

```sh
cargo install --path .                      # the server, into ~/.cargo/bin
python3 scripts/build-vsix.py               # the VS Code extension (uses tether from PATH)
code --install-extension dist/tether-web-ai-0.1.1.vsix
```

Then run **Tether: Get Started** in VS Code. It walks you through loading the folder `~/.tether/browser-extension` in
your browser (`chrome://extensions`, **Developer mode**, **Load unpacked**). Loaded from there, the extension connects
to the server by itself. You can also load `browser-extension/` straight from the repo,
but then you paste the token (`tether token`) into its panel once.

Every release on GitHub also has the server binaries, all the `.vsix` packages and a zip of the browser extension.

## Use

1. Open your project in VS Code. Click the Tether icon in the Activity Bar and press **Start server** (or run `tether` in the
   project folder).
2. Open a chat site. The Tether panel appears at the top right and connects to the server by itself: each time the
   server starts, it leaves its token and port in `~/.tether/browser-extension/connection.json`, where the extension
   reads them.
3. Type a task in the panel ("add a --verbose flag and test it") and press **Start task**. Tether sends the setup
   prompt with your task. The AI explores, edits and runs things over as many rounds as it needs. Each round, the
   panel runs the calls, pastes the results, and presses Send.
4. When the AI proposes a change, VS Code opens a diff. Accept it with ✓ in the editor title bar or **Allow** in the
   notification. Reject it with ✕ or **Deny**, and optionally type a note that goes back to the AI. Commands ask the
   same way. **Always allow** skips the question for that tool until the server restarts.

The panel's switches: **Run tool calls** runs calls as soon as a reply finishes. **Auto-send** sends the results
without you pressing Send. **Stop** pauses the loop; **Run last reply** resumes it. After 25 rounds in a row the
panel stops sending until you check in.

**Any other chat site:** open the extension's popup and click **Enable Tether on this site**. **Manual mode**, also
in the popup, works anywhere: copy the setup prompt into the chat, paste the AI's reply into the popup, and paste
back the results it copies for you.

## Tools the AI gets

| Tool | |
| --- | --- |
| `read_file(path, offset?, limit?)` | Numbered lines, paged for long files |
| `write_file(path, content)` | Create or replace a file (asks first) |
| `edit_file(path, old_string, new_string, replace_all?)` | Exact-match replace, like Claude Code's Edit (asks first) |
| `list_files(path?, depth?)` | Tree view, honouring `.gitignore` |
| `find_files(pattern, path?)` | Glob search: `*.rs`, `src/**/*.ts` |
| `search(pattern, path?, glob?, ignore_case?)` | Regex search through file contents |
| `run_command(command, cwd?, timeout_secs?)` | bash (PowerShell on Windows), non-interactive, killed at the timeout (asks first) |
| `open_file(path, line?)` | Opens the file in your editor |
| `get_diagnostics(path?)` | Errors and warnings from VS Code's language servers |
| `get_editor_state()` | Active file, cursor, selection, open tabs, unsaved files |

## Safety

- **Approvals** (`--approve`): `ask` (default) asks before every file change and command. `commands` asks only before
  commands. `never` asks for nothing; use it only in a throwaway folder. Questions go to VS Code when the extension is
  connected, otherwise to the terminal running `tether`.
- **Sandbox**: every path must resolve inside the workspace folder, including through `..` and symlinks.
- **Secrets**: `.env*`, `*.pem`, `*.key`, SSH keys, `.npmrc` and similar files are never read or searched, because
  their contents would go to the chat provider. Use `--allow-secrets` to change that.
- **Only your machine can call the server**: it listens on 127.0.0.1 only. It needs the token, refuses requests from
  web pages (by Origin), and checks the Host header (against DNS rebinding). The token reaches the browser extension
  through `connection.json` in the extension's own folder. That file isn't web-accessible, so chat sites can't read
  it.
- **Everything the AI reads is sent to the chat provider.** Don't use Tether on code you may not share with them.
- Automating a chat website may break the provider's terms of service. You are driving your own logged-in session.
  Decide for yourself whether that's acceptable.

## Sites

ChatGPT, Claude, Gemini, Google AI Studio, DeepSeek, Grok, Qwen and Le Chat work out of the box. Each site's markup
(reply, input, send and stop selectors) lives in [`browser-extension/src/sites.js`](browser-extension/src/sites.js).
Chat sites change their markup often, so if Tether stops noticing replies or can't send on a site, that file is the
fix. Without a reply selector, Tether watches every code block on the page instead.

Tips:

- **Claude**: if tool calls end up inside an artifact instead of the reply, turn artifacts off in Claude's settings.
- **ChatGPT**: use a normal chat, not canvas.
- Free tiers have small context windows. Tool results are capped at 20,000 characters (`--max-output`). The panel
  also trims each message to about 30,000 characters.

## As a regular MCP server

The same tools work in any MCP client:

- **HTTP**: `http://127.0.0.1:7720/mcp`, header `Authorization: Bearer <token>`.
- **stdio**: `tether stdio --root /path/to/project`. The client handles approvals here, and the VS Code tools are off.
  For example, in VS Code's `.vscode/mcp.json`:

  ```json
  { "servers": { "tether": { "type": "stdio", "command": "tether", "args": ["stdio", "--root", "${workspaceFolder}"] } } }
  ```

## Command line

```
tether [serve] [--root DIR] [--port 7720] [--approve ask|commands|never]
               [--max-output 20000] [--allow-secrets] [--no-editor]
tether prompt [--root DIR]     print the setup prompt (for manual use)
tether token [--rotate]        print, or replace, the access token (~/.tether/token)
tether stdio [--root DIR]      MCP over stdin/stdout
```

## Releasing

See [PUBLISHING.md](PUBLISHING.md). In short: push a `v*` tag. GitHub Actions builds the server for every platform,
bundles it into the VS Code extension, creates a GitHub release and publishes to the Marketplace.

## Development

```sh
cargo test                                   # Rust tools, sandbox, MCP, hub
node --test tests/parse.test.mjs             # tool-call parsing and result formatting
cargo build && node tests/vscode-harness.cjs # VS Code extension against a real server (stubbed vscode API)
cargo build && node tests/e2e/run.cjs        # browser extension in headless Chromium on a mock chat site (needs playwright)
```

The icons are rendered from `assets/icon.svg` (and `icon-small.svg` for 16-32 px) by `node scripts/make-icons.cjs`
(needs Playwright).

The end-to-end test loads the real extension from a temporary `~/.tether/browser-extension`, checks that it connects
without a pasted token, and runs complete agent loops on a mock site, the second one after pasting the token through
the popup instead. The site has two modes: one copies ChatGPT's markup, the other is an unknown site with a plain textarea.
It also checks that reopening an old chat doesn't run its tool calls again.
