// 本地服务：只负责 HTTP 路由与静态文件，业务都在 lib/ 下的模块里。
// 作者:黑山大叔  https://space.bilibili.com/19428259  https://github.com/heiheids

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig, discoverInstances, pickDefaultInstance } from './lib/config.mjs';
import { JarCache, buildVanillaMobs, buildModMobs, listModJars, dumpModModels, ENTITY_TEX_PREFIX } from './lib/catalog.mjs';
import { readVersionMeta, writeTexture, removeTexture, readOverride, listOverrides } from './lib/pack.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const cache = new JarCache();
let instances = discoverInstances(config);
let current = pickDefaultInstance(instances, config);

/** 当前实例的原版索引（jar 内容 + 模型 json），实例切换后清空。 */
let vanilla = null;

function javaPath() {
  if (config.java && existsSync(config.java)) return config.java;
  const bases = ['C:\\Program Files\\Microsoft', 'C:\\Program Files\\Java'];
  const found = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    for (const dir of readdirSafe(base)) {
      const p = join(base, dir, 'bin', 'java.exe');
      if (existsSync(p)) found.push(p);
    }
  }
  found.sort().reverse();
  return found[0] || 'java';
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function ctx() {
  return {
    root: ROOT,
    java: javaPath(),
    classpathFile: config.classpathFile,
  };
}

function getVanilla() {
  if (vanilla) return vanilla;
  if (!current) throw new Error('没有找到可用的 Minecraft 实例，请检查 config.json 的 minecraftRoot');
  const zip = cache.get(current.jar);
  const models = JSON.parse(readFileSync(join(ROOT, config.vanillaModels), 'utf8'));
  const textures = zip.list(ENTITY_TEX_PREFIX).filter((n) => n.endsWith('.png'));
  vanilla = { zip, models, mobs: buildVanillaMobs(models, textures), meta: readVersionMeta(current.jar, (p) => cache.get(p)) };
  return vanilla;
}

function switchInstance(id) {
  const found = instances.find((i) => i.id === id);
  if (!found) throw new Error(`未知实例: ${id}`);
  current = found;
  vanilla = null;
}

function modelJson(key) {
  const v = getVanilla();
  if (v.models[key]) return v.models[key];
  for (const jarPath of listModJars(current?.modsDir)) {
    const info = cache.get(jarPath);
    if (!info) continue;
    const mods = buildModMobs(jarPath, cache);
    const hit = mods.find((m) => m.mainLayer === key);
    if (!hit) continue;
    const dumped = dumpModModels(jarPath, [hit.modelClass], ctx());
    if (dumped[key]) return dumped[key];
  }
  return null;
}

function resolveTexture(path, src) {
  const over = current ? readOverride(current.packDir, path) : null;
  if (over) return { buf: over, from: 'pack' };
  if (src?.startsWith('mod:')) {
    const jar = src.slice(4);
    try {
      const zip = cache.get(jar);
      if (zip.has(path)) return { buf: zip.read(path), from: 'mod' };
    } catch {
      /* 落到下面继续找 */
    }
  }
  if (current) {
    const zip = cache.get(current.jar);
    if (zip.has(path)) return { buf: zip.read(path), from: 'vanilla' };
  }
  for (const jar of listModJars(current?.modsDir)) {
    try {
      const zip = cache.get(jar);
      if (zip.has(path)) return { buf: zip.read(path), from: 'mod' };
    } catch {
      /* 忽略打不开的模组 */
    }
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const send = (res, code, body, headers = {}) => {
  res.writeHead(code, headers);
  res.end(body);
};
const json = (res, obj, code = 200) =>
  send(res, code, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8' });

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const { pathname } = url;
  try {
    if (!pathname.startsWith('/api/')) {
      const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
      const base = rel.startsWith('locales/') ? ROOT : join(ROOT, 'web');
      const file = join(base, rel);
      if (!file.startsWith(base) || !existsSync(file) || statSync(file).isDirectory()) {
        return send(res, 404, 'not found');
      }
      return send(res, 200, readFileSync(file), { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    }

    if (pathname === '/api/config') {
      return json(res, {
        instances: instances.map((i) => ({ id: i.id, jar: i.jarName, hasMods: i.hasMods, packDir: i.packDir })),
        current: current?.id ?? null,
        packName: config.packName,
        port: config.port,
        java: javaPath(),
      });
    }

    if (pathname === '/api/instance' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      switchInstance(body.id);
      return json(res, { ok: true, current: current.id });
    }

    if (pathname === '/api/mobs') {
      const v = getVanilla();
      const mods = [];
      for (const jar of listModJars(current?.modsDir)) {
        try {
          mods.push(...buildModMobs(jar, cache));
        } catch {
          /* 单个模组出错不影响整体 */
        }
      }
      return json(res, { vanilla: v.mobs, mods, version: v.meta.version, packFormat: v.meta.resourceMajor });
    }

    if (pathname === '/api/model') {
      const m = modelJson(url.searchParams.get('key'));
      return m ? json(res, m) : json(res, { error: '未找到该模型' }, 404);
    }

    if (pathname === '/api/texture') {
      const hit = resolveTexture(url.searchParams.get('path'), url.searchParams.get('src'));
      if (!hit) return send(res, 404, 'texture not found');
      return send(res, 200, hit.buf, { 'content-type': 'image/png', 'x-source': hit.from, 'cache-control': 'no-store' });
    }

    if (pathname === '/api/save' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const buf = Buffer.from(String(body.dataUrl).replace(/^data:image\/png;base64,/, ''), 'base64');
      const file = writeTexture(current.packDir, body.path, buf, getVanilla().meta);
      return json(res, { ok: true, file });
    }

    if (pathname === '/api/revert' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      removeTexture(current.packDir, body.path);
      return json(res, { ok: true });
    }

    if (pathname === '/api/overrides') {
      return json(res, { files: current ? listOverrides(current.packDir) : [] });
    }

    return json(res, { error: 'unknown endpoint' }, 404);
  } catch (e) {
    console.error(e);
    return json(res, { error: String(e?.message || e) }, 500);
  }
});

if (!current) {
  console.error('没有找到 Minecraft 实例。请在 config.json 里设置 minecraftRoot。');
}

server.listen(config.port, '127.0.0.1', () => {
  console.log(`怪物纹理绘制器  http://127.0.0.1:${config.port}`);
  console.log(`  实例: ${current ? current.id : '（无）'}`);
  if (current) {
    console.log(`  输出: ${current.packDir}`);
    console.log(`  模组: ${current.modsDir}`);
  }
});


