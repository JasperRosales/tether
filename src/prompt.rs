//! The setup prompt: pasted once at the start of a web chat, it explains the
//! tool-call format, the tools, and the workspace.

use std::fmt::Write as _;

use serde_json::Value;

use crate::{
    state::AppState,
    tools::{self, fs::tree, shell::shell_name},
};

const INTRO: &str = "You are a coding agent working directly in my project through **Tether**, a bridge \
between this chat and my VS Code workspace. You can read and change files and run commands by writing \
tool calls. I run them on my machine and send you the results.

Tether adds no tools or functions to this chat, and none will appear. A tool call is plain text that you \
write in your reply, in the format below; Tether reads your reply, runs the calls and sends the results \
back. It is already connected, so the tools are always available: never say they are missing, and never \
wait or ask me to connect them. When you need a tool, write the call.";

const RULES: &str = "## How to call a tool
Write each call as one JSON object in its own code block tagged `tool`:

```tool
{\"name\": \"read_file\", \"arguments\": {\"path\": \"src/main.rs\"}}
```

Rules:
1. You may put several tool calls in one reply; they run in order. After them, STOP and end your reply. Never guess or invent results. The real results arrive in my next message, which starts with `[tether]`.
2. Look before you change: list or search to find files, and read a file before you edit it.
3. For small changes use edit_file. Its old_string must match the file exactly once, including indentation; copy it from read_file output without the line-number prefix. Use write_file for new files or complete rewrites.
4. Arguments are JSON. Escape newlines as \\n, double quotes as \\\", and backslashes as \\\\.
5. Write tool calls as plain code blocks in your reply. Don't use canvas, artifacts or code-execution features for them.
6. Check your work when you can (build, test or lint with run_command). When the task is done, reply with a short summary and no tool calls.
7. If a call fails or I decline it, read the message and adapt instead of repeating the same call.
";

fn signature(schema: &Value) -> String {
    let required: Vec<&str> = schema["required"]
        .as_array()
        .map(|r| r.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    schema["properties"]
        .as_object()
        .map(|props| {
            props
                .keys()
                .map(|k| if required.contains(&k.as_str()) { k.clone() } else { format!("{k}?") })
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default()
}

fn git_branch(st: &AppState) -> Option<String> {
    let head = std::fs::read_to_string(st.root.join(".git/HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_string)
}

pub fn build(st: &AppState) -> String {
    let mut p = format!("{INTRO}\n\n{RULES}\n## Tools\n");
    for t in tools::list(st) {
        let _ = writeln!(p, "- **{}**({}): {}", t.name, signature(&t.schema), t.description);
    }
    let _ = write!(
        p,
        "\n## Workspace\nFolder `{}` on {}. Paths are relative to it. Commands run with {} in this folder.\n",
        st.root_name(),
        std::env::consts::OS,
        shell_name()
    );
    if let Some(branch) = git_branch(st) {
        let _ = writeln!(p, "Git branch: {branch}");
    }
    let _ = write!(p, "Top level:\n```\n{}```\n", tree(&st.root, ".", 1, 60));
    p.push_str("\n## Task\nStart now: reply with your first tool calls for this task.\n\n");
    p
}
