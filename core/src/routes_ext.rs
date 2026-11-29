//! 新功能路由：打开外部 jar、历史记录、写回、导出。
//! 作为 `routes::App` 的扩展实现，避免主路由文件继续膨胀。

use std::path::PathBuf;

use crate::http::{Request, Response};
use crate::json;
use crate::open_source::External;
use crate::pack;
use crate::routes::App;
use crate::writeback;

impl App {
    /// 弹出系统文件对话框，返回用户选择的路径（取消时 path 为 null）。
    pub(crate) fn pick_file(&self) -> Response {
        let chosen = crate::filedialog::pick_file(
            "选择要打开的 jar（游戏版本文件或模组）",
            "Jar 文件 (*.jar)\0*.jar\0所有文件 (*.*)\0*.*\0",
        );
        match chosen {
            Some(path) => Response::json(format!("{{\"path\":{}}}", json::quote(&path.to_string_lossy()))),
            None => Response::json("{\"path\":null}".into()),
        }
    }

    /// 弹出系统「另存为」对话框，返回用户选择的路径（取消时 path 为 null）。
    ///
    /// 浏览器自带的下载只能进「下载」目录，用户没法选位置；
    /// 这里让用户自己决定存到哪，再配合 /api/save-as 写盘。
    pub(crate) fn pick_save_path(&self, req: &Request) -> Response {
        let Ok(text) = String::from_utf8(req.body.clone()) else {
            return Response::text(400, "bad utf8");
        };
        let body = json::parse(&text).ok();
        let suggested = body.as_ref().and_then(|b| b.get("suggested")).and_then(|v| v.as_str()).unwrap_or("export.png");
        let kind = body.as_ref().and_then(|b| b.get("kind")).and_then(|v| v.as_str()).unwrap_or("png");
        let (title, filter) = if kind == "zip" {
            ("保存为 zip", "Zip 压缩包 (*.zip)\0*.zip\0所有文件 (*.*)\0*.*\0")
        } else {
            ("保存为 PNG 图片", "PNG 图片 (*.png)\0*.png\0所有文件 (*.*)\0*.*\0")
        };
        let chosen = crate::filedialog::save_file(title, filter, suggested);
        match chosen {
            Some(path) => Response::json(format!("{{\"path\":{}}}", json::quote(&path.to_string_lossy()))),
            None => Response::json("{\"path\":null}".into()),
        }
    }

    /// 把请求体里的字节写到指定路径（配合「另存为」对话框）。
    pub(crate) fn save_as(&self, req: &Request) -> Response {
        let Some(path) = req.param("path") else {
            return Response::text(400, "missing path");
        };
        if req.body.is_empty() {
            return Response::text(400, "empty body");
        }
        let target = PathBuf::from(&path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    return Response::json(format!("{{\"error\":{}}}", json::quote(&format!("创建目录失败: {e}"))));
                }
            }
        }
        // 先写临时文件再改名，避免半截文件
        let tmp = target.with_extension("tmp-save");
        if let Err(e) = std::fs::write(&tmp, &req.body) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&format!("写入失败: {e}"))));
        }
        if std::fs::rename(&tmp, &target).is_err() {
            let _ = std::fs::copy(&tmp, &target);
            let _ = std::fs::remove_file(&tmp);
        }
        Response::json(format!(
            "{{\"ok\":true,\"path\":{},\"bytes\":{}}}",
            json::quote(&target.to_string_lossy()),
            req.body.len()
        ))
    }

    /// 打开一个外部 jar 作为数据源，并记入历史。
    pub(crate) fn open_jar(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let Some(path) = body.get("path").and_then(|v| v.as_str()) else {
            return Response::text(400, "missing path");
        };

        match External::open(&PathBuf::from(path)) {
            Ok(ext) => {
                let kind = if ext.version.is_some() { "jar" } else { "mod" };
                let _ = crate::history::remember(&self.config.root, &ext.jar, kind);
                let mobs = ext.mobs();
                let label = ext.label();
                let model_count = mobs.len();
                *self.external.lock().unwrap() = Some(ext);
                Response::json(format!(
                    "{{\"ok\":true,\"label\":{},\"mobs\":{model_count}}}",
                    json::quote(&label)
                ))
            }
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 关闭外部源，回到「实例」模式。
    pub(crate) fn close_external(&self) -> Response {
        *self.external.lock().unwrap() = None;
        Response::json("{\"ok\":true}".into())
    }

    /// 批量写回 jar：一次请求带上多张改过的贴图。
    ///
    /// 前端可以在一个 jar 里改很多张图，逐张发请求会重复备份与重打包；
    /// 这里一次性写，只备份一次、只重打包一次。
    pub(crate) fn writeback_batch(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let items = body.get("items").map(|v| v.as_array().to_vec()).unwrap_or_default();
        if items.is_empty() {
            return Response::text(400, "missing items");
        }

        let jar = {
            let guard = self.external.lock().unwrap();
            guard.as_ref().map(|e| e.jar.clone())
        };
        let Some(jar) = jar else {
            return Response::json(format!("{{\"error\":{}}}", json::quote("当前没有打开外部 jar")));
        };

        let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
        for item in &items {
            let (Some(path), Some(data_url)) = (
                item.get("path").and_then(|v| v.as_str()),
                item.get("dataUrl").and_then(|v| v.as_str()),
            ) else {
                continue;
            };
            let Some((_, b64)) = data_url.split_once("base64,") else {
                continue;
            };
            if let Some(bytes) = crate::routes::base64_decode(b64) {
                entries.push((path.to_string(), bytes));
            }
        }
        if entries.is_empty() {
            return Response::json(format!("{{\"error\":{}}}", json::quote("没有可写回的贴图")));
        }

        match writeback::write_into_jar(&jar, &entries) {
            Ok(result) => Response::json(format!(
                "{{\"ok\":true,\"jar\":{},\"backup\":{},\"count\":{},\"entries\":[{}],\"added\":[{}]}}",
                json::quote(&result.jar.to_string_lossy()),
                json::quote(&result.backup.to_string_lossy()),
                result.replaced.len() + result.added.len(),
                result.replaced.iter().map(|e| json::quote(e)).collect::<Vec<_>>().join(","),
                result.added.iter().map(|e| json::quote(e)).collect::<Vec<_>>().join(",")
            )),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 批量保存到资源包：一次请求带多张改过的贴图。
    pub(crate) fn save_batch(&self, req: &Request) -> Response {
        let Some(inst) = self.instance() else {
            return Response::text(400, "no instance");
        };
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let items = body.get("items").map(|v| v.as_array().to_vec()).unwrap_or_default();
        if items.is_empty() {
            return Response::text(400, "missing items");
        }

        if let Err(e) = self.store(&inst.jar) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&e)));
        }
        let meta = self.pack_meta();

        let mut files: Vec<String> = Vec::new();
        let mut errors: Vec<String> = Vec::new();
        for item in &items {
            let (Some(path), Some(data_url)) = (
                item.get("path").and_then(|v| v.as_str()),
                item.get("dataUrl").and_then(|v| v.as_str()),
            ) else {
                continue;
            };
            let Some((_, b64)) = data_url.split_once("base64,") else {
                continue;
            };
            let Some(bytes) = crate::routes::base64_decode(b64) else {
                continue;
            };
            match crate::pack::write_texture(&inst.pack_dir, path, &bytes, &meta) {
                Ok(file) => files.push(json::quote(&file.to_string_lossy())),
                Err(e) => errors.push(json::quote(&format!("{path}: {e}"))),
            }
        }

        Response::json(format!(
            "{{\"ok\":{},\"count\":{},\"files\":[{}],\"errors\":[{}]}}",
            if errors.is_empty() { "true" } else { "false" },
            files.len(),
            files.join(","),
            errors.join(",")
        ))
    }

    pub(crate) fn history_json(&self) -> Response {
        let items: Vec<String> = crate::history::load(&self.config.root)            .iter()
            .map(|e| {
                format!(
                    "{{\"path\":{},\"label\":{},\"kind\":{}}}",
                    json::quote(&e.path),
                    json::quote(&e.label),
                    json::quote(e.kind)
                )
            })
            .collect();
        Response::json(format!("{{\"items\":[{}]}}", items.join(",")))
    }

    pub(crate) fn clear_history(&self) -> Response {
        match crate::history::clear(&self.config.root) {
            Ok(()) => Response::json("{\"ok\":true}".into()),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 把改过的纹理写回当前数据源的 jar（写前自动备份到源文件旁）。
    pub(crate) fn writeback(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let (Some(path), Some(data_url)) = (
            body.get("path").and_then(|v| v.as_str()),
            body.get("dataUrl").and_then(|v| v.as_str()),
        ) else {
            return Response::text(400, "missing fields");
        };
        let Some((_, b64)) = data_url.split_once("base64,") else {
            return Response::text(400, "not a png data url");
        };
        let Some(bytes) = crate::routes::base64_decode(b64) else {
            return Response::text(400, "bad base64");
        };

        let jar = {
            let guard = self.external.lock().unwrap();
            guard.as_ref().map(|e| e.jar.clone())
        };
        let Some(jar) = jar else {
            return Response::json(format!("{{\"error\":{}}}", json::quote("当前没有打开外部 jar")));
        };

        match writeback::write_into_jar(&jar, &[(path.to_string(), bytes)]) {
            Ok(result) => Response::json(format!(
                "{{\"ok\":true,\"jar\":{},\"backup\":{},\"entries\":[{}],\"added\":[{}]}}",
                json::quote(&result.jar.to_string_lossy()),
                json::quote(&result.backup.to_string_lossy()),
                result.replaced.iter().map(|e| json::quote(e)).collect::<Vec<_>>().join(","),
                result.added.iter().map(|e| json::quote(e)).collect::<Vec<_>>().join(",")
            )),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 批量导出：把每张改过的贴图连同它对应的模型 JSON 一起打包，
    /// 目录结构沿用它们在 jar 里的原始位置（`assets/<ns>/textures/...`、
    /// `assets/<ns>/models/...`），解开就能直接当资源包用或原样覆盖回 jar。
    pub(crate) fn export_batch(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let items = body.get("items").map(|v| v.as_array().to_vec()).unwrap_or_default();
        if items.is_empty() {
            return Response::text(400, "missing items");
        }

        // 贴图的实际内容由前端提供（画布里的像素），模型 JSON 从 jar 里取。
        let mut by_jar: Vec<(std::path::PathBuf, Vec<String>)> = Vec::new();
        let mut provided: Vec<(String, Vec<u8>)> = Vec::new();
        for item in &items {
            let (Some(path), Some(data_url)) = (
                item.get("path").and_then(|v| v.as_str()),
                item.get("dataUrl").and_then(|v| v.as_str()),
            ) else {
                continue;
            };
            let Some((_, b64)) = data_url.split_once("base64,") else {
                continue;
            };
            let Some(bytes) = crate::routes::base64_decode(b64) else {
                continue;
            };
            provided.push((path.to_string(), bytes));

            let src = item.get("src").and_then(|v| v.as_str()).unwrap_or("");
            let jar = if let Some(p) = src.strip_prefix("mod:") {
                std::path::PathBuf::from(p)
            } else {
                match self.instance() {
                    Some(i) => i.jar,
                    None => continue,
                }
            };
            match by_jar.iter_mut().find(|(j, _)| j == &jar) {
                Some((_, list)) => list.push(path.to_string()),
                None => by_jar.push((jar, vec![path.to_string()])),
            }
        }
        if provided.is_empty() {
            return Response::json(format!("{{\"error\":{}}}", json::quote("没有可导出的贴图")));
        }

        let mut files: Vec<(String, Vec<u8>)> = Vec::new();
        let mut missing: Vec<String> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        for (jar, textures) in &by_jar {
            let Ok(zip) = crate::zip::ZipArchive::open(jar) else { continue };
            for tex in textures {
                let index = index_for(jar, &zip);
                let (models, found) = crate::export_batch::collect(&zip, tex, index.model_for(tex));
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

        // 贴图用前端传来的（含用户改动），覆盖同路径的原始内容
        for (path, bytes) in provided {
            if seen.insert(path.clone()) {
                files.push((path, bytes));
            } else if let Some(slot) = files.iter_mut().find(|(p, _)| p == &path) {
                slot.1 = bytes;
            }
        }

        // 生物没有 JSON 模型文件（几何在 Java 类里）。这类条目把烘焙几何
        // 一并导出成 models/entity/<名字>.json，至少让模型信息跟着贴图走。
        let mut entity_models: Vec<(String, Vec<u8>)> = Vec::new();
        for item in &items {
            let (Some(path), Some(key)) = (
                item.get("path").and_then(|v| v.as_str()),
                item.get("modelKey").and_then(|v| v.as_str()),
            ) else {
                continue;
            };
            if key.is_empty() {
                continue;
            }
            let Some(text) = self.model_json_text(key) else { continue };
            let target = crate::export_batch::entity_model_path(path, key);
            entity_models.push((target, crate::export_batch::wrap_entity_model(&text, key)));
        }
        let entity_count = entity_models.len();
        for (path, bytes) in entity_models {
            if seen.insert(path.clone()) {
                files.push((path, bytes));
            }
        }

        let mut writer = crate::zipwrite::ZipWriter::new();
        for (path, bytes) in &files {
            let _ = writer.add_stored(path, bytes);
        }

        // 生物（entity/）没有 JSON 模型：几何在 Java 类里，这里给出说明而不是编造文件
        let entity_notes: Vec<&String> = missing
            .iter()
            .filter(|p| p.contains("/textures/entity/"))
            .collect();
        let mut readme = format!(
            "导出时间: {}\n贴图 {} 张，附带模型 JSON {} 个\n\n\
             目录结构与原始 jar 一致：\n\
             assets/<命名空间>/textures/...  贴图\n\
             assets/<命名空间>/models/...    模型 JSON（含 parent 链）\n\n\
             可直接放进资源包，或解包后原样覆盖回 jar。\n",
            writeback::timestamp(),
            items.len(),
            files.len().saturating_sub(items.len())
        );
        if !entity_notes.is_empty() {
            readme.push_str(
                "\n以下贴图属于生物（entity），模型几何在 Java 类里、没有原生 JSON 文件。\n\
                 已把烘焙几何写到 assets/<命名空间>/models/entity/<模型名>.json（游戏不读取，\n\
                 仅供建模工具或二次加工使用）：\n",
            );
            for p in &entity_notes {
                readme.push_str(&format!("  {p}\n"));
            }
        }
        if entity_count > 0 {
            readme.push_str(&format!("\n附带生物几何 {entity_count} 个。\n"));
        }
        let _ = writer.add_stored("README.txt", readme.as_bytes());

        match writer.finish() {
            Ok(bytes) => {
                let name = format!("mob-textures-{}.zip", writeback::timestamp());
                Response::new(200, "application/zip", bytes).with_header(
                    "content-disposition",
                    &format!("attachment; filename=\"{name}\""),
                )
            }
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 导出模型：把模型 JSON 与贴图 PNG 打成一个 zip 返回。
    pub(crate) fn export(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let Some(model_key) = body.get("modelKey").and_then(|v| v.as_str()) else {
            return Response::text(400, "missing modelKey");
        };

        let model_json = match self.model_json_text(model_key) {
            Some(text) => text,
            None => return Response::json(format!("{{\"error\":{}}}", json::quote("模型不存在"))),
        };

        // 贴图可选；能从请求里拿到就一并打包
        let texture = body
            .get("texturePath")
            .and_then(|v| v.as_str())
            .and_then(|p| self.texture_bytes(p));

        let mut writer = crate::zipwrite::ZipWriter::new();
        let focus = export_mob_name(model_key);
        let _ = writer.add_stored(&format!("{focus}/model.json"), model_json.as_bytes());
        if let Some((name, bytes)) = texture {
            let _ = writer.add_stored(&format!("{focus}/{name}"), &bytes);
        }
        let readme = format!(
            "导出时间: {}\n模型 key: {}\n\nmodel.json 为本工具的烘焙几何（tex 为贴图尺寸，cubes 为四边形 UV）。\n贴图 PNG 与 Minecraft 原纹理一致，可直接放回资源包使用。\n",
            writeback::timestamp(),
            model_key
        );
        let _ = writer.add_stored(&format!("{focus}/README.txt"), readme.as_bytes());

        match writer.finish() {
            Ok(bytes) => Response::new(200, "application/zip", bytes)
                .with_header("content-disposition", &format!("attachment; filename=\"{focus}.zip\"")),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 取模型 JSON 文本（原版或外部 jar）。
    pub(crate) fn model_json_text(&self, key: &str) -> Option<String> {
        if let Some(ext) = self.external.lock().unwrap().as_ref() {
            let class = key.split('#').next()?;
            if !ext.info.model_classes.iter().any(|c| c == class) {
                return None;
            }
            let cp = self.config.root.join(&self.config.classpath_file);
            let baked = match crate::mods::ensure_baked(&self.config.root, &self.java, &cp, &ext.info) {
                Ok(path) => path,
                Err(e) => {
                    eprintln!("烘焙模组模型失败: {e}");
                    return None;
                }
            };
            let text = std::fs::read_to_string(&baked).ok()?;
            let slice = crate::mods::slice_model_loose(&text, key);
            if slice.is_none() {
                eprintln!("烘焙结果里找不到 {key}");
            }
            return slice;
        }
        self.vanilla_slice(key)
    }

    /// 取贴图字节（外部源优先，其次实例里的原版/模组）。
    fn texture_bytes(&self, path: &str) -> Option<(String, Vec<u8>)> {
        let name = path.rsplit('/').next().unwrap_or("texture.png").to_string();
        if let Some(ext) = self.external.lock().unwrap().as_ref() {
            if let Some(b) = ext.read(path) {
                return Some((name.clone(), b));
            }
            // 模组模型可以引用原版贴图（如 stone_mill 用到 minecraft:block/andesite）。
            // 模组 jar 里没有这张图时继续往下回落到客户端 jar，
            // 否则这些层取不到纹理，方块会缺面或缺色。
        }
        let inst = self.instance()?;
        if let Some(bytes) = pack::read_override(&inst.pack_dir, path) {
            return Some((name, bytes));
        }
        crate::zip::ZipArchive::open(&inst.jar).ok()?.read(path).ok().map(|b| (name, b))
    }
}

/// 用模型 key 生成一个安全的目录名。
fn export_mob_name(key: &str) -> String {
    let base = key.split('#').next().unwrap_or(key);
    let base = base.strip_prefix("minecraft:").unwrap_or(base);
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.' { c } else { '_' })
        .collect();
    if cleaned.is_empty() { "model".to_string() } else { cleaned }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_name_is_safe() {
        assert_eq!(export_mob_name("minecraft:creeper#main"), "creeper");
        assert_eq!(export_mob_name("com.a.B#createBodyLayer"), "com.a.B");
        assert_eq!(export_mob_name("../../evil#main"), ".._.._evil");
    }
}





impl App {
    /// 手动指定 Minecraft 根目录：校验、写回 config.json、重新发现实例。
    pub(crate) fn set_game_dir(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let Some(root) = body.get("minecraftRoot").and_then(|v| v.as_str()) else {
            return Response::text(400, "missing minecraftRoot");
        };
        let root = root.trim().trim_matches('"');
        let dir = PathBuf::from(root);
        if !dir.is_dir() {
            return Response::json(format!(
                "{{\"error\":{}}}",
                json::quote(&format!("目录不存在: {root}"))
            ));
        }
        // 允许直接填 versions/<某个版本> 这一层，自动上溯一级
        let base = if dir.join("versions").is_dir() {
            dir.clone()
        } else if dir.parent().map(|p| p.join("versions").is_dir()).unwrap_or(false) {
            dir.parent().unwrap().to_path_buf()
        } else {
            dir.clone()
        };

        if let Err(e) = write_minecraft_root(&self.config.root, &base.to_string_lossy()) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&e)));
        }

        // 重新发现实例（config 里的 minecraft_root 是不可变字段，这里直接用新的根目录扫描）
        let mut cfg = self.config.clone();
        cfg.minecraft_root = base.to_string_lossy().into_owned();
        let found = crate::config::discover(&cfg);
        let idx = found
            .iter()
            .position(|i| i.id == cfg.default_instance)
            .or_else(|| found.iter().position(|i| i.has_mods))
            .unwrap_or(0);
        *self.current.lock().unwrap() = idx;
        *self.instances.lock().unwrap() = found.clone();

        let list: Vec<String> = found
            .iter()
            .map(|i| {
                format!(
                    "{{\"id\":{},\"hasMods\":{},\"packDir\":{}}}",
                    json::quote(&i.id),
                    i.has_mods,
                    json::quote(&i.pack_dir.to_string_lossy())
                )
            })
            .collect();
        let current = found.get(idx).map(|i| json::quote(&i.id)).unwrap_or("null".into());
        Response::json(format!(
            "{{\"ok\":true,\"root\":{},\"instances\":[{}],\"current\":{}}}",
            json::quote(&base.to_string_lossy()),
            list.join(","),
            current
        ))
    }
}

/// 把 minecraftRoot 合并写回 config.json，保留其它字段。
fn write_minecraft_root(project_root: &std::path::Path, root: &str) -> Result<(), String> {
    let file = project_root.join("config.json");
    let text = std::fs::read_to_string(&file).unwrap_or_else(|_| "{}".into());
    let mut map = match json::parse(&text) {
        Ok(json::Value::Object(m)) => m,
        _ => Default::default(),
    };
    map.insert("minecraftRoot".to_string(), json::Value::String(root.to_string()));
    let body: Vec<String> = map
        .iter()
        .map(|(k, v)| format!("{}:{}", json::quote(k), value_to_json(v)))
        .collect();
    std::fs::write(&file, format!("{{{}}}", body.join(","))).map_err(|e| format!("写入配置失败: {e}"))
}

fn value_to_json(v: &json::Value) -> String {
    match v {
        json::Value::Null => "null".into(),
        json::Value::Bool(b) => b.to_string(),
        json::Value::Number(n) => {
            if n.fract() == 0.0 { format!("{}", *n as i64) } else { n.to_string() }
        }
        json::Value::String(s) => json::quote(s),
        json::Value::Array(items) => {
            format!("[{}]", items.iter().map(value_to_json).collect::<Vec<_>>().join(","))
        }
        json::Value::Object(m) => format!(
            "{{{}}}",
            m.iter()
                .map(|(k, v)| format!("{}:{}", json::quote(k), value_to_json(v)))
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}


impl App {
    /// 弹「选择文件夹」对话框。
    pub(crate) fn pick_dir(&self) -> Response {
        match crate::filedialog::pick_folder("选择 Minecraft 目录", "") {
            Some(path) => Response::json(format!("{{\"path\":{}}}", json::quote(&path.to_string_lossy()))),
            None => Response::json("{\"path\":null}".into()),
        }
    }
}

impl App {
    /// 列出当前实例 mods 目录下的 jar，供界面上直接选择。
    pub(crate) fn mod_list(&self) -> Response {
        let Some(inst) = self.instance() else {
            return Response::json("{\"items\":[]}".into());
        };
        let items: Vec<String> = crate::mods::list_jars(&inst.mods_dir)
            .iter()
            .map(|p| {
                let size = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
                format!(
                    "{{\"name\":{},\"path\":{},\"size\":{}}}",
                    json::quote(&p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()),
                    json::quote(&p.to_string_lossy()),
                    size
                )
            })
            .collect();
        Response::json(format!("{{\"items\":[{}]}}", items.join(",")))
    }
}

impl App {
    /// 接收浏览器上传的 jar（原始字节），存到 data/opened/ 下并作为数据源打开。
    /// 这样即使系统文件对话框不可用，也能手动指定要改的文件。
    pub(crate) fn open_upload(&self, req: &Request) -> Response {
        let name = req.param("name").unwrap_or("uploaded.jar");
        let safe: String = name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '_' })
            .collect();
        let safe = if safe.to_ascii_lowercase().ends_with(".jar") { safe } else { format!("{safe}.jar") };

        if req.body.is_empty() {
            return Response::json(format!("{{\"error\":{}}}", json::quote("上传内容为空")));
        }
        if req.body.len() < 22 || &req.body[..2] != b"PK" {
            return Response::json(format!("{{\"error\":{}}}", json::quote("这不是一个 jar/zip 文件")));
        }

        let dir = self.config.root.join("data").join("opened");
        if let Err(e) = std::fs::create_dir_all(&dir) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&format!("创建目录失败: {e}"))));
        }
        let target = dir.join(&safe);
        if let Err(e) = std::fs::write(&target, &req.body) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&format!("保存上传文件失败: {e}"))));
        }

        match crate::open_source::External::open(&target) {
            Ok(ext) => {
                let label = ext.label();
                let count = ext.mobs().len();
                *self.external.lock().unwrap() = Some(ext);
                Response::json(format!(
                    "{{\"ok\":true,\"path\":{},\"label\":{},\"mobs\":{count},\"copy\":true}}",
                    json::quote(&target.to_string_lossy()),
                    json::quote(&label)
                ))
            }
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    /// 把某个 jar（通常是上传后的副本）回传给浏览器下载，用户可覆盖原文件。
    pub(crate) fn download_jar(&self, req: &Request) -> Response {
        let Some(path) = req.param("path") else {
            return Response::text(400, "missing path");
        };
        match std::fs::read(path) {
            Ok(bytes) => {
                let name = std::path::Path::new(path)
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "mod.jar".into());
                Response::new(200, "application/java-archive", bytes)
                    .with_header("content-disposition", &format!("attachment; filename=\"{name}\""))
            }
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&format!("读取失败: {e}")))),
        }
    }
}

impl App {
    /// 列出物品 / 方块的贴图清单（供左侧类型切换使用）。
    /// 数据来源：当前数据源 jar 的 assets/minecraft/textures/item|block。
    pub(crate) fn catalog(&self, req: &Request) -> Response {
        let kind = req.param("kind").unwrap_or("item");
        let folder = match kind {
            "block" => "textures/block/",
            "item" => "textures/item/",
            _ => return Response::json("{\"items\":[]}".into()),
        };

        // 单一数据源：严格按请求里的 src 二选一，绝不把原版与模组混在一起。
        let want = req.param("src").unwrap_or("").to_string();
        let external_jar = {
            let guard = self.external.lock().unwrap();
            guard.as_ref().map(|ext| ext.jar.clone())
        };

        let mut sources: Vec<(std::path::PathBuf, String)> = Vec::new();
        if let Some(path) = want.strip_prefix("mod:") {
            sources.push((std::path::PathBuf::from(path), want.clone()));
        } else if want == "vanilla" {
            if let Some(inst) = self.instance() {
                sources.push((inst.jar, "vanilla".to_string()));
            }
        } else if let Some(jar) = external_jar {
            sources.push((jar.clone(), format!("mod:{}", jar.to_string_lossy())));
        } else if let Some(inst) = self.instance() {
            sources.push((inst.jar, "vanilla".to_string()));
        }
        if sources.is_empty() {
            return Response::json("{\"items\":[]}".into());
        }

        let mut items: Vec<String> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        for (jar, jar_src) in sources {
            let Ok(zip) = crate::zip::ZipArchive::open(&jar) else { continue };
            let is_mod = jar_src.starts_with("mod:");
            for entry in zip.list("assets/") {
                let Some(rest) = entry.strip_prefix("assets/") else { continue };
                let Some((ns, tail)) = rest.split_once('/') else { continue };
                let Some(rel) = tail.strip_prefix(folder) else { continue };
                if !rel.ends_with(".png") {
                    continue;
                }
                let stem = &rel[..rel.len() - 4];
                // 模组 jar 里非 minecraft 命名空间加前缀；原版 jar 里只取 minecraft，
                // 避免客户端 jar 中重复的模组资源挤进来
                let display = if ns == "minecraft" {
                    stem.to_string()
                } else if is_mod {
                    format!("{ns}:{stem}")
                } else {
                    continue;
                };
                if !seen.insert(display.clone()) {
                    continue;
                }
                items.push(format!(
                    "{{\"id\":{},\"name\":{},\"path\":{},\"src\":{},\"ns\":{}}}",
                    json::quote(&display),
                    json::quote(&display),
                    json::quote(&entry),
                    json::quote(&jar_src),
                    json::quote(ns)
                ));
            }
        }
        items.sort();

        Response::json(format!(
            "{{\"kind\":{},\"count\":{},\"items\":[{}]}}",
            json::quote(kind),
            items.len(),
            items.join(",")
        ))
    }
}

impl App {
    /// 方块/物品的 JSON 模型 → 层几何。贴图路径随请求传入，UV 按该贴图实际尺寸归一化。
    pub(crate) fn json_model(&self, req: &Request) -> Response {
        let id = req.param("id").unwrap_or("");
        let kind = req.param("kind").unwrap_or("block");
        let tex = req.param("tex").unwrap_or("");
        let src = req.param("src").unwrap_or("");
        if id.is_empty() {
            return Response::text(400, "missing id");
        }

        // 按 src 选 jar：模组条目必须读模组 jar，原版条目必须读客户端 jar，
        // 否则模组打开时原版物品会因为「模型不存在」而读不出几何。
        let jar = if let Some(path) = src.strip_prefix("mod:") {
            std::path::PathBuf::from(path)
        } else {
            match self.instance() {
                Some(i) => i.jar,
                None => return Response::not_found(),
            }
        };

        let Ok(zip) = crate::zip::ZipArchive::open(&jar) else {
            return Response::not_found();
        };

        // 方块列表是按「贴图名」列的（如 crafting_table_front），
        // 而模型名往往是不带后缀的那个（crafting_table），所以逐个回退尝试。
        let mut candidates: Vec<String> = vec![id.to_string()];
        for suffix in ["_front", "_side", "_top", "_bottom", "_inner", "_outer", "_on", "_lit", "_stage0"] {
            if let Some(base) = id.strip_suffix(suffix) {
                if !base.is_empty() && !candidates.iter().any(|c| c == base) {
                    candidates.push(base.to_string());
                }
            }
        }
        if let Some((head, _)) = id.rsplit_once('_') {
            if !candidates.iter().any(|c| c == head) {
                candidates.push(head.to_string());
            }
        }

        // 名字都对不上时，用「贴图 → 模型」反向索引兜底（门/床/活板门这类）
        let index = texture_index(&jar, &zip);
        if let Some(found) = index.model_for(tex) {
            if !candidates.iter().any(|c| c == found) {
                candidates.push(found.clone());
            }
        }

        let mut last_err = String::new();
        for cand in &candidates {
            match crate::jsonmodel::bake_layers(&zip, cand, kind) {
                Ok(layer) => return Response::json(layer),
                Err(e) => last_err = e,
            }
        }

        // 全部模型名都试过仍无几何：多半是 item/generated 这类纯贴图，
        // 用平面预览兜底，保证「所有物品都能预览和绘制」。
        for cand in &candidates {
            if let Ok(sprite) = crate::jsonmodel::bake_sprite(&zip, cand, kind, tex) {
                return Response::json(sprite);
            }
        }
        if let Some(found) = index.model_for(tex) {
            if let Ok(sprite) = crate::jsonmodel::bake_sprite(&zip, found, kind, tex) {
                return Response::json(sprite);
            }
        }
        let _ = &last_err;
        Response::json(format!("{{\"error\":{}}}", json::quote(&last_err)))
    }
}


// ---------------------------------------------------------------------------
// 贴图 → 方块模型 的反向索引
// 方块列表是按贴图列的，模型名经常对不上（如 acacia_door_bottom ↔ acacia_door_bottom_left），
// 所以扫描一遍所有方块模型，建立反查表并缓存。
// ---------------------------------------------------------------------------

pub struct TextureIndex {
    map: std::collections::HashMap<String, String>,
}

impl TextureIndex {
    pub fn build(zip: &crate::zip::ZipArchive) -> Self {
        let mut map: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        for entry in zip.list("assets/minecraft/models/block/") {
            if !entry.ends_with(".json") {
                continue;
            }
            let Ok(bytes) = zip.read(&entry) else { continue };
            let Ok(value) = crate::json::parse(&String::from_utf8_lossy(&bytes)) else { continue };
            let Some(crate::json::Value::Object(textures)) = value.get("textures") else { continue };
            let id = entry
                .trim_start_matches("assets/minecraft/models/")
                .trim_end_matches(".json")
                .to_string();
            for (_k, v) in textures {
                let Some(raw) = v.as_str() else { continue };
                if raw.starts_with('#') {
                    continue;
                }
                let cleaned = raw.strip_prefix("minecraft:").unwrap_or(raw);
                let tex = format!("assets/minecraft/textures/{cleaned}.png");
                // 优先选「文件名与贴图名相同」的模型（acacia_door_bottom.png → acacia_door_bottom_left 仍不是同名，
                // 但至少比按长度挑更可控）；否则保留更短的那个。
                let stem = tex
                    .rsplit('/')
                    .next()
                    .unwrap_or("")
                    .trim_end_matches(".png")
                    .to_string();
                let model_stem = id.rsplit('/').next().unwrap_or("").to_string();
                let score = if model_stem.starts_with(&stem) { 0usize } else { 1 + stem.len() };
                // 打分：完全同名最佳；其次「以贴图名开头」且长度最接近；其余最差。
                // 之前只看长度，会把 oak_trapdoor 认成 dark_oak_trapdoor。
                let rank = |model_id: &str| -> usize {
                    let ms = model_id.rsplit('/').next().unwrap_or("");
                    if ms == stem {
                        0
                    } else if ms.starts_with(&stem) {
                        1 + (ms.len() - stem.len())
                    } else {
                        1000 + ms.len()
                    }
                };
                let new_rank = rank(&id);
                map.entry(tex)
                    .and_modify(|prev: &mut String| {
                        if new_rank < rank(prev) {
                            *prev = id.clone();
                        }
                    })
                    .or_insert_with(|| id.clone());
            }
        }
        Self { map }
    }

    pub fn model_for(&self, texture: &str) -> Option<&String> {
        self.map.get(texture)
    }
}

static TEXTURE_INDEX: std::sync::Mutex<Option<(std::path::PathBuf, std::sync::Arc<TextureIndex>)>> =
    std::sync::Mutex::new(None);

/// 取当前 jar 的贴图索引（带缓存，jar 变了重建）。
pub(crate) fn index_for(jar: &std::path::Path, zip: &crate::zip::ZipArchive) -> std::sync::Arc<TextureIndex> {
    texture_index(jar, zip)
}

fn texture_index(jar: &std::path::Path, zip: &crate::zip::ZipArchive) -> std::sync::Arc<TextureIndex> {
    let mut guard = TEXTURE_INDEX.lock().unwrap();
    if let Some((cached, index)) = guard.as_ref() {
        if cached == jar {
            return std::sync::Arc::clone(index);
        }
    }
    let index = std::sync::Arc::new(TextureIndex::build(zip));
    *guard = Some((jar.to_path_buf(), std::sync::Arc::clone(&index)));
    index
}




