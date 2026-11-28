// 验证新界面：无脚本错误、数据源下拉可用、切原版会清空外部源、滚轮缩放生效。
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

// 1) 旧控件确实不在了
const leftovers = await page.evaluate(() =>
  ['settingsBtn', 'browserPickJar', 'openBtn', 'closeBtn', 'gameDirInput', 'jarPathInput', 'srcVersion', 'srcMod']
    .filter((id) => document.getElementById(id)),
);
ok(leftovers.length === 0, `旧打开控件已移除（残留 ${leftovers.join(',') || '无'}）`);

// 2) 数据源下拉
const select = await page.evaluate(() => {
  const s = document.getElementById('sourceSelect');
  return {
    存在: !!s,
    项数: s ? s.options.length : 0,
    原版项: s ? [...s.options].filter((o) => o.value.startsWith('vanilla:')).length : 0,
    模组项: s ? [...s.options].filter((o) => o.value.startsWith('mod:')).length : 0,
    当前值: s?.value,
  };
});
ok(select.存在 && select.原版项 >= 1, `数据源下拉有原版项（${select.原版项} 个）`);
ok(select.模组项 > 0, `数据源下拉有模组项（${select.模组项} 个）`);

// 3) 选一个模组，再切回原版：外部源必须被清空
const modValue = await page.evaluate(() => {
  const s = document.getElementById('sourceSelect');
  const opt = [...s.options].find((o) => o.value.startsWith('mod:'));
  return opt?.value || null;
});
if (modValue) {
  await page.evaluate((v) => {
    const s = document.getElementById('sourceSelect');
    s.value = v;
    s.dispatchEvent(new Event('change'));
  }, modValue);
  await new Promise((r) => setTimeout(r, 4000));
  const opened = await page.evaluate(() => document.getElementById('sourceTag')?.textContent);
  ok(!!opened, `已切到模组：${opened}`);

  const vanillaValue = await page.evaluate(() => {
    const s = document.getElementById('sourceSelect');
    return [...s.options].find((o) => o.value.startsWith('vanilla:'))?.value;
  });
  await page.evaluate((v) => {
    const s = document.getElementById('sourceSelect');
    s.value = v;
    s.dispatchEvent(new Event('change'));
  }, vanillaValue);
  await new Promise((r) => setTimeout(r, 4000));
  const tag = await page.evaluate(() => document.getElementById('sourceTag')?.textContent);
  ok(tag.includes('原版'), `切回原版后数据源为「${tag}」`);
  const mobs = await (await fetch('http://127.0.0.1:4317/api/mobs')).json();
  ok(
    (mobs.vanilla || []).length > 0 && !mobs.label,
    `外部源已清空（vanilla=${(mobs.vanilla || []).length}）`,
  );
} else {
  ok(false, '没有模组项可测');
}

// 4) 滚轮缩放：先选一个方块，看 zoom 变化
await page.click('.kindTab[data-kind="block"]');
await new Promise((r) => setTimeout(r, 2500));
await page.type('#search', 'oak_planks');
await new Promise((r) => setTimeout(r, 1800));
await page.evaluate(() => {
  [...document.querySelectorAll('.mob')]
    .find((r) => r.querySelector('.nm')?.textContent === 'oak_planks')
    ?.click();
});
await new Promise((r) => setTimeout(r, 3000));

const zoomBefore = await page.evaluate(() => window.__mobtexEditor?.zoom ?? 0);
const box = await page.evaluate(() => {
  const r = document.getElementById('paint').getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
await page.mouse.move(box.x, box.y);
await page.mouse.wheel({ deltaY: -120 });
await new Promise((r) => setTimeout(r, 800));
const zoomAfterUp = await page.evaluate(() => window.__mobtexEditor?.zoom ?? 0);
await page.mouse.wheel({ deltaY: 120 });
await new Promise((r) => setTimeout(r, 800));
const zoomAfterDown = await page.evaluate(() => window.__mobtexEditor?.zoom ?? 0);
ok(zoomAfterUp > zoomBefore, `滚轮上滚放大（${zoomBefore} → ${zoomAfterUp}）`);
ok(zoomAfterDown < zoomAfterUp, `滚轮下滚缩小（${zoomAfterUp} → ${zoomAfterDown}）`);

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）${errs.slice(0, 2).join(' | ')}`);
console.log(fail === 0 ? '\n=== 全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await page.screenshot({ path: 'data/shot_newui.png' });
await browser.close();
process.exit(fail ? 1 : 0);
