//! 模组支持：在模组 jar 里找实体纹理与模型类，按需调用烘焙器导出几何。
//!
//! 模型类是 Java 代码（非 JSON），用「常量池里出现 createBodyLayer + LayerDefinition」这一
//! 特征做低成本筛选，再交给 baker 反射烘焙。

use std::path::{Path, PathBuf};

use crate::baker;
use crate::json;
use crate::models::{self, Mob, TextureChoice};
use crate::zip::ZipArchive;

/// 判断一个 class 是否是生物模型类：够快，且误判率低。
pub fn looks_like_model(bytes: &[u8]) -> bool {
    let has = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    let marker = has(b"createBodyLayer") || has(b"getTexturedModelData");
    marker && has(b"LayerDefinition")
}

/// 从类名取简单名并判断是否以 Model 结尾（避免把渲染器当成模型）。
/// 内部类（`Foo$Inner`）不作为独立模型，否则会重复烘焙同一个几何。
fn is_model_class_name(path: &str) -> bool {
    let file = path.rsplit('/').next().unwrap_or(path);
    if file.contains('$') {
        return false;
    }
    file.trim_end_matches(".class").ends_with("Model")
}

#[derive(Debug, Clone)]
pub struct ModInfo {
    pub jar: PathBuf,
    pub name: String,
    pub textures: Vec<String>,
    pub model_classes: Vec<String>,
    /// 每个模型类真实引用到的纹理（由渲染器/枚举类的标识符推断）
    pub referenced: Vec<(String, Vec<String>)>,
    /// 每个模型类里的 create*Layer 方法（一套几何一个）
    pub layers: Vec<(String, Vec<String>)>,
}

/// 扫描一个模组 jar。
pub fn scan(jar: &Path) -> Option<ModInfo> {
    let zip = ZipArchive::open(jar).ok()?;
    let textures: Vec<String> = zip
        .list("assets/")
        .into_iter()
        .filter(|n| n.starts_with("assets/") && n.contains("/textures/entity/") && n.ends_with(".png"))
        .collect();

    let mut layers: Vec<(String, Vec<String>)> = Vec::new();
    let mut model_classes = Vec::new();
    for entry in zip.names().filter(|n| n.ends_with(".class")) {
        if !is_model_class_name(entry) {
            continue;
        }
        let Ok(bytes) = zip.read(entry) else {
            continue;
        };
        if looks_like_model(&bytes) {
            let cls = entry.trim_end_matches(".class").replace('/', ".");
            layers.push((cls.clone(), layer_methods(&bytes)));
            model_classes.push(cls);
        }
    }

    let referenced = texture_refs_by_model(jar, &model_classes, &textures);
    Some(ModInfo {
        jar: jar.to_path_buf(),
        layers,
        name: jar.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        textures,
        model_classes,
        referenced,
    })
}

/// 模组目录下所有 jar。
pub fn list_jars(mods_dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(mods_dir) else {
        return Vec::new();
    };
    let mut out: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x.eq_ignore_ascii_case("jar")).unwrap_or(false))
        .collect();
    out.sort();
    out
}

/// 从模型类常量池里找出所有 `create*Layer` 方法名。
/// 同一个类常有多个（如 JiangshiModel 有 createBodyLayer 与 createBruteLayer），
/// 每个方法是一套独立的几何，必须分开烘焙，否则会用错层导致贴图错位。
fn layer_methods(bytes: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(bytes);
    let mut out: Vec<String> = Vec::new();
    for part in text.split("create") {
        let name: String = part.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        if !name.ends_with("Layer") || name.len() < 6 {
            continue;
        }
        let full = format!("create{name}");
        if !out.contains(&full) {
            out.push(full);
        }
    }
    out.sort();
    out
}

/// 把驼峰类名转成下划线风格，用于和纹理名比对。
fn snake_case(name: &str) -> String {
    let mut out = String::with_capacity(name.len() + 4);
    let mut prev_lower = false;
    for c in name.chars() {
        if c.is_ascii_uppercase() && prev_lower {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
        prev_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
    }
    out
}

/// 由模组信息构建生物清单（模型类 ↔ 纹理按名字相似度配对）。
pub fn build_mobs(info: &ModInfo) -> Vec<Mob> {
    let mut mobs = Vec::new();
    for cls in &info.model_classes {
        let simple = cls.rsplit('.').next().unwrap_or(cls).trim_end_matches("Model");
        let snake = snake_case(simple);

        // 真实引用到的纹理（按渲染器/枚举里的标识符判定）；命中就只列这些
        let referenced = info
            .referenced
            .iter()
            .find(|(c, _)| c == cls)
            .map(|(_, list)| list.clone())
            .unwrap_or_default();

        // 一个模型类可能有多套几何（createBodyLayer / createBruteLayer …）。
        // 每套几何对应不同外观，UV 也不一样，必须各自成为一条生物条目，
        // 否则只能用第一套的 UV 去套所有皮肤，贴图就会错位。
        let methods: Vec<String> = info
            .layers
            .iter()
            .find(|(c, _)| c == cls)
            .map(|(_, list)| list.clone())
            .filter(|list| !list.is_empty())
            .unwrap_or_else(|| vec!["createBodyLayer".to_string()]);

        for method in &methods {
            let suffix = method.trim_start_matches("create").trim_end_matches("Layer");
            let label = if suffix.is_empty() || suffix.eq_ignore_ascii_case("body") {
                format!("{simple} ({})", info.name)
            } else {
                format!("{simple} {suffix} ({})", info.name)
            };
            let layer_key = format!("{cls}#{method}");
            // 每层有各自最合适的默认贴图：brute 几何配 brute 皮肤，
            // 普通几何优先非 brute（brute 皮肤的不透明区域和普通层的 UV 对不上）。
            let want_brute = method.to_ascii_lowercase().contains("brute");

            let mut ranked: Vec<(i32, &String)> = info
                .textures
                .iter()
                .map(|t| {
                    let stem = t.rsplit('/').next().unwrap_or(t).trim_end_matches(".png").to_ascii_lowercase();
                    let mut score = 0;
                    if stem == snake {
                        score = 100;
                    } else if snake.contains(&stem) || stem.contains(&snake) {
                        score = 60;
                    }
                    if referenced.iter().any(|r| r.as_str() == t.as_str()) {
                        let name_bonus = if stem == snake {
                            20
                        } else if snake.contains(&stem) || stem.contains(&snake) {
                            10
                        } else {
                            0
                        };
                        score = 200 + name_bonus;
                        let is_brute = stem.contains("brute");
                        if want_brute == is_brute {
                            score += 5;
                        }
                    }
                    (score, t)
                })
                .collect();
            ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));

            let has_reference = ranked.iter().any(|(s, _)| *s >= 200);
            if has_reference {
                ranked.retain(|(s, _)| *s >= 200);
            }

            mobs.push(Mob {
                id: format!("mod:{}:{}#{}", info.name, cls, method),
                name: label,
                kind: "mod",
                layers: vec![layer_key.clone()],
                main_layer: layer_key,
                textures: ranked
                    .into_iter()
                    .map(|(score, path)| TextureChoice {
                        path: path.clone(),
                        label: path.rsplit('/').next().unwrap_or(path).trim_end_matches(".png").to_string(),
                        src: format!("mod:{}", info.jar.to_string_lossy()),
                        score,
                    })
                    .collect(),
            });
        }
    }
    mobs
}

/// 烘焙结果缓存目录。
pub fn cache_file(root: &Path, jar: &Path) -> PathBuf {
    let stem = jar.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    root.join("data").join("mod_models").join(format!("{stem}.json"))
}

/// 确保某个模组的模型已烘焙，返回缓存文件路径。
pub fn ensure_baked(
    root: &Path,
    java: &str,
    classpath_file: &Path,
    info: &ModInfo,
) -> Result<PathBuf, String> {
    let out = cache_file(root, &info.jar);
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建缓存目录失败: {e}"))?;
    }
    if out.exists() {
        if let Ok(text) = std::fs::read_to_string(&out) {
            let have_all = info.model_classes.iter().all(|c| text.contains(&format!("\"{c}#")));
            if have_all {
                return Ok(out);
            }
        }
    }
    baker::bake_classes(root, java, classpath_file, &info.jar, &out, &info.model_classes)?;
    Ok(out)
}

/// 从烘焙结果里取某个 key 的 JSON 文本。
pub fn slice_model(text: &str, key: &str) -> Option<String> {
    let needle = format!("{}:{{", json::quote(key));
    let start = text.find(&needle)?;
    let after = start + needle.len() - 1;
    // 值从 '{' 开始，按括号配平找结束
    let bytes = text.as_bytes();
    let mut depth = 0i32;
    let mut i = after;
    let mut in_string = false;
    let mut escape = false;
    while i < bytes.len() {
        let c = bytes[i];
        if in_string {
            if escape {
                escape = false;
            } else if c == b'\\' {
                escape = true;
            } else if c == b'"' {
                in_string = false;
            }
        } else {
            match c {
                b'"' => in_string = true,
                b'{' | b'[' => depth += 1,
                b'}' | b']' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(text[after..=i].to_string());
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_model_classes_by_markers() {
        let yes = b"..createBodyLayer..LayerDefinition..";
        let no = b"..createBodyLayer..Renderer..";
        assert!(looks_like_model(yes));
        assert!(!looks_like_model(no));
    }

    #[test]
    fn filters_by_class_name() {
        assert!(is_model_class_name("com/a/JiangshiModel.class"));
        assert!(!is_model_class_name("com/a/ModRenderers.class"));
        assert!(!is_model_class_name("com/a/JiangshiModel$Inner.class"));
    }

    #[test]
    fn converts_to_snake_case() {
        assert_eq!(snake_case("GhostWoman"), "ghost_woman");
        assert_eq!(snake_case("Jiangshi"), "jiangshi");
    }

    #[test]
    fn keys_of_reads_every_key() {
        let text = r#"{"a.B#createBodyLayer":{"tex":[64,32],"root":{}},"c.D#createBodyLayer(float)":{"tex":[128,128],"root":{}}}"#;
        let keys = keys_of(text);
        assert_eq!(keys, vec!["a.B#createBodyLayer", "c.D#createBodyLayer(float)"]);
    }

    #[test]
    fn loose_slice_falls_back_to_overload() {
        let text = r#"{"X#createBodyLayer(float)":{"tex":[64,32],"root":{}}}"#;
        assert!(slice_model(text, "X#createBodyLayer").is_none());
        let got = slice_model_loose(text, "X#createBodyLayer").unwrap();
        assert!(got.contains("\"tex\":[64,32]"));
    }

    #[test]
    fn slices_model_from_dump_text() {
        let text = r#"{"a.B#createBodyLayer":{"tex":[128,128],"root":{}},"c.D#createBodyLayer":{"tex":[1,1],"root":{}}}"#;
        let got = slice_model(text, "a.B#createBodyLayer").unwrap();
        assert!(got.starts_with("{\"tex\":[128,128]"));
        assert!(got.ends_with("}}"));
    }
}


/// 从烘焙结果里取出所有顶层 key。
/// 生成格式固定为 `"KEY":{"tex":[w,h],...,"root":{...}}`，据此按锚点回溯即可，无需整树解析。
pub fn keys_of(text: &str) -> Vec<String> {
    const MARK: &str = "{\"tex\":";
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(pos) = text[from..].find(MARK) {
        let brace = from + pos;
        // brace 前面依次是 ':' 与 key 的结束引号
        if brace >= 2 && text.as_bytes()[brace - 1] == b':' && text.as_bytes()[brace - 2] == b'"' {
            let close = brace - 2;
            if let Some(open) = text[..close].rfind('"') {
                out.push(text[open + 1..close].to_string());
            }
        }
        from = brace + MARK.len();
    }
    out
}

/// 按 key 取模型；精确匹配失败时回退到「同一个类的第一个工厂方法」。
/// 原版里同一个类常有 `createBodyLayer()` 与 `createBodyLayer(CubeDeformation)` 两个重载，
/// 界面只显示类名，所以这里要能自动落到实际存在的那个。
pub fn slice_model_loose(text: &str, key: &str) -> Option<String> {
    if let Some(found) = slice_model(text, key) {
        return Some(found);
    }
    let class = key.split('#').next()?;
    let prefix = format!("{class}#");
    let candidate = keys_of(text).into_iter().find(|k| k.starts_with(&prefix))?;
    slice_model(text, &candidate)
}


/// 从 class 常量池里收集可疑的小写标识符（纹理名通常就是 'teal' / 'brute' / 'ghost_woman' 这种）。
fn collect_tokens(bytes: &[u8]) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    let mut cur = String::new();
    for &b in bytes {
        let ok = b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_';
        if ok {
            cur.push(b as char);
        } else {
            if cur.len() >= 3 && cur.len() <= 40 {
                out.insert(cur.clone());
            }
            cur.clear();
        }
    }
    if cur.len() >= 3 && cur.len() <= 40 {
        out.insert(cur);
    }
    out
}

/// 去掉 Model/Renderer/Entity/Type 之类的后缀，得到用于关联的类名前缀。
fn class_stem(simple: &str) -> String {
    for suffix in ["ModelType", "Renderer", "Model", "Entity", "Type", "RenderState"] {
        if let Some(stripped) = simple.strip_suffix(suffix) {
            if !stripped.is_empty() {
                return stripped.to_string();
            }
        }
    }
    simple.to_string()
}

/// 扫描模组 jar，得到每个模型类「真实引用到的纹理名」。
///
/// 做法：同一前缀的类（如 JiangshiModel / JiangshiRenderer / JiangshiType）都是同一个生物的
/// 组成部分，把它们常量池里出现的标识符汇总起来，其中能对上纹理文件名的就算引用到。
/// 这样 `jiangshidao` 的 Jiangshi 只会拿到 teal/purple/yellow/brute，而不会混进 ghost_woman。
pub fn texture_refs_by_model(jar: &Path, model_classes: &[String], textures: &[String]) -> Vec<(String, Vec<String>)> {
    let Ok(zip) = ZipArchive::open(jar) else {
        return Vec::new();
    };
    // 先把每个类的标识符集合读出来（只一轮，避免重复解压）
    let mut tokens_by_class: Vec<(String, std::collections::HashSet<String>)> = Vec::new();
    for entry in zip.names().filter(|n| n.ends_with(".class")) {
        let simple = entry.rsplit('/').next().unwrap_or(entry).trim_end_matches(".class");
        if simple.contains('$') {
            continue;
        }
        if let Ok(bytes) = zip.read(entry) {
            tokens_by_class.push((simple.to_string(), collect_tokens(&bytes)));
        }
    }

    let stems: Vec<String> = textures
        .iter()
        .map(|t| t.rsplit('/').next().unwrap_or(t).trim_end_matches(".png").to_string())
        .collect();

    let mut result = Vec::new();
    for cls in model_classes {
        let simple = cls.rsplit('.').next().unwrap_or(cls);
        let stem = class_stem(simple);
        let mut merged = std::collections::HashSet::new();
        for (class_simple, tokens) in &tokens_by_class {
            if class_simple.to_lowercase().starts_with(&stem.to_lowercase()) {
                merged.extend(tokens.iter().cloned());
            }
        }
        let matched: Vec<String> = textures
            .iter()
            .zip(stems.iter())
            .filter(|(_, s)| merged.contains(s.to_lowercase().as_str()))
            .map(|(path, _)| path.clone())
            .collect();
        result.push((cls.clone(), matched));
    }
    result
}




