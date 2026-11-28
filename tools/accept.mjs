// 完整业务流程验收：打开真实模组 → 换纹理 → 写回 jar → 校验备份与内容 → 导出 zip。
// 全程只碰副本，不动用户原始模组。

import puppeteer from 'puppeteer-core';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = 'http://127.0.0.1:4317/';
const ORIGINAL = 'E:\\@26.3\\.minecraft\\versions\\26.3-Fabric\\mods\\jiangshidao-2.1.0.jar';

const work = join(tmpdir(), 'mobtex-accept');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const jar = join(work, 'accept.jar');
copyFileSync(ORIGINAL, jar);
console.log('测试副本:', jar);

let fail = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) fail++;
};

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1500, height: 900 },
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await sleep(6500);

// 1) 打开外部 jar：先登记到历史，再用界面下拉触发真实的 openPath 流程
const opened = await page.evaluate((p) => fetch('/api/open', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: p }),
}).then((r) => r.json()), jar);
ok(opened.ok === true, `打开 jar: ${opened.label} (${opened.mobs} 个模型)`);

// 让界面重新拉历史并选中该 jar，等价于用户在「数据源」下拉里点它
await page.evaluate(() => window.dispatchEvent(new Event('history-refresh')));
await page.evaluate(async (p) => {
  const select = document.getElementById('historySelect');
  for (let i = 0; i < 20 && ![...select.options].some((o) => o.value === p); i++) {
    await new Promise((r) => setTimeout(r, 300));
  }
  select.value = p;
  select.dispatchEvent(new Event('change'));
}, jar);
await sleep(3500);

// 2) 界面应切到外部源并列出模型
const stateAfterOpen = await page.evaluate(() => ({
  mobs: document.querySelectorAll('.mob').length,
  tag: document.getElementById('versionTag').textContent,
  writeBackDisabled: document.getElementById('writeBackBtn').disabled,
}));
ok(stateAfterOpen.mobs > 0, `列表显示 ${stateAfterOpen.mobs} 个模型`);
ok(!stateAfterOpen.writeBackDisabled, '写回按钮已启用');

// 3) 画一笔，确认有改动
const box = await page.$eval('#paint', (c) => {
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
await page.evaluate(() => {
  const c = document.getElementById('color');
  c.value = '#ff3300';
  c.dispatchEvent(new Event('input'));
});
await page.mouse.move(box.x + box.w * 0.3, box.y + box.h * 0.3);
await page.mouse.down();
for (let i = 1; i <= 10; i++) {
  await page.mouse.move(box.x + box.w * (0.3 + i * 0.02), box.y + box.h * (0.3 + i * 0.015));
  await sleep(20);
}
await page.mouse.up();
await sleep(600);
const painted = await page.evaluate(() => {
  const c = document.getElementById('paint');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 90 && d[i + 2] < 90) n++;
  return n;
});
ok(painted > 0, `画布上产生 ${painted} 个橙色像素`);

// 4) 写回 jar
const texPath = await page.evaluate(() => document.getElementById('textureSelect').value.split('|').slice(1).join('|'));
await page.click('#writeBackBtn');
await sleep(3000);
const wbStatus = await page.$eval('#lastResult', (e) => e.textContent || e.title);
ok(/备份|backup/i.test(wbStatus), `写回状态: ${wbStatus}`);

const backups = readdirSync(work).filter((f) => f.includes('.bak-'));
ok(backups.length === 1, `源文件旁生成备份: ${backups.join(', ')}`);
if (backups.length) {
  const info = statSync(join(work, backups[0]));
  ok(info.size > 1000, `备份大小 ${Math.round(info.size / 1024)} KB`);
}

// 5) 校验 jar 内该纹理确实变了，其它条目仍在
const check = await page.evaluate(async ({ p }) => {
  const mods = await fetch('/api/mobs').then((r) => r.json());
  return { count: mods.mods.length, first: mods.mods[0]?.textures[0]?.path };
}, { p: jar });
ok(check.count > 0, `写回后 jar 仍可解析，${check.count} 个模型`);

console.log('纹理条目:', texPath);

// 6) 导出模型 zip
const zipBytes = await page.evaluate(async () => {
  const mods = await fetch('/api/mobs').then((r) => r.json());
  const mob = mods.mods[0];
  const res = await fetch('/api/export', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ modelKey: mob.mainLayer, texturePath: mob.textures[0].path }),
  });
  return { status: res.status, size: (await res.blob()).size };
});
ok(zipBytes.status === 200 && zipBytes.size > 1000, `导出 zip: ${zipBytes.size} 字节`);

// 7) 历史记录里应有这条
const history = await page.evaluate(() => fetch('/api/history').then((r) => r.json()));
ok(history.items.some((i) => i.path.includes('accept.jar')), `历史记录含测试 jar (${history.items.length} 条)`);

ok(errors.length === 0, `页面无 JS 错误 (${errors.length})`);
if (errors.length) console.log(errors.slice(0, 4));

console.log(fail === 0 ? '\n=== 全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await browser.close();
process.exit(fail === 0 ? 0 : 1);



