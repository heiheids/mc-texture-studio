// 验证第 1/5/6 项：
// - 打开模组后，物品/方块/生物三个标签只显示模组条目（不出现原版）
// - 右键在绘制区拖动会改变滚动位置（平移图片）
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
// 用法：node tools/accept_source_pan.mjs <模组jar路径>
const JAR = process.argv[2];
if (!JAR) {
  console.error('请给出模组 jar 路径：node tools/accept_source_pan.mjs <mod.jar>');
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
page.on('pageerror', (e) => errs.push(e.message));
await page.goto('http://127.0.0.1:4317/', { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 7000));

// 打开模组
await page.evaluate((jar) => {
  const i = document.getElementById('filePath');
  i.value = jar;
  i.dispatchEvent(new Event('input'));
  document.getElementById('openFile').click();
}, JAR);
await new Promise((r) => setTimeout(r, 6000));

/** 当前列表的条目 id 与标题。 */
const snapshot = () =>
  page.evaluate(() => ({
    ids: [...document.querySelectorAll('#mobList .mob')].map((r) => r.dataset.id),
    titles: [...document.querySelectorAll('#mobList .groupTitle')].map((h) => h.textContent),
  }));

// 生物标签
const mob = await snapshot();
ok(mob.ids.length > 0, `生物：${mob.ids.length} 条`);
ok(mob.ids.every((id) => id.includes('jiangshidao')), '生物只有模组条目（无原版）');
ok(mob.titles.length === 1, `生物只有一个分组标题（${mob.titles.join(' | ')}）`);

// 物品标签
await page.click('.kindTab[data-kind="item"]');
await new Promise((r) => setTimeout(r, 2500));
const item = await snapshot();
ok(item.ids.length > 0, `物品：${item.ids.length} 条`);
ok(item.ids.every((id) => id.startsWith('jiangshidao:')), '物品只有模组条目（无原版）');

// 方块标签
await page.click('.kindTab[data-kind="block"]');
await new Promise((r) => setTimeout(r, 2500));
const block = await snapshot();
ok(block.ids.length > 0, `方块：${block.ids.length} 条`);
ok(block.ids.every((id) => id.startsWith('jiangshidao:')), '方块只有模组条目（无原版）');

// 右键拖动平移
const pan = await page.evaluate(async () => {
  // 先放大，让内容溢出容器，否则没有可滚动的空间
  const ed = window.__mobtexEditor;
  if (ed && typeof ed.setZoom === 'function') ed.setZoom(16);
  else document.getElementById('zoomIn')?.click();
  await new Promise((r) => setTimeout(r, 600));

  const paint = document.getElementById('paint');
  const stack = document.getElementById('stack') || paint?.parentElement;
  const scroll = document.querySelector('.canvasScroll') || stack?.parentElement;
  if (!scroll || !paint) return { err: 'missing element' };
  const before = { left: scroll.scrollLeft, top: scroll.scrollTop };
  const rect = paint.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const ev = (type, extra) =>
    paint.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y, ...extra,
    }));
  ev('pointerdown', { button: 2, buttons: 2 });
  ev('pointermove', { button: -1, buttons: 2, clientX: x - 60, clientY: y - 40 });
  ev('pointerup', { button: 2, buttons: 0, clientX: x - 60, clientY: y - 40 });
  await new Promise((r) => setTimeout(r, 200));
  return { before, after: { left: scroll.scrollLeft, top: scroll.scrollTop } };
});
if (pan.err) ok(false, '找到绘制区与滚动容器');
else {
  const moved = pan.after.left !== pan.before.left || pan.after.top !== pan.before.top;
  ok(moved, `右键拖动平移生效（${pan.before.left},${pan.before.top} → ${pan.after.left},${pan.after.top}）`);
}

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）${errs.slice(0, 2).join(' | ')}`);
console.log(fail === 0 ? '\n=== 数据源切换与拖动平移全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await browser.close();
process.exit(fail ? 1 : 0);
