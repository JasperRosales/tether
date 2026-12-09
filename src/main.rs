mod activity;
mod approval;
mod bridge;
mod config;
mod mcp;
mod paths;
mod prompt;
mod server;
mod state;
mod tools;
mod util;
mod vscode;

use std::{io::IsTerminal, path::PathBuf};

use anyhow::Result;
use clap::{Args, Parser, Subcommand};

use approval::Policy;
use state::{AppState, Options};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Parser)]
#[command(
    name = "tether",
    version,
    about = "Let a free web AI chat (ChatGPT, Claude, Gemini, …) work in your VS Code workspace",
    args_conflicts_with_subcommands = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    serve: ServeArgs,
}

#[derive(Subcommand)]
enum Command {
    /// Run the bridge server for a workspace (the default)
    Serve(ServeArgs),
    /// Speak MCP over stdin/stdout, for desktop MCP clients
    Stdio(WorkspaceArgs),
    /// Print the setup prompt that teaches a web chat how to call the tools
    Prompt(WorkspaceArgs),
    /// Print the access token the browser extension needs
    Token {
        /// Make a new token; the old one stops working
        #[arg(long)]
        rotate: bool,
    },
}

#[derive(Args, Clone)]
struct WorkspaceArgs {
    /// Workspace folder the AI may work in
    #[arg(short, long, default_value = ".")]
    root: PathBuf,
    /// Longest tool result sent back to the chat, in characters
    #[arg(long, default_value_t = 20_000)]
    max_output: usize,
    /// Let the AI read files that usually hold secrets (.env, *.pem, *.key, …)
    #[arg(long)]
    allow_secrets: bool,
}

#[derive(Args, Clone)]
struct ServeArgs {
    #[command(flatten)]
    ws: WorkspaceArgs,
    /// Port to listen on (127.0.0.1 only)
    #[arg(short, long, default_value_t = 7720)]
    port: u16,
    /// Which actions need your approval
    #[arg(long, value_enum, default_value_t = Policy::Ask)]
    approve: Policy,
    /// Hide the VS Code editor tools (open_file, get_diagnostics, get_editor_state)
    #[arg(long)]
    no_editor: bool,
}

fn options(ws: &WorkspaceArgs, token: String) -> Options {
    Options {
        root: ws.root.clone(),
        token,
        port: 0,
        max_output: ws.max_output,
        allow_secrets: ws.allow_secrets,
        editor: false,
        policy: Policy::Never,
        interactive: false,
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command.unwrap_or(Command::Serve(cli.serve)) {
        Command::Serve(args) => serve(args).await,
        Command::Stdio(ws) => mcp::stdio(AppState::new(options(&ws, String::new()))?).await,
        Command::Prompt(ws) => {
            let st = AppState::new(Options { editor: true, ..options(&ws, String::new()) })?;
            print!("{}", prompt::build(&st));
            Ok(())
        }
        Command::Token { rotate } => {
            println!("{}", config::token(rotate)?);
            Ok(())
        }
    }
}

async fn serve(args: ServeArgs) -> Result<()> {
    let st = AppState::new(Options {
        port: args.port,
        editor: !args.no_editor,
        policy: args.approve,
        interactive: std::io::stdin().is_terminal(),
        ..options(&args.ws, config::token(false)?)
    })?;
    let b = util::bold;
    eprintln!("{} {VERSION} · web AI ↔ VS Code bridge", b("tether"));
    eprintln!("  workspace  {}", st.root.display());
    eprintln!("  server     http://127.0.0.1:{}  (MCP endpoint: /mcp)", st.port);
    eprintln!("  token      {}", st.token);
    eprintln!("  approvals  {}", args.approve.describe());
    if st.editor {
        eprintln!("  vscode     waiting for the Tether extension…");
    }
    if config::browser_dir().join("manifest.json").is_file() {
        eprintln!(
            "\nOpen ChatGPT, Claude, Gemini, … in a browser with the Tether extension.\n\
             It connects by itself: type a task in its panel and press Start task.\n"
        );
    } else {
        eprintln!(
            "\nOpen ChatGPT, Claude, Gemini, … in a browser with the Tether extension.\n\
             Installed with \"Tether: Set Up Browser Extension\" in VS Code, it connects by itself;\n\
             installed any other way, paste the token into its panel once.\n"
        );
    }
    server::run(st).await
}
