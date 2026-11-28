// 动画回归（适配单文件界面）：
// 打开原版 client.jar → 用 data-id 选中僵尸 → 点 animStill/animWalk/animRun 验证顶点在动。
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
// 用法：node tools/accept_anim2.mjs <客户端jar路径>
const JAR = process.argv[2];
if (!JAR) {
  console.error('请给出客户端 jar 路径：node tools/accept_anim2.mjs <client.jar>');
  process.exit(1);
}

let fail = 0;
const ok = (c, m) => {
  console.log((c ? 'ok   ' : 'FAIL ') + m);
  if (!c) fail++;
};

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1400, height: 900 },
});
const page = await browser.newPage();
const errs = [];
const notFound = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url()); });
await page.goto('http://127.0.0.1:4317/', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 7000));

await page.evaluate((jar) => {
  const i = document.getElementById('filePath');
  i.value = jar;
  i.dispatchEvent(new Event('input'));
  document.getElementById('openFile').click();
}, JAR);
await new Promise((r) => setTimeout(r, 6000));

ok(notFound.length === 0, `加载时无 404（${notFound.length}）`);
const listed = await page.evaluate(() => document.querySelectorAll('.mob').length);
ok(listed >= 100, `原版 client.jar 列出 ${listed} 个模型（应 ≥100）`);

// 用 data-id 精确选中僵尸（名称随语言变，data-id 不变）
const picked = await page.evaluate(() => {
  const all = [...document.querySelectorAll('.mob')];
  const row =
    all.find((r) => r.dataset.id.endsWith('.ZombieModel')) ||
    all.find((r) => r.dataset.id.endsWith('.BabyZombieModel')) ||
    all.find((r) => /monster\.zombie\./i.test(r.dataset.id)) ||
    all.find((r) => /zombie/i.test(r.dataset.id));
  if (!row) return null;
  row.click();
  return row.dataset.id;
});
ok(!!picked, `选中僵尸：${picked || '未找到'}`);
await new Promise((r) => setTimeout(r, 3500));

/** 取顶点样本，用于判断是否在动。 */
const sample = () =>
  page.evaluate(() => {
    const v = window.__mobtexViewer;
    const g = v?.mesh?.geometry || v?.jsonLayers?.[0]?.mesh?.geometry;
    if (!g) return null;
    const a = g.attributes.position.array;
    if (!a || a.length < 63) return null;
    return [a[0], a[1], a[2], a[30], a[31], a[32], a[60], a[61], a[62]];
  });

async function moving(label, btnId) {
  if (btnId) {
    const clicked = await page.evaluate((id) => {
      const b = document.getElementById(id);
      if (!b) return false;
      b.click();
      return true;
    }, btnId);
    if (!clicked) { console.log(`skip 缺少按钮 ${btnId}`); return; }
    await new Promise((r) => setTimeout(r, 1200));
  }
  const before = await sample();
  await new Promise((r) => setTimeout(r, 800));
  const after = await sample();
  const moved = !!(before && after && before.some((n, i) => Math.abs(n - after[i]) > 1e-6));
  ok(moved, `${label}时顶点在变化${before ? '' : '（顶点为空）'}`);
}

await moving('待机', 'animStill');
await moving('走路', 'animWalk');
await moving('奔跑', 'animRun');

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）${errs.slice(0, 2).join(' | ')}`);
console.log(fail === 0 ? '\n=== 动画回归全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await browser.close();
process.exit(fail ? 1 : 0);


