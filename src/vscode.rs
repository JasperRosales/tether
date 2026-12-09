//! The VS Code extension connects by long-polling: it asks for the next
//! request (approve a diff, open a file, …), handles it, and posts the reply.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    Json,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, oneshot};

use crate::{state::Shared, util};

const POLL_WAIT: Duration = Duration::from_secs(20);
const ALIVE: Duration = Duration::from_secs(45);

pub const OFFLINE: &str = "VS Code is not connected. Ask the user to open this workspace in VS Code \
with the Tether extension installed.";

type Reply = Result<Value, String>;

#[derive(Default)]
pub struct Hub {
    queue: Mutex<VecDeque<Value>>,
    notify: Notify,
    pending: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
    next: AtomicU64,
    last_seen: Mutex<Option<Instant>>,
    online: AtomicBool,
}

impl Hub {
    pub fn connected(&self) -> bool {
        self.last_seen.lock().unwrap().is_some_and(|t| t.elapsed() < ALIVE)
    }

    fn touch(&self) {
        *self.last_seen.lock().unwrap() = Some(Instant::now());
        if !self.online.swap(true, Ordering::Relaxed) {
            eprintln!("{} VS Code connected", util::green("●"));
        }
    }

    /// Called every few seconds to notice an extension that went away.
    pub fn sweep(&self) {
        if self.online.load(Ordering::Relaxed) && !self.connected() {
            self.online.store(false, Ordering::Relaxed);
            eprintln!("{} VS Code disconnected", util::dim("○"));
        }
    }

    /// Send a request to the extension and wait for its reply.
    pub async fn request(&self, method: &str, params: Value, timeout: Duration) -> Reply {
        if !self.connected() {
            return Err(OFFLINE.into());
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, mut rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        self.queue.lock().unwrap().push_back(json!({ "id": id, "method": method, "params": params }));
        self.notify.notify_one();

        let deadline = Instant::now() + timeout;
        loop {
            match tokio::time::timeout(Duration::from_secs(3), &mut rx).await {
                Ok(Ok(reply)) => return reply,
                Ok(Err(_)) => return Err("VS Code dropped the request".into()),
                Err(_) if Instant::now() >= deadline => {
                    self.forget(id);
                    return Err(format!("VS Code did not answer within {}s", timeout.as_secs()));
                }
                Err(_) if !self.connected() => {
                    self.forget(id);
                    return Err("VS Code disconnected before answering".into());
                }
                Err(_) => {}
            }
        }
    }

    fn forget(&self, id: u64) {
        self.pending.lock().unwrap().remove(&id);
        self.queue.lock().unwrap().retain(|v| v["id"] != id);
    }

    async fn next_item(&self, wait: Duration) -> Option<Value> {
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            let notified = self.notify.notified();
            if let Some(item) = self.queue.lock().unwrap().pop_front() {
                return Some(item);
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return None;
            }
        }
    }

    fn reply(&self, id: u64, reply: Reply) -> bool {
        match self.pending.lock().unwrap().remove(&id) {
            Some(tx) => tx.send(reply).is_ok(),
            None => false,
        }
    }
}

pub async fn poll(State(st): State<Shared>) -> Response {
    st.hub.touch();
    let item = st.hub.next_item(POLL_WAIT).await;
    st.hub.touch();
    match item {
        Some(v) => Json(v).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

#[derive(Deserialize)]
pub struct ReplyBody {
    id: u64,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<String>,
}

pub async fn reply(State(st): State<Shared>, Json(b): Json<ReplyBody>) -> StatusCode {
    st.hub.touch();
    let r = match b.error {
        Some(e) => Err(e),
        None => Ok(b.result.unwrap_or(Value::Null)),
    };
    if st.hub.reply(b.id, r) { StatusCode::NO_CONTENT } else { StatusCode::GONE }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[tokio::test]
    async fn request_round_trip() {
        let hub = Arc::new(Hub::default());
        assert!(hub.request("x", json!({}), Duration::from_secs(1)).await.is_err());
        hub.touch();
        let h = hub.clone();
        let ext = tokio::spawn(async move {
            let item = h.next_item(Duration::from_secs(2)).await.unwrap();
            assert_eq!(item["method"], "ping");
            h.reply(item["id"].as_u64().unwrap(), Ok(json!("pong")))
        });
        let got = hub.request("ping", json!({}), Duration::from_secs(5)).await;
        assert_eq!(got.unwrap(), json!("pong"));
        assert!(ext.await.unwrap());
    }
}
