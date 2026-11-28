//! 最近打开的文件：记录在 data/history.json，供界面快速访问。
//! 只保留存在的文件，并按最近使用排序。

use std::path::{Path, PathBuf};

const LIMIT: usize = 20;

#[derive(Debug, Clone)]
pub struct HistoryEntry {
    pub path: String,
    pub label: String,
    pub kind: &'static str,
    pub last_used: u64,
}

fn history_file(root: &Path) -> PathBuf {
    root.join("data").join("history.json")
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn load(root: &Path) -> Vec<HistoryEntry> {
    let Ok(text) = std::fs::read_to_string(history_file(root)) else {
        return Vec::new();
    };
    let Ok(value) = crate::json::parse(&text) else {
        return Vec::new();
    };
    let Some(items) = value.get("items").and_then(|v| match v {
        crate::json::Value::Array(a) => Some(a),
        _ => None,
    }) else {
        return Vec::new();
    };

    let mut out: Vec<HistoryEntry> = items
        .iter()
        .filter_map(|item| {
            let path = item.get("path")?.as_str()?.to_string();
            // 文件被删掉后不再展示
            if !Path::new(&path).exists() {
                return None;
            }
            let label = item.get("label").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let kind = match item.get("kind").and_then(|v| v.as_str()).unwrap_or("jar") {
                "mod" => "mod",
                _ => "jar",
            };
            let last_used = item.get("lastUsed").and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
            Some(HistoryEntry { path, label, kind, last_used })
        })
        .collect();
    out.sort_by(|a, b| b.last_used.cmp(&a.last_used));
    out.truncate(LIMIT);
    out
}

/// 记录一次使用（同一路径去重并提到最前）。
pub fn remember(root: &Path, path: &Path, kind: &'static str) -> Result<(), String> {
    let canonical = path.to_string_lossy().into_owned();
    let label = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| canonical.clone());

    let mut entries = load(root);
    entries.retain(|e| e.path != canonical);
    entries.insert(0, HistoryEntry { path: canonical, label, kind, last_used: now_secs() });
    entries.truncate(LIMIT);
    save(root, &entries)
}

fn save(root: &Path, entries: &[HistoryEntry]) -> Result<(), String> {
    let file = history_file(root);
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建 data 目录失败: {e}"))?;
    }
    let items: Vec<String> = entries
        .iter()
        .map(|e| {
            format!(
                "{{\"path\":{},\"label\":{},\"kind\":{},\"lastUsed\":{}}}",
                crate::json::quote(&e.path),
                crate::json::quote(&e.label),
                crate::json::quote(e.kind),
                e.last_used
            )
        })
        .collect();
    let body = format!("{{\"items\":[{}]}}", items.join(","));
    std::fs::write(&file, body).map_err(|e| format!("写入历史失败: {e}"))
}

pub fn clear(root: &Path) -> Result<(), String> {
    save(root, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mobtex-hist-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn remembers_and_reorders() {
        let root = tmp_root("order");
        let a = root.join("a.jar");
        let b = root.join("b.jar");
        std::fs::write(&a, b"x").unwrap();
        std::fs::write(&b, b"x").unwrap();

        remember(&root, &a, "jar").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        remember(&root, &b, "mod").unwrap();
        assert_eq!(load(&root)[0].label, "b.jar");

        // 再次使用 a 应把它提到最前，且不产生重复项
        remember(&root, &a, "jar").unwrap();
        let list = load(&root);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].label, "a.jar");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn drops_missing_files() {
        let root = tmp_root("missing");
        let gone = root.join("gone.jar");
        std::fs::write(&gone, b"x").unwrap();
        remember(&root, &gone, "jar").unwrap();
        std::fs::remove_file(&gone).unwrap();
        assert!(load(&root).is_empty(), "文件不存在时不应出现在历史里");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn clear_empties_list() {
        let root = tmp_root("clear");
        let f = root.join("x.jar");
        std::fs::write(&f, b"x").unwrap();
        remember(&root, &f, "jar").unwrap();
        clear(&root).unwrap();
        assert!(load(&root).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
