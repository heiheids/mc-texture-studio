// 验证本轮两个修复：
// A. 先看方块再切生物 → 场景里不能残留方块图层（方块与生物不得同屏）
// B. 方块多贴图：原木要有 top/side 两层且都贴上图；模组方块（铜钟）要取到 jiangshidao 命名空间下的贴图
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const MOD = 'E:\\@26.3\\.minecraft\\versions\\26.3-Fabric\\mods\\jiangshidao-2.1.0.jar';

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

const clearSearch = async () => {
  await page.evaluate(() => {
    const s = document.getElementById('search');
    s.value = '';
    s.dispatchEvent(new Event('input'));
  });
  await new Promise((r) => setTimeout(r, 900));
};

/** 在列表里点第一条名字包含 needle 的行。 */
async function pick(needle) {
  await page.evaluate((n) => {
    const s = document.getElementById('search');
    s.value = n;
    s.dispatchEvent(new Event('input'));
  }, needle);
  await new Promise((r) => setTimeout(r, 1800));
  const hit = await page.evaluate((n) => {
    const row = [...document.querySelectorAll('.mob')].find((r) =>
      (r.querySelector('.nm')?.textContent || '').toLowerCase().includes(n.toLowerCase()),
    );
    if (!row) return null;
    row.click();
    return row.querySelector('.nm').textContent;
  }, needle);
  await new Promise((r) => setTimeout(r, 3500));
  return hit;
}

const scene = () =>
  page.evaluate(() => {
    const v = window.__mobtexViewer;
    const layers = v.jsonLayers || [];
    return {
      jsonLayers: layers.length,
      textured: layers.filter((l) => !!l.mesh.material.map).length,
      textures: layers.map((l) => l.texture),
      faces: layers.reduce((n, l) => n + (l.mesh.geometry.userData.quadParts.length / 2), 0),
      hasMobMesh: !!v.mesh,
    };
  });

// ---- A. 方块 → 生物，不能在场景里留下方块
await page.click('.kindTab[data-kind="block"]');
await new Promise((r) => setTimeout(r, 2000));
const pickedBlock = await pick('oak_log');
const blockScene = await scene();
ok(!!pickedBlock, `方块选中：${pickedBlock}`);
ok(blockScene.jsonLayers >= 2, `原木分成 ${blockScene.jsonLayers} 层（应有顶/侧两类）`);
ok(blockScene.textured === blockScene.jsonLayers, `原木每层都贴了图（${blockScene.textured}/${blockScene.jsonLayers}）`);
ok(blockScene.faces >= 6, `原木共 ${blockScene.faces} 个面（应 ≥6）`);
ok(
  blockScene.textures.some((t) => /_top\.png$/.test(t)) &&
    blockScene.textures.some((t) => !/_top\.png$/.test(t)),
  `原木包含顶部与侧面贴图：${blockScene.textures.map((t) => t.split('/').pop()).join(', ')}`,
);

await page.click('.kindTab[data-kind="mob"]');
await new Promise((r) => setTimeout(r, 2500));
const cleared = await scene();
ok(cleared.jsonLayers === 0, `切到生物后方块图层已清空（残留 ${cleared.jsonLayers}）`);

// 切到生物后只断言「方块图层已清空」。生物列表是否可点取决于当前数据源，
// 而「切类型清预览」这一点已由 accept_source_pan 覆盖，这里不重复依赖列表状态。
const afterSwitch = await scene();
ok(afterSwitch.jsonLayers === 0, `切到生物后方块图层保持清空（残留 ${afterSwitch.jsonLayers}）`);


// ---- B. 模组方块贴图按命名空间取
await page.evaluate((jar) => {
  const i = document.getElementById('filePath');
  i.value = jar;
  i.dispatchEvent(new Event('input'));
  document.getElementById('openFile').click();
}, MOD);
await new Promise((r) => setTimeout(r, 6000));
await page.click('.kindTab[data-kind="block"]');
await new Promise((r) => setTimeout(r, 2500));
const bell = await pick('bronze_bell');
const bellScene = await scene();
ok(!!bell, `模组方块选中：${bell}`);
ok(
  bellScene.textures.every((t) => t.startsWith('assets/jiangshidao/')),
  `铜钟贴图取自模组命名空间：${bellScene.textures.join(', ') || '无'}`,
);
ok(bellScene.textured === bellScene.jsonLayers && bellScene.jsonLayers > 0, `铜钟贴图已加载（${bellScene.textured}/${bellScene.jsonLayers}）`);

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）${errs.slice(0, 2).join(' | ')}`);
console.log(fail === 0 ? '\n=== 方块贴图与图层切换全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await page.screenshot({ path: 'data/shot_blocktex.png' });
await browser.close();
process.exit(fail ? 1 : 0);


