// 需求 3 的界面级验证：多贴图方块必须在 3D 预览里合成多个图层（每个面用自己那张贴图）。
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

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
page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://127.0.0.1:4317/', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 7000));

await page.click('.kindTab[data-kind="block"]');
await new Promise((r) => setTimeout(r, 2500));

/** 选中一个方块并返回 3D 图层的统计。 */
async function pick(name) {
  await page.evaluate(() => {
    const s = document.getElementById('search');
    s.value = '';
    s.dispatchEvent(new Event('input'));
  });
  await new Promise((r) => setTimeout(r, 700));
  await page.type('#search', name);
  await new Promise((r) => setTimeout(r, 1800));
  const hit = await page.evaluate((nm) => {
    const row = [...document.querySelectorAll('.mob')].find(
      (r) => r.querySelector('.nm')?.textContent === nm,
    );
    if (!row) return false;
    row.click();
    return true;
  }, name);
  await new Promise((r) => setTimeout(r, 3200));
  const info = await page.evaluate(() => {
    const v = window.__mobtexViewer;
    const layers = v.jsonLayers || [];
    let quads = 0;
    let withTexture = 0;
    for (const l of layers) {
      quads += l.mesh.geometry.userData.quadParts.length / 2;
      if (l.mesh.material.map) withTexture++;
    }
    return {
      layers: layers.length,
      quads,
      withTexture,
      info: document.getElementById('modelInfo')?.textContent,
    };
  });
  return { hit, ...info };
}

// 多贴图方块：工作台 4 张、熔炉 3 张
const table = await pick('crafting_table_top');
ok(table.hit && table.layers >= 4, `工作台合成 ${table.layers} 层（应 ≥4）`);
ok(table.quads >= 6, `工作台 ${table.quads} 个面（应 ≥6）`);
ok(table.withTexture === table.layers, `工作台每层都贴了图（${table.withTexture}/${table.layers}）`);

const furnace = await pick('furnace_front');
ok(furnace.hit && furnace.layers >= 3, `熔炉合成 ${furnace.layers} 层（应 ≥3）`);
ok(furnace.quads >= 6, `熔炉 ${furnace.quads} 个面（应 ≥6）`);

// 单贴图方块仍应正常
const planks = await pick('oak_planks');
ok(planks.hit && planks.layers === 1 && planks.quads === 6, `单贴图方块 ${planks.quads} 面 / ${planks.layers} 层`);

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）`);
console.log(fail === 0 ? '\n=== 多贴图方块全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await page.screenshot({ path: 'data/shot_multitex.png' });
await browser.close();
process.exit(fail ? 1 : 0);
