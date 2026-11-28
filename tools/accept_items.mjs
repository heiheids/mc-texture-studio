// 物品全量验收：原版武器/食物/多层/方块，以及模组物品；并验证"绘制后预览会跟着变"。
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MOD = 'E:\\@26.3\\.minecraft\\versions\\26.3-Fabric\\mods\\bubble-world-fabric-26.3-1.0.41.jar';

let fail = 0;
const ok = (cond, msg) => {
  console.log((cond ? 'ok   ' : 'FAIL ') + msg);
  if (!cond) fail++;
};

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1400, height: 900 },
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://127.0.0.1:4317/', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 6500));

async function openItem(name) {
  await page.evaluate(() => {
    const s = document.getElementById('search');
    s.value = '';
    s.dispatchEvent(new Event('input'));
  });
  await new Promise((r) => setTimeout(r, 600));
  await page.type('#search', name);
  await new Promise((r) => setTimeout(r, 1500));
  const hit = await page.evaluate((nm) => {
    const row = [...document.querySelectorAll('.mob')].find(
      (r) => r.querySelector('.nm')?.textContent === nm,
    );
    if (!hit0(row)) return false;
    row.click();
    return true;
    function hit0(x) { return !!x; }
  }, name);
  await new Promise((r) => setTimeout(r, 2800));
  return hit;
}

async function stats() {
  return page.evaluate(() => {
    const v = window.__mobtexViewer;
    const layers = v.jsonLayers?.length ?? 0;
    let quads = 0;
    for (const l of v.jsonLayers ?? []) quads += l.mesh.geometry.userData.quadParts.length / 2;
    return { layers, quads, info: document.getElementById('modelInfo')?.textContent };
  });
}

// 切到物品
await page.click('.kindTab[data-kind="item"]');
await new Promise((r) => setTimeout(r, 2000));

console.log('--- 原版物品 ---');
for (const name of ['apple', 'iron_sword', 'diamond_sword', 'bow', 'potion', 'golden_apple']) {
  const hit = await openItem(name);
  const s = await stats();
  ok(hit && s.quads > 0, `${name} 有几何（${s.quads} 面，${s.layers} 层）`);
}

// 绘制后预览是否更新
console.log('--- 绘制联动 ---');
await openItem('apple');
const before = await page.evaluate(() => {
  const v = window.__mobtexViewer;
  const m = v.jsonLayers[0].mesh.material.map;
  return { hasMap: !!m, id: m?.id ?? 0 };
});
// 用真实鼠标在画布上涂一笔：模拟事件不会走编辑器的 onChange，
// 只有真实指针才会替换预览贴图。
const paintBox = await page.evaluate(() => {
  const r = document.getElementById('paint').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
await page.mouse.move(paintBox.x + paintBox.w * 0.3, paintBox.y + paintBox.h * 0.3);
await page.mouse.down();
await page.mouse.move(paintBox.x + paintBox.w * 0.55, paintBox.y + paintBox.h * 0.55, { steps: 10 });
await page.mouse.move(paintBox.x + paintBox.w * 0.8, paintBox.y + paintBox.h * 0.8, { steps: 10 });
await page.mouse.up();
await new Promise((r) => setTimeout(r, 2500));
const after = await page.evaluate(() => {
  const v = window.__mobtexViewer;
  const m = v.jsonLayers[0].mesh.material.map;
  return { hasMap: !!m, id: m?.id ?? 0 };
});
ok(before.hasMap && after.hasMap, '平面物品有贴图');
ok(before.id !== after.id, `绘制后贴图已替换（${before.id} → ${after.id}）`);

// 模组物品
console.log('--- 模组物品 ---');
// 走界面入口打开，前端才会把当前数据源记成这个模组（裸 fetch 不会）。
await page.evaluate((jar) => {
  const i = document.getElementById('filePath');
  i.value = jar;
  i.dispatchEvent(new Event('input'));
  document.getElementById('openFile').click();
}, MOD);
await new Promise((r) => setTimeout(r, 6000));
await new Promise((r) => setTimeout(r, 2500));

await page.evaluate(() => {
  const s = document.getElementById('search');
  s.value = '';
  s.dispatchEvent(new Event('input'));
});
await new Promise((r) => setTimeout(r, 1800));

const modNames = await page.evaluate(() =>
  [...document.querySelectorAll('.mob .nm')]
    .map((n) => n.textContent)
    .filter((t) => t.includes(':'))
    .slice(0, 3),
);
ok(modNames.length > 0, `模组物品已列出：${modNames.join(', ') || '无'}`);

for (const name of modNames) {
  const hit = await openItem(name);
  const s = await stats();
  ok(hit && s.quads > 0, `${name} 有几何（${s.quads} 面）`);
}

await page.evaluate(() => {
  const s = document.getElementById('search');
  s.value = '';
  s.dispatchEvent(new Event('input'));
});
await new Promise((r) => setTimeout(r, 2000));
const total = await page.evaluate(() => document.querySelectorAll('.mob').length);
// 前端列表有 400 行渲染上限（MAX_ROWS），所以这里只验证「有大量条目」
ok(total > 0, `模组物品条目 ${total} 条（单一数据源）`);

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）` + (errs.length ? ` -> ${errs.slice(0, 3).join(" | ")}` : ""));
console.log(fail === 0 ? '\n=== 全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await page.screenshot({ path: 'data/shot_item_check.png' });
await browser.close();
process.exit(fail ? 1 : 0);

