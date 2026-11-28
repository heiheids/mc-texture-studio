// 动画与数据源切换的界面级验收：
// 1) 点「走路」后，模型顶点在不同帧之间确实变化（说明动画真的跑起来了）
// 2) 「待机 / 奔跑」切换可用
// 3) 实例模式 ↔ 外部 jar 模式来回切换，列表与模型都不残留

import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = 'http://127.0.0.1:4317/';
const CLIENT_JAR = process.argv[2] || '';

let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 1400, height: 900 },
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await sleep(6500);

/** 抓取当前网格顶点的一个指纹（求和），用来判断动画是否在改顶点。 */
async function vertexFingerprint() {
  return page.evaluate(() => {
    const w = window.__mobtexViewer;
    if (!w || !w.mesh) return null;
    const arr = w.mesh.geometry.getAttribute('position').array;
    let sum = 0;
    for (let i = 0; i < arr.length; i += 7) sum += arr[i];
    return Number(sum.toFixed(4));
  });
}

// 需要一个可动部件较多的模型：僵尸（有四肢与头）
// 列表是异步拉的，先等它出现再点，避免竞态
await page.waitForFunction(
  () => [...document.querySelectorAll('.mob .nm')].some((n) => n.textContent === 'zombie'),
  { timeout: 30000 },
);
const clicked = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.mob')];
  const z = rows.find((r) => r.querySelector('.nm')?.textContent === 'zombie');
  if (!z) return false;
  z.click();
  return true;
});
ok(clicked, '找到并点击了 zombie 行');
// 等模型真正载入（贴图与几何都到位）
await page.waitForFunction(
  () => document.getElementById('modelInfo').textContent.includes('zombie'),
  { timeout: 20000 },
).catch(() => {});
ok((await page.$eval('#modelInfo', (e) => e.textContent)).includes('zombie'), '已载入僵尸模型');

// 待机：顶点会随时间缓慢变化（呼吸/转头）
const stillA = await vertexFingerprint();
await sleep(900);
const stillB = await vertexFingerprint();
ok(stillA !== null && stillA !== stillB, `待机时顶点在变化 (${stillA} → ${stillB})`);

// 走路：点击后应立刻改变姿态，并持续变化
await page.click('#animWalk');
await sleep(120);
const walkA = await vertexFingerprint();
await sleep(500);
const walkB = await vertexFingerprint();
ok(walkA !== null && walkA !== walkB, `走路时顶点在变化 (${walkA} → ${walkB})`);
ok(await page.$eval('#animWalk', (e) => e.classList.contains('active')), '「走路」按钮处于选中态');

// 奔跑：频率更高，仍应变化
await page.click('#animRun');
await sleep(120);
const runA = await vertexFingerprint();
await sleep(400);
const runB = await vertexFingerprint();
ok(runA !== runB, `奔跑时顶点在变化 (${runA} → ${runB})`);

// 关掉转头后仍应能走路（只影响头部）
await page.click('#animLook');
await sleep(300);
ok(await page.$eval('#animLook', (e) => !e.checked), '「转头」已关闭');

// 回到待机
await page.click('#animStill');
await sleep(300);
ok(await page.$eval('#animStill', (e) => e.classList.contains('active')), '「待机」按钮处于选中态');

// ---- 数据源切换：实例 → 外部 jar → 回实例
if (CLIENT_JAR) {
  await page.evaluate(async (p) => {
    await fetch('/api/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: p }) });
    window.dispatchEvent(new Event('history-refresh'));
  }, CLIENT_JAR);
  await page.evaluate(async (p) => {
    const s = document.getElementById('historySelect');
    for (let i = 0; i < 30 && ![...s.options].some((o) => o.value === p); i++) await new Promise((r) => setTimeout(r, 200));
    s.value = p;
    s.dispatchEvent(new Event('change'));
  }, CLIENT_JAR);
  await sleep(4000);

  const extState = await page.evaluate(() => ({
    count: document.querySelectorAll('.mob').length,
    tag: document.getElementById('versionTag').textContent,
  }));
  ok(extState.count > 0 && extState.count < 130, `外部源列出 ${extState.count} 个模型（原版列表是 121）`);
  ok(extState.tag.includes('client') || extState.tag.includes('jar'), `版本标签显示外部源: ${extState.tag}`);

  // 切回实例
  await page.evaluate(() => {
    const s = document.getElementById('historySelect');
    s.value = '__instance__';
    s.dispatchEvent(new Event('change'));
  });
  await sleep(4000);
  const backState = await page.evaluate(() => ({
    count: document.querySelectorAll('.mob').length,
    tag: document.getElementById('versionTag').textContent,
  }));
  ok(backState.count >= 120, `切回实例后恢复 ${backState.count} 个模型`);
  ok(backState.tag.includes('26.3'), `版本标签恢复: ${backState.tag}`);
}

ok(errors.length === 0, `页面无 JS 错误 (${errors.length})`);
if (errors.length) console.log(errors.slice(0, 4));
console.log(fail === 0 ? '\n=== 动画与切换全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await browser.close();
process.exit(fail === 0 ? 0 : 1);

