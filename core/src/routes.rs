//! API 路由：把 http 的请求映射到各模块。只做编排，不含业务细节。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::baker;
use crate::config::{Config, Instance};
use crate::http::{self, Request, Response};
use crate::json;
use crate::models::{self, ModelStore};
use crate::pack::{self, PackMeta};
use crate::zip::ZipArchive;

pub struct App {
    pub config: Config,
    /// 可运行时替换（用户手动改游戏目录后要重新发现实例）
    pub instances: Mutex<Vec<Instance>>,
    pub current: Mutex<usize>,
    pub java: String,
    /// 用户通过文件对话框打开的外部 jar（非空时优先作为数据源）
    pub external: Mutex<Option<crate::open_source::External>>,
    /// true 时静态资源从磁盘读取（开发用），false 用内嵌资源（发布用）
    pub dev_mode: bool,
    state: Mutex<Caches>,
}

#[derive(Default)]
struct Caches {
    packs: Vec<(PathBuf, ZipArchive)>,
    store: Option<ModelStore>,
    meta: Option<PackMeta>,
}

impl App {
    pub fn new(config: Config) -> Self {
        let instances = crate::config::discover(&config);
        let current = instances
            .iter()
            .position(|i| i.id == config.default_instance)
            .or_else(|| instances.iter().position(|i| i.has_mods))
            .unwrap_or(0);
        let java = baker::find_java(&config.java);
        Self {
            config,
            instances: Mutex::new(instances),
            current: Mutex::new(current),
            java,
            external: Mutex::new(None),
            dev_mode: false,
            state: Mutex::new(Caches::default()),
        }
    }

    pub fn instance(&self) -> Option<Instance> {
        let list = self.instances.lock().unwrap();
        let idx = *self.current.lock().unwrap();
        list.get(idx).cloned()
    }

    /// 重新从当前 minecraftRoot 发现实例，并尽量保持已选中的那个。
    pub fn rediscover(&self) -> Vec<Instance> {
        let before = self.instance().map(|i| i.id);
        let found = crate::config::discover(&self.config);
        let idx = before
            .and_then(|id| found.iter().position(|i| i.id == id))
            .or_else(|| found.iter().position(|i| i.id == self.config.default_instance))
            .or_else(|| found.iter().position(|i| i.has_mods))
            .unwrap_or(0);
        *self.current.lock().unwrap() = idx;
        *self.instances.lock().unwrap() = found.clone();
        found
    }

    /// 打开（并缓存）某个 jar。
    fn open_zip(&self, path: &PathBuf) -> Result<ZipArchive, String> {
        let mut guard = self.state.lock().unwrap();
        if let Some((_, z)) = guard.packs.iter().find(|(p, _)| p == path) {
            // ZipArchive 不可 Clone，命中缓存时重新打开代价很低，这里直接新开
            return ZipArchive::open(path);
        }
        let z = ZipArchive::open(path)?;
        guard.packs.push((path.clone(), ZipArchive::open(path)?));
        Ok(z)
    }

    /// 当前资源包格式元信息（routes_ext 里的批量保存也会用）。
    pub(crate) fn pack_meta(&self) -> PackMeta {
        self.state.lock().unwrap().meta.clone().unwrap_or_default()
    }

    /// 加载模型库与版本元信息（原版接口与批量接口都会用到）。
    pub(crate) fn store(&self, jar: &PathBuf) -> Result<(), String> {
        let mut guard = self.state.lock().unwrap();
        if guard.store.is_some() {
            return Ok(());
        }
        let path = self.config.root.join(&self.config.vanilla_models);
        let store = ModelStore::load(&path)?;
        // 版本信息：jar 里的 version.json
        let zip = ZipArchive::open(jar)?;
        guard.meta = zip
            .read("version.json")
            .ok()
            .map(|b| PackMeta::from_version_json(&String::from_utf8_lossy(&b)));
        guard.store = Some(store);
        Ok(())
    }

    pub fn handle(&self, req: &Request) -> Response {
        match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/api/config") => self.config_json(),
            ("GET", "/api/mobs") => self.mobs_json(),
            ("GET", "/api/model") => self.model_json(req),
            ("GET", "/api/texture") => self.texture(req),
            ("POST", "/api/save") => self.save(req),
            ("POST", "/api/revert") => self.revert(req),
            ("GET", "/api/overrides") => self.overrides(),
            ("POST", "/api/instance") => self.switch_instance(req),
            ("POST", "/api/pick") => self.pick_file(),
            ("POST", "/api/picksave") => self.pick_save_path(req),
            ("POST", "/api/save-as") => self.save_as(req),
            ("POST", "/api/gamedir") => self.set_game_dir(req),
            ("POST", "/api/pickdir") => self.pick_dir(),
            ("GET", "/api/modlist") => self.mod_list(),
            ("GET", "/api/catalog") => self.catalog(req),
            ("GET", "/api/jsonmodel") => self.json_model(req),
            ("POST", "/api/open-upload") => self.open_upload(req),
            ("GET", "/api/download-jar") => self.download_jar(req),
            ("POST", "/api/open") => self.open_jar(req),
            ("POST", "/api/close") => self.close_external(),
            ("GET", "/api/history") => self.history_json(),
            ("POST", "/api/history/clear") => self.clear_history(),
            ("POST", "/api/writeback") => self.writeback(req),
            ("POST", "/api/writeback-batch") => self.writeback_batch(req),
            ("POST", "/api/save-batch") => self.save_batch(req),
            ("POST", "/api/export") => self.export(req),
            ("POST", "/api/export-batch") => self.export_batch(req),
            ("GET", p) if p.starts_with("/locales/") => {
                if !self.dev_mode {
                    if let Some(asset) = crate::assets::lookup(p) {
                        return Response::new(200, asset.content_type, asset.bytes.to_vec());
                    }
                }
                http::serve_file(&self.config.root, p.trim_start_matches('/'))
            }
            ("GET", p) => {
                // 单文件模式：先查内嵌资源；开发时可用 --dev 回落到磁盘
                if !self.dev_mode {
                    if let Some(asset) = crate::assets::lookup(p) {
                        return Response::new(200, asset.content_type, asset.bytes.to_vec());
                    }
                }
                let rel = if p == "/" { "index.html" } else { p };
                http::serve_file(&self.config.root.join("web"), rel)
            }
            _ => Response::not_found(),
        }
    }

    fn config_json(&self) -> Response {
        let snapshot = self.instances.lock().unwrap().clone();
        let items: Vec<String> = snapshot
            .iter()
            .map(|i| {
                format!(
                    "{{\"id\":{},\"jar\":{},\"hasMods\":{},\"packDir\":{}}}",
                    json::quote(&i.id),
                    json::quote(&i.jar_name),
                    i.has_mods,
                    json::quote(&i.pack_dir.to_string_lossy())
                )
            })
            .collect();
        let current = self.instance().map(|i| json::quote(&i.id)).unwrap_or("null".into());
        Response::json(format!(
            "{{\"instances\":[{}],\"current\":{},\"packName\":{},\"port\":{},\"java\":{},\"minecraftRoot\":{},\"build\":{}}}",
            items.join(","),
            current,
            json::quote(&self.config.pack_name),
            self.config.port,
            json::quote(&self.java),
            json::quote(&self.config.minecraft_root),
            json::quote(crate::BUILD_ID)
        ))
    }

    fn mobs_json(&self) -> Response {
        // 打开了外部 jar 时，只列它自己的模型，避免和实例里的模组混在一起
        {
            let guard = self.external.lock().unwrap();
            // 外部 jar 没有实体模型时（纯物品模组），跳过它并回退到实例列表，
            // 否则用户切到「生物」会看到一片空白。
            if let Some(ext) = guard.as_ref().filter(|e| !e.mobs().is_empty()) {
                let items: Vec<String> = ext.mobs().iter().map(mob_json).collect();
                return Response::json(format!(
                    "{{\"vanilla\":[],\"mods\":[{}],\"source\":\"external\",\"label\":{},\"version\":{},\"packFormat\":{}}}",
                    items.join(","),
                    json::quote(&ext.label()),
                    json::quote(ext.version.as_deref().unwrap_or("")),
                    ext.pack_format.unwrap_or(0)
                ));
            }
        }
        let Some(inst) = self.instance() else {
            return Response::json("{\"error\":\"no instance\",\"vanilla\":[],\"mods\":[]}".into());
        };
        if let Err(e) = self.store(&inst.jar) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&e)));
        }
        let guard = self.state.lock().unwrap();
        let Some(store) = guard.store.as_ref() else {
            return Response::json("{\"error\":\"no models\",\"vanilla\":[],\"mods\":[]}".into());
        };
        let keys: Vec<String> = store.keys().cloned().collect();
        let meta = guard.meta.clone().unwrap_or_default();
        drop(guard);

        let textures = match ZipArchive::open(&inst.jar) {
            Ok(z) => z
                .list(models::ENTITY_TEX_PREFIX)
                .into_iter()
                .filter(|n| n.ends_with(".png"))
                .collect(),
            Err(_) => Vec::new(),
        };
        let mobs = models::build_mobs(&keys, &textures);
        let items: Vec<String> = mobs.iter().map(mob_json).collect();

        // 模组生物：扫描模组目录，模型类与纹理按名字配对（几何在选中时才烘焙）
        let mut mod_items: Vec<String> = Vec::new();
        for jar in crate::mods::list_jars(&inst.mods_dir) {
            let Some(info) = crate::mods::scan(&jar) else {
                continue;
            };
            for m in crate::mods::build_mobs(&info) {
                mod_items.push(mob_json(&m));
            }
        }

        Response::json(format!(
            "{{\"vanilla\":[{}],\"mods\":[{}],\"version\":{},\"packFormat\":{}}}",
            items.join(","),
            mod_items.join(","),
            json::quote(&meta.version),
            meta.resource_major.unwrap_or(0)
        ))
    }

    fn model_json(&self, req: &Request) -> Response {
        let Some(key) = req.param("key") else {
            return Response::text(400, "missing key");
        };
        // 打开了外部 jar 时，模型只从它里面取
        if self.external.lock().unwrap().is_some() {
            return match self.model_json_text(key) {
                Some(text) => Response::json(text),
                None => Response::text(404, "model not found"),
            };
        }
        let Some(inst) = self.instance() else {
            return Response::not_found();
        };
        if let Err(e) = self.store(&inst.jar) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&e)));
        }
        let guard = self.state.lock().unwrap();
        let vanilla_slice = guard.store.as_ref().and_then(|s| s.slice(key).map(str::to_string));
        drop(guard);
        if let Some(text) = vanilla_slice {
            return Response::json(text);
        }

        // 不是原版模型：按 类名#方法 的形式去模组里找，首次访问时烘焙
        let Some((class, _layer)) = key.split_once('#') else {
            return Response::text(404, "model not found");
        };
        let Some(inst) = self.instance() else {
            return Response::not_found();
        };
        for jar in crate::mods::list_jars(&inst.mods_dir) {
            let Some(info) = crate::mods::scan(&jar) else {
                continue;
            };
            if !info.model_classes.iter().any(|c| c == class) {
                continue;
            }
            let cp = self.config.root.join(&self.config.classpath_file);
            let baked = match crate::mods::ensure_baked(&self.config.root, &self.java, &cp, &info) {
                Ok(p) => p,
                Err(e) => return Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
            };
            let Ok(text) = std::fs::read_to_string(&baked) else {
                continue;
            };
            if let Some(slice) = crate::mods::slice_model_loose(&text, key) {
                return Response::json(slice);
            }
        }
        Response::text(404, "model not found")
    }

    /// 原版模型切片（外部源未打开时使用）。
    pub(crate) fn vanilla_slice(&self, key: &str) -> Option<String> {
        let inst = self.instance()?;
        self.store(&inst.jar).ok()?;
        let guard = self.state.lock().unwrap();
        guard.store.as_ref()?.slice(key).map(str::to_string)
    }

    fn texture(&self, req: &Request) -> Response {
        let Some(rel) = req.param("path") else {
            return Response::text(400, "missing path");
        };
        let src = req.param("src").unwrap_or("vanilla");
        let Some(inst) = self.instance() else {
            return Response::not_found();
        };

        if let Some(bytes) = pack::read_override(&inst.pack_dir, rel) {
            return Response::new(200, "image/png", bytes).with_header("x-source", "pack");
        }
        if let Some(jar) = src.strip_prefix("mod:") {
            if let Ok(z) = ZipArchive::open(std::path::Path::new(jar)) {
                if let Ok(bytes) = z.read(rel) {
                    return Response::new(200, "image/png", bytes).with_header("x-source", "mod");
                }
            }
        }
        if let Ok(z) = ZipArchive::open(&inst.jar) {
            if let Ok(bytes) = z.read(rel) {
                return Response::new(200, "image/png", bytes).with_header("x-source", "vanilla");
            }
        }
        Response::not_found()
    }

    fn save(&self, req: &Request) -> Response {
        let Some(inst) = self.instance() else {
            return Response::text(400, "no instance");
        };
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
        let Some(bytes) = base64_decode(b64) else {
            return Response::text(400, "bad base64");
        };

        if let Err(e) = self.store(&inst.jar) {
            return Response::json(format!("{{\"error\":{}}}", json::quote(&e)));
        }
        let meta = self.state.lock().unwrap().meta.clone().unwrap_or_default();
        match pack::write_texture(&inst.pack_dir, path, &bytes, &meta) {
            Ok(file) => Response::json(format!("{{\"ok\":true,\"file\":{}}}", json::quote(&file.to_string_lossy()))),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    fn revert(&self, req: &Request) -> Response {
        let Some(inst) = self.instance() else {
            return Response::text(400, "no instance");
        };
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let Some(path) = body.get("path").and_then(|v| v.as_str()) else {
            return Response::text(400, "missing path");
        };
        match pack::remove_texture(&inst.pack_dir, path) {
            Ok(()) => Response::json("{\"ok\":true}".into()),
            Err(e) => Response::json(format!("{{\"error\":{}}}", json::quote(&e))),
        }
    }

    fn overrides(&self) -> Response {
        let Some(inst) = self.instance() else {
            return Response::json("{\"files\":[]}".into());
        };
        let files: Vec<String> = pack::list_overrides(&inst.pack_dir)
            .iter()
            .map(|f| json::quote(f))
            .collect();
        Response::json(format!("{{\"files\":[{}]}}", files.join(",")))
    }

    fn switch_instance(&self, req: &Request) -> Response {
        let Ok(body) = json::parse(&String::from_utf8_lossy(&req.body)) else {
            return Response::text(400, "bad json");
        };
        let Some(id) = body.get("id").and_then(|v| v.as_str()) else {
            return Response::text(400, "missing id");
        };
        let position = { self.instances.lock().unwrap().iter().position(|i| i.id == id) };
        match position {
            Some(idx) => Response::json(format!("{{\"ok\":true,\"current\":{}}}", json::quote(id))),
            None => Response::json(format!("{{\"error\":{}}}", json::quote("未知实例"))),
        }
    }
}

fn mob_json(m: &models::Mob) -> String {
    let texs: Vec<String> = m
        .textures
        .iter()
        .map(|t| {
            format!(
                "{{\"path\":{},\"src\":{},\"label\":{},\"score\":{}}}",
                json::quote(&t.path),
                json::quote(&t.src),
                json::quote(&t.label),
                t.score
            )
        })
        .collect();
    let layers: Vec<String> = m.layers.iter().map(|l| json::quote(l)).collect();
    format!(
        "{{\"id\":{},\"name\":{},\"kind\":{},\"layers\":[{}],\"mainLayer\":{},\"textures\":[{}]}}",
        json::quote(&m.id),
        json::quote(&m.name),
        json::quote(m.kind),
        layers.join(","),
        json::quote(&m.main_layer),
        texs.join(",")
    )
}

/// 标准 base64 解码（PNG dataURL 用）。
pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => continue,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_base64_png_header() {
        let bytes = base64_decode("iVBORw0KGgo=").unwrap();
        assert_eq!(&bytes[..4], &[0x89, b'P', b'N', b'G']);
    }

    #[test]
    fn builds_config_json_without_instance() {
        let mut cfg = Config::load(std::path::Path::new("."));
        cfg.minecraft_root = "Z:\\nope".into();
        let app = App::new(cfg);
        let res = app.config_json();
        let text = String::from_utf8_lossy(&res.body).to_string();
        assert!(text.contains("\"instances\":[]"));
        assert!(text.contains("\"current\":null"));
    }
}



















