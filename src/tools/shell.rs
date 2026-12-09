use std::{
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::{Child, Command},
};

use super::Args;
use crate::{approval::Request, paths, state::AppState, util};

const KEEP_BYTES: usize = 8 << 20;

/// The shell the AI's commands run in, also named in the setup prompt.
pub fn shell_name() -> &'static str {
    if cfg!(windows) {
        "PowerShell"
    } else if std::path::Path::new("/bin/bash").exists() {
        "bash"
    } else {
        "sh"
    }
}

fn shell(command: &str) -> Command {
    let mut cmd = if cfg!(windows) {
        Command::new("powershell")
    } else {
        Command::new(if shell_name() == "bash" { "/bin/bash" } else { "/bin/sh" })
    };
    if cfg!(windows) {
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", command]);
    } else {
        cmd.args(["-c", command]);
    }
    // Its own process group, so a timeout can stop everything it started.
    #[cfg(unix)]
    cmd.process_group(0);
    cmd
}

pub async fn run_command(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let command = a.str("command")?.trim().to_string();
    if command.is_empty() {
        return Err("command is empty".into());
    }
    let timeout = a.opt_u64("timeout_secs").unwrap_or(120).clamp(1, 1_800);
    let cwd = paths::resolve(&st.root, a.opt_str("cwd").unwrap_or("."))?;
    let cwd_rel = paths::rel(&st.root, &cwd);
    if !cwd.is_dir() {
        return Err(format!("cwd {cwd_rel} is not a folder"));
    }
    st.approver.check(Request::command(&command, &cwd_rel)).await?;

    let mut child = shell(&command)
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("NO_COLOR", "1")
        .env("TERM", "dumb")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", shell_name()))?;

    let (out, err) = (Arc::new(Mutex::new(Vec::new())), Arc::new(Mutex::new(Vec::new())));
    let readers = [
        tokio::spawn(collect(child.stdout.take(), out.clone())),
        tokio::spawn(collect(child.stderr.take(), err.clone())),
    ];
    let started = Instant::now();
    let status = tokio::time::timeout(Duration::from_secs(timeout), child.wait()).await;
    if status.is_err() {
        kill_tree(&mut child).await;
    }
    // Grandchildren can hold the pipes open; don't wait on them forever.
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        for r in readers {
            let _ = r.await;
        }
    })
    .await;

    let secs = started.elapsed().as_secs_f32();
    let verdict = match status {
        Ok(Ok(s)) => match s.code() {
            Some(code) => format!("exit code {code} · {secs:.1}s"),
            None => format!("killed by a signal · {secs:.1}s"),
        },
        Ok(Err(e)) => format!("could not wait for the command: {e}"),
        Err(_) => format!("timed out after {timeout}s and was stopped; output so far is below"),
    };
    let text = |buf: &Arc<Mutex<Vec<u8>>>| {
        let bytes = buf.lock().unwrap();
        util::strip_ansi(String::from_utf8_lossy(&bytes).trim_end())
    };
    let (stdout, stderr) = (text(&out), text(&err));
    let mut body = format!("$ {command}\n[{verdict}]\n");
    if !stdout.is_empty() {
        body.push_str(&stdout);
        body.push('\n');
    }
    if !stderr.is_empty() {
        body.push_str("[stderr]\n");
        body.push_str(&stderr);
        body.push('\n');
    }
    if stdout.is_empty() && stderr.is_empty() {
        body.push_str("(no output)\n");
    }
    Ok(util::truncate_middle(&body, st.max_output))
}

async fn collect(pipe: Option<impl AsyncRead + Unpin>, into: Arc<Mutex<Vec<u8>>>) {
    let Some(mut pipe) = pipe else { return };
    let mut buf = [0u8; 8_192];
    while let Ok(n) = pipe.read(&mut buf).await {
        if n == 0 {
            break;
        }
        let mut v = into.lock().unwrap();
        if v.len() < KEEP_BYTES {
            v.extend_from_slice(&buf[..n]);
        }
    }
}

/// Stop the command and everything it started.
async fn kill_tree(child: &mut Child) {
    if let Some(pid) = child.id() {
        let mut k = if cfg!(windows) {
            let mut c = Command::new("taskkill");
            c.args(["/T", "/F", "/PID", &pid.to_string()]);
            c
        } else {
            let mut c = Command::new("kill");
            c.args(["-KILL", "--", &format!("-{pid}")]);
            c
        };
        let _ = k.stdout(Stdio::null()).stderr(Stdio::null()).status().await;
    }
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn runs_and_times_out() {
        let (st, _root) = crate::state::test_state("shell");
        let v = json!({ "command": "echo hi && echo oops >&2 && exit 3" });
        let out = run_command(&st, Args(&v)).await.unwrap();
        assert!(out.contains("exit code 3") && out.contains("hi") && out.contains("[stderr]\noops"), "{out}");

        let v = json!({ "command": "echo started; sleep 30", "timeout_secs": 1 });
        let t = Instant::now();
        let out = run_command(&st, Args(&v)).await.unwrap();
        assert!(out.contains("timed out") && out.contains("started"), "{out}");
        assert!(t.elapsed() < Duration::from_secs(5));
    }
}
