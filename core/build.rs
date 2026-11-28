// 构建脚本：把编译时间写进二进制，作为「构建指纹」。
// 用途：单实例复用只对完全相同的构建生效，避免旧进程把新版本挡在门外。
// 零第三方依赖，只用 std。

use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // 换算成本地可读的 YYYYMMDD-HHMM（UTC，够用来区分构建）
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (y, mo, d) = civil_from_days(days as i64);
    let build = format!(
        "v{}+{:04}{:02}{:02}-{:02}{:02}",
        env!("CARGO_PKG_VERSION"),
        y,
        mo,
        d,
        rem / 3600,
        (rem % 3600) / 60
    );

    println!("cargo:rustc-env=MOBTEX_BUILD_ID={build}");
    // 源码变动才重新编译（这里简单地每次构建都刷新时间戳）
    println!("cargo:rerun-if-changed=src");
    // 关键：前端与语言包是 include_bytes! 内嵌的，改动必须触发重新编译，
    // 否则 exe 里会一直是旧界面，改了也看不到效果。
    println!("cargo:rerun-if-changed=../web");
    println!("cargo:rerun-if-changed=../locales");

    #[cfg(windows)]
    embed_icon();
}

/// 把 assets/app.ico 编译成 .res 并让链接器带进 exe。
/// 这样资源管理器里看到的就是我们自己的图标，而不是默认 exe 图标。
/// 只依赖 Windows SDK 的 rc.exe，不引入 winres 之类的第三方 crate。
#[cfg(windows)]
fn embed_icon() {
    use std::path::PathBuf;
    use std::process::Command;

    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let root = manifest.parent().map(|p| p.to_path_buf()).unwrap_or(manifest);
    let ico = root.join("assets").join("app.ico");
    println!("cargo:rerun-if-changed=../assets/app.ico");
    if !ico.exists() {
        println!("cargo:warning=未找到 assets/app.ico，跳过图标");
        return;
    }

    let Some(rc) = find_rc() else {
        println!("cargo:warning=未找到 rc.exe，跳过图标");
        return;
    };

    // rc.exe 处理不了非 ASCII 路径（本项目路径含中文），
    // 所以把图标和 rc 文件都放到纯英文的临时目录里编译。
    let stage = std::env::temp_dir().join("mobtex-icon");
    if std::fs::create_dir_all(&stage).is_err() {
        println!("cargo:warning=无法创建临时目录，跳过图标");
        return;
    }
    let staged_ico = stage.join("app.ico");
    if std::fs::copy(&ico, &staged_ico).is_err() {
        println!("cargo:warning=复制图标失败，跳过图标");
        return;
    }
    let rc_file = stage.join("icon.rc");
    if std::fs::write(&rc_file, "1 ICON \"app.ico\"\n").is_err() {
        println!("cargo:warning=写入 icon.rc 失败，跳过图标");
        return;
    }

    let res = stage.join("icon.res");
    let status = Command::new(&rc)
        .current_dir(&stage)
        .arg("/nologo")
        .arg("/fo")
        .arg(&res)
        .arg(&rc_file)
        .status();
    if !matches!(status, Ok(s) if s.success()) || !res.exists() {
        println!("cargo:warning=rc.exe 编译图标失败，跳过图标");
        return;
    }

    println!("cargo:rustc-link-arg={}", res.display());
}

#[cfg(windows)]
fn find_rc() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;

    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            let exe = dir.join("rc.exe");
            if exe.exists() {
                return Some(exe);
            }
        }
    }
    let base = PathBuf::from(r"C:\Program Files (x86)\Windows Kits\10\bin");
    let Ok(entries) = std::fs::read_dir(&base) else {
        return None;
    };
    let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    versions.sort();
    for v in versions.iter().rev() {
        let exe = v.join("x64").join("rc.exe");
        if exe.exists() {
            return Some(exe);
        }
    }
    None
}

/// Unix 天数 → 公历年月日（Howard Hinnant 算法）。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

