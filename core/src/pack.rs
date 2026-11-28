//! 资源包读写：把改好的 PNG 写进实例的 resourcepacks，并生成正确的 pack.mcmeta。

use std::path::{Path, PathBuf};

/// 版本信息：从客户端 jar 里的 version.json 读资源包格式号。
#[derive(Debug, Clone, Default)]
pub struct PackMeta {
    pub version: String,
    pub resource_major: Option<u32>,
    pub resource_minor: Option<u32>,
}

impl PackMeta {
    pub fn from_version_json(text: &str) -> Self {
        let Ok(v) = crate::json::parse(text) else {
            return Self::default();
        };
        let num = |path: &str| -> Option<u32> { v.path(path).and_then(|x| x.as_f64()).map(|f| f as u32) };
        Self {
            version: v.get("id").and_then(|x| x.as_str()).unwrap_or_default().to_string(),
            resource_major: num("pack_version.resource_major"),
            resource_minor: num("pack_version.resource_minor"),
        }
    }
}

/// 校验相对路径：必须是 assets/ 开头且不能跳出资源包。
pub fn is_safe_rel(rel: &str) -> bool {
    rel.starts_with("assets/")
        && !rel.contains("..")
        && !rel.contains('\\')
        && !rel.starts_with('/')
        && rel.split('/').all(|s| !s.is_empty())
}

/// 写一张纹理，返回写入的绝对路径。
pub fn write_texture(pack_dir: &Path, rel: &str, bytes: &[u8], meta: &PackMeta) -> Result<PathBuf, String> {
    if !is_safe_rel(rel) {
        return Err(format!("非法的资源路径: {rel}"));
    }
    let target = pack_dir.join(rel);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    std::fs::write(&target, bytes).map_err(|e| format!("写入失败 {}: {e}", target.display()))?;
    ensure_pack_meta(pack_dir, meta)?;
    Ok(target)
}

/// 删除被改过的纹理，等于还原成原版。
pub fn remove_texture(pack_dir: &Path, rel: &str) -> Result<(), String> {
    if !is_safe_rel(rel) {
        return Err(format!("非法的资源路径: {rel}"));
    }
    let target = pack_dir.join(rel);
    if target.exists() {
        std::fs::remove_file(&target).map_err(|e| format!("删除失败: {e}"))?;
    }
    Ok(())
}

/// 读取资源包里的覆盖版本（若有）。
pub fn read_override(pack_dir: &Path, rel: &str) -> Option<Vec<u8>> {
    if !is_safe_rel(rel) {
        return None;
    }
    std::fs::read(pack_dir.join(rel)).ok()
}

/// 列出资源包里所有被改过的 PNG 相对路径。
pub fn list_overrides(pack_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let start = pack_dir.join("assets");
    collect(&start, "assets", &mut out);
    out.sort();
    out
}

fn collect(dir: &Path, prefix: &str, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = format!("{prefix}/{name}");
        if path.is_dir() {
            collect(&path, &rel, out);
        } else if name.ends_with(".png") {
            out.push(rel);
        }
    }
}

/// 新版资源包用 min_format/max_format；已有文件不覆盖。
pub fn ensure_pack_meta(pack_dir: &Path, meta: &PackMeta) -> Result<(), String> {
    std::fs::create_dir_all(pack_dir).map_err(|e| format!("创建资源包目录失败: {e}"))?;
    let file = pack_dir.join("pack.mcmeta");
    if file.exists() {
        return Ok(());
    }
    let major = meta.resource_major.unwrap_or(97);
    let body = format!(
        "{{\n  \"pack\": {{\n    \"description\": \"Mob texture edits\",\n    \"min_format\": {major},\n    \"max_format\": {major}\n  }}\n}}"
    );
    std::fs::write(&file, body).map_err(|e| format!("写入 pack.mcmeta 失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mobtex-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_unsafe_paths() {
        assert!(!is_safe_rel("../evil.png"));
        assert!(!is_safe_rel("assets/../../evil.png"));
        assert!(!is_safe_rel("/assets/x.png"));
        assert!(!is_safe_rel("textures/entity/creeper.png"));
        assert!(is_safe_rel("assets/minecraft/textures/entity/creeper/creeper.png"));
    }

    #[test]
    fn writes_and_removes_texture_with_meta() {
        let dir = tmp_dir("write");
        let meta = PackMeta { version: "26.3".into(), resource_major: Some(97), resource_minor: Some(1) };
        let rel = "assets/minecraft/textures/entity/creeper/creeper.png";
        let written = write_texture(&dir, rel, b"PNGDATA", &meta).unwrap();
        assert!(written.exists());
        assert!(dir.join("pack.mcmeta").exists());
        assert_eq!(list_overrides(&dir), vec![rel.to_string()]);
        assert_eq!(read_override(&dir, rel).unwrap(), b"PNGDATA");

        remove_texture(&dir, rel).unwrap();
        assert!(!written.exists());
        assert!(list_overrides(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_pack_format_from_version_json() {
        let text = r#"{"id":"26.3","pack_version":{"resource_major":97,"resource_minor":1}}"#;
        let meta = PackMeta::from_version_json(text);
        assert_eq!(meta.version, "26.3");
        assert_eq!(meta.resource_major, Some(97));
        assert_eq!(meta.resource_minor, Some(1));
    }
}
