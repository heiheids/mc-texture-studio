//! 配置与实例发现：读 config.json，扫描 versions 目录，得到可用的 Minecraft 实例。
//! 与 lib/config.mjs 保持同一套语义，便于两个实现互相校对。

use std::path::{Path, PathBuf};

use crate::json;

#[derive(Debug, Clone)]
pub struct Config {
    pub root: PathBuf,
    pub minecraft_root: String,
    pub default_instance: String,
    pub pack_name: String,
    pub port: u16,
    pub java: String,
    pub classpath_file: String,
    pub vanilla_models: String,
}

impl Config {
    /// 读取工程根目录下的 config.json；缺字段时用默认值。
    pub fn load(root: &Path) -> Self {
        let file = root.join("config.json");
        let value = std::fs::read_to_string(&file)
            .ok()
            .and_then(|text| json::parse(&text).ok());

        let text = |key: &str, fallback: &str| -> String {
            value
                .as_ref()
                .and_then(|v| v.get(key))
                .and_then(|v| v.as_str())
                .unwrap_or(fallback)
                .to_string()
        };

        Self {
            root: root.to_path_buf(),
            minecraft_root: text("minecraftRoot", ""),
            default_instance: text("defaultInstance", ""),
            pack_name: text("packName", "mob-textures"),
            port: text("port", "4317").parse().unwrap_or(4317),
            java: text("dumperJava", ""),
            classpath_file: text("classpathFile", "data/classpath.txt"),
            vanilla_models: text("vanillaModels", "data/vanilla_models.json"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Instance {
    pub id: String,
    pub jar: PathBuf,
    pub jar_name: String,
    pub mods_dir: PathBuf,
    pub has_mods: bool,
    pub pack_dir: PathBuf,
}

/// 扫描 `<minecraftRoot>/versions/*`，挑出带客户端 jar 的目录。
pub fn discover(cfg: &Config) -> Vec<Instance> {
    let versions = PathBuf::from(&cfg.minecraft_root).join("versions");
    let Ok(entries) = std::fs::read_dir(&versions) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let dir = entry.path();
        let id = entry.file_name().to_string_lossy().into_owned();

        let mut jars: Vec<(String, u64)> = std::fs::read_dir(&dir)
            .map(|rd| {
                rd.flatten()
                    .filter(|e| {
                        e.path()
                            .extension()
                            .map(|x| x.eq_ignore_ascii_case("jar"))
                            .unwrap_or(false)
                    })
                    .map(|e| {
                        let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                        (e.file_name().to_string_lossy().into_owned(), size)
                    })
                    .collect()
            })
            .unwrap_or_default();
        if jars.is_empty() {
            continue;
        }
        // 优先与目录同名的 jar，否则取最大的那个
        let same_name = format!("{id}.jar");
        let chosen = jars
            .iter()
            .find(|(name, _)| *name == same_name)
            .cloned()
            .unwrap_or_else(|| {
                jars.sort_by(|a, b| b.1.cmp(&a.1));
                jars[0].clone()
            });

        let mods_dir = dir.join("mods");
        let has_mods = mods_dir.is_dir();
        out.push(Instance {
            id: id.clone(),
            jar: dir.join(&chosen.0),
            jar_name: chosen.0,
            mods_dir: mods_dir.clone(),
            has_mods,
            pack_dir: dir.join("resourcepacks").join(&cfg.pack_name),
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// 默认实例：配置指定 > 带 mods 的第一个 > 第一个。
pub fn pick_default<'a>(instances: &'a [Instance], cfg: &Config) -> Option<&'a Instance> {
    if instances.is_empty() {
        return None;
    }
    instances
        .iter()
        .find(|i| i.id == cfg.default_instance)
        .or_else(|| instances.iter().find(|i| i.has_mods))
        .or_else(|| instances.first())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_defaults_when_missing() {
        let cfg = Config::load(Path::new("不存在的目录"));
        assert_eq!(cfg.pack_name, "mob-textures");
        assert_eq!(cfg.port, 4317);
    }

    #[test]
    fn missing_root_gives_no_instances() {
        let cfg = Config::load(Path::new("."));
        let mut cfg = cfg;
        cfg.minecraft_root = "Z:\\definitely\\not\\here".into();
        assert!(discover(&cfg).is_empty());
    }
}
