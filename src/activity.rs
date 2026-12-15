//! A short record of recent tool calls, and of when the browser extension last
//! checked in, for the Tether sidebar and guided setup in VS Code.

use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use axum::{Json, extract::State};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{state::Shared, util};

const KEEP: usize = 60;
/// The panel on a chat page checks in every few seconds.
const BROWSER_ALIVE: Duration = Duration::from_secs(20);

#[derive(Clone, Serialize)]
pub struct Event {
    pub id: u64,
    pub tool: String,
    pub detail: String,
    /// "running", "ok", "declined" or "error".
    pub state: &'static str,
    pub ms: u64,
    /// When the call started, in Unix milliseconds.
    pub at: u64,
    /// First line of the error, if any.
    pub note: String,
}

#[derive(Default)]
pub struct Activity {
    events: Mutex<(u64, VecDeque<Event>)>,
    /// A chat tab's panel last checked in.
    chat: Mutex<Option<Instant>>,
    /// Any part of the browser extension (a chat tab, its popup or its
    /// welcome page) last checked in.
    extension: Mutex<Option<Instant>>,
}

impl Activity {
    pub fn start(&self, tool: &str, detail: String) -> u64 {
        let mut g = self.events.lock().unwrap();
        g.0 += 1;
        let id = g.0;
        let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        g.1.push_back(Event { id, tool: tool.into(), detail, state: "running", ms: 0, at, note: String::new() });
        while g.1.len() > KEEP {
            g.1.pop_front();
        }
        id
    }

    pub fn finish(&self, id: u64, ms: u64, error: Option<&str>) {
        let mut g = self.events.lock().unwrap();
        if let Some(e) = g.1.iter_mut().find(|e| e.id == id) {
            e.ms = ms;
            e.state = match error {
                None => "ok",
                Some(t) if t.starts_with("The user declined") => "declined",
                Some(_) => "error",
            };
            e.note = error.map(|t| util::one_line(t, 140)).unwrap_or_default();
        }
    }

    pub fn browser_seen(&self, chat_tab: bool) {
        let now = Some(Instant::now());
        *self.extension.lock().unwrap() = now;
        if chat_tab {
            *self.chat.lock().unwrap() = now;
        }
    }

    /// A chat tab with the Tether panel is open.
    pub fn browser_connected(&self) -> bool {
        alive(&self.chat)
    }

    /// The browser extension is installed and talking to this server.
    pub fn extension_connected(&self) -> bool {
        alive(&self.extension)
    }

    /// Newest first.
    pub fn events(&self) -> Vec<Event> {
        self.events.lock().unwrap().1.iter().rev().cloned().collect()
    }
}

fn alive(seen: &Mutex<Option<Instant>>) -> bool {
    seen.lock().unwrap().is_some_and(|t| t.elapsed() < BROWSER_ALIVE)
}

pub async fn feed(State(st): State<Shared>) -> Json<Value> {
    Json(json!({
        "browser": st.activity.browser_connected(),
        "extension": st.activity.extension_connected(),
        "vscode": st.hub.connected(),
        "approve": format!("{:?}", st.approver.policy()).to_lowercase(),
        "events": st.activity.events(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_newest_first_and_classifies() {
        let a = Activity::default();
        let read = a.start("read_file", "src/a.rs".into());
        let edit = a.start("edit_file", "src/a.rs".into());
        let run = a.start("run_command", "rm -rf build".into());
        a.finish(read, 3, None);
        a.finish(edit, 40, Some("The user declined: Edit src/a.rs. Their note: no"));
        a.finish(run, 9, Some("exit code 1"));
        let got: Vec<_> = a.events().iter().map(|e| (e.tool.clone(), e.state)).collect();
        assert_eq!(got, [("run_command".into(), "error"), ("edit_file".into(), "declined"), ("read_file".into(), "ok")]);
        for _ in 0..KEEP + 5 {
            a.start("search", String::new());
        }
        assert_eq!(a.events().len(), KEEP);
        assert!(!a.browser_connected() && !a.extension_connected());
        a.browser_seen(false);
        assert!(!a.browser_connected() && a.extension_connected());
        a.browser_seen(true);
        assert!(a.browser_connected());
    }
}
