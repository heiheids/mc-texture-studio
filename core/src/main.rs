// 发布构建使用 GUI 子系统：双击不弹控制台窗口。
// 启动信息写 data/last-run.log，必要时用 MessageBox 提示地址。
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

//! MC纹理绘制器 —— Rust 内核入口。
//!
//! 作者:黑山大叔
//! 主页:https://space.bilibili.com/19428259
//! github:https://github.com/heiheids
//!
//! 这里只做子命令分发，具体能力都在各模块中，避免入口膨胀。

use mobtex::{baker, config, http, inflate, json, models, mods, pack, routes, zip, zipwrite};

use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("serve");

    match cmd {
        "help" | "--help" | "-h" => {
            print_help();
            ExitCode::SUCCESS
        }
        "serve" => serve(args.iter().any(|a| a == "--dev")),
        "bake" => bake(Path::new(".")),
        "selftest" => match args.get(1) {
            Some(p) => selftest(Path::new(p)),
            None => usage("mobtex selftest <deflate 文件>"),
        },
        "ziptest" => match args.get(1) {
            Some(p) => ziptest(Path::new(p)),
            None => usage("mobtex ziptest <jar 路径>"),
        },
        other => {
            eprintln!("未知子命令: {other}");
            print_help();
            ExitCode::FAILURE
        }
    }
}

fn usage(line: &str) -> ExitCode {
    eprintln!("用法: {line}");
    ExitCode::FAILURE
}

fn print_help() {
    println!("MC纹理绘制器 (mobtex)");
    println!("  作者:黑山大叔  https://space.bilibili.com/19428259  https://github.com/heiheids");
    println!();
    println!("子命令:");
    println!("  serve            启动本地服务（默认）");
    println!("  bake             为当前实例重新烘焙原版模型");
    println!("  selftest <file>  校验内置 DEFLATE 解压器");
    println!("  ziptest <jar>    校验内置 ZIP 解析器");
}

/// 工程根目录：可执行文件在 core/target/release 下，向上找到含 config.json 的目录。
fn project_root() -> PathBuf {
    let mut dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    for _ in 0..6 {
        if dir.join("config.json").exists() || dir.join("web").exists() {
            return dir;
        }
        if !dir.pop() {
            break;
        }
    }
    PathBuf::from(".")
}

/// 用系统默认浏览器打开界面（Win32 ShellExecuteW，零 crate）。
fn open_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::os::windows::process::CommandExt;
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                op: *const u16,
                file: *const u16,
                params: *const u16,
                dir: *const u16,
                show: i32,
            ) -> *mut core::ffi::c_void;
        }
        fn wide(s: &str) -> Vec<u16> {
            std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
        }
        let op = wide("open");
        let file = wide(url);
        let ret = unsafe {
            ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1)
        };
        // ShellExecuteW 返回值 <= 32 表示失败，回退到 cmd start
        if (ret as isize) <= 32 {
            let _ = std::process::Command::new("cmd")
                .args(["/c", "start", "", url])
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
                .status();
        }
    }
    #[cfg(not(windows))]
    {
        let _ = url;
    }
}

/// 弹一个系统消息框（GUI 子系统下 console 输出不可见）。
#[cfg(windows)]
fn alert(text: &str) {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, flags: u32) -> i32;
    }
    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }
    let body = wide(text);
    let title = wide("MC纹理绘制器");
    unsafe {
        MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), 0x0000_0040);
    }
}

#[cfg(not(windows))]
fn alert(text: &str) {
    eprintln!("{text}");
}

/// 追加一行日志到 data/last-run.log（GUI 启动时看不到控制台）。
fn log_line(text: &str) {
    let dir = project_root().join("data");
    let _ = std::fs::create_dir_all(&dir);
    let line = format!("[{}] {}\n", mobtex::writeback::timestamp(), text);
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("last-run.log"))
        .and_then(|mut f| std::io::Write::write_all(&mut f, line.as_bytes()));
}

fn serve(dev_mode: bool) -> ExitCode {
    let root = project_root();
    let cfg = config::Config::load(&root);
    let port = cfg.port;
    log_line(&format!("启动 端口 {port}"));
    log_line(&format!("工程目录 {}", root.display()));

    let mut app = routes::App::new(cfg);
    app.dev_mode = dev_mode;
    match app.instance() {
        Some(inst) => {
            log_line(&format!("实例 {} ({})", inst.id, inst.jar_name));
            println!("  输出: {}", inst.pack_dir.display());
            println!("  模组: {}", inst.mods_dir.display());
        }
        None => println!("  未发现 Minecraft 实例，请检查 config.json 的 minecraftRoot"),
    }
    println!("  java: {}", app.java);

    let state = std::sync::Arc::new(());
    let app = std::sync::Arc::new(app);
    let handler = {
        let app = std::sync::Arc::clone(&app);
        move |req: &http::Request, _: &std::sync::Arc<()>| app.handle(req)
    };
    let _ = dev_mode;

    // 双击第二次：已有实例在跑就直接打开它的页面，不再报「端口被占用」
    if mobtex::single_instance::is_same_build(port) {
        let url = format!("http://127.0.0.1:{port}");
        log_line(&format!("检测到已在运行，直接打开 {url}"));
        open_browser(&url);
        return ExitCode::SUCCESS;
    }

    // 端口被别的程序占用时，往后找可用端口，而不是直接失败
    let mut use_port = port;
    if mobtex::single_instance::port_in_use(port) {
        let mut chosen = None;
        for candidate in (port + 1)..=(port + 20) {
            if !mobtex::single_instance::port_in_use(candidate) {
                chosen = Some(candidate);
                break;
            }
        }
        match chosen {
            Some(p) => {
                log_line(&format!("端口 {port} 被占用，改用 {p}"));
                use_port = p;
            }
            None => {
                let msg = format!("端口 {port} 及其后 20 个端口都被占用，无法启动。");
                log_line(&msg);
                alert(&msg);
                return ExitCode::FAILURE;
            }
        }
    }

    match http::serve_with_ready(use_port, state, handler, |actual| {
        open_browser(&format!("http://127.0.0.1:{actual}"));
    }) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            let msg = format!("启动失败：{e}\n\n端口 {port} 可能被占用。\n请关闭占用该端口的程序后重试。");
            log_line(&msg);
            alert(&msg);
            ExitCode::FAILURE
        }
    }
}

/// 重新烘焙原版模型到 data/vanilla_models.json。
fn bake(root: &Path) -> ExitCode {
    let cfg = config::Config::load(root);
    let instances = config::discover(&cfg);
    let Some(inst) = config::pick_default(&instances, &cfg) else {
        eprintln!("未发现 Minecraft 实例");
        return ExitCode::FAILURE;
    };
    let java = baker::find_java(&cfg.java);
    let out = cfg.root.join(&cfg.vanilla_models);
    println!("烘焙 {} -> {}", inst.jar_name, out.display());
    match baker::bake_vanilla(
        &cfg.root,
        &java,
        &cfg.root.join(&cfg.classpath_file),
        &inst.jar,
        &out,
    ) {
        Ok(n) => {
            println!("完成：{n} 个模型层");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

fn selftest(path: &Path) -> ExitCode {
    let Ok(data) = std::fs::read(path) else {
        eprintln!("读取失败 {}", path.display());
        return ExitCode::FAILURE;
    };
    match inflate::inflate(&data) {
        Ok(out) => {
            let sum: u64 = out.iter().map(|&b| b as u64).sum();
            println!("ok bytes={} checksum={sum}", out.len());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("解压失败: {e}");
            ExitCode::FAILURE
        }
    }
}

fn ziptest(path: &Path) -> ExitCode {
    let ar = match zip::ZipArchive::open(path) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("打开失败: {e}");
            return ExitCode::FAILURE;
        }
    };
    println!("total entries: {}", ar.names().count());
    let tex = ar.list(models::ENTITY_TEX_PREFIX);
    println!("entity textures: {}", tex.len());
    match ar.read("assets/minecraft/textures/entity/creeper/creeper.png") {
        Ok(bytes) => {
            let sum: u64 = bytes.iter().map(|&b| b as u64).sum();
            println!("creeper.png: bytes={} checksum={sum}", bytes.len());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("读取失败: {e}");
            ExitCode::FAILURE
        }
    }
}












