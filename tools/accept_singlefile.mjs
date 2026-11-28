// 单文件界面验收：只有一个文件路径；没有实例/混合入口；三个输出可用。
import puppeteer from 'puppeteer-core';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const JAR = 'E:\\@26.3\\.minecraft\\versions\\26.3-Fabric\\mods\\jiangshidao-2.1.0.jar';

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

// 1) 只剩一个路径入口
const has = await page.evaluate(() => {
  const q = (id) => !!document.getElementById(id);
  return {
    filePath: q('filePath'),
    browseFile: q('browseFile'),
    openFile: q('openFile'),
    historySelect: q('historySelect'),
    saveBtn: q('saveBtn'),
    writeBackBtn: q('writeBackBtn'),
    exportBtn: q('exportBtn'),
    instanceSelect: q('instanceSelect'),
    sourceSelect: q('sourceSelect'),
    sourceBrowse: q('sourceBrowse'),
    downloadJarBtn: q('downloadJarBtn'),
  };
});
ok(has.filePath && has.browseFile && has.openFile, '只有一个文件路径入口（输入框 + 浏览 + 打开）');
ok(has.instanceSelect === false, '输出实例选择器已移除');
ok(has.sourceSelect === false && has.sourceBrowse === false, '原版/模组混用下拉已移除');
ok(has.downloadJarBtn === false, '多余的「下载 jar」已移除');
ok(has.historySelect, '最近打开下拉存在');
ok(has.saveBtn && has.writeBackBtn && has.exportBtn, '三种输出都在（资源包 / 写回 jar / 导出模型）');

// 2) 通过路径输入打开一个模组 jar
await page.evaluate((jar) => {
  const input = document.getElementById('filePath');
  input.value = jar;
  input.dispatchEvent(new Event('input'));
  document.getElementById('openFile').click();
}, JAR);
await new Promise((r) => setTimeout(r, 6000));

const after = await page.evaluate(() => ({
  状态: document.getElementById('status')?.textContent,
  列表数: document.querySelectorAll('.mob').length,
  标签: document.getElementById('sourceTag')?.textContent,
  写回可用: !document.getElementById('writeBackBtn')?.disabled,
  导出可用: !document.getElementById('exportBtn')?.disabled,
}));
console.log('打开后:', JSON.stringify(after));
ok(after.列表数 > 0, `打开 jar 后列出 ${after.列表数} 个模型`);
ok((after.标签 || '').length > 0, `当前文件标签：${after.标签}`);
ok(after.写回可用, '写回 jar 按钮已启用');
ok(after.导出可用, '导出模型按钮已启用');

// 3) 历史下拉里应有刚打开的文件
const hist = await page.evaluate(() =>
  [...(document.getElementById('historySelect')?.options || [])].map((o) => o.value).filter(Boolean),
);
ok(hist.length > 0, `最近打开有 ${hist.length} 条记录`);

ok(errs.length === 0, `页面无 JS 错误（${errs.length}）${errs.slice(0, 2).join(' | ')}`);
console.log(fail === 0 ? '\n=== 单文件界面全部通过 ===' : `\n=== ${fail} 项失败 ===`);
await page.screenshot({ path: 'data/shot_singlefile.png' });
await browser.close();
process.exit(fail ? 1 : 0);
