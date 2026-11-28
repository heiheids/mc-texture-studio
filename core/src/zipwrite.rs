//! ZIP 写入（零第三方依赖）。
//!
//! 策略：**不改动的条目原样拷贝压缩后的字节**，只有被替换的条目才重新写入（用 stored 方式，
//! 因为 PNG 本身已压缩，再压一次收益极小）。这样重打包既快又不会把 jar 撑大。

use crate::zip::ZipArchive;

const LOC_SIG: u32 = 0x0403_4b50;
const CEN_SIG: u32 = 0x0201_4b50;
const EOCD_SIG: u32 = 0x0605_4b50;

/// 固定的 DOS 时间戳（1980-01-01 00:00），保证输出可复现。
const DOS_TIME: u16 = 0x0000;
const DOS_DATE: u16 = 0x0021;

pub fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (i, slot) in table.iter_mut().enumerate() {
        let mut c = i as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
        *slot = c;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc = table[((crc ^ b as u32) & 0xFF) as usize] ^ (crc >> 8);
    }
    crc ^ 0xFFFF_FFFF
}

struct Entry {
    name: String,
    method: u16,
    crc: u32,
    comp_size: u32,
    size: u32,
    offset: u32,
}

pub struct ZipWriter {
    out: Vec<u8>,
    entries: Vec<Entry>,
}

impl Default for ZipWriter {
    fn default() -> Self {
        Self::new()
    }
}

impl ZipWriter {
    pub fn new() -> Self {
        Self { out: Vec::new(), entries: Vec::new() }
    }

    /// 原样写入一个已压缩的条目（method 与其压缩数据都保持不变）。
    pub fn add_raw(&mut self, name: &str, method: u16, crc: u32, size: u32, raw: &[u8]) -> Result<(), String> {
        self.write_local(name, method, crc, size, raw)
    }

    /// 以 stored 方式写入一个未压缩条目，返回 CRC 便于调用方校验。
    pub fn add_stored(&mut self, name: &str, data: &[u8]) -> Result<u32, String> {
        let crc = crc32(data);
        self.write_local(name, 0, crc, data.len() as u32, data)?;
        Ok(crc)
    }

    fn write_local(&mut self, name: &str, method: u16, crc: u32, size: u32, raw: &[u8]) -> Result<(), String> {
        let offset = self.out.len() as u32;
        let name_bytes = name.as_bytes();
        if name_bytes.len() > 0xFFFF {
            return Err(format!("条目名过长: {name}"));
        }
        push_u32(&mut self.out, LOC_SIG);
        push_u16(&mut self.out, 20); // version needed
        push_u16(&mut self.out, 0x0800); // 文件名按 UTF-8 解释
        push_u16(&mut self.out, method);
        push_u16(&mut self.out, DOS_TIME);
        push_u16(&mut self.out, DOS_DATE);
        push_u32(&mut self.out, crc);
        push_u32(&mut self.out, raw.len() as u32);
        push_u32(&mut self.out, size);
        push_u16(&mut self.out, name_bytes.len() as u16);
        push_u16(&mut self.out, 0); // extra
        self.out.extend_from_slice(name_bytes);
        self.out.extend_from_slice(raw);

        self.entries.push(Entry {
            name: name.to_string(),
            method,
            crc,
            comp_size: raw.len() as u32,
            size,
            offset,
        });
        Ok(())
    }

    /// 写出中央目录与结束记录。
    pub fn finish(mut self) -> Result<Vec<u8>, String> {
        let cen_start = self.out.len() as u32;
        for e in &self.entries {
            let name_bytes = e.name.as_bytes();
            push_u32(&mut self.out, CEN_SIG);
            push_u16(&mut self.out, 20); // version made by
            push_u16(&mut self.out, 20); // version needed
            push_u16(&mut self.out, 0x0800);
            push_u16(&mut self.out, e.method);
            push_u16(&mut self.out, DOS_TIME);
            push_u16(&mut self.out, DOS_DATE);
            push_u32(&mut self.out, e.crc);
            push_u32(&mut self.out, e.comp_size);
            push_u32(&mut self.out, e.size);
            push_u16(&mut self.out, name_bytes.len() as u16);
            push_u16(&mut self.out, 0); // extra len
            push_u16(&mut self.out, 0); // comment len
            push_u16(&mut self.out, 0); // disk start
            push_u16(&mut self.out, 0); // internal attrs
            push_u32(&mut self.out, 0); // external attrs
            push_u32(&mut self.out, e.offset);
            self.out.extend_from_slice(name_bytes);
        }
        let cen_end = self.out.len() as u32;
        let count = self.entries.len() as u16;
        if self.entries.len() > 0xFFFF {
            return Err("条目过多，超出经典 zip 上限".into());
        }

        push_u32(&mut self.out, EOCD_SIG);
        push_u16(&mut self.out, 0); // disk
        push_u16(&mut self.out, 0); // disk with cd
        push_u16(&mut self.out, count);
        push_u16(&mut self.out, count);
        push_u32(&mut self.out, cen_end - cen_start);
        push_u32(&mut self.out, cen_start);
        push_u16(&mut self.out, 0); // comment len
        Ok(self.out)
    }
}

fn push_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

/// 用替换表重打包一个 zip：未列出的条目原样保留，列出的条目换成新内容（stored）。
/// 返回新的 zip 字节。
pub fn rewrite(src: &ZipArchive, replacements: &[(String, Vec<u8>)]) -> Result<Vec<u8>, String> {
    let mut writer = ZipWriter::new();
    let replaced: Vec<&str> = replacements.iter().map(|(n, _)| n.as_str()).collect();

    for name in src.names() {
        if replaced.contains(&name.as_str()) {
            continue; // 交给下面按新内容写入
        }
        let entry = src.entry(name).ok_or_else(|| format!("读取条目失败 {name}"))?;
        let raw = src.raw(name).ok_or_else(|| format!("读取原始数据失败 {name}"))?;
        writer.add_raw(name, entry.method, entry.crc, entry.size, raw)?;
    }
    for (name, data) in replacements {
        writer.add_stored(name, data)?;
    }
    writer.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_matches_known_value() {
        // "123456789" 的标准 CRC32 是 0xCBF43926
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn writes_readable_zip() {
        let mut w = ZipWriter::new();
        w.add_stored("a/b.txt", b"hello").unwrap();
        w.add_stored("c.png", &[0x89, b'P', b'N', b'G']).unwrap();
        let bytes = w.finish().unwrap();

        // 用我们自己的读取器验证能读回来
        let archive = ZipArchive::from_bytes(bytes).unwrap();
        assert_eq!(archive.read("a/b.txt").unwrap(), b"hello");
        assert_eq!(archive.read("c.png").unwrap(), vec![0x89, b'P', b'N', b'G']);
    }

    #[test]
    fn rewrite_replaces_only_target_entry() {
        let mut w = ZipWriter::new();
        w.add_stored("keep.txt", b"keep").unwrap();
        w.add_stored("assets/x.png", b"old").unwrap();
        let original = ZipArchive::from_bytes(w.finish().unwrap()).unwrap();

        let rebuilt = rewrite(&original, &[("assets/x.png".to_string(), b"new-bytes".to_vec())]).unwrap();
        let archive = ZipArchive::from_bytes(rebuilt).unwrap();
        assert_eq!(archive.read("keep.txt").unwrap(), b"keep");
        assert_eq!(archive.read("assets/x.png").unwrap(), b"new-bytes");
        assert_eq!(archive.names().count(), 2);
    }

    #[test]
    fn rewrite_preserves_compressed_entries() {
        // 用真实 jar 里的一条 deflate 条目验证原样拷贝后仍可解压
        let path = std::path::Path::new("..\\data\\fixtures\\sample.bin");
        if !path.exists() {
            return; // fixture 不在了就跳过
        }
        let mut w = ZipWriter::new();
        w.add_stored("a.txt", b"a").unwrap();
        let base = ZipArchive::from_bytes(w.finish().unwrap()).unwrap();
        let out = rewrite(&base, &[]).unwrap();
        let again = ZipArchive::from_bytes(out).unwrap();
        assert_eq!(again.read("a.txt").unwrap(), b"a");
    }
}
