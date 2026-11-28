// 资源包读写：把改好的 PNG 写进实例的 resourcepacks 目录，并生成正确的 pack.mcmeta。

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 从版本 json 里读出版本 id 与资源包格式号。 */
export function readVersionMeta(jar, zipFactory) {
  try {
    const zip = zipFactory(jar);
    const meta = JSON.parse(zip.read('version.json').toString('utf8'));
    return {
      version: meta.id || meta.name || '',
      resourceMajor: meta.pack_version?.resource_major ?? null,
      resourceMinor: meta.pack_version?.resource_minor ?? null,
    };
  } catch {
    return { version: '', resourceMajor: null, resourceMinor: null };
  }
}

/**
 * 写一张纹理。`rel` 必须是 assets/ 下的相对路径，禁止跳出资源包目录。
 * 返回写入的绝对路径，便于界面显示。
 */
export function writeTexture(packDir, rel, pngBuffer, packMeta) {
  if (!rel || !rel.startsWith('assets/') || rel.includes('..') || rel.includes('\\..')) {
    throw new Error('非法的资源路径');
  }
  const target = join(packDir, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, pngBuffer);
  ensurePackMeta(packDir, packMeta);
  return target;
}

/** 删除某张被我们改过的纹理，等于还原成原版/模组原本的样子。 */
export function removeTexture(packDir, rel) {
  const target = join(packDir, rel);
  if (existsSync(target)) rmSync(target, { force: true });
  return target;
}

export function readOverride(packDir, rel) {
  const target = join(packDir, rel);
  return existsSync(target) ? readFileSync(target) : null;
}

/** 已改过的文件列表，界面上用来标记「这个是改过的」。 */
export function listOverrides(packDir) {
  const out = [];
  const walk = (dir, rel) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const next = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(next, relPath);
      else if (entry.name.endsWith('.png')) out.push(`assets/${relPath}`);
    }
  };
  walk(join(packDir, 'assets'), '');
  return out;
}

/** 新版资源包用 min_format/max_format；缺版本信息时给一个保守值。 */
export function ensurePackMeta(packDir, packMeta) {
  mkdirSync(packDir, { recursive: true });
  const file = join(packDir, 'pack.mcmeta');
  if (existsSync(file)) return;
  const major = packMeta?.resourceMajor ?? 97;
  const body = {
    pack: {
      description: 'Mob texture edits',
      min_format: major,
      max_format: major,
    },
  };
  writeFileSync(file, JSON.stringify(body, null, 2));
}
