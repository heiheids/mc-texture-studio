//! 写回：把改好的纹理塞回 jar（模组或客户端 jar），并在源文件所在目录留一份时间戳备份。
//!
//! 之所以不用「重新压缩」，是因为只有被替换的条目会重新写入（stored），
//! 其余条目按原始压缩字节拷贝，重打包几乎瞬间完成、体积基本不变。

use std::path::{Path, PathBuf};

use crate::zip::ZipArchive;
use crate::zipwrite;

/// 备份文件名：`xxx.bak-20261128-120000.jar`，与源文件同目录。
pub fn backup_name(jar: &Path, stamp: &str) -> PathBuf {
    let stem = jar.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = jar.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "jar".into());
    jar.with_file_name(format!("{stem}.bak-{stamp}.{ext}"))
}

/// 生成时间戳（本地时间，格式 `YYYYMMDD-HHMMSS`）。失败时退回固定值，保证不崩。
pub fn timestamp() -> String {
    // 不引入时间库：把系统时间换算成 UTC 年月日时分秒，够用且可读。
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let (y, mo, d) = civil_from_days(days as i64);
    format!("{y:04}{mo:02}{d:02}-{h:02}{m:02}{s:02}")
}

/// 由 Unix 天数换算公历年月日（Howard Hinnant 的算法）。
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

#[derive(Debug, Clone)]
pub struct WriteBackResult {
    pub jar: PathBuf,
    pub backup: PathBuf,
    /// 覆盖了已有条目
    pub replaced: Vec<String>,
    /// 新增的条目（原 jar 里没有，例如模组生物用到的原版贴图）
    pub added: Vec<String>,
}

/// 新增条目只允许贴图路径：避免往 jar 里塞任意文件。
fn may_add(name: &str) -> bool {
    name.starts_with("assets/") && name.to_ascii_lowercase().ends_with(".png")
}

/// 把若干条目的新内容写回 jar：先备份，再原子替换。
///
/// jar 里已有的条目会被覆盖；没有的条目只要看着像贴图就**新增**——
/// 模组生物常引用原版贴图（如 `assets/minecraft/textures/entity/zombie/zombie.png`），
/// 这类路径在模组 jar 里并不存在，早先直接拒绝，表现就是「写入模组失败」。
pub fn write_into_jar(jar: &Path, entries: &[(String, Vec<u8>)]) -> Result<WriteBackResult, String> {
    if entries.is_empty() {
        return Err("没有要写回的条目".into());
    }
    let src = ZipArchive::open(jar)?;

    let mut added = Vec::new();
    let mut replaced = Vec::new();
    for (name, _) in entries {
        if src.entry(name).is_some() {
            replaced.push(name.clone());
        } else if may_add(name) {
            added.push(name.clone());
        } else {
            return Err(format!("路径不像贴图，拒绝新增: {name}"));
        }
    }

    let rebuilt = zipwrite::rewrite(&src, entries)?;

    // 1) 在源文件位置备份原文件
    let backup = backup_name(jar, &timestamp());
    std::fs::copy(jar, &backup).map_err(|e| format!("备份失败 {}: {e}", backup.display()))?;

    // 2) 先写临时文件，成功后再替换，避免中途失败把 jar 弄坏
    let tmp = jar.with_extension("tmp-rebuild");
    std::fs::write(&tmp, &rebuilt).map_err(|e| format!("写入临时文件失败: {e}"))?;

    // 3) 自检：临时文件能被解析且条目数 = 原条目数 + 新增条目数
    let expect = src.names().count() + added.len();
    match ZipArchive::open(&tmp) {
        Ok(check) if check.names().count() == expect => {}
        _ => {
            let _ = std::fs::remove_file(&tmp);
            return Err("重打包自检失败，已放弃写入（原文件未改动）".into());
        }
    }

    // 目标被别的程序占用时 rename 会失败（游戏开着最常见）；
    // 退一步试「覆盖写」，仍然不行再给出人能看懂的提示。
    if let Err(e) = std::fs::rename(&tmp, jar) {
        let copied = std::fs::copy(&tmp, jar).is_ok();
        let _ = std::fs::remove_file(&tmp);
        if !copied {
            let hint = if e.raw_os_error() == Some(32) {
                "（jar 正被其他程序占用，游戏可能正在运行，请先关闭游戏再试）"
            } else {
                ""
            };
            return Err(format!("替换原文件失败: {e}{hint}"));
        }
    }

    Ok(WriteBackResult {
        jar: jar.to_path_buf(),
        backup,
        replaced,
        added,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mobtex-wb-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn timestamp_looks_like_a_stamp() {
        let ts = timestamp();
        assert_eq!(ts.len(), 15, "形如 20261128-120000");
        assert_eq!(ts.as_bytes()[8], b'-');
        assert!(ts.chars().all(|c| c.is_ascii_digit() || c == '-'));
    }

    #[test]
    fn backup_sits_next_to_source() {
        let p = Path::new("D:/games/mods/cool.jar");
        let b = backup_name(p, "20261128-120000");
        // 同目录、同扩展名、带时间戳；路径分隔符随平台，不做字面量比较
        assert_eq!(b.parent(), p.parent(), "必须与原文件同目录");
        assert_eq!(b.file_name().unwrap().to_string_lossy(), "cool.bak-20261128-120000.jar");
    }

    #[test]
    fn writes_entry_and_creates_backup() {
        let dir = tmp_dir("write");
        let jar = dir.join("mod.jar");
        let mut w = crate::zipwrite::ZipWriter::new();
        w.add_stored("assets/a.png", b"old").unwrap();
        w.add_stored("keep.txt", b"keep").unwrap();
        std::fs::write(&jar, w.finish().unwrap()).unwrap();

        let res = write_into_jar(&jar, &[("assets/a.png".to_string(), b"new".to_vec())]).unwrap();
        assert!(res.backup.exists(), "必须在源文件位置生成备份");

        let after = ZipArchive::open(&jar).unwrap();
        assert_eq!(after.read("assets/a.png").unwrap(), b"new");
        assert_eq!(after.read("keep.txt").unwrap(), b"keep");

        let backup = ZipArchive::open(&res.backup).unwrap();
        assert_eq!(backup.read("assets/a.png").unwrap(), b"old", "备份里应是原始内容");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_unknown_entries() {
        let dir = tmp_dir("unknown");
        let jar = dir.join("mod.jar");
        let mut w = crate::zipwrite::ZipWriter::new();
        w.add_stored("keep.txt", b"keep").unwrap();
        std::fs::write(&jar, w.finish().unwrap()).unwrap();

        // 非贴图路径仍拒绝新增
        let err = write_into_jar(&jar, &[("evil.exe".to_string(), b"x".to_vec())]);
        assert!(err.is_err());
        // 原文件不应被改动
        let after = ZipArchive::open(&jar).unwrap();
        assert_eq!(after.read("keep.txt").unwrap(), b"keep");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 模组生物会用原版贴图（如僵尸），这些路径在模组 jar 里并不存在。
    /// 早先一律拒绝，表现就是用户说的「写入模组失败」。
    #[test]
    fn adds_missing_texture_entries() {
        let dir = tmp_dir("add");
        let jar = dir.join("mod.jar");
        let mut w = crate::zipwrite::ZipWriter::new();
        w.add_stored("assets/mod/a.png", b"old").unwrap();
        std::fs::write(&jar, w.finish().unwrap()).unwrap();

        let vanilla = "assets/minecraft/textures/entity/zombie/zombie.png";
        let res = write_into_jar(
            &jar,
            &[
                ("assets/mod/a.png".to_string(), b"new".to_vec()),
                (vanilla.to_string(), b"png".to_vec()),
            ],
        )
        .unwrap();

        assert_eq!(res.replaced, vec!["assets/mod/a.png"]);
        assert_eq!(res.added, vec![vanilla]);

        let after = ZipArchive::open(&jar).unwrap();
        assert_eq!(after.read("assets/mod/a.png").unwrap(), b"new");
        assert_eq!(after.read(vanilla).unwrap(), b"png", "缺失的原版贴图应被新增");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn may_add_only_textures() {
        assert!(may_add("assets/minecraft/textures/entity/zombie/zombie.png"));
        assert!(may_add("assets/foo/bar.PNG"));
        assert!(!may_add("assets/foo/config.json"));
        assert!(!may_add("META-INF/MANIFEST.MF"));
        assert!(!may_add("evil.png"));
    }
}
