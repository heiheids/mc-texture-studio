// 配置与 Minecraft 实例发现。
// 只做一件事：读 config.json，扫描 versions 目录，得出可用的实例列表。

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// 工程根目录；用 fileURLToPath 才能正确处理中文路径（URL.pathname 会被百分号编码）。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 读取配置；缺文件时给出可用默认值，不让程序崩。 */
export function loadConfig() {
  const file = join(ROOT, 'config.json');
  let cfg = {};
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      console.error(`config.json 解析失败：${e.message}`);
    }
  }
  return {
    root: ROOT,
    minecraftRoot: cfg.minecraftRoot || '',
    defaultInstance: cfg.defaultInstance || '',
    packName: cfg.packName || 'mob-textures',
    port: Number(cfg.port) || 4317,
    java: cfg.dumperJava || '',
    classpathFile: cfg.classpathFile || 'data/classpath.txt',
    vanillaModels: cfg.vanillaModels || 'data/vanilla_models.json',
    dataDir: 'data',
  };
}

/**
 * 扫描 `<minecraftRoot>/versions/*`，挑出带客户端 jar 的版本目录作为实例。
 * 每个实例自带 mods 与 resourcepacks，所以输出资源包必须写到实例目录里。
 */
export function discoverInstances(config) {
  const versionsDir = join(config.minecraftRoot, 'versions');
  if (!existsSync(versionsDir)) return [];
  const out = [];
  for (const name of readdirSync(versionsDir)) {
    const dir = join(versionsDir, name);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    const jars = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.jar'));
    if (jars.length === 0) continue;
    // 优先同名 jar（26.3/26.3.jar），否则取最大的那个
    const jar = jars.includes(`${name}.jar`)
      ? join(dir, `${name}.jar`)
      : join(dir, jars.map((j) => ({ j, s: statSync(join(dir, j)).size })).sort((a, b) => b.s - a.s)[0].j);
    const modsDir = join(dir, 'mods');
    out.push({
      id: name,
      dir,
      jar,
      jarName: basename(jar),
      modsDir,
      hasMods: existsSync(modsDir),
      packDir: join(dir, 'resourcepacks', config.packName),
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/** 选出默认实例：配置指定 > 有 mods 的 > 第一个。 */
export function pickDefaultInstance(instances, config) {
  if (instances.length === 0) return null;
  const wanted = instances.find((i) => i.id === config.defaultInstance);
  if (wanted) return wanted;
  const withMods = instances.filter((i) => i.hasMods);
  return withMods[0] || instances[0];
}

export { ROOT };
