//! 极简 HTTP/1.1 服务（零第三方依赖）：静态文件 + JSON API。
//! 只处理 GET/POST，够本地工具用；每个连接一个线程，逻辑简单可读。

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub struct Request {
    pub method: String,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Request {
    pub fn param(&self, key: &str) -> Option<&str> {
        self.query.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

pub struct Response {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
    pub extra: Vec<(String, String)>,
}

impl Response {
    pub fn new(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        Self { status, content_type: content_type.to_string(), body, extra: Vec::new() }
    }

    pub fn json(body: String) -> Self {
        Self::new(200, "application/json; charset=utf-8", body.into_bytes())
    }

    pub fn text(status: u16, body: &str) -> Self {
        Self::new(status, "text/plain; charset=utf-8", body.as_bytes().to_vec())
    }

    pub fn with_header(mut self, key: &str, value: &str) -> Self {
        self.extra.push((key.to_string(), value.to_string()));
        self
    }

    pub fn not_found() -> Self {
        Self::text(404, "not found")
    }
}

/// 启动监听；`handler` 在独立线程里跑，返回 None 表示连接关闭。
pub fn serve<F>(port: u16, state: Arc<()>, handler: F) -> std::io::Result<()>
where
    F: Fn(&Request, &Arc<()>) -> Response + Send + Sync + 'static,
{
    serve_with_ready(port, state, handler, |_| {})
}

/// 与 `serve` 相同，但在端口**绑定成功之后**回调一次。
/// 打开浏览器必须等这里，否则页面会抢在服务就绪前加载。
pub fn serve_with_ready<F, R>(port: u16, state: Arc<()>, handler: F, on_ready: R) -> std::io::Result<()>
where
    F: Fn(&Request, &Arc<()>) -> Response + Send + Sync + 'static,
    R: FnOnce(u16),
{
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    let handler = Arc::new(handler);
    on_ready(actual_port);
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let handler = Arc::clone(&handler);
        let state = Arc::clone(&state);
        std::thread::spawn(move || {
            let _ = handle(stream, &*handler, &state);
        });
    }
    Ok(())
}

fn handle<F>(mut stream: TcpStream, handler: &F, state: &Arc<()>) -> std::io::Result<()>
where
    F: Fn(&Request, &Arc<()>) -> Response,
{
    let mut reader = BufReader::new(stream.try_clone()?);

    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Ok(());
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/").to_string();

    let mut content_length = 0usize;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 {
            break;
        }
        if header == "\r\n" || header == "\n" {
            break;
        }
        if let Some((key, value)) = header.split_once(':') {
            if key.eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse().unwrap_or(0);
            }
        }
    }

    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body)?;
    }

    let (path, query) = split_target(&target);
    let req = Request { method, path, query, body };
    let res = handler(&req, state);

    let reason = match res.status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        500 => "Internal Server Error",
        _ => "OK",
    };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        res.status,
        reason,
        res.content_type,
        res.body.len()
    );
    for (k, v) in &res.extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(&res.body)?;
    stream.flush()
}

fn split_target(target: &str) -> (String, Vec<(String, String)>) {
    let (path, raw_query) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };
    let mut query = Vec::new();
    for pair in raw_query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        query.push((url_decode(k), url_decode(v)));
    }
    (url_decode(path), query)
}

/// 只处理 %XX 与 '+'，足够解析本工具的查询串与中文路径。
pub fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(b) => {
                        out.push(b);
                        i += 3;
                    }
                    Err(_) => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 静态文件：限制在 base 目录内，避免路径穿越。
pub fn serve_file(base: &Path, rel: &str) -> Response {
    if rel.split('/').any(|seg| seg == ".." || seg == ".") {
        return Response::text(403, "forbidden");
    }
    let target: PathBuf = base.join(rel.trim_start_matches('/'));
    if target.is_dir() {
        return Response::not_found();
    }
    let Ok(body) = std::fs::read(&target) else {
        return Response::not_found();
    };
    let ext = target.extension().and_then(|e| e.to_str()).unwrap_or("");
    let content_type = match ext {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    };
    Response::new(200, content_type, body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_chinese_path() {
        assert_eq!(url_decode("%E6%80%AA%E7%89%A9"), "怪物");
        assert_eq!(url_decode("a+b"), "a b");
    }

    #[test]
    fn blocks_path_traversal() {
        let res = serve_file(Path::new("."), "../secret.txt");
        assert_eq!(res.status, 403);
    }

    #[test]
    fn splits_query() {
        let (p, q) = split_target("/api/model?key=a%23b");
        assert_eq!(p, "/api/model");
        assert_eq!(q[0].1, "a#b");
    }
}

