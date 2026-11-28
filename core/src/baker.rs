//! 模型烘焙：调用本机 JDK 运行 java/ 下的反射烘焙器，把原版或模组模型导出成 JSON。
//! 这是唯一的外部依赖（JDK 已装在机器上），不是工程内的第三方库。

use std::path::{Path, PathBuf};
use std::process::Command;

/// 在常见安装位置里找最新的 JDK（Minecraft 26.x 的 class 需要 JDK 25）。
pub fn find_java(configured: &str) -> String {
    if !configured.is_empty() && Path::new(configured).exists() {
        return configured.to_string();
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    for base in [
        "C:\\Program Files\\Microsoft",
        "C:\\Program Files\\Java",
        "C:\\Program Files\\Eclipse Adoptium",
        "C:\\Program Files\\Zulu",
    ] {
        let Ok(entries) = std::fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let java = entry.path().join("bin").join("java.exe");
            if java.exists() {
                candidates.push(java);
            }
        }
    }
    candidates.sort();
    candidates
        .pop()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "java".to_string())
}

/// 把原版全部模型层烘焙成 JSON（首次运行/版本升级时用），返回写入的文件数。
pub fn bake_vanilla(root: &Path, java: &str, classpath_file: &Path, jar: &Path, out: &Path) -> Result<usize, String> {
    let cp = build_classpath(classpath_file, jar)?;
    let script = root.join("java").join("DumpEntityModels.java");
    if !script.exists() {
        return Err(format!("缺少烘焙器脚本: {}", script.display()));
    }
    let run = |args: &[&str]| -> Result<String, String> {
        let output = Command::new(java)
            .arg("-cp")
            .arg(&cp)
            .arg(&script)
            .args(args)
            .output()
            .map_err(|e| format!("启动 java 失败（{java}）: {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "烘焙失败: {}",
                String::from_utf8_lossy(&output.stderr).lines().next().unwrap_or("未知错误")
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    };

    // 先列出所有层，再一次导出
    let listing = run(&[])?;
    let layers: Vec<&str> = listing.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if layers.is_empty() {
        return Err("烘焙器没有返回任何模型层".into());
    }
    let out_str = out.to_string_lossy().into_owned();
    let mut args: Vec<&str> = Vec::with_capacity(layers.len() + 1);
    args.push(out_str.as_str());
    args.extend(layers.iter().copied());
    run(&args)?;
    Ok(layers.len())
}

/// 把 classpath 文件里的依赖与目标 jar 拼起来（Windows 用分号）。
pub fn build_classpath(classpath_file: &Path, jar: &Path) -> Result<String, String> {
    let base = std::fs::read_to_string(classpath_file)
        .map_err(|e| format!("读取 classpath 文件失败 {}: {e}", classpath_file.display()))?;
    let mut cp = base.trim().to_string();
    if !cp.is_empty() {
        cp.push(';');
    }
    cp.push_str(&jar.to_string_lossy());
    Ok(cp)
}

/// 烘焙任意模型类（模组）：每个类一个静态无参 createBodyLayer。
pub fn bake_classes(
    root: &Path,
    java: &str,
    classpath_file: &Path,
    jar: &Path,
    out: &Path,
    classes: &[String],
) -> Result<(), String> {
    if classes.is_empty() {
        return Ok(());
    }
    let cp = build_classpath(classpath_file, jar)?;
    let script = root.join("java").join("DumpModModels.java");
    if !script.exists() {
        return Err(format!("缺少烘焙器脚本: {}", script.display()));
    }
    let output = Command::new(java)
        .arg("-cp")
        .arg(&cp)
        .arg(&script)
        .arg(out)
        .args(classes)
        .output()
        .map_err(|e| format!("启动 java 失败（{java}）: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "模组模型烘焙失败: {}",
            String::from_utf8_lossy(&output.stderr).lines().next().unwrap_or("未知错误")
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_classpath_with_jar_last() {
        let dir = std::env::temp_dir().join(format!("mobtex-cp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("cp.txt");
        std::fs::write(&file, "a.jar;b.jar\n").unwrap();
        let cp = build_classpath(&file, Path::new("c.jar")).unwrap();
        assert_eq!(cp, "a.jar;b.jar;c.jar");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn honours_configured_java() {
        let exe = std::env::current_exe().unwrap();
        let java = find_java(&exe.to_string_lossy());
        assert_eq!(Path::new(&java), exe.as_path());
    }

    #[test]
    fn falls_back_to_java_command() {
        // 配置不存在时应尝试查找或回退到 "java"，不能 panic
        let java = find_java("Z:\\nope\\java.exe");
        assert!(!java.is_empty());
    }
}
