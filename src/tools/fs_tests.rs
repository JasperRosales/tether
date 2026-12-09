use serde_json::json;

use super::*;

async fn edit(st: &AppState, args: serde_json::Value) -> Result<String, String> {
    edit_file(st, Args(&args)).await
}

#[tokio::test]
async fn edit_needs_a_unique_exact_match() {
    let (st, root) = crate::state::test_state("edit");
    std::fs::write(root.join("a.rs"), "let x = 1;\nlet y = 1;\n    indented();\n").unwrap();

    let many = edit(&st, json!({"path": "a.rs", "old_string": "= 1", "new_string": "= 2"})).await;
    assert!(many.unwrap_err().contains("appears 2 times"));

    let hint = edit(&st, json!({"path": "a.rs", "old_string": "indented();\n  more()", "new_string": "x"})).await;
    assert!(hint.unwrap_err().contains("line 3"), "points at the near miss");

    let ok = edit(&st, json!({"path": "a.rs", "old_string": "let y = 1;", "new_string": "let y = 2;"})).await.unwrap();
    assert!(ok.contains("     2\tlet y = 2;"), "{ok}");

    edit(&st, json!({"path": "a.rs", "old_string": "let", "new_string": "const", "replace_all": true})).await.unwrap();
    assert_eq!(std::fs::read_to_string(root.join("a.rs")).unwrap(), "const x = 1;\nconst y = 2;\n    indented();\n");
}

#[tokio::test]
async fn edit_keeps_windows_line_endings() {
    let (st, root) = crate::state::test_state("crlf");
    std::fs::write(root.join("w.txt"), "one\r\ntwo\r\nthree\r\n").unwrap();
    edit(&st, json!({"path": "w.txt", "old_string": "one\ntwo", "new_string": "1\n2"})).await.unwrap();
    assert_eq!(std::fs::read_to_string(root.join("w.txt")).unwrap(), "1\r\n2\r\nthree\r\n");
}

#[tokio::test]
async fn read_pages_through_long_files() {
    let (st, root) = crate::state::test_state("read");
    let text: String = (1..=50).map(|i| format!("line {i}\n")).collect();
    std::fs::write(root.join("long.txt"), text).unwrap();
    let v = json!({"path": "long.txt", "offset": 10, "limit": 5});
    let out = read_file(&st, Args(&v)).await.unwrap();
    assert!(out.starts_with("    10\tline 10\n") && out.contains("(lines 10-14 of 50; continue with offset 15)"), "{out}");

    let v = json!({"path": "missing.txt"});
    assert_eq!(read_file(&st, Args(&v)).await.unwrap_err(), "missing.txt does not exist");
}

#[tokio::test]
async fn write_creates_folders_and_lists_them() {
    let (st, root) = crate::state::test_state("write");
    let v = json!({"path": "deep/er/new.md", "content": "# hi\n"});
    assert_eq!(write_file(&st, Args(&v)).await.unwrap(), "Created deep/er/new.md (1 lines)");
    std::fs::write(root.join(".gitignore"), "ignored/\n").unwrap();
    std::fs::create_dir_all(root.join("ignored")).unwrap();
    let v = json!({"depth": 3});
    let tree = list_files(&st, Args(&v)).await.unwrap();
    assert!(tree.contains("  deep/\n    er/\n      new.md") && !tree.contains("ignored/"), "{tree}");
}
