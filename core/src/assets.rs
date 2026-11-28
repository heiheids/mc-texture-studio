//! 内嵌前端资源：把 web/ 与 locales/ 的静态文件烘焙进二进制，实现单 exe 免安装。
//!
//! 资源在编译期通过 include_bytes! 打入，运行时不再依赖工作目录里的 web/ 文件夹。
//! 开发时若需要改前端，改完重新编译即可；也可用 `--dev` 参数临时回落到磁盘目录。

/// 一个内嵌的静态资源。
pub struct Asset {
    pub path: &'static str,
    pub bytes: &'static [u8],
    pub content_type: &'static str,
}

macro_rules! asset {
    ($path:literal, $ct:literal) => {
        Asset {
            path: $path,
            bytes: include_bytes!(concat!("../../", $path)),
            content_type: $ct,
        }
    };
}

/// 全部内嵌资源。路径相对工程根目录，与磁盘上的位置保持一致。
pub static ASSETS: &[Asset] = &[
    asset!("web/index.html", "text/html; charset=utf-8"),
    asset!("web/style.css", "text/css; charset=utf-8"),
    asset!("web/icon.svg", "image/svg+xml"),
    asset!("web/js/main.js", "text/javascript; charset=utf-8"),
    asset!("web/js/viewer.js", "text/javascript; charset=utf-8"),
    asset!("web/js/editor.js", "text/javascript; charset=utf-8"),
    asset!("web/js/animation.js", "text/javascript; charset=utf-8"),
    asset!("web/js/palette.js", "text/javascript; charset=utf-8"),
    asset!("web/js/i18n.js", "text/javascript; charset=utf-8"),
    asset!("web/js/source.js", "text/javascript; charset=utf-8"),
    asset!("web/vendor/three.module.js", "text/javascript; charset=utf-8"),
    asset!("locales/zh-CN.json", "application/json; charset=utf-8"),
    asset!("locales/en-US.json", "application/json; charset=utf-8"),
];

/// 按请求路径查内嵌资源。`/` 映射到 index.html。
pub fn lookup(request_path: &str) -> Option<&'static Asset> {
    let rel = request_path.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };

    // 前端文件在 web/ 下；语言包在 locales/ 下（请求路径已带 locales/ 前缀）
    if let Some(found) = ASSETS.iter().find(|a| a.path == format!("web/{rel}")) {
        return Some(found);
    }
    ASSETS.iter().find(|a| a.path == rel)
}

/// 内嵌资源总字节数，界面上可显示「已内嵌 N 个资源」。
pub fn total_bytes() -> usize {
    ASSETS.iter().map(|a| a.bytes.len()).sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_is_reachable_from_root() {
        let a = lookup("/").expect("根路径应能取到 index.html");
        assert_eq!(a.path, "web/index.html");
        assert!(a.bytes.starts_with(b"<!DOCTYPE html>"));
    }

    #[test]
    fn serves_js_and_vendor() {
        assert!(lookup("/js/main.js").is_some());
        assert!(lookup("/vendor/three.module.js").is_some());
        let three = lookup("/vendor/three.module.js").unwrap();
        assert!(three.bytes.len() > 500_000, "three.js 应被打入");
    }

    #[test]
    fn serves_locales() {
        let zh = lookup("/locales/zh-CN.json").expect("中文语言包应内嵌");
        assert!(std::str::from_utf8(zh.bytes).unwrap().contains("\"ui\""));
    }

    #[test]
    fn unknown_path_is_none() {
        assert!(lookup("/nope.js").is_none());
        assert!(lookup("/../secret").is_none());
    }

    #[test]
    fn content_types_are_set() {
        for a in ASSETS {
            assert!(!a.content_type.is_empty(), "{} 缺少 content-type", a.path);
        }
        assert!(total_bytes() > 1_000_000, "应内嵌 three.js 等大文件");
    }
}
