//! 批量导出：把改过的贴图连同**它对应的模型 JSON** 一起导出，
//! 并且目录结构沿用在 jar 里的原始位置。
//!
//! 为什么按原始路径而不是塞进一个自定义文件夹：
//! 导出的东西应当能直接丢进资源包（`assets/<ns>/textures/...` + `assets/<ns>/models/...`），
//! 或者在解包后原样覆盖回 jar。自己发明一层目录反而要用户手工搬。

use std::collections::BTreeSet;
use std::path::Path;

use crate::json;
use crate::zip::ZipArchive;

/// 一次批量导出的产物。
pub struct Bundle {
    /// 相对路径（`assets/...`）→ 文件内容
    pub files: Vec<(String, Vec<u8>)>,
    /// 顺带记下哪些贴图没找到模型（给用户提示）
    pub missing_models: Vec<String>,
}

/// 贴图路径 → 候选模型 id（不含 `assets/<ns>/models/`、不含 `.json`）。
///
/// 与 `/api/jsonmodel` 的取名规则保持一致：先试同名，再逐个剥掉
/// `_front`/`_side`/`_top` 之类后缀，最后靠「贴图 → 模型」反向索引兜底。
fn model_candidates(texture: &str, index: Option<&String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let stem = texture.rsplit('/').next().unwrap_or(texture).trim_end_matches(".png");

    // 方块贴图在 textures/block/，物品在 textures/item/
    let folder = if texture.contains("/textures/block/") {
        "block"
    } else if texture.contains("/textures/item/") {
        "item"
    } else {
        "block"
    };

    let mut push = |name: String| {
        if !name.is_empty() && !out.contains(&name) {
            out.push(name);
        }
    };

    push(format!("{folder}/{stem}"));
    for suffix in ["_front", "_side", "_top", "_bottom", "_inner", "_outer", "_on", "_lit", "_stage0"] {
        if let Some(base) = stem.strip_suffix(suffix) {
            push(format!("{folder}/{base}"));
        }
    }
    if let Some((head, _)) = stem.rsplit_once('_') {
        push(format!("{folder}/{head}"));
    }
    if let Some(found) = index {
        // 索引里存的是不带 kind 目录的 id（如 `block/oak_planks`）
        push(found.clone());
    }
    out
}

/// 读一个模型 JSON，返回 (文件名, 内容, 下一层 parent)。
///
/// parent 引用可能自带命名空间（`minecraft:block/cube_all`），也可能只是
/// 相对路径（`block/cube`、`cube_all`）。前者按它自己的命名空间去读，
/// 后者沿用当前命名空间，否则跨命名空间的 parent 会断链。
fn read_model(zip: &ZipArchive, ns: &str, model_id: &str) -> Option<(String, Vec<u8>, Option<String>)> {
    let (use_ns, rel) = match model_id.split_once(':') {
        Some((n, r)) => (n.to_string(), r.to_string()),
        None => (ns.to_string(), model_id.to_string()),
    };
    let path = format!("assets/{use_ns}/models/{rel}.json");
    let bytes = zip.read(&path).ok()?;
    let parent = json::parse(&String::from_utf8_lossy(&bytes))
        .ok()
        .and_then(|v| v.get("parent").and_then(|p| p.as_str()).map(str::to_string));
    Some((path, bytes, parent))
}

/// 收集某个贴图对应的模型 JSON 及其 parent 链。
///
/// `glue()` 返回 (jar 路径, 贴图路径)，用于把多个 jar 的改动汇总到一次导出。
pub fn collect(
    zip: &ZipArchive,
    texture: &str,
    index: Option<&String>,
) -> (Vec<(String, Vec<u8>)>, bool) {
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    let mut found = false;

    // 贴图本身所在命名空间：assets/<ns>/textures/...
    let ns = texture
        .strip_prefix("assets/")
        .and_then(|r| r.split_once('/'))
        .map(|(ns, _)| ns.to_string())
        .unwrap_or_else(|| "minecraft".to_string());

    for cand in model_candidates(texture, index) {
        let Some((path, bytes, mut parent)) = read_model(zip, &ns, &cand) else {
            continue;
        };
        found = true;
        out.push((path, bytes));

        // 顺着 parent 一路把依赖的模型也带上（cube_all、cube 这些基础模型）
        let mut depth = 0;
        while let Some(p) = parent {
            depth += 1;
            if depth > 12 || p.starts_with("builtin/") {
                break;
            }
            let next = read_model(zip, &ns, &p);
            let Some((ppath, pbytes, pgrand)) = next else { break };
            if out.iter().any(|(n, _)| n == &ppath) {
                break;
            }
            out.push((ppath, pbytes));
            parent = pgrand;
        }
        break; // 找到第一个能读到的模型就够了
    }

    (out, found)
}

/// 生物是 Java 类，没有 JSON 模型文件；导出时给出说明，而不是凭空造一个 JSON。
pub fn model_note(jar_name: &str, model_key: &str) -> Vec<u8> {
    format!(
        "此生物模型来自 Java 类，不是 JSON 文件。\n\njar: {jar_name}\nmodel: {model_key}\n\n\
         生物几何由本工具烘焙得到，若需要几何数据请用「导出模型」单独导出。\n\
         本目录下的 assets/ 结构与原始 jar 一致，可直接覆盖回 jar 或放进资源包。\n"
    )
    .into_bytes()
}

/// 生物几何的落盘位置：与贴图同命名空间，放在 `models/entity/<名字>.json`。
///
/// 游戏不认这个文件（原版本来就没有），它只是给建模工具/二次加工用的，
/// 所以放在 models 下、名字取模型类名，一眼能看出是哪只生物。
pub fn entity_model_path(texture: &str, model_key: &str) -> String {
    let ns = texture
        .strip_prefix("assets/")
        .and_then(|r| r.split_once('/'))
        .map(|(ns, _)| ns)
        .unwrap_or("minecraft");
    let simple = model_key
        .split('#')
        .next()
        .unwrap_or(model_key)
        .rsplit('.')
        .next()
        .unwrap_or("model")
        .trim_end_matches("Model");
    let safe: String = simple
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let name = if safe.is_empty() { "model".to_string() } else { safe };
    format!("assets/{ns}/models/entity/{name}.json")
}

/// 给烘焙几何补一层说明：这是本工具导出的，不是游戏原生 JSON。
pub fn wrap_entity_model(geometry: &str, model_key: &str) -> Vec<u8> {
    format!(
        "{{\n  \"_note\": \"由 MC纹理绘制器 从 Java 模型类烘焙导出；游戏本身不使用此文件，仅供建模/二次加工。\",\n  \
         \"_modelKey\": \"{}\",\n  \"geometry\": {}\n}}\n",
        model_key.replace('\n', " "),
        geometry.trim()
    )
    .into_bytes()
}

/// 按 jar 原始路径打包：贴图写回它自己的 `assets/...` 位置。
pub fn bundle(
    jars: &[(std::path::PathBuf, Vec<String>)],
) -> Result<Bundle, String> {
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();

    for (jar, textures) in jars {
        let zip = ZipArchive::open(jar)?;
        for tex in textures {
            if !seen.insert(tex.clone()) {
                continue;
            }
            // 贴图本体不一定在 jar 里（可能是原版贴图），此时跳过，由调用方单独提供
            if let Ok(bytes) = zip.read(tex) {
                files.push((tex.clone(), bytes));
            }

            let index = crate::routes_ext::index_for(jar, &zip);
            let (models, found) = collect(&zip, tex, index.model_for(tex));
            if !found {
                missing.push(tex.clone());
            }
            for (path, bytes) in models {
                if seen.insert(path.clone()) {
                    files.push((path, bytes));
                }
            }
        }
    }

    Ok(Bundle { files, missing_models: missing })
}

/// 判断路径是否像是我们要导出的 Minecraft 资源。
pub fn is_asset(path: &str) -> bool {
    Path::new(path).components().count() > 2 && path.starts_with("assets/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_try_exact_then_stripped() {
        let c = model_candidates("assets/minecraft/textures/block/crafting_table_front.png", None);
        assert_eq!(c[0], "block/crafting_table_front");
        assert!(c.contains(&"block/crafting_table".to_string()));
    }

    #[test]
    fn candidates_prefer_item_folder_for_item_textures() {
        let c = model_candidates("assets/minecraft/textures/item/diamond_sword.png", None);
        assert_eq!(c[0], "item/diamond_sword");
    }

    #[test]
    fn candidates_include_index_hit() {
        let hit = "block/jukebox".to_string();
        let c = model_candidates("assets/minecraft/textures/block/jukebox_side.png", Some(&hit));
        assert!(c.contains(&"block/jukebox".to_string()));
    }

    #[test]
    fn asset_paths_are_recognised() {
        assert!(is_asset("assets/minecraft/textures/block/stone.png"));
        assert!(is_asset("assets/jiangshidao/models/block/x.json"));
        assert!(!is_asset("textures/block/stone.png"));
        assert!(!is_asset("stone.png"));
    }

    #[test]
    fn entity_models_go_under_the_same_namespace() {
        let p = entity_model_path(
            "assets/jiangshidao/textures/entity/ghost_woman.png",
            "com.heishan.jiangshidao.client.GhostWomanModel#createBodyLayer",
        );
        assert_eq!(p, "assets/jiangshidao/models/entity/GhostWoman.json");

        let v = entity_model_path(
            "assets/minecraft/textures/entity/zombie/zombie.png",
            "net.minecraft.client.model.monster.zombie.ZombieModel#createBodyLayer",
        );
        assert_eq!(v, "assets/minecraft/models/entity/Zombie.json");
    }

    #[test]
    fn wrapped_geometry_keeps_the_model_key() {
        let out = wrap_entity_model("{\"tex\":[64,32]}", "a.B#createBodyLayer");
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("\"_modelKey\": \"a.B#createBodyLayer\""));
        assert!(text.contains("\"geometry\": {"));
        assert!(text.contains("\"tex\":[64,32]"));
    }
}
