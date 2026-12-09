use std::{path::PathBuf, sync::Arc};

use anyhow::{Context, Result, bail};

use crate::{
    activity::Activity,
    approval::{Approver, Policy},
    bridge::Jobs,
    vscode::Hub,
};

/// Everything a request handler or tool needs, shared behind an `Arc`.
pub struct AppState {
    /// Canonical workspace folder; every tool path must stay inside it.
    pub root: PathBuf,
    pub token: String,
    pub port: u16,
    pub max_output: usize,
    pub allow_secrets: bool,
    /// Whether the VS Code editor tools are offered.
    pub editor: bool,
    pub hub: Arc<Hub>,
    pub approver: Approver,
    pub jobs: Jobs,
    pub activity: Activity,
}

pub type Shared = Arc<AppState>;

pub struct Options {
    pub root: PathBuf,
    pub token: String,
    pub port: u16,
    pub max_output: usize,
    pub allow_secrets: bool,
    pub editor: bool,
    pub policy: Policy,
    pub interactive: bool,
}

impl AppState {
    pub fn new(o: Options) -> Result<Shared> {
        let root = o
            .root
            .canonicalize()
            .with_context(|| format!("workspace folder {} not found", o.root.display()))?;
        if !root.is_dir() {
            bail!("{} is not a folder", root.display());
        }
        let hub = Arc::new(Hub::default());
        Ok(Arc::new(Self {
            approver: Approver::new(o.policy, o.interactive, hub.clone()),
            hub,
            root,
            token: o.token,
            port: o.port,
            max_output: o.max_output.max(2_000),
            allow_secrets: o.allow_secrets,
            editor: o.editor,
            jobs: Jobs::default(),
            activity: Activity::default(),
        }))
    }

    pub fn root_name(&self) -> String {
        self.root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| self.root.display().to_string())
    }
}

#[cfg(test)]
pub fn test_state(name: &str) -> (Shared, PathBuf) {
    let dir = std::env::temp_dir().join(format!("tether-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let st = AppState::new(Options {
        root: dir.clone(),
        token: "t".into(),
        port: 0,
        max_output: 20_000,
        allow_secrets: false,
        editor: false,
        policy: Policy::Never,
        interactive: false,
    })
    .unwrap();
    let root = st.root.clone();
    (st, root)
}
