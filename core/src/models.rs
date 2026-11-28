//! 模型库：不把 1.7 MB 的模型 JSON 全量解析成树，而是扫描出每个顶层 key 的字节区间，
//! 需要某个模型时再原样切片返回。省内存，也避免重复序列化。
//!
//! 同时提供原版生物的索引构建（模型层 + 候选纹理），规则与前端已验证的版本一致。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::json;

pub const ENTITY_TEX_PREFIX: &str = "assets/minecraft/textures/entity/";

/// 这些 textures/entity 下的一级目录不是生物皮肤。
const NON_MOB_FOLDERS: &[&str] = &[
    "banner", "shield", "armor", "decorated_pot", "chest", "chest_boat", "boat", "cushion",
    "equipment", "gui", "particle", "painting", "map_decorations", "container", "misc",
    "end_portal", "endportal", "enchantment", "font", "signs", "trims",
];

#[derive(Debug, Clone)]
pub struct TextureChoice {
    pub path: String,
    pub label: String,
    pub src: String,
    pub score: i32,
}

#[derive(Debug, Clone)]
pub struct Mob {
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub layers: Vec<String>,
    pub main_layer: String,
    pub textures: Vec<TextureChoice>,
}

/// 顶层 key → 值的字节区间（含两端引号之外的内容）。
pub struct ModelStore {
    text: String,
    spans: BTreeMap<String, (usize, usize)>,
    path: PathBuf,
}

impl ModelStore {
    pub fn load(path: &Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("读取模型文件失败 {}: {e}", path.display()))?;
        let spans = scan_top_level(&text)?;
        Ok(Self { text, spans, path: path.to_path_buf() })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn keys(&self) -> impl Iterator<Item = &String> {
        self.spans.keys()
    }

    pub fn len(&self) -> usize {
        self.spans.len()
    }

    /// 原样返回某个模型的 JSON 文本。
    pub fn slice(&self, key: &str) -> Option<&str> {
        self.spans.get(key).map(|(a, b)| &self.text[*a..*b])
    }
}

/// 扫描顶层对象的 key 与值区间。要求输入是 `{ "k": v, ... }`。
fn scan_top_level(text: &str) -> Result<BTreeMap<String, (usize, usize)>, String> {
    let bytes = text.as_bytes();
    let mut spans = BTreeMap::new();
    let mut i = 0usize;
    skip_ws(bytes, &mut i);
    if bytes.get(i) != Some(&b'{') {
        return Err("json: 顶层不是对象".into());
    }
    i += 1;
    loop {
        skip_ws(bytes, &mut i);
        match bytes.get(i) {
            Some(b'}') => break,
            Some(b',') => {
                i += 1;
                continue;
            }
            Some(b'"') => {}
            None => return Err("json: 提前结束".into()),
            _ => return Err(format!("json: 位置 {i} 期望 key")),
        }

        let key_start = i;
        let key_end = scan_string_end(bytes, i)?;
        let key = unescape(&text[key_start + 1..key_end - 1]);
        i = key_end;
        skip_ws(bytes, &mut i);
        if bytes.get(i) != Some(&b':') {
            return Err(format!("json: 位置 {i} 期望冒号"));
        }
        i += 1;
        skip_ws(bytes, &mut i);
        let value_start = i;
        let value_end = scan_value_end(bytes, i)?;
        spans.insert(key, (value_start, value_end));
        i = value_end;
    }
    Ok(spans)
}

fn skip_ws(bytes: &[u8], i: &mut usize) {
    while let Some(&c) = bytes.get(*i) {
        if c == b' ' || c == b'\t' || c == b'\n' || c == b'\r' {
            *i += 1;
        } else {
            break;
        }
    }
}

/// 返回结束引号之后的位置。
fn scan_string_end(bytes: &[u8], start: usize) -> Result<usize, String> {
    let mut i = start + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'"' => return Ok(i + 1),
            _ => i += 1,
        }
    }
    Err("json: 字符串未闭合".into())
}

/// 返回值的结束位置（不含尾随空白）。
fn scan_value_end(bytes: &[u8], start: usize) -> Result<usize, String> {
    match bytes.get(start) {
        Some(b'"') => scan_string_end(bytes, start),
        Some(b'{') | Some(b'[') => {
            let mut depth = 0i32;
            let mut i = start;
            while i < bytes.len() {
                match bytes[i] {
                    b'"' => {
                        i = scan_string_end(bytes, i)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Ok(i + 1);
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            Err("json: 容器未闭合".into())
        }
        _ => {
            // 数字 / true / false / null
            let mut i = start;
            while i < bytes.len() {
                match bytes[i] {
                    b',' | b'}' | b']' | b' ' | b'\n' | b'\r' | b'\t' => break,
                    _ => i += 1,
                }
            }
            Ok(i)
        }
    }
}

/// 只为 key 服务的最小反转义（中文按 UTF-8 原样保留）。
fn unescape(s: &str) -> String {
    if !s.contains('\\') {
        return s.to_string();
    }
    let wrapped = format!("\"{s}\"");
    json::parse(&wrapped)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| s.to_string())
}

/// 纹理与生物名的匹配打分：同名最高，目录命中次之，非生物目录直接否决。
pub fn score_texture(entity: &str, path: &str) -> i32 {
    let stem = path.strip_prefix(ENTITY_TEX_PREFIX).unwrap_or(path);
    let folder = stem.split('/').next().unwrap_or("");
    let is_nested = stem.contains('/');
    let name = stem.rsplit('/').next().unwrap_or(stem).trim_end_matches(".png");
    if is_nested && NON_MOB_FOLDERS.contains(&folder) {
        return 0;
    }
    let mut score = 0;
    if name == entity {
        score += 100;
    } else if name.starts_with(entity) {
        score += 70;
    } else if name.contains(entity) {
        score += 40;
    }
    if folder == entity {
        score += 60;
    } else if !folder.is_empty() && entity.starts_with(folder) {
        score += 30;
    }
    if name.ends_with("_baby") == entity.ends_with("_baby") {
        score += 5;
    }
    score
}

/// 从模型 key 列表 + 纹理列表构建生物索引。
pub fn build_mobs(keys: &[String], textures: &[String]) -> Vec<Mob> {
    let mut by_entity: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for key in keys {
        let (model, layer) = match key.split_once('#') {
            Some((m, l)) => (m, l),
            None => (key.as_str(), "main"),
        };
        let entity = model.strip_prefix("minecraft:").unwrap_or(model).to_string();
        by_entity.entry(entity).or_default().push(layer.to_string());
    }

    let mut mobs = Vec::new();
    for (entity, mut layers) in by_entity {
        let mut ranked: Vec<(i32, &String)> = textures
            .iter()
            .map(|t| (score_texture(&entity, t), t))
            .filter(|(s, _)| *s >= 60)
            .collect();
        if ranked.is_empty() {
            continue;
        }
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.len().cmp(&b.1.len())));

        let has_main = layers.iter().any(|l| l == "main");
        let main_layer = if has_main {
            format!("minecraft:{entity}#main")
        } else {
            layers.sort();
            format!("minecraft:{entity}#{}", layers[0])
        };

        mobs.push(Mob {
            id: format!("minecraft:{entity}"),
            name: entity.clone(),
            kind: "vanilla",
            layers: layers.iter().map(|l| format!("minecraft:{entity}#{l}")).collect(),
            main_layer,
            textures: ranked
                .into_iter()
                .take(14)
                .map(|(score, path)| TextureChoice {
                    path: path.clone(),
                    label: path.rsplit('/').next().unwrap_or(path).trim_end_matches(".png").to_string(),
                    src: "vanilla".to_string(),
                    score,
                })
                .collect(),
        });
    }
    mobs.sort_by(|a, b| a.name.cmp(&b.name));
    mobs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_spans_and_slices_exact_text() {
        let text = r#"{"a#main":{"tex":[64,32],"root":{}},"b":{"x":1}}"#;
        let spans = scan_top_level(text).unwrap();
        assert_eq!(spans.len(), 2);
        let (s, e) = spans["a#main"];
        assert_eq!(&text[s..e], r#"{"tex":[64,32],"root":{}}"#);
    }

    #[test]
    fn handles_braces_inside_strings() {
        let text = r#"{"k":{"s":"}}}","n":1}}"#;
        let spans = scan_top_level(text).unwrap();
        let (s, e) = spans["k"];
        assert_eq!(&text[s..e], r#"{"s":"}}}","n":1}"#);
    }

    #[test]
    fn rejects_broken_top_level() {
        assert!(scan_top_level("[1,2]").is_err());
    }

    #[test]
    fn scores_matching_names() {
        let exact = score_texture("creeper", "assets/minecraft/textures/entity/creeper/creeper.png");
        let banner = score_texture("creeper", "assets/minecraft/textures/entity/banner/creeper.png");
        assert!(exact > 100);
        assert_eq!(banner, 0);
    }

    #[test]
    fn builds_mobs_from_keys() {
        let keys = vec!["minecraft:creeper#main".to_string(), "minecraft:zombie#main".to_string()];
        let textures = vec![
            "assets/minecraft/textures/entity/creeper/creeper.png".to_string(),
            "assets/minecraft/textures/entity/zombie/zombie.png".to_string(),
        ];
        let mobs = build_mobs(&keys, &textures);
        assert_eq!(mobs.len(), 2);
        assert_eq!(mobs[0].name, "creeper");
        assert_eq!(mobs[0].main_layer, "minecraft:creeper#main");
        assert_eq!(mobs[0].textures[0].label, "creeper");
    }
}
