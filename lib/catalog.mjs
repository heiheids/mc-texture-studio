// 生物目录：把 jar 里的模型层、纹理、模组模型整理成界面可用的清单。

import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ZipFile } from './zip.mjs';

/** 这些 textures/entity 下的一级目录不是生物皮肤（旗帜图案、盾牌等）。 */
const NON_MOB_FOLDERS = new Set([
  'banner', 'shield', 'armor', 'decorated_pot', 'chest', 'chest_boat', 'boat', 'cushion',
  'equipment', 'gui', 'particle', 'painting', 'map_decorations', 'container', 'misc',
  'end_portal', 'endportal', 'enchantment', 'font', 'signs', 'trims',
]);

const ENTITY_TEX_PREFIX = 'assets/minecraft/textures/entity/';

/** jar 打开后缓存，避免重复解压。 */
export class JarCache {
  constructor() {
    this.map = new Map();
  }
  get(path) {
    if (!this.map.has(path)) this.map.set(path, new ZipFile(path));
    return this.map.get(path);
  }
  clear() {
    this.map.clear();
  }
}

/** 给纹理打分的启发式：文件名命中 > 目录命中，非生物目录直接否决。 */
export function scoreTexture(entity, path) {
  const stem = path.slice(ENTITY_TEX_PREFIX.length);
  const folder = stem.includes('/') ? stem.split('/')[0] : '';
  const name = basename(stem, '.png');
  if (NON_MOB_FOLDERS.has(folder)) return 0;
  let s = 0;
  if (name === entity) s += 100;
  else if (name.startsWith(entity)) s += 70;
  else if (name.includes(entity)) s += 40;
  if (folder === entity) s += 60;
  else if (folder && entity.startsWith(folder)) s += 30;
  if (name.endsWith('_baby') === entity.endsWith('_baby')) s += 5;
  return s;
}

/** 原版：按模型 key 里的实体名分组，配上候选纹理。 */
export function buildVanillaMobs(models, texturePaths) {
  const byEntity = new Map();
  for (const key of Object.keys(models)) {
    const [model, layer] = key.split('#');
    const entity = model.replace('minecraft:', '');
    if (!byEntity.has(entity)) byEntity.set(entity, { entity, layers: [] });
    byEntity.get(entity).layers.push(layer);
  }
  const mobs = [];
  for (const { entity, layers } of byEntity.values()) {
    const ranked = texturePaths
      .map((p) => ({ path: p, score: scoreTexture(entity, p) }))
      .filter((t) => t.score >= 60)
      .sort((a, b) => b.score - a.score || a.path.length - b.path.length);
    if (ranked.length === 0) continue;
    const mainLayer = layers.includes('main') ? `minecraft:${entity}#main` : `minecraft:${entity}#${layers[0]}`;
    mobs.push({
      id: `minecraft:${entity}`,
      name: entity,
      kind: 'vanilla',
      layers: layers.map((l) => `minecraft:${entity}#${l}`),
      mainLayer,
      textures: ranked.slice(0, 14).map((t) => ({
        path: t.path,
        src: 'vanilla',
        label: basename(t.path, '.png'),
        score: t.score,
      })),
    });
  }
  mobs.sort((a, b) => a.name.localeCompare(b.name));
  return mobs;
}

/** 模组扫描结果单独缓存：不能和 zip 缓存混用，否则 key 会互相覆盖。 */
const modInfoCache = new Map();

/** 模组 jar 里找实体纹理与模型类（扫描 class 常量池标记，代价低）。 */
export function readMod(jarPath, cache) {
  if (modInfoCache.has(jarPath)) return modInfoCache.get(jarPath);
  let info;
  try {
    const zip = cache.get(jarPath);
    const textures = zip.list('assets/').filter((n) => /^assets\/[^/]+\/textures\/entity\/.+\.png$/.test(n));
    const modelClasses = [];
    for (const cls of zip.list('').filter((n) => n.endsWith('.class'))) {
      let buf;
      try {
        buf = zip.read(cls);
      } catch {
        continue;
      }
      if (!buf.includes('createBodyLayer') && !buf.includes('getTexturedModelData')) continue;
      if (!buf.includes('LayerDefinition')) continue;
      const simple = cls.split('/').pop().replace(/\.class$/, '').replace(/\$.*$/, '');
      if (!simple.endsWith('Model')) continue;
      modelClasses.push(cls.replace(/\.class$/, '').replace(/\//g, '.'));
    }
    info = { zip, textures, modelClasses };
  } catch (e) {
    info = { error: String(e), textures: [], modelClasses: [] };
  }
  modInfoCache.set(jarPath, info);
  return info;
}

/** 跑 Java 烘焙器导出模组模型几何，结果缓存到 data/mod_models。 */
export function dumpModModels(jarPath, classes, ctx) {
  const outDir = join(ctx.root, 'data', 'mod_models');
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${basename(jarPath, '.jar')}.json`);
  if (existsSync(out)) {
    try {
      const cached = JSON.parse(readFileSync(out, 'utf8'));
      if (classes.every((c) => Object.keys(cached).some((k) => k.startsWith(`${c}#`)))) return cached;
    } catch {
      /* 缓存坏了就重烘 */
    }
  }
  const cpFile = join(ctx.root, ctx.classpathFile);
  if (!existsSync(cpFile)) throw new Error('缺少 classpath 文件，请先运行铺设脚本');
  const cp = `${readFileSync(cpFile, 'utf8').trim()};${jarPath}`;
  execFileSync(ctx.java, ['-cp', cp, join(ctx.root, 'java', 'DumpModModels.java'), out, ...classes], {
    stdio: 'pipe',
    timeout: 180000,
  });
  return JSON.parse(readFileSync(out, 'utf8'));
}

/** 模组生物清单：模型类 ↔ 纹理按名字相似度配对。 */
export function buildModMobs(jarPath, cache) {
  const info = readMod(jarPath, cache);
  if (info.error || !info.modelClasses.length) return [];
  const modName = basename(jarPath, '.jar');
  const mobs = [];
  for (const cls of info.modelClasses) {
    const simple = cls.split('.').pop().replace(/Model$/, '');
    const snake = simple.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const ranked = info.textures
      .map((t) => {
        const name = basename(t, '.png').toLowerCase();
        let s = 0;
        if (name === snake) s = 100;
        else if (snake.includes(name) || name.includes(snake)) s = 60;
        return { path: t, label: basename(t, '.png'), score: s };
      })
      .sort((a, b) => b.score - a.score);
    mobs.push({
      id: `mod:${modName}:${cls}`,
      name: `${simple} (${modName})`,
      kind: 'mod',
      jar: jarPath,
      modelClass: cls,
      mainLayer: `${cls}#createBodyLayer`,
      textures: ranked.map((t) => ({ path: t.path, src: `mod:${jarPath}`, label: t.label, score: t.score })),
    });
  }
  return mobs;
}

export function listModJars(modsDir) {
  if (!modsDir || !existsSync(modsDir)) return [];
  return readdirSync(modsDir)
    .filter((f) => f.toLowerCase().endsWith('.jar'))
    .map((f) => join(modsDir, f));
}

export { NON_MOB_FOLDERS, ENTITY_TEX_PREFIX };

