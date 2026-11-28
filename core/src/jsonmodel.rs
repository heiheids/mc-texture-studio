//! 方块/物品的 JSON 模型 → 本工具的层几何格式。
//!
//! Java 版的方块与物品模型是 JSON（`assets/minecraft/models/{block,item}/*.json`），
//! 结构是 `elements[].from/to` + `faces.<方向>.uv`，坐标是 0..16 的方块空间。
//! 这里把它转成和生物模型相同的 `{tex:[w,h], root:{pose, cubes}}`，
//! 于是前端的三维装配、点选、UV 叠加都能直接复用。

use std::collections::BTreeMap;

use crate::json::{self, Value};
use crate::zip::ZipArchive;

/// 方块空间 → 生物模型空间（y 向下、脚底在 y=24）的换算。
fn to_model_space(x: f64, y: f64, z: f64) -> (f64, f64, f64) {
    (x, 24.0 - y, -z)
}

/// 从 PNG 头读尺寸。
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 24 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((w, h))
}

/// 纹理引用 → jar 内路径。带命名空间时严格按该命名空间拼，
/// 否则模组方块（如 jiangshidao:block/bronze_bell）会拼成 minecraft 下而取不到图。
fn tex_asset_path(raw: &str) -> String {
    let s = raw.trim();
    match s.split_once(':') {
        Some((ns, rest)) => format!("assets/{ns}/textures/{rest}.png"),
        None => format!("assets/minecraft/textures/{s}.png"),
    }
}

/// 模型里用到的纹理引用 → 实际纹理路径列表（去重、保序）。
fn texture_candidates(textures: &BTreeMap<String, Value>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (_k, v) in textures {
        let Some(raw) = v.as_str() else { continue };
        if raw.starts_with('#') {
            continue;
        }
        let path = tex_asset_path(raw);
        if !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

/// 把 `#key` 形式的引用解析成真正的纹理路径。
fn resolve_texture(textures: &BTreeMap<String, Value>, face_ref: &str) -> Option<String> {
    let mut name = face_ref.trim_start_matches('#').to_string();
    for _ in 0..8 {
        let value = textures.get(&name)?.as_str()?;
        if let Some(next) = value.strip_prefix('#') {
            name = next.to_string();
            continue;
        }
        return Some(tex_asset_path(value));
    }
    None
}

/// 沿 parent 链收集 elements 与 textures（子级优先）。
fn collect_model(zip: &ZipArchive, id: &str, kind: &str) -> Result<(Vec<Value>, BTreeMap<String, Value>), String> {
    let mut elements: Option<Vec<Value>> = None;
    let mut textures: BTreeMap<String, Value> = BTreeMap::new();
    let mut current = Some(id.to_string());
    let mut depth = 0;

    while let Some(model_id) = current {
        depth += 1;
        if depth > 16 {
            return Err("模型 parent 链过深".into());
        }
        // 命名空间：minecraft 可省略；模组物品会是 <ns>:<path>
        let (ns, cleaned) = match model_id.split_once(':') {
            Some((ns, rest)) => (ns.to_string(), rest.to_string()),
            None => ("minecraft".to_string(), model_id.clone()),
        };
        // parent 引用通常自带目录（如 block/cube），只有最外层的名字需要补 kind 目录
        let path = if cleaned.contains('/') {
            format!("assets/{ns}/models/{cleaned}.json")
        } else {
            format!("assets/{ns}/models/{kind}/{cleaned}.json")
        };
        let Ok(bytes) = zip.read(&path) else {
            break; // 没有这个文件（例如 builtin/entity），到此为止
        };
        let Ok(value) = json::parse(&String::from_utf8_lossy(&bytes)) else {
            break;
        };
        if elements.is_none() {
            if let Some(Value::Array(items)) = value.get("elements") {
                if !items.is_empty() {
                    elements = Some(items.clone());
                }
            }
        }
        if let Some(Value::Object(map)) = value.get("textures") {
            for (k, v) in map {
                textures.entry(k.clone()).or_insert_with(|| v.clone());
            }
        }
        current = value.get("parent").and_then(|v| v.as_str()).map(str::to_string);
    }

    Ok((elements.unwrap_or_default(), textures))
}

/// 元素旋转：绕 origin 的某个轴转动 angle 度。
fn rotate(p: (f64, f64, f64), origin: [f64; 3], axis: &str, angle: f64) -> (f64, f64, f64) {
    let (mut x, mut y, mut z) = (p.0 - origin[0], p.1 - origin[1], p.2 - origin[2]);
    let rad = angle.to_radians();
    let (s, c) = (rad.sin(), rad.cos());
    match axis {
        "x" => {
            let ny = y * c - z * s;
            let nz = y * s + z * c;
            y = ny;
            z = nz;
        }
        "y" => {
            let nx = x * c + z * s;
            let nz = -x * s + z * c;
            x = nx;
            z = nz;
        }
        _ => {
            let nx = x * c - y * s;
            let ny = x * s + y * c;
            x = nx;
            y = ny;
        }
    }
    (x + origin[0], y + origin[1], z + origin[2])
}

/// 一个方块模型烘焙成层几何 JSON 字符串。
pub fn bake(zip: &ZipArchive, id: &str, kind: &str, texture_path: &str) -> Result<String, String> {
    let (elements, textures) = collect_model(zip, id, kind)?;
    if elements.is_empty() {
        return Err(format!("模型 {id} 没有 elements（可能是内置/实体模型）"));
    }

    let (tw, th) = zip
        .read(texture_path)
        .ok()
        .and_then(|b| png_size(&b))
        .unwrap_or((16, 16));

    let mut cubes: Vec<String> = Vec::new();
    // 记录模型实际引用的贴图集合：多贴图模型只显示与选中贴图匹配的面，
    // 这个信息要回传前端，避免用户以为模型缺面。
    let mut used_textures: Vec<String> = Vec::new();

    for element in &elements {
        let nums = |key: &str| -> Option<[f64; 3]> {
            let Value::Array(a) = element.get(key)? else { return None };
            if a.len() != 3 {
                return None;
            }
            Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
        };
        let (Some(from), Some(to)) = (nums("from"), nums("to")) else { continue };

        // 少数元素带旋转
        let rot = element.get("rotation").and_then(|r| {
            let Value::Array(o) = r.get("origin")? else { return None };
            let axis = r.get("axis")?.as_str()?;
            let angle = r.get("angle")?.as_f64()?;
            Some(([o[0].as_f64()?, o[1].as_f64()?, o[2].as_f64()?], axis.to_string(), angle))
        });
        let place = |p: (f64, f64, f64)| -> (f64, f64, f64) {
            let p = match &rot {
                Some((origin, axis, angle)) => rotate(p, *origin, axis, *angle),
                None => p,
            };
            to_model_space(p.0, p.1, p.2)
        };

        let Some(Value::Object(faces)) = element.get("faces") else { continue };

        for (dir, face) in faces {
            let uv = match face.get("uv") {
                Some(Value::Array(a)) if a.len() == 4 => [
                    a[0].as_f64().unwrap_or(0.0),
                    a[1].as_f64().unwrap_or(0.0),
                    a[2].as_f64().unwrap_or(16.0),
                    a[3].as_f64().unwrap_or(16.0),
                ],
                _ => [0.0, 0.0, 16.0, 16.0],
            };
            // 只使用与所选贴图匹配的面；没有纹理引用的面按通用处理
            if let Some(reference) = face.get("texture").and_then(|v| v.as_str()) {
                let resolved = resolve_texture(&textures, reference);
                let all = texture_candidates(&textures);
                let matched = resolved.as_deref() == Some(texture_path) || all.len() <= 1;
                if let Some(p) = &resolved {
                    if !used_textures.contains(p) {
                        used_textures.push(p.clone());
                    }
                }
                if !matched {
                    continue;
                }
            }

            let (x1, y1, z1) = (from[0], from[1], from[2]);
            let (x2, y2, z2) = (to[0], to[1], to[2]);

            // (位置, uv 角) —— uv 以 16 为分母归一化
            let corner = |p: (f64, f64, f64), u: f64, v: f64| -> (f64, f64, f64, f64, f64) {
                let (mx, my, mz) = place(p);
                (mx, my, mz, u / tw as f64, v / th as f64)
            };
            let (u1, v1, u2, v2) = (uv[0], uv[1], uv[2], uv[3]);

            let quad: Vec<(f64, f64, f64, f64, f64)> = match dir.as_str() {
                "down" => vec![
                    corner((x1, y1, z2), u1, v1),
                    corner((x1, y1, z1), u1, v2),
                    corner((x2, y1, z1), u2, v2),
                    corner((x2, y1, z2), u2, v1),
                ],
                "up" => vec![
                    corner((x1, y2, z1), u1, v2),
                    corner((x1, y2, z2), u1, v1),
                    corner((x2, y2, z2), u2, v1),
                    corner((x2, y2, z1), u2, v2),
                ],
                "north" => vec![
                    corner((x1, y2, z1), u1, v1),
                    corner((x1, y1, z1), u1, v2),
                    corner((x2, y1, z1), u2, v2),
                    corner((x2, y2, z1), u2, v1),
                ],
                "south" => vec![
                    corner((x2, y2, z2), u1, v1),
                    corner((x2, y1, z2), u1, v2),
                    corner((x1, y1, z2), u2, v2),
                    corner((x1, y2, z2), u2, v1),
                ],
                "west" => vec![
                    corner((x1, y2, z2), u1, v1),
                    corner((x1, y1, z2), u1, v2),
                    corner((x1, y1, z1), u2, v2),
                    corner((x1, y2, z1), u2, v1),
                ],
                "east" => vec![
                    corner((x2, y2, z1), u1, v1),
                    corner((x2, y1, z1), u1, v2),
                    corner((x2, y1, z2), u2, v2),
                    corner((x2, y2, z2), u2, v1),
                ],
                _ => continue,
            };

            let flat: Vec<String> = quad.iter().map(|v| format!("{},{},{},{},{}", r(v.0), r(v.1), r(v.2), r(v.3), r(v.4))).collect();
            cubes.push(format!("[{}]", flat.join(",")));
        }
    }

    if cubes.is_empty() {
        return Err(format!("模型 {id} 解析后没有可用面"));
    }

    let tex_list: Vec<String> = used_textures.iter().map(|p| json::quote(p)).collect();
    Ok(format!(
        "{{\"tex\":[{},{}],\"texCount\":{},\"texList\":[{}],\"root\":{{\"pose\":[0,0,0,0,0,0,1,1,1],\"visible\":true,\"cubes\":[{}],\"children\":{{}}}}}}",
        tw,
        th,
        used_textures.len(),
        tex_list.join(","),
        cubes.join(",")
    ))
}

/// 数字格式化：去掉多余小数，保持 JSON 精简。
fn r(v: f64) -> String {
    if (v - v.round()).abs() < 1e-6 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{v:.4}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}



/// 纯贴图模型（item/generated、item/handheld 等没有 elements 的物品）→ 平面预览。
///
/// 这类物品在 jar 里只有 textures（layer0…layer4），本质是一张竖立的薄片。
/// 这里合成一张 16×16 的面片，按 layer 顺序分层，UV 取满整张贴图，
/// 于是「预览」和「绘制」与 3D 物品完全一致。
pub fn bake_sprite(zip: &ZipArchive, id: &str, kind: &str, fallback_tex: &str) -> Result<String, String> {
    let (_elements, textures) = collect_model(zip, id, kind)?;
    // 注意：这里不能因为 textures 为空就直接失败。
    // 物品有时在模型链里查不到贴图引用，需要靠调用方给的 fallback_tex 兜底。

    // 按 layer0..layer4 顺序收集，没有编号的排在后面
    let mut entries: Vec<(String, String)> = Vec::new();
    for (key, value) in &textures {
        if key == "particle" {
            continue;
        }
        let Some(raw) = value.as_str() else { continue };
        if raw.starts_with('#') {
            continue;
        }
        entries.push((key.clone(), tex_asset_path(raw)));
    }
    // 模型里没有贴图引用时，直接用调用方给的贴图（界面上选中的那张），
    // 保证「任何物品都能预览」这一条成立。
    if entries.is_empty() {
        if fallback_tex.is_empty() {
            return Err(format!("模型 {id} 没有可用的贴图引用"));
        }
        entries.push(("layer0".to_string(), fallback_tex.to_string()));
    }
    entries.sort_by_key(|(k, _)| {
        let n = k.trim_start_matches("layer").parse::<u32>().unwrap_or(99);
        (n, k.clone())
    });

    // 面片竖立在原点上方，高度 16（一个方块），法线朝 +Z
    // 模型空间 y 向下：顶 y=8，底 y=24
    let (x1, x2) = (-8.0f64, 8.0f64);
    let (y1, y2) = (8.0f64, 24.0f64);

    let mut layers: Vec<String> = Vec::new();
    for (idx, (key, tex)) in entries.iter().enumerate() {
        let (w, h) = zip
            .read(tex)
            .ok()
            .and_then(|b| png_size(&b))
            .unwrap_or((16, 16));
        // 每层往前挪一点点，避免共面闪烁
        let z = -(idx as f64) * 0.01;

        // UV：贴图左上角为 (0,0)，我们的约定里 v 直接对应贴图像素行
        // 一个面片的四个角，按「左下 → 右下 → 右上 → 左上」排列，
        // UV 取满整张贴图。注意必须是**一个** 20 元素的扁平数组，
        // 不能写成 4 个独立的小数组，否则前端解析不出多边形。
        let poly = format!(
            "[{},{},{},0,0,{},{},{},1,0,{},{},{},1,1,{},{},{},0,1]",
            r(x1), r(y1), r(z),
            r(x2), r(y1), r(z),
            r(x2), r(y2), r(z),
            r(x1), r(y2), r(z),
        );
        // cubes[i] 是「多边形列表」，所以这里只需要再包一层
        let cube = format!("[{poly}]");

        layers.push(format!(
            "{{\"texture\":{},\"tex\":[{},{}],\"layer\":{},\"root\":{{\"pose\":[0,0,0,0,0,0,1,1,1],\"visible\":true,\"cubes\":[{}],\"children\":{{}}}}}}",
            json::quote(tex),
            w,
            h,
            json::quote(key),
            cube
        ));
    }

    Ok(format!(
        "{{\"modelId\":{},\"sprite\":true,\"layerCount\":{},\"layers\":[{}]}}",
        json::quote(id),
        layers.len(),
        layers.join(",")
    ))
}

/// 多图层烘焙：把每个面按它引用的贴图分组，每张贴图一层。
/// 返回 JSON：{"modelId":..,"layers":[{"texture":..,"tex":[w,h],"root":{..}}]}
pub fn bake_layers(zip: &ZipArchive, id: &str, kind: &str) -> Result<String, String> {
    let (elements, textures) = collect_model(zip, id, kind)?;
    if elements.is_empty() {
        return Err(format!("模型 {id} 没有 elements"));
    }

    // 贴图路径 → 该层的面
    let mut groups: Vec<(String, (u32, u32), Vec<String>)> = Vec::new();
    let mut size_cache: BTreeMap<String, (u32, u32)> = BTreeMap::new();

    for element in &elements {
        let nums = |key: &str| -> Option<[f64; 3]> {
            let Value::Array(a) = element.get(key)? else { return None };
            if a.len() != 3 { return None; }
            Some([a[0].as_f64()?, a[1].as_f64()?, a[2].as_f64()?])
        };
        let (Some(from), Some(to)) = (nums("from"), nums("to")) else { continue };

        let rot = element.get("rotation").and_then(|r| {
            let Value::Array(o) = r.get("origin")? else { return None };
            Some((
                [o[0].as_f64()?, o[1].as_f64()?, o[2].as_f64()?],
                r.get("axis")?.as_str()?.to_string(),
                r.get("angle")?.as_f64()?,
            ))
        });
        let place = |p: (f64, f64, f64)| -> (f64, f64, f64) {
            let p = match &rot {
                Some((origin, axis, angle)) => rotate(p, *origin, axis, *angle),
                None => p,
            };
            to_model_space(p.0, p.1, p.2)
        };

        let Some(Value::Object(faces)) = element.get("faces") else { continue };

        for (dir, face) in faces {
            let reference = face.get("texture").and_then(|v| v.as_str()).unwrap_or("");
            let Some(tex_path) = resolve_texture(&textures, reference) else { continue };

            let uv = match face.get("uv") {
                Some(Value::Array(a)) if a.len() == 4 => [
                    a[0].as_f64().unwrap_or(0.0),
                    a[1].as_f64().unwrap_or(0.0),
                    a[2].as_f64().unwrap_or(16.0),
                    a[3].as_f64().unwrap_or(16.0),
                ],
                _ => [0.0, 0.0, 16.0, 16.0],
            };

            let (tw, th) = *size_cache
                .entry(tex_path.clone())
                .or_insert_with(|| zip.read(&tex_path).ok().and_then(|b| png_size(&b)).unwrap_or((16, 16)));

            let (x1, y1, z1) = (from[0], from[1], from[2]);
            let (x2, y2, z2) = (to[0], to[1], to[2]);
            let (u1, v1, u2, v2) = (uv[0], uv[1], uv[2], uv[3]);

            let corner = |p: (f64, f64, f64), u: f64, v: f64| -> String {
                let (mx, my, mz) = place(p);
                format!(
                    "{},{},{},{},{}",
                    r(mx), r(my), r(mz), r(u / 16.0), r(v / 16.0)
                )
            };

            let quad: Vec<String> = match dir.as_str() {
                "down" => vec![
                    corner((x1, y1, z2), u1, v1), corner((x1, y1, z1), u1, v2),
                    corner((x2, y1, z1), u2, v2), corner((x2, y1, z2), u2, v1),
                ],
                "up" => vec![
                    corner((x1, y2, z1), u1, v2), corner((x1, y2, z2), u1, v1),
                    corner((x2, y2, z2), u2, v1), corner((x2, y2, z1), u2, v2),
                ],
                "north" => vec![
                    corner((x1, y2, z1), u1, v1), corner((x1, y1, z1), u1, v2),
                    corner((x2, y1, z1), u2, v2), corner((x2, y2, z1), u2, v1),
                ],
                "south" => vec![
                    corner((x2, y2, z2), u1, v1), corner((x2, y1, z2), u1, v2),
                    corner((x1, y1, z2), u2, v2), corner((x1, y2, z2), u2, v1),
                ],
                "west" => vec![
                    corner((x1, y2, z2), u1, v1), corner((x1, y1, z2), u1, v2),
                    corner((x1, y1, z1), u2, v2), corner((x1, y2, z1), u2, v1),
                ],
                "east" => vec![
                    corner((x2, y2, z1), u1, v1), corner((x2, y1, z1), u1, v2),
                    corner((x2, y1, z2), u2, v2), corner((x2, y2, z2), u2, v1),
                ],
                _ => continue,
            };

            // 注意：cubes[i] 必须是「多边形列表」，所以这里要多包一层括号，
            // 否则前端拿到的是扁平数组，解析不出任何面（曾导致 3D 空白）。
            let polygon = format!("[[{}]]", quad.join(","));
            match groups.iter_mut().find(|(p, _, _)| *p == tex_path) {
                Some((_, _, cubes)) => cubes.push(polygon),
                None => groups.push((tex_path, (tw, th), vec![polygon])),
            }
        }
    }

    if groups.is_empty() {
        return Err(format!("模型 {id} 解析后没有可用面"));
    }

    let layers: Vec<String> = groups
        .iter()
        .map(|(tex, (w, h), cubes)| {
            format!(
                "{{\"texture\":{},\"tex\":[{},{}],\"root\":{{\"pose\":[0,0,0,0,0,0,1,1,1],\"visible\":true,\"cubes\":[{}],\"children\":{{}}}}}}",
                json::quote(tex), w, h, cubes.join(",")
            )
        })
        .collect();

    Ok(format!(
        "{{\"modelId\":{},\"layerCount\":{},\"layers\":[{}]}}",
        json::quote(id), layers.len(), layers.join(",")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_block_space_to_model_space() {
        // 方块底面 y=0 应落到模型空间 y=24（脚底）
        let (x, y, z) = to_model_space(0.0, 0.0, 0.0);
        assert_eq!((x, y, z), (0.0, 24.0, -0.0));
        // 顶面 y=16 落到 y=8
        let (_, y2, _) = to_model_space(0.0, 16.0, 0.0);
        assert_eq!(y2, 8.0);
    }

    #[test]
    fn reads_png_size() {
        let mut bytes = vec![0u8; 32];
        bytes[0..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        bytes[16..20].copy_from_slice(&64u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&32u32.to_be_bytes());
        assert_eq!(png_size(&bytes), Some((64, 32)));
        assert_eq!(png_size(b"not a png"), None);
    }

    #[test]
    fn resolves_texture_reference() {
        let mut map = BTreeMap::new();
        map.insert("all".to_string(), Value::String("#base".into()));
        map.insert("base".to_string(), Value::String("minecraft:block/oak_planks".into()));
        assert_eq!(
            resolve_texture(&map, "#all").as_deref(),
            Some("assets/minecraft/textures/block/oak_planks.png")
        );
    }

    #[test]
    fn rotates_around_origin() {
        let p = rotate((1.0, 0.0, 0.0), [0.0, 0.0, 0.0], "y", 90.0);
        assert!((p.0 - 0.0).abs() < 1e-9 && (p.2 + 1.0).abs() < 1e-9);
    }
}







