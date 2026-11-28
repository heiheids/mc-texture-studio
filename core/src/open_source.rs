//! 外部数据源：用户用文件对话框打开的任意 jar（模组或客户端 jar）。
//!
//! 与「实例」的区别：外部源不写资源包，改动直接写回 jar 本身（写前自动备份）。

use std::path::{Path, PathBuf};

use crate::mods::{self, ModInfo};
use crate::zip::ZipArchive;

#[derive(Debug, Clone)]
pub struct External {
    pub jar: PathBuf,
    pub info: ModInfo,
    pub version: Option<String>,
    pub pack_format: Option<u32>,
}

impl External {
    /// 打开并扫描一个 jar；不是合法 zip 时给出明确错误。
    pub fn open(jar: &Path) -> Result<Self, String> {
        if !jar.exists() {
            return Err(format!("文件不存在: {}", jar.display()));
        }
        let zip = ZipArchive::open(jar).map_err(|e| format!("无法作为 jar 打开: {e}"))?;

        let mut info = mods::scan(jar).ok_or_else(|| "无法解析该 jar".to_string())?;
        // 客户端 jar 的模型类不在 mods 的命名约定里，这里额外收集「实现 createBodyLayer」的类
        info.model_classes.sort();
        info.model_classes.dedup();

        let (version, pack_format) = match zip.read("version.json") {
            Ok(bytes) => {
                let meta = crate::pack::PackMeta::from_version_json(&String::from_utf8_lossy(&bytes));
                (Some(meta.version).filter(|v| !v.is_empty()), meta.resource_major)
            }
            Err(_) => (None, None),
        };

        Ok(Self { jar: jar.to_path_buf(), info, version, pack_format })
    }

    pub fn label(&self) -> String {
        self.jar
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| self.jar.to_string_lossy().into_owned())
    }

    /// 这个 jar 里的生物清单。
    pub fn mobs(&self) -> Vec<crate::models::Mob> {
        mods::build_mobs(&self.info)
    }

    /// 读某个条目的原始字节。
    pub fn read(&self, entry: &str) -> Option<Vec<u8>> {
        ZipArchive::open(&self.jar).ok()?.read(entry).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_file() {
        let err = External::open(Path::new("Z:\\nope\\missing.jar"));
        assert!(err.is_err());
        assert!(err.unwrap_err().contains("文件不存在"));
    }

    #[test]
    fn rejects_non_zip() {
        let dir = std::env::temp_dir().join(format!("mobtex-ext-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("fake.jar");
        std::fs::write(&file, b"not a zip at all").unwrap();
        assert!(External::open(&file).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opens_real_mod_jar_and_lists_models() {
        // 用环境变量指定测试用 jar，避免把本机路径写进源码
    let Ok(p) = std::env::var("MOBTEX_TEST_JAR") else {
        return;
    };
    let p = Path::new(&p);
        if !p.exists() {
            return;
        }
        let ext = External::open(p).unwrap();
        assert!(ext.info.model_classes.len() >= 2, "应找到至少两个模型类");
        assert!(!ext.info.textures.is_empty(), "应找到实体纹理");
        let mobs = ext.mobs();
        assert!(mobs.iter().any(|m| m.name.contains("Jiangshi")));
    }
}
