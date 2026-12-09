use std::{fmt::Write as _, io::ErrorKind, path::Path};

use ignore::WalkBuilder;

use super::Args;
use crate::{approval::Request, paths, state::AppState};

const MAX_LINES: usize = 2_000;
const MAX_LINE_CHARS: usize = 2_000;
const MAX_ENTRIES: usize = 500;

pub fn io_err(rel: &str, e: std::io::Error) -> String {
    match e.kind() {
        ErrorKind::NotFound => format!("{rel} does not exist"),
        ErrorKind::PermissionDenied => format!("permission denied: {rel}"),
        _ => format!("{rel}: {e}"),
    }
}

async fn read_text(st: &AppState, path: &Path, rel: &str) -> Result<String, String> {
    if path.is_dir() {
        return Err(format!("{rel} is a folder; use list_files"));
    }
    if !st.allow_secrets && paths::is_secret(path) {
        return Err(format!("{rel}: {}", paths::SECRET_REFUSAL));
    }
    let bytes = tokio::fs::read(path).await.map_err(|e| io_err(rel, e))?;
    if bytes[..bytes.len().min(8_192)].contains(&0) {
        return Err(format!("{rel} is a binary file ({} bytes) and can't be shown", bytes.len()));
    }
    Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

fn clip_line(line: &str) -> String {
    if line.len() <= MAX_LINE_CHARS {
        return line.to_string();
    }
    let cut: String = line.chars().take(MAX_LINE_CHARS).collect();
    format!("{cut}… [line cut]")
}

pub async fn read_file(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let path = paths::resolve(&st.root, a.str("path")?)?;
    let rel = paths::rel(&st.root, &path);
    let text = read_text(st, &path, &rel).await?;
    let lines: Vec<&str> = text.lines().collect();
    let total = lines.len();
    if total == 0 {
        return Ok(format!("({rel} is empty)"));
    }
    let start = a.opt_u64("offset").unwrap_or(1).max(1) as usize;
    if start > total {
        return Err(format!("offset {start} is past the end; {rel} has {total} lines"));
    }
    let limit = a.opt_u64("limit").map_or(MAX_LINES, |l| (l as usize).clamp(1, MAX_LINES));
    let budget = st.max_output.saturating_sub(300);

    let mut out = String::new();
    let mut last = start - 1;
    for (i, line) in lines.iter().enumerate().skip(start - 1).take(limit) {
        let row = format!("{:>6}\t{}\n", i + 1, clip_line(line));
        if !out.is_empty() && out.len() + row.len() > budget {
            break;
        }
        out.push_str(&row);
        last = i + 1;
    }
    if last < total || start > 1 {
        let _ = write!(out, "(lines {start}-{last} of {total}");
        if last < total {
            let _ = write!(out, "; continue with offset {}", last + 1);
        }
        out.push(')');
    }
    Ok(out)
}

pub async fn write_file(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let path = paths::resolve(&st.root, a.str("path")?)?;
    let rel = paths::rel(&st.root, &path);
    let mut content = a.str("content")?.to_string();
    if path.is_dir() {
        return Err(format!("{rel} is a folder"));
    }
    let before = match tokio::fs::read(&path).await {
        Ok(b) => Some(String::from_utf8_lossy(&b).into_owned()),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(io_err(&rel, e)),
    };
    if let Some(old) = &before {
        if old.contains("\r\n") && !content.contains('\r') {
            content = content.replace('\n', "\r\n");
        }
        if *old == content {
            return Ok(format!("{rel} already has exactly this content; nothing changed"));
        }
    }
    st.approver
        .check(Request::change("write_file", &rel, &path, before.clone(), content.clone()))
        .await?;
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| io_err(&rel, e))?;
    }
    tokio::fs::write(&path, &content).await.map_err(|e| io_err(&rel, e))?;
    let verb = if before.is_some() { "Overwrote" } else { "Created" };
    Ok(format!("{verb} {rel} ({} lines)", content.lines().count()))
}

pub async fn edit_file(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let path = paths::resolve(&st.root, a.str("path")?)?;
    let rel = paths::rel(&st.root, &path);
    let (old, new) = (a.str("old_string")?, a.str("new_string")?);
    if old.is_empty() {
        return Err("old_string is empty. To create a file or replace all of it, use write_file.".into());
    }
    if old == new {
        return Err("old_string and new_string are the same; nothing to change".into());
    }
    let before = read_text(st, &path, &rel).await?;

    // The AI sees lines without \r, so retry with CRLF on Windows-style files.
    let (old, new) = if !before.contains(old) && before.contains("\r\n") && !old.contains('\r') {
        (old.replace('\n', "\r\n"), new.replace('\n', "\r\n"))
    } else {
        (old.to_string(), new.to_string())
    };
    let count = before.matches(old.as_str()).count();
    if count == 0 {
        return Err(not_found(&before, &old, &rel));
    }
    if count > 1 && !a.flag("replace_all") {
        return Err(format!(
            "old_string appears {count} times in {rel}. Add surrounding lines so it matches once, or set replace_all to true."
        ));
    }
    let at = before.find(old.as_str()).unwrap_or(0);
    let after = if count > 1 { before.replace(old.as_str(), &new) } else { before.replacen(old.as_str(), &new, 1) };
    st.approver
        .check(Request::change("edit_file", &rel, &path, Some(before.clone()), after.clone()))
        .await?;
    tokio::fs::write(&path, &after).await.map_err(|e| io_err(&rel, e))?;

    let first = before[..at].matches('\n').count() + 1;
    let s = if count == 1 { "" } else { "s" };
    Ok(format!(
        "Edited {rel} ({count} replacement{s}). Around the change it now reads:\n{}",
        snippet(&after, first, new.lines().count().max(1))
    ))
}

fn snippet(text: &str, first: usize, span: usize) -> String {
    let from = first.saturating_sub(3).max(1);
    let to = (first + span + 2).min(from + 40);
    text.lines()
        .enumerate()
        .skip(from - 1)
        .take(to - from + 1)
        .map(|(i, l)| format!("{:>6}\t{}", i + 1, clip_line(l)))
        .collect::<Vec<_>>()
        .join("\n")
}

fn not_found(text: &str, old: &str, rel: &str) -> String {
    let mut msg = format!("old_string was not found in {rel}.");
    if let Some(probe) = old.lines().map(str::trim).find(|l| l.len() >= 3) {
        let hits: Vec<String> = text
            .lines()
            .enumerate()
            .filter(|(_, l)| l.contains(probe))
            .map(|(i, _)| (i + 1).to_string())
            .take(5)
            .collect();
        if !hits.is_empty() {
            let _ = write!(
                msg,
                " Its first line appears at line {}, but the whole snippet differs (check indentation, spaces and the lines after it).",
                hits.join(", ")
            );
        }
    }
    msg + " Read the file again and copy the text exactly, without the line-number prefix."
}

pub async fn list_files(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let base = paths::resolve(&st.root, a.opt_str("path").unwrap_or("."))?;
    let rel = paths::rel(&st.root, &base);
    if !base.is_dir() {
        return Err(format!("{rel} is not a folder"));
    }
    let depth = a.opt_u64("depth").unwrap_or(2).clamp(1, 10) as usize;
    tokio::task::spawn_blocking(move || tree(&base, &rel, depth, MAX_ENTRIES))
        .await
        .map_err(|e| e.to_string())
}

/// Folder walker shared by every tool: shows dotfiles, honours .gitignore even
/// outside git repos, and never descends into .git or node_modules.
pub fn walker(base: &Path) -> WalkBuilder {
    let mut w = WalkBuilder::new(base);
    w.hidden(false)
        .require_git(false)
        .sort_by_file_name(|a, b| a.cmp(b))
        .filter_entry(|e| !matches!(e.file_name().to_str(), Some(".git" | "node_modules")));
    w
}

pub fn tree(base: &Path, rel: &str, depth: usize, max_entries: usize) -> String {
    let mut out = format!("{}/\n", rel.trim_end_matches('/'));
    let mut shown = 0;
    for entry in walker(base).max_depth(Some(depth)).build().flatten() {
        if entry.depth() == 0 {
            continue;
        }
        if shown == max_entries {
            out.push_str("… more entries not shown; list a subfolder or use a smaller depth\n");
            break;
        }
        let dir = entry.file_type().is_some_and(|t| t.is_dir());
        let name = entry.file_name().to_string_lossy();
        let _ = writeln!(out, "{}{name}{}", "  ".repeat(entry.depth()), if dir { "/" } else { "" });
        shown += 1;
    }
    if shown == 0 {
        out.push_str("  (empty)\n");
    }
    out
}

#[cfg(test)]
#[path = "fs_tests.rs"]
mod tests;
