use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use clap::ValueEnum;
use serde_json::{Value, json};
use similar::{ChangeTag, TextDiff};

use crate::{util, vscode::Hub};

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum Policy {
    /// Ask before every file change and every command
    Ask,
    /// Ask before commands only; file changes go through
    Commands,
    /// Never ask (only for throwaway folders)
    Never,
}

impl Policy {
    pub fn describe(self) -> &'static str {
        match self {
            Policy::Ask => "ask before file changes and commands",
            Policy::Commands => "ask before commands; file changes are automatic",
            Policy::Never => "never ask (everything runs automatically)",
        }
    }
}

/// One action waiting for the user's yes/no.
pub struct Request {
    pub tool: &'static str,
    pub title: String,
    pub path: Option<PathBuf>,
    pub before: Option<String>,
    pub after: Option<String>,
    pub command: Option<String>,
    pub cwd: Option<String>,
}

impl Request {
    pub fn change(tool: &'static str, rel: &str, path: &Path, before: Option<String>, after: String) -> Self {
        let verb = if before.is_some() { "Edit" } else { "Create" };
        Self {
            tool,
            title: format!("{verb} {rel}"),
            path: Some(path.to_path_buf()),
            before,
            after: Some(after),
            command: None,
            cwd: None,
        }
    }

    pub fn command(command: &str, cwd: &str) -> Self {
        Self {
            tool: "run_command",
            title: format!("Run `{}`", util::one_line(command, 120)),
            path: None,
            before: None,
            after: None,
            command: Some(command.to_string()),
            cwd: Some(cwd.to_string()),
        }
    }
}

enum Decision {
    Allow,
    Always,
    Deny(String),
    Nobody(String),
}

pub struct Approver {
    policy: Policy,
    interactive: bool,
    hub: Arc<Hub>,
    always: Mutex<HashSet<&'static str>>,
    waiting: AtomicUsize,
    terminal: tokio::sync::Mutex<()>,
}

impl Approver {
    pub fn new(policy: Policy, interactive: bool, hub: Arc<Hub>) -> Self {
        Self {
            policy,
            interactive,
            hub,
            always: Mutex::default(),
            waiting: AtomicUsize::new(0),
            terminal: tokio::sync::Mutex::new(()),
        }
    }

    pub fn policy(&self) -> Policy {
        self.policy
    }

    /// True while some action waits for the user.
    pub fn waiting(&self) -> bool {
        self.waiting.load(Ordering::Relaxed) > 0
    }

    /// Ok when the action may go ahead; Err carries the message for the AI.
    pub async fn check(&self, req: Request) -> Result<(), String> {
        let needed = match self.policy {
            Policy::Never => false,
            Policy::Commands => req.command.is_some(),
            Policy::Ask => true,
        };
        if !needed || self.always.lock().unwrap().contains(req.tool) {
            return Ok(());
        }
        self.waiting.fetch_add(1, Ordering::Relaxed);
        let decision = self.ask(&req).await;
        self.waiting.fetch_sub(1, Ordering::Relaxed);
        match decision {
            Decision::Allow => Ok(()),
            Decision::Always => {
                eprintln!("  {} {} allowed for the rest of this session", util::green("✓"), req.tool);
                self.always.lock().unwrap().insert(req.tool);
                Ok(())
            }
            Decision::Deny(note) if note.is_empty() => Err(format!(
                "The user declined: {}. Don't retry it as-is; ask what they would like instead.",
                req.title
            )),
            Decision::Deny(note) => Err(format!("The user declined: {}. Their note: {note}", req.title)),
            Decision::Nobody(why) => Err(format!("Not run: {why}")),
        }
    }

    async fn ask(&self, req: &Request) -> Decision {
        if self.hub.connected() {
            let params = json!({
                "tool": req.tool, "title": req.title, "path": req.path, "before": req.before,
                "after": req.after, "command": req.command, "cwd": req.cwd,
            });
            match self.hub.request("approve", params, Duration::from_secs(900)).await {
                Ok(v) => {
                    let note = v.get("reason").and_then(Value::as_str).unwrap_or("").trim().to_string();
                    return match v.get("decision").and_then(Value::as_str) {
                        Some("allow") => Decision::Allow,
                        Some("always") => Decision::Always,
                        _ => Decision::Deny(note),
                    };
                }
                Err(e) if !self.interactive => return Decision::Nobody(format!("approval failed: {e}")),
                Err(e) => eprintln!("  VS Code could not ask ({e}); asking here instead"),
            }
        }
        if self.interactive {
            return self.ask_terminal(req).await;
        }
        Decision::Nobody(
            "nobody is there to approve it. The user should open this folder in VS Code with the \
             Tether extension, or run tether in a terminal."
                .into(),
        )
    }

    async fn ask_terminal(&self, req: &Request) -> Decision {
        let _one_at_a_time = self.terminal.lock().await;
        let mut text = format!("\n{} {}\n", util::yellow("? approve:"), util::bold(&req.title));
        if let Some(cmd) = &req.command {
            text.push_str(&format!("  $ {cmd}\n  in {}\n", req.cwd.as_deref().unwrap_or(".")));
        }
        if let Some(after) = &req.after {
            text.push_str(&diff(req.before.as_deref().unwrap_or(""), after, 60));
        }
        text.push_str("  [y] allow  [a] always allow this tool  [n] deny — or type a note for the AI: ");
        eprint!("{text}");
        let line = tokio::task::spawn_blocking(|| {
            let mut s = String::new();
            std::io::stdin().read_line(&mut s).map(|_| s)
        })
        .await;
        let answer = match line {
            Ok(Ok(s)) => s.trim().to_string(),
            _ => return Decision::Deny(String::new()),
        };
        match answer.to_lowercase().as_str() {
            "y" | "yes" => Decision::Allow,
            "a" | "always" => Decision::Always,
            "n" | "no" | "" => Decision::Deny(String::new()),
            _ => Decision::Deny(answer),
        }
    }
}

/// Coloured unified diff for the terminal, at most `max_lines` lines.
pub fn diff(before: &str, after: &str, max_lines: usize) -> String {
    let d = TextDiff::from_lines(before, after);
    let mut out = String::new();
    let mut n = 0;
    for (i, group) in d.grouped_ops(2).iter().enumerate() {
        if i > 0 {
            out.push_str(&util::dim("  ⋯\n"));
        }
        for op in group {
            for change in d.iter_changes(op) {
                if n == max_lines {
                    out.push_str(&util::dim("  … (diff cut)\n"));
                    return out;
                }
                let line = change.value().trim_end_matches(['\n', '\r']);
                let row = match change.tag() {
                    ChangeTag::Delete => util::red(&format!("  - {line}")),
                    ChangeTag::Insert => util::green(&format!("  + {line}")),
                    ChangeTag::Equal => util::dim(&format!("    {line}")),
                };
                out.push_str(&row);
                out.push('\n');
                n += 1;
            }
        }
    }
    out
}
