pub mod editor;
pub mod fs;
pub mod search;
pub mod shell;

use std::time::Instant;

use serde_json::{Map, Value, json};

use crate::{state::AppState, util};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Read,
    Change,
    Command,
    Editor,
}

pub struct ToolDef {
    pub name: &'static str,
    pub kind: Kind,
    pub description: &'static str,
    pub schema: Value,
}

pub struct Output {
    pub text: String,
    pub is_error: bool,
}

/// Typed access to a tool call's JSON arguments, forgiving about numbers and
/// booleans sent as strings (web chats do that).
pub struct Args<'a>(&'a Value);

impl<'a> Args<'a> {
    pub fn str(&self, key: &str) -> Result<&'a str, String> {
        match self.0.get(key) {
            Some(Value::String(s)) => Ok(s),
            Some(_) => Err(format!("argument `{key}` must be a string")),
            None => Err(format!("missing required argument `{key}`")),
        }
    }

    pub fn opt_str(&self, key: &str) -> Option<&'a str> {
        self.0.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
    }

    pub fn opt_u64(&self, key: &str) -> Option<u64> {
        match self.0.get(key)? {
            Value::Number(n) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }
    }

    pub fn flag(&self, key: &str) -> bool {
        match self.0.get(key) {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
            _ => false,
        }
    }
}

fn schema(props: &[(&str, &str, &str)], required: &[&str]) -> Value {
    let mut map = Map::new();
    for (name, ty, desc) in props {
        map.insert(name.to_string(), json!({ "type": ty, "description": desc }));
    }
    json!({ "type": "object", "properties": map, "required": required })
}

const PATH: (&str, &str, &str) = ("path", "string", "File path, relative to the workspace root");

pub fn all() -> Vec<ToolDef> {
    vec![
        ToolDef {
            name: "read_file",
            kind: Kind::Read,
            description: "Read a text file. Lines come back numbered like `cat -n`; the numbers are not part of the file. Use offset/limit for long files.",
            schema: schema(
                &[PATH, ("offset", "integer", "First line to read, from 1"), ("limit", "integer", "Most lines to read (default 2000)")],
                &["path"],
            ),
        },
        ToolDef {
            name: "write_file",
            kind: Kind::Change,
            description: "Create a file, or replace all of its content. Missing folders are created.",
            schema: schema(&[PATH, ("content", "string", "The complete new file content")], &["path", "content"]),
        },
        ToolDef {
            name: "edit_file",
            kind: Kind::Change,
            description: "Replace an exact piece of a file. old_string must appear exactly once (add surrounding lines to make it unique) unless replace_all is true.",
            schema: schema(
                &[
                    PATH,
                    ("old_string", "string", "Exact text to find, including indentation"),
                    ("new_string", "string", "Text to put in its place"),
                    ("replace_all", "boolean", "Replace every occurrence (default false)"),
                ],
                &["path", "old_string", "new_string"],
            ),
        },
        ToolDef {
            name: "list_files",
            kind: Kind::Read,
            description: "Show the files and folders under a folder as a tree (skips .gitignore'd files).",
            schema: schema(
                &[("path", "string", "Folder, relative to the workspace root (default \".\")"), ("depth", "integer", "How many levels deep (default 2)")],
                &[],
            ),
        },
        ToolDef {
            name: "find_files",
            kind: Kind::Read,
            description: "Find files by name or path glob, e.g. *.rs, src/**/*.test.ts, *config*.",
            schema: schema(
                &[("pattern", "string", "Glob; without a / it matches file names anywhere"), ("path", "string", "Folder to search in (default the whole workspace)")],
                &["pattern"],
            ),
        },
        ToolDef {
            name: "search",
            kind: Kind::Read,
            description: "Search file contents with a regular expression. Returns path:line: text for each match.",
            schema: schema(
                &[
                    ("pattern", "string", "Regular expression (Rust regex syntax)"),
                    ("path", "string", "File or folder to search (default the whole workspace)"),
                    ("glob", "string", "Only search files matching this glob, e.g. *.py"),
                    ("ignore_case", "boolean", "Case-insensitive match (default false)"),
                ],
                &["pattern"],
            ),
        },
        ToolDef {
            name: "run_command",
            kind: Kind::Command,
            description: "Run a shell command and return its exit code and output. No input can be typed, so use non-interactive flags. It is stopped after timeout_secs (default 120), so don't start servers or watchers.",
            schema: schema(
                &[
                    ("command", "string", "Command line to run"),
                    ("cwd", "string", "Folder to run in, relative to the workspace root (default the root)"),
                    ("timeout_secs", "integer", "Seconds before the command is stopped (default 120, max 1800)"),
                ],
                &["command"],
            ),
        },
        ToolDef {
            name: "open_file",
            kind: Kind::Editor,
            description: "Open a file in the user's VS Code editor, optionally at a line, to show them something.",
            schema: schema(&[PATH, ("line", "integer", "Line to put the cursor on")], &["path"]),
        },
        ToolDef {
            name: "get_diagnostics",
            kind: Kind::Editor,
            description: "Errors and warnings that VS Code's language servers report, for one file or the whole workspace.",
            schema: schema(&[("path", "string", "File to check (default every file with problems)")], &[]),
        },
        ToolDef {
            name: "get_editor_state",
            kind: Kind::Editor,
            description: "What the user has open in VS Code: the active file, cursor, selected text, open tabs and unsaved files.",
            schema: schema(&[], &[]),
        },
    ]
}

/// Tools this server offers: the VS Code ones only when the hub is enabled.
pub fn list(st: &AppState) -> Vec<ToolDef> {
    all().into_iter().filter(|t| st.editor || t.kind != Kind::Editor).collect()
}

/// Short human label for a call, for logs.
pub fn describe(args: &Value) -> String {
    let pick = ["command", "path", "pattern"].iter().find_map(|k| args.get(*k).and_then(Value::as_str));
    util::one_line(pick.unwrap_or(""), 90)
}

pub async fn call(st: &AppState, name: &str, args: Value) -> Output {
    let args = if args.is_null() { json!({}) } else { args };
    eprintln!("{} {} {}", util::cyan("→"), util::bold(name), util::dim(&describe(&args)));
    let event = st.activity.start(name, describe(&args));
    let started = Instant::now();
    let a = Args(&args);
    let result = if !list(st).iter().any(|t| t.name == name) {
        let names: Vec<_> = list(st).iter().map(|t| t.name).collect();
        Err(format!("unknown tool `{name}`. Available tools: {}", names.join(", ")))
    } else {
        match name {
            "read_file" => fs::read_file(st, a).await,
            "write_file" => fs::write_file(st, a).await,
            "edit_file" => fs::edit_file(st, a).await,
            "list_files" => fs::list_files(st, a).await,
            "find_files" => search::find_files(st, a).await,
            "search" => search::search(st, a).await,
            "run_command" => shell::run_command(st, a).await,
            "open_file" => editor::open_file(st, a).await,
            "get_diagnostics" => editor::get_diagnostics(st, a).await,
            _ => editor::get_editor_state(st).await,
        }
    };
    let ms = started.elapsed().as_millis();
    st.activity.finish(event, ms as u64, result.as_ref().err().map(String::as_str));
    match &result {
        Ok(_) => eprintln!("  {} {}", util::green("✓"), util::dim(&format!("{ms} ms"))),
        Err(e) => eprintln!("  {} {}", util::red("✗"), util::one_line(e, 160)),
    }
    match result {
        Ok(text) => Output { text: util::truncate_end(&text, st.max_output + 1_000), is_error: false },
        Err(text) => Output { text, is_error: true },
    }
}
