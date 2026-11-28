//! 只读 ZIP 解析（零第三方依赖），支持 stored(0) 与 deflate(8) 两种压缩方式。
//! Minecraft 的 jar 只用到这两种。

use std::collections::HashMap;
use std::path::Path;

use crate::inflate;

const EOCD_SIG: u32 = 0x0605_4b50;
const CEN_SIG: u32 = 0x0201_4b50;
const LOC_SIG: u32 = 0x0403_4b50;

#[derive(Debug, Clone)]
pub struct Entry {
    pub method: u16,
    pub crc: u32,
    pub comp_size: u32,
    pub size: u32,
    pub local_offset: u32,
}

pub struct ZipArchive {
    data: Vec<u8>,
    entries: HashMap<String, Entry>,
}

fn u16_at(d: &[u8], p: usize) -> Result<u16, String> {
    d.get(p..p + 2)
        .map(|s| u16::from_le_bytes([s[0], s[1]]))
        .ok_or_else(|| "zip: 读取越界".to_string())
}

fn u32_at(d: &[u8], p: usize) -> Result<u32, String> {
    d.get(p..p + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| "zip: 读取越界".to_string())
}

fn find_eocd(d: &[u8]) -> Result<usize, String> {
    if d.len() < 22 {
        return Err("zip: 文件太小".into());
    }
    let min = d.len().saturating_sub(22 + 0xFFFF);
    for i in (min..=d.len() - 22).rev() {
        if u32_at(d, i)? == EOCD_SIG {
            return Ok(i);
        }
    }
    Err("zip: 找不到中央目录结束记录".into())
}

impl ZipArchive {
    pub fn open(path: &Path) -> Result<Self, String> {
        let data = std::fs::read(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
        Self::from_bytes(data)
    }

    pub fn from_bytes(data: Vec<u8>) -> Result<Self, String> {
        let eocd = find_eocd(&data)?;
        let count = u16_at(&data, eocd + 10)? as usize;
        let cen_offset = u32_at(&data, eocd + 16)? as usize;
        let mut entries = HashMap::with_capacity(count);

        let mut p = cen_offset;
        for _ in 0..count {
            if u32_at(&data, p)? != CEN_SIG {
                return Err(format!("zip: 中央目录记录损坏 (offset {p})"));
            }
            let method = u16_at(&data, p + 10)?;
            let crc = u32_at(&data, p + 16)?;
            let comp_size = u32_at(&data, p + 20)?;
            let size = u32_at(&data, p + 24)?;
            let name_len = u16_at(&data, p + 28)? as usize;
            let extra_len = u16_at(&data, p + 30)? as usize;
            let comment_len = u16_at(&data, p + 32)? as usize;
            let local_offset = u32_at(&data, p + 42)?;
            let name_bytes = data
                .get(p + 46..p + 46 + name_len)
                .ok_or_else(|| "zip: 文件名越界".to_string())?;
            let name = String::from_utf8_lossy(name_bytes).into_owned();
            p += 46 + name_len + extra_len + comment_len;
            if name.ends_with('/') {
                continue;
            }
            if comp_size == 0xFFFF_FFFF || size == 0xFFFF_FFFF || local_offset == 0xFFFF_FFFF {
                return Err(format!("zip: 不支持 zip64 条目 {name}"));
            }
            entries.insert(name, Entry { method, crc, comp_size, size, local_offset });
        }
        Ok(Self { data, entries })
    }

    pub fn entry(&self, name: &str) -> Option<&Entry> {
        self.entries.get(name)
    }

    pub fn names(&self) -> impl Iterator<Item = &String> {
        self.entries.keys()
    }

    /// 列出某个前缀下的所有文件（顺序稳定，便于复现）。
    pub fn list(&self, prefix: &str) -> Vec<String> {
        let mut v: Vec<String> = self
            .entries
            .keys()
            .filter(|n| n.starts_with(prefix))
            .cloned()
            .collect();
        v.sort();
        v
    }

    pub fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        let e = self.entry(name).ok_or_else(|| format!("zip: 条目不存在 {name}"))?;
        let p = e.local_offset as usize;
        if u32_at(&self.data, p)? != LOC_SIG {
            return Err(format!("zip: 本地头损坏 {name}"));
        }
        let name_len = u16_at(&self.data, p + 26)? as usize;
        let extra_len = u16_at(&self.data, p + 28)? as usize;
        let start = p + 30 + name_len + extra_len;
        let raw = self
            .data
            .get(start..start + e.comp_size as usize)
            .ok_or_else(|| format!("zip: 数据越界 {name}"))?;
        match e.method {
            0 => Ok(raw.to_vec()),
            8 => inflate::inflate(raw),
            m => Err(format!("zip: 不支持的压缩方式 {m} ({name})")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ZipArchive;

    #[test]
    fn rejects_non_zip() {
        assert!(ZipArchive::from_bytes(vec![0u8; 64]).is_err());
    }
}

impl ZipArchive {
    /// 条目的原始（已压缩）字节，重打包时原样拷贝用。
    pub fn raw(&self, name: &str) -> Option<&[u8]> {
        let e = self.entry(name)?;
        let p = e.local_offset as usize;
        let name_len = u16::from_le_bytes([*self.data.get(p + 26)?, *self.data.get(p + 27)?]) as usize;
        let extra_len = u16::from_le_bytes([*self.data.get(p + 28)?, *self.data.get(p + 29)?]) as usize;
        let start = p + 30 + name_len + extra_len;
        self.data.get(start..start + e.comp_size as usize)
    }
}

