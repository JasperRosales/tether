//! Endpoints for the browser extension. A tool call becomes a job the
//! extension polls, so a call that waits minutes for approval never depends on
//! one long-lived request from the browser.

use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    state::Shared,
    tools::{self, Output},
};

#[derive(Default)]
pub struct Jobs {
    next: AtomicU64,
    map: Mutex<HashMap<u64, Option<Output>>>,
}

pub async fn tool_list(State(st): State<Shared>) -> Json<Value> {
    let tools: Vec<Value> = tools::list(&st)
        .iter()
        .map(|t| json!({ "name": t.name, "description": t.description }))
        .collect();
    Json(json!({ "tools": tools }))
}

#[derive(Deserialize)]
pub struct CallBody {
    name: String,
    #[serde(default)]
    arguments: Value,
}

pub async fn call(State(st): State<Shared>, Json(b): Json<CallBody>) -> Json<Value> {
    let id = st.jobs.next.fetch_add(1, Ordering::Relaxed) + 1;
    st.jobs.map.lock().unwrap().insert(id, None);
    let worker = st.clone();
    tokio::spawn(async move {
        let out = tools::call(&worker, &b.name, b.arguments).await;
        worker.jobs.map.lock().unwrap().insert(id, Some(out));
    });
    Json(json!({ "job": id }))
}

pub async fn job(State(st): State<Shared>, Path(id): Path<u64>) -> Response {
    let mut map = st.jobs.map.lock().unwrap();
    match map.get(&id) {
        None => (StatusCode::NOT_FOUND, "unknown job").into_response(),
        Some(None) => Json(json!({
            "done": false,
            "approval": st.approver.waiting(),
            "vscode": st.hub.connected(),
        }))
        .into_response(),
        Some(Some(_)) => {
            let out = map.remove(&id).flatten().expect("job output present");
            Json(json!({ "done": true, "text": out.text, "is_error": out.is_error })).into_response()
        }
    }
}
