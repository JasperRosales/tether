//! Tools answered by the VS Code extension through the hub.

use std::{fmt::Write as _, path::Path, time::Duration};

use serde_json::{Value, json};

use super::Args;
use crate::{paths, state::AppState};

const WAIT: Duration = Duration::from_secs(20);

fn rel_of(st: &AppState, p: &Value) -> String {
    p.as_str().map(|s| paths::rel(&st.root, Path::new(s))).unwrap_or_default()
}

pub async fn open_file(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let path = paths::resolve(&st.root, a.str("path")?)?;
    let rel = paths::rel(&st.root, &path);
    if !path.is_file() {
        return Err(format!("{rel} is not a file"));
    }
    let line = a.opt_u64("line");
    st.hub.request("openFile", json!({ "path": path, "line": line }), WAIT).await?;
    let at = line.map(|l| format!(" at line {l}")).unwrap_or_default();
    Ok(format!("Opened {rel}{at} in VS Code"))
}

pub async fn get_diagnostics(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let path = a.opt_str("path").map(|p| paths::resolve(&st.root, p)).transpose()?;
    let v = st.hub.request("diagnostics", json!({ "path": path }), WAIT).await?;
    let items = v.as_array().cloned().unwrap_or_default();
    let scope = path.map(|p| format!(" for {}", paths::rel(&st.root, &p))).unwrap_or_default();
    if items.is_empty() {
        return Ok(format!(
            "VS Code reports no problems{scope}. (Language servers only check files they have analysed; open_file can trigger that.)"
        ));
    }
    let mut out = format!("{} problem{}{scope}:\n", items.len(), if items.len() == 1 { "" } else { "s" });
    for d in items.iter().take(200) {
        let source = d["source"].as_str().filter(|s| !s.is_empty()).map(|s| format!(" [{s}]")).unwrap_or_default();
        let _ = writeln!(
            out,
            "{}:{}:{} {}: {}{source}",
            rel_of(st, &d["path"]),
            d["line"],
            d["col"],
            d["severity"].as_str().unwrap_or("problem"),
            d["message"].as_str().unwrap_or("").replace('\n', " "),
        );
    }
    Ok(out)
}

pub async fn get_editor_state(st: &AppState) -> Result<String, String> {
    let v = st.hub.request("editorState", json!({}), WAIT).await?;
    let mut out = String::new();
    match v.get("active").filter(|a| a.is_object()) {
        Some(a) => {
            let dirty = if a["dirty"].as_bool() == Some(true) { ", unsaved changes" } else { "" };
            let _ = writeln!(out, "Active file: {} (line {}, column {}{dirty})", rel_of(st, &a["path"]), a["line"], a["col"]);
        }
        None => out.push_str("No file is active in the editor.\n"),
    }
    if let Some(sel) = v.get("selection").filter(|s| s.is_object()) {
        let _ = writeln!(
            out,
            "Selected lines {}-{}:\n```\n{}\n```",
            sel["startLine"],
            sel["endLine"],
            sel["text"].as_str().unwrap_or("")
        );
    }
    let list = |key: &str| -> Vec<String> {
        v[key].as_array().map(|a| a.iter().map(|p| rel_of(st, p)).collect()).unwrap_or_default()
    };
    let tabs = list("tabs");
    if !tabs.is_empty() {
        let _ = writeln!(out, "Open tabs: {}", tabs.join(", "));
    }
    let dirty = list("dirty");
    if !dirty.is_empty() {
        let _ = writeln!(out, "Unsaved in the editor (disk copy is older): {}", dirty.join(", "));
    }
    Ok(out)
}
