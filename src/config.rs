use std::{fs, path::PathBuf};

use anyhow::{Context, Result};

/// `~/.tether`, shared with the VS Code extension (it reads the token from here).
pub fn dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".tether")
}

/// The access token, created on first use and kept across restarts so the
/// browser extension only needs it pasted once.
pub fn token(rotate: bool) -> Result<String> {
    let path = dir().join("token");
    if !rotate {
        if let Ok(existing) = fs::read_to_string(&path) {
            let t = existing.trim();
            if t.len() >= 16 {
                return Ok(t.to_string());
            }
        }
    }
    let bytes: [u8; 20] = rand::random();
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let token = format!("tth_{hex}");
    fs::create_dir_all(dir()).with_context(|| format!("could not create {}", dir().display()))?;
    fs::write(&path, &token).with_context(|| format!("could not write {}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(token)
}
