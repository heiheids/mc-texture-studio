//! 单实例协调：双击第二次时不应报错，而是直接复用已经在跑的实例。
//!
//! 判断方式：向本机端口发一个最小 GET，若返回体里带本程序的标记，就认为是我们自己在跑。

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

/// 本程序 `/api/config` 响应里一定会出现的字段，用来识别「是不是自己」。
const MARKER: &str = "packName";

/// 探测某个端口上是不是**同一个构建**的本程序实例。
/// 旧构建（例如升级前的进程）不算，否则新版本会被挡在门外，用户永远看到旧界面。
pub fn is_same_build(port: u16) -> bool {
    match probe_build(port) {
        Some(build) => build == crate::BUILD_ID,
        None => false,
    }
}

/// 探测该端口上是否有本程序实例在跑（不论构建）。
pub fn is_running(port: u16) -> bool {
    let addr = match ("127.0.0.1", port).to_socket_addrs() {
        Ok(mut it) => match it.next() {
            Some(a) => a,
            None => return false,
        },
        Err(_) => return false,
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let req = format!(
        "GET /api/config HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    let _ = stream.take(8192).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    text.contains(MARKER)
}

/// 从响应体里取出 build 字段的值。
fn probe_build(port: u16) -> Option<String> {
    let addr = ("127.0.0.1", port).to_socket_addrs().ok()?.next()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(400)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let req = format!("GET /api/config HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::new();
    let _ = stream.take(16384).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    extract_build(&text)
}

/// 从 JSON 文本里取出 "build":"..." 的值。
pub fn extract_build(text: &str) -> Option<String> {
    let key = "\"build\":";
    let at = text.find(key)? + key.len();
    let rest = &text[at..];
    let start = rest.find('"')? + 1;
    let end = rest[start..].find('"')? + start;
    Some(rest[start..end].to_string())
}

/// 端口是否只是「被别的程序占着」（不是我们）。
pub fn port_in_use(port: u16) -> bool {
    match ("127.0.0.1", port).to_socket_addrs() {
        Ok(mut it) => match it.next() {
            Some(addr) => TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok(),
            None => false,
        },
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_build_from_config_json() {
        let body = r#"HTTP/1.1 200 OK

{"instances":[],"current":null,"packName":"mob-textures","build":"v0.1.0+20261128-1320"}"#;
        assert_eq!(
            extract_build(body).as_deref(),
            Some("v0.1.0+20261128-1320")
        );
        assert_eq!(extract_build("{\"x\":1}"), None);
    }

    #[test]
    fn nothing_listens_on_a_high_unused_port() {
        // 端口 1 在本机不会有监听者（普通权限无法绑定）
        assert!(!is_running(1));
        assert!(!port_in_use(1));
    }
}


