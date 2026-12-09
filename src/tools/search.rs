use std::fmt::Write as _;

use globset::{Glob, GlobMatcher};
use regex::RegexBuilder;

use super::{Args, fs::walker};
use crate::{paths, state::AppState};

const MAX_FILES: usize = 300;
const MAX_MATCHES: usize = 200;
const MAX_FILE_BYTES: u64 = 2_000_000;

/// A glob that matches file names when it has no `/`, else workspace paths.
struct PathGlob {
    matcher: GlobMatcher,
    name_only: bool,
}

impl PathGlob {
    fn new(pattern: &str) -> Result<Self, String> {
        let pattern = pattern.trim().trim_start_matches("./");
        let glob = Glob::new(pattern).map_err(|e| format!("bad glob `{pattern}`: {e}"))?;
        Ok(Self { matcher: glob.compile_matcher(), name_only: !pattern.contains('/') })
    }

    fn hit(&self, rel: &str) -> bool {
        if self.name_only {
            self.matcher.is_match(rel.rsplit('/').next().unwrap_or(rel))
        } else {
            self.matcher.is_match(rel)
        }
    }
}

pub async fn find_files(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let pattern = a.str("pattern")?.to_string();
    let glob = PathGlob::new(&pattern)?;
    let base = paths::resolve(&st.root, a.opt_str("path").unwrap_or("."))?;
    let root = st.root.clone();
    tokio::task::spawn_blocking(move || {
        let mut hits = Vec::new();
        let mut more = false;
        for entry in walker(&base).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let rel = paths::rel(&root, entry.path());
            if glob.hit(&rel) {
                if hits.len() == MAX_FILES {
                    more = true;
                    break;
                }
                hits.push(rel);
            }
        }
        if hits.is_empty() {
            return format!("No files match `{pattern}`");
        }
        let mut out = format!("{} file{}", hits.len(), if hits.len() == 1 { "" } else { "s" });
        if more {
            out.push_str(" (stopped at the limit; use a narrower pattern)");
        }
        out.push_str(":\n");
        out.push_str(&hits.join("\n"));
        out
    })
    .await
    .map_err(|e| e.to_string())
}

pub async fn search(st: &AppState, a: Args<'_>) -> Result<String, String> {
    let pattern = a.str("pattern")?.to_string();
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(a.flag("ignore_case"))
        .build()
        .map_err(|e| format!("bad regular expression: {e}"))?;
    let glob = a.opt_str("glob").map(PathGlob::new).transpose()?;
    let base = paths::resolve(&st.root, a.opt_str("path").unwrap_or("."))?;
    let (root, allow_secrets) = (st.root.clone(), st.allow_secrets);

    tokio::task::spawn_blocking(move || {
        let mut out = String::new();
        let (mut matches, mut files, mut capped) = (0, 0, false);
        'walk: for entry in walker(&base).build().flatten() {
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let path = entry.path();
            let rel = paths::rel(&root, path);
            if glob.as_ref().is_some_and(|g| !g.hit(&rel))
                || (!allow_secrets && paths::is_secret(path))
                || entry.metadata().map_or(true, |m| m.len() > MAX_FILE_BYTES)
            {
                continue;
            }
            let Ok(bytes) = std::fs::read(path) else { continue };
            if bytes[..bytes.len().min(8_192)].contains(&0) {
                continue;
            }
            let text = String::from_utf8_lossy(&bytes);
            let mut hit = false;
            for (i, line) in text.lines().enumerate() {
                if !re.is_match(line) {
                    continue;
                }
                if matches == MAX_MATCHES {
                    capped = true;
                    break 'walk;
                }
                let line = line.trim_end();
                let shown: String = line.chars().take(240).collect();
                let more = if shown.len() < line.len() { "…" } else { "" };
                let _ = writeln!(out, "{rel}:{}: {shown}{more}", i + 1);
                matches += 1;
                hit = true;
            }
            files += usize::from(hit);
        }
        if matches == 0 {
            return format!("No matches for /{pattern}/");
        }
        let s = |n: usize| if n == 1 { "" } else { "es" };
        let mut head = format!("{matches} match{} in {files} file{}", s(matches), if files == 1 { "" } else { "s" });
        if capped {
            head.push_str(" (stopped at the limit; narrow the pattern, path or glob)");
        }
        format!("{head}:\n{out}")
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn globs_match_names_or_paths() {
        let g = PathGlob::new("*.rs").unwrap();
        assert!(g.hit("src/tools/mod.rs") && g.hit("main.rs") && !g.hit("src/a.ts"));
        let g = PathGlob::new("src/**/*.ts").unwrap();
        assert!(g.hit("src/a/b.ts") && !g.hit("lib/b.ts"));
        let g = PathGlob::new("**/*.md").unwrap();
        assert!(g.hit("README.md") && g.hit("docs/a.md"));
    }
}
