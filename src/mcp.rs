//! Model Context Protocol (JSON-RPC 2.0): tools/list and tools/call over
//! Streamable HTTP (POST /mcp) or stdio, so regular MCP clients can use the
//! same tools the web chats get.

use anyhow::Result;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};

use crate::{VERSION, state::Shared, tools};

pub const PROTOCOL: &str = "2025-06-18";

pub fn parse_error(detail: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("Parse error: {detail}") } })
}

/// Handle one message; `None` for notifications, which get no reply.
pub async fn handle(st: &Shared, msg: Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return id.map(|id| error(id, -32600, "Invalid request"));
    };
    let id = id?;
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "tether", "version": VERSION },
            "instructions": format!("Tools for the workspace {}. Paths are relative to it.", st.root.display()),
        })),
        "ping" => Ok(json!({})),
        "tools/list" => {
            let tools: Vec<Value> = tools::list(st)
                .iter()
                .map(|t| json!({ "name": t.name, "description": t.description, "inputSchema": t.schema }))
                .collect();
            Ok(json!({ "tools": tools }))
        }
        "tools/call" => match params.get("name").and_then(Value::as_str) {
            None => Err((-32602, "tools/call needs a tool name".to_string())),
            Some(name) => {
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let out = tools::call(st, name, args).await;
                Ok(json!({ "content": [{ "type": "text", "text": out.text }], "isError": out.is_error }))
            }
        },
        other => Err((-32601, format!("Method not found: {other}"))),
    };
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err((code, message)) => error(id, code, &message),
    })
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// Newline-delimited JSON-RPC on stdin/stdout. Calls run concurrently, so a
/// slow command doesn't hold up pings.
pub async fn stdio(st: Shared) -> Result<()> {
    eprintln!("tether: MCP over stdio for {}", st.root.display());
    let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        let mut out = tokio::io::stdout();
        while let Some(v) = rx.recv().await {
            let mut line = v.to_string();
            line.push('\n');
            if out.write_all(line.as_bytes()).await.is_err() || out.flush().await.is_err() {
                break;
            }
        }
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let (st, tx) = (st.clone(), tx.clone());
        tokio::spawn(async move {
            let reply = match serde_json::from_str::<Value>(&line) {
                Ok(msg) => handle(&st, msg).await,
                Err(e) => Some(parse_error(&e.to_string())),
            };
            if let Some(r) = reply {
                let _ = tx.send(r);
            }
        });
    }
    drop(tx);
    let _ = writer.await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn speaks_json_rpc() {
        let (st, root) = crate::state::test_state("mcp");
        let init = handle(&st, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).await;
        assert_eq!(init.unwrap()["result"]["protocolVersion"], "2025-03-26");
        assert!(handle(&st, json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await.is_none());

        let list = handle(&st, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).await.unwrap();
        let names: Vec<_> = list["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].clone()).collect();
        assert!(names.contains(&json!("edit_file")) && !names.contains(&json!("open_file")));

        std::fs::write(root.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        let call = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"edit_file",
            "arguments":{"path":"a.txt","old_string":"two","new_string":"TWO"}}});
        let r = handle(&st, call).await.unwrap();
        assert_eq!(r["result"]["isError"], false, "{r}");
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap(), "one\nTWO\nthree\n");

        let bad = handle(&st, json!({"jsonrpc":"2.0","id":4,"method":"nope"})).await.unwrap();
        assert_eq!(bad["error"]["code"], -32601);
    }
}
