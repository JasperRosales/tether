use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};

/// `~/.tether`, shared with the VS Code extension (it reads the token from here).
pub fn dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".tether")
}

/// The access token, created on first use and kept across restarts.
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
    private(&path)?;
    Ok(token)
}

/// Where the VS Code extension installs the browser extension for the browser
/// to load.
pub fn browser_dir() -> PathBuf {
    dir().join("browser-extension")
}

/// Hands the token and port to the browser extension installed in `ext`, so
/// it connects without anything pasted: it reads `connection.json` from its
/// own folder. Web pages can't read that file (it isn't web-accessible).
/// Returns false when no extension is installed there.
pub fn share_with_browser(ext: &Path, token: &str, port: u16) -> Result<bool> {
    if !ext.join("manifest.json").is_file() {
        return Ok(false);
    }
    let path = ext.join("connection.json");
    let body = serde_json::json!({ "token": token, "port": port });
    fs::write(&path, format!("{body:#}\n")).with_context(|| format!("could not write {}", path.display()))?;
    private(&path)?;
    Ok(true)
}

fn private(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_the_token_only_with_an_installed_extension() {
        let ext = std::env::temp_dir().join(format!("tether-test-share-{}", std::process::id()));
        fs::create_dir_all(&ext).unwrap();
        assert!(!share_with_browser(&ext, "tth_abc", 7720).unwrap());
        assert!(!ext.join("connection.json").exists());

        fs::write(ext.join("manifest.json"), "{}").unwrap();
        assert!(share_with_browser(&ext, "tth_abc", 7721).unwrap());
        let written: serde_json::Value = serde_json::from_str(&fs::read_to_string(ext.join("connection.json")).unwrap()).unwrap();
        assert_eq!(written, serde_json::json!({ "token": "tth_abc", "port": 7721 }));
        fs::remove_dir_all(&ext).unwrap();
    }
}
