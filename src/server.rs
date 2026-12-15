use std::time::Duration;

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};

use crate::{VERSION, activity, bridge, config, mcp, prompt, state::Shared, vscode};

pub async fn run(st: Shared) -> Result<()> {
    let app = Router::new()
        .route("/health", get(health))
        .route("/prompt", get(setup_prompt))
        .route("/activity", get(activity::feed))
        .route("/mcp", post(mcp_post).get(|| async { StatusCode::METHOD_NOT_ALLOWED }))
        .route("/bridge/tools", get(bridge::tool_list))
        .route("/bridge/call", post(bridge::call))
        .route("/bridge/job/{id}", get(bridge::job))
        .route("/vscode/poll", get(vscode::poll))
        .route("/vscode/reply", post(vscode::reply))
        .layer(middleware::from_fn_with_state(st.clone(), guard))
        .layer(DefaultBodyLimit::max(64 << 20))
        .with_state(st.clone());

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", st.port))
        .await
        .with_context(|| format!("could not listen on 127.0.0.1:{} — is tether already running? (try --port)", st.port))?;
    // Only once the port is ours, so the extension never gets one nobody serves.
    if let Err(e) = config::share_with_browser(&config::browser_dir(), &st.token, st.port) {
        eprintln!("  could not hand the token to the browser extension: {e:#}");
    }

    let hub = st.hub.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5));
        loop {
            tick.tick().await;
            hub.sweep();
        }
    });
    axum::serve(listener, app).await?;
    Ok(())
}

/// Only this machine's extensions and tools may talk to the server: the Host
/// header blocks DNS rebinding, the Origin check blocks web pages, and the
/// token blocks everything else.
async fn guard(State(st): State<Shared>, req: Request, next: Next) -> Response {
    let h = req.headers();
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let port = st.port;
    let hosts = [format!("127.0.0.1:{port}"), format!("localhost:{port}"), format!("[::1]:{port}")];
    if !hosts.iter().any(|ok| ok == host) {
        return (StatusCode::FORBIDDEN, "tether: unexpected Host header").into_response();
    }
    if let Some(origin) = h.get(header::ORIGIN) {
        let o = origin.to_str().unwrap_or("");
        let extension = ["chrome-extension://", "moz-extension://", "safari-web-extension://"]
            .iter()
            .any(|p| o.starts_with(p));
        if !extension {
            return (StatusCode::FORBIDDEN, "tether: web pages may not call this server").into_response();
        }
    }
    let token = h
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    if !same(token.trim().as_bytes(), st.token.as_bytes()) {
        return (StatusCode::UNAUTHORIZED, "tether: missing or wrong token (run `tether token`)").into_response();
    }
    // "browser" is the panel on a chat tab (and any 0.1.3 extension);
    // "browser-extension" its popup, welcome page and background.
    match h.get("x-tether-client").and_then(|v| v.to_str().ok()) {
        Some("browser") => st.activity.browser_seen(true),
        Some("browser-extension") => st.activity.browser_seen(false),
        _ => {}
    }
    next.run(req).await
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn health(State(st): State<Shared>) -> Json<Value> {
    Json(json!({
        "name": "tether",
        "version": VERSION,
        "root": st.root,
        "workspace": st.root_name(),
        "vscode": st.hub.connected(),
        "approve": format!("{:?}", st.approver.policy()).to_lowercase(),
        "os": std::env::consts::OS,
    }))
}

async fn setup_prompt(State(st): State<Shared>) -> String {
    prompt::build(&st)
}

async fn mcp_post(State(st): State<Shared>, body: String) -> Response {
    let msg: Value = match serde_json::from_str(&body) {
        Ok(v) => v,
        Err(e) => return Json(mcp::parse_error(&e.to_string())).into_response(),
    };
    match mcp::handle(&st, msg).await {
        Some(reply) => Json(reply).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}
