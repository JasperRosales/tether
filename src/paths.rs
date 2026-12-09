use std::path::{Component, Path, PathBuf};

/// Turn a path from the AI (relative to the workspace, or absolute) into an
/// absolute path, refusing anything that escapes the workspace — including
/// through `..` or symlinks. The file itself does not have to exist yet.
pub fn resolve(root: &Path, input: &str) -> Result<PathBuf, String> {
    let input = input.trim();
    let raw = if input.is_empty() || input == "." {
        root.to_path_buf()
    } else {
        let p = Path::new(input);
        if p.is_absolute() { p.to_path_buf() } else { root.join(p) }
    };
    let normal = normalize(&raw);

    // Canonicalize the deepest part that exists, then re-append the rest.
    let mut existing = normal.as_path();
    let mut rest = Vec::new();
    while !existing.exists() {
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                existing = parent;
            }
            _ => return Err(format!("invalid path: {input}")),
        }
    }
    let mut out = existing.canonicalize().map_err(|e| format!("{input}: {e}"))?;
    if !out.starts_with(root) {
        return Err(format!(
            "{input} is outside the workspace ({}); only files inside it can be used",
            root.display()
        ));
    }
    for name in rest.iter().rev() {
        out.push(name);
    }
    Ok(out)
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Workspace-relative path with forward slashes, for messages to the AI.
pub fn rel(root: &Path, p: &Path) -> String {
    match p.strip_prefix(root) {
        Ok(r) if r.as_os_str().is_empty() => ".".into(),
        Ok(r) => r.to_string_lossy().replace('\\', "/"),
        Err(_) => p.display().to_string(),
    }
}

/// Files that usually hold credentials. Their contents would be sent to a
/// third-party chat, so tools refuse to read them unless --allow-secrets.
pub fn is_secret(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let env_template = matches!(
        name.as_str(),
        ".env.example" | ".env.sample" | ".env.template" | ".env.dist"
    );
    if !env_template && (name == ".env" || name.starts_with(".env.") || name.ends_with(".env")) {
        return true;
    }
    matches!(
        name.as_str(),
        ".npmrc" | ".pypirc" | ".netrc" | "id_rsa" | "id_ecdsa" | "id_ed25519" | "credentials.json"
    ) || [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"]
        .iter()
        .any(|ext| name.ends_with(ext))
}

pub const SECRET_REFUSAL: &str = "this file usually holds secrets, so Tether will not send it to the chat. \
Ask the user for the specific values you need (they can restart tether with --allow-secrets).";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_inside_the_workspace() {
        let (_st, root) = crate::state::test_state("paths");
        std::fs::create_dir_all(root.join("src")).unwrap();
        assert_eq!(resolve(&root, "src/new.rs").unwrap(), root.join("src/new.rs"));
        assert_eq!(resolve(&root, "./src/../a/b.txt").unwrap(), root.join("a/b.txt"));
        assert_eq!(resolve(&root, ".").unwrap(), root);
        assert!(resolve(&root, "../escape.txt").is_err());
        assert!(resolve(&root, "/etc/passwd").is_err());
        assert!(resolve(&root, "src/../../x").is_err());
        assert_eq!(rel(&root, &root.join("src/new.rs")), "src/new.rs");
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_escape() {
        let (_st, root) = crate::state::test_state("symlink");
        std::os::unix::fs::symlink("/tmp", root.join("out")).unwrap();
        assert!(resolve(&root, "out/file.txt").is_err());
    }

    #[test]
    fn spots_secret_files() {
        for s in [".env", ".env.local", "prod.env", "server.pem", "id_rsa", "tls.key"] {
            assert!(is_secret(Path::new(s)), "{s}");
        }
        for s in [".env.example", "main.rs", "keyboard.ts", "environment.ts"] {
            assert!(!is_secret(Path::new(s)), "{s}");
        }
    }
}
