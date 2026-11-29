// 应用装配：拿数据、串起三维预览与纹理编辑器、处理保存/还原/实例切换。
// 业务逻辑都在各模块里，这里只做编排。

import { Viewer, uvRects } from './viewer.js';
import { TextureEditor } from './editor.js';
import { initI18n, setLocale, t, applyStatic, availableLocales } from './i18n.js';
import { renderTextureList, loadJsonModel } from './browse.js';
import { createSourceController, bindSingleFile } from './source.js';
import { DraftStore } from './drafts.js';
import { createBatchController } from './batch.js';

const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  mobs: [],
  mods: [],
  mob: null,
  dirty: false,
  texPath: null,
  texSrc: null,
  externalPath: null,
  externalLabel: null,
  category: 'mob',
};

const drafts = new DraftStore();

const viewer = new Viewer($('viewer'));
const editor = new TextureEditor({
  paintCanvas: $('paint'),
  overlayCanvas: $('overlay'),
  stackEl: $('canvasStack'),
  scrollEl: $('canvasScroll'),
  legendEl: $('legend'),
  onChange: () => {
    if (viewer.jsonMode) viewer.updateJsonTexture(editor.paint, state.texPath);
    else viewer.setTexture(editor.paint);
    state.dirty = true;
    $('saveBtn').disabled = false;
    rememberDraft();
    // 撤销/重做按钮的可用状态要跟着编辑缓冲变化
    $('undoBtn').disabled = editor.undoStack.length === 0;
    $('redoBtn').disabled = editor.redoStack.length === 0;
  },
});
if (typeof window !== 'undefined') window.__mobtexEditor = editor;
editor.showUv = true;

// 浏览器缩放/换屏：WebGL 与像素画布都要按新的 dpr 重算，否则会发虚
viewer.onDprChange = () => editor.relayout();
window.addEventListener('resize', () => {
  clearTimeout(window.__mobtexResizeTimer);
  window.__mobtexResizeTimer = setTimeout(() => editor.relayout(), 150);
});
editor.onColorPicked = (c) => { $('color').value = c; };

// ---------------------------------------------------------------- 分栏拖动

/**
 * 3D 视图与绘制区之间的分割条。
 * 拖动改变右栏宽度（CSS 变量 --editor-w），并记到 localStorage，
 * 下次打开保持上次的宽度；拖动结束后通知画布重新排版。
 */
function bindSplitBar() {
  const bar = document.getElementById('splitBar');
  const main = document.getElementById('main');
  if (!bar || !main) return;

  const MIN_VIEWER = 240;
  const MIN_EDITOR = 260;
  const KEY = 'mobtex.editorWidth';

  const clamp = (w) => {
    const total = main.clientWidth;
    const max = Math.max(MIN_EDITOR, total - MIN_VIEWER - bar.offsetWidth);
    return Math.min(max, Math.max(MIN_EDITOR, w));
  };
  const apply = (w, remember) => {
    const width = clamp(w);
    main.style.setProperty('--editor-w', width + 'px');
    if (remember) {
      try {
        localStorage.setItem(KEY, String(width));
      } catch {
        /* 隐私模式下写不了，忽略 */
      }
    }
    return width;
  };

  // 恢复上次宽度
  let saved = 0;
  try {
    saved = Number(localStorage.getItem(KEY)) || 0;
  } catch {
    saved = 0;
  }
  if (saved > 0) apply(saved, false);

  let dragging = false;
  let startX = 0;
  let startW = 0;

  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startW = main.getBoundingClientRect().right - bar.getBoundingClientRect().left - bar.offsetWidth / 2;
    // 直接用右栏实际宽度，避免和 CSS 变量不同步
    const editor = document.getElementById('editorWrap');
    if (editor) startW = editor.getBoundingClientRect().width;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
  });

  bar.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    // 往左拖 = 右栏变宽
    apply(startW - (e.clientX - startX), false);
  });

  const stop = () => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove('dragging');
    const editor = document.getElementById('editorWrap');
    if (editor) apply(editor.getBoundingClientRect().width, true);
    window.__mobtexEditor?.relayout();
  };
  for (const ev of ['pointerup', 'pointercancel']) {
    bar.addEventListener(ev, stop);
  }

  // 双击复位
  bar.addEventListener('dblclick', () => {
    apply(460, true);
    window.__mobtexEditor?.relayout();
  });
}

// ---------------------------------------------------------------- 草稿缓冲

/** 把当前画布内容记进草稿缓冲（自动临时保存由 DraftStore 自己负责）。 */
function rememberDraft() {
  if (!state.texPath || !editor.pixels) return;
  drafts.put({
    src: state.texSrc || 'vanilla',
    path: state.texPath,
    label: String(state.texPath).split('/').pop() || state.texPath,
    dataUrl: editor.toDataUrl(),
    width: editor.width,
    height: editor.height,
    // 生物：记下烘焙几何的 key，导出时把几何一并写进 zip
    modelKey: state.category === 'mob' ? state.mob?.mainLayer || null : null,
  });
}

/** 刷新「批量导出」徽标与按钮状态。 */
function refreshDraftBadge() {
  const n = drafts.size();
  const cnt = document.getElementById('draftCount');
  const btn = document.getElementById('batchBtn');
  if (cnt) cnt.textContent = String(n);
  if (btn) btn.disabled = n === 0;
  const png = document.getElementById('exportPngBtn');
  if (png) png.disabled = !state.texPath;
}

// ---------------------------------------------------------------- 小工具

function status(key, kind = '', vars) {
  const node = $('status');
  node.textContent = t(key, vars);
  node.className = kind;
}

async function api(path, options) {
  const res = await fetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status}`);
  return body;
}

// ---------------------------------------------------------------- 生物列表

/** 选中物品/方块贴图：清空 3D 预览，直接进入贴图编辑。 */
async function selectTextureOnly(item) {
  state.mob = { id: item.id, name: item.name, textures: [item], mainLayer: null, kind: state.category };
  state.texPath = null;
  refreshActionButtons();
  viewer.setModel(null);
  $('modelInfo').textContent = t('kind.noPreview');
  $('pickInfo').textContent = '';
  editor.setUvRects([]);
  const select = $('textureSelect');
  select.textContent = '';
  const opt = document.createElement('option');
  opt.value = 'vanilla|' + item.path;
  opt.textContent = item.name + '.png';
  select.append(opt);
  select.disabled = false;
  await loadTexture(item.path, item.src || 'vanilla');

  // JSON 模型：按贴图拆层渲染，多贴图方块才能完整显示
  try {
    const layerSet = await loadJsonModel(state.category, item.name, item.path, item.src);
    if (layerSet && layerSet.layers && layerSet.layers.length) {
      const quads = await viewer.setJsonLayers(layerSet.layers, async (texPath) => {
        const res = await fetch(
          '/api/texture?path=' + encodeURIComponent(texPath) +
            '&src=' + encodeURIComponent(item.src || 'vanilla'),
        );
        if (!res.ok) return null;
        return createImageBitmap(await res.blob());
      });
      viewer.updateJsonTexture(editor.paint, item.path);

      // 多贴图方块：把每一层的贴图都放进下拉，可以逐张切换编辑，
      // 否则原木这类模型只能改侧面，顶/底贴图根本改不到。
      const layerSrc = item.src || 'vanilla';
      if (layerSet.layers.length > 1) {
        select.textContent = '';
        for (const layer of layerSet.layers) {
          const o = document.createElement('option');
          o.value = layerSrc + '|' + layer.texture;
          o.textContent = layer.texture.split('/').pop();
          if (layer.texture === item.path) o.selected = true;
          select.append(o);
        }
        select.disabled = false;
      }
      const note = layerSet.layers.length > 1 ?
        ' · 共 ' + layerSet.layers.length + ' 张贴图（已全部合成显示）' : '';
      $('modelInfo').textContent =
        item.name + ' · ' + quads + ' quads' + note;
      editor.setUvRects([]);
      editor.renderLegend();
    } else {
      $('modelInfo').textContent = t('kind.noPreview');
    }
  } catch (e) {
    console.error('3D 预览失败:', e);
    $('modelInfo').textContent = t('kind.noPreview');
  }
  document.getElementById('exportBtn').disabled = false;
}

/** 当前数据源：单一来源，原版或单个模组，二者不混用。 */
function currentSrc() {
  return state.externalPath ? 'mod:' + state.externalPath : 'vanilla';
}
/** 左侧类型切换：生物 / 物品 / 方块。 */
function bindKindTabs() {
  const tabs = document.querySelectorAll('.kindTab');
  for (const tab of tabs) {
    tab.addEventListener('click', async () => {
      const kind = tab.dataset.kind;
      state.category = kind;
      for (const b of tabs) b.classList.toggle('active', b === tab);
      // 切换类型先把 3D 预览清干净：方块与生物是两套网格，
      // 不清的话切过去会看到上一个类型的模型还留在场景里。
      state.mob = null;
      state.texPath = null;
      viewer.setModel(null);
      viewer.clearJson();
      $('modelInfo').textContent = '';
      editor.setUvRects([]);
      refreshActionButtons();
      // 清空搜索框：上一个类型的搜索词会把新类型的列表过滤成空列表。
      const searchEl = $('search');
      if (searchEl) searchEl.value = '';
      await rerenderList('');
    });
  }
}

/** 按当前类型重画左侧列表。 */
async function rerenderList(filter) {
  if (state.category === 'mob') {
    renderMobList(filter);
    return;
  }
  await renderTextureList(state.category, filter, {
    api,
    src: currentSrc(),
    onSelect: (item) => selectTextureOnly(item),
  });
}

function renderMobList(filter = '') {
  const box = $('mobList');
  box.textContent = '';
  const f = filter.trim().toLowerCase();
  const match = (m) => !f || m.name.toLowerCase().includes(f);

  const section = (titleKey, list) => {
    if (!list.length) return;
    const head = document.createElement('div');
    head.className = 'groupTitle';
    head.textContent = `${t(titleKey)} (${list.length})`;
    box.append(head);
    for (const mob of list) {
      const row = document.createElement('div');
      row.className = 'mob';
      row.dataset.id = mob.id;
      if (state.mob?.id === mob.id) row.classList.add('active');

      const img = document.createElement('img');
      const tex = mob.textures[0];
      if (tex) img.src = `/api/texture?path=${encodeURIComponent(tex.path)}&src=${encodeURIComponent(tex.src)}`;

      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = mob.name;

      const count = document.createElement('span');
      count.className = 'cnt';
      count.textContent = mob.textures.length > 1 ? String(mob.textures.length) : '';

      row.append(img, name, count);
      row.addEventListener('click', () => selectMob(mob));
      box.append(row);
    }
  };

  // 单一数据源：只列出当前来源的生物，原版与模组不混排。
  if (state.externalPath) section('ui.mods', state.mods.filter(match));
  else section('ui.vanilla', state.mobs.filter(match));
}

// ---------------------------------------------------------------- 选择生物

async function selectMob(mob) {
  state.mob = mob;
  state.texPath = null; // 换生物时先作废旧纹理，避免按钮状态残留
  refreshActionButtons();
  editor.markPick(null);
  $('pickInfo').textContent = '';
  status('status.loadingModel');

  try {
    const model = await api(`/api/model?key=${encodeURIComponent(mob.mainLayer)}`);
    viewer.setModel(model);
    $('modelInfo').textContent =
      `${mob.name} · ${model.tex[0]}×${model.tex[1]} · ${viewer.mesh.geometry.userData.quadParts.length / 2} quads`;
    editor.setUvRects(uvRects(model));

    const select = $('textureSelect');
    select.textContent = '';
    for (const tex of mob.textures) {
      const opt = document.createElement('option');
      opt.value = `${tex.src}|${tex.path}`;
      opt.textContent = `${tex.label}.png`;
      select.append(opt);
    }
    select.disabled = mob.textures.length === 0;
    if (!mob.textures.length) {
      status('status.noTexture', 'err');
      return;
    }
    await loadTexture(mob.textures[0].path, mob.textures[0].src);
    editor.renderLegend();
    await rerenderList($('search').value);
  } catch (e) {
    status(String(e.message || e), 'err');
  }
}

async function loadTexture(path, src) {
  status('status.loadingTexture');
  const res = await fetch(`/api/texture?path=${encodeURIComponent(path)}&src=${encodeURIComponent(src)}`);
  if (!res.ok) throw new Error(t('status.failed'));
  const from = res.headers.get('x-source');
  const bitmap = await createImageBitmap(await res.blob());
  state.texPath = path;
  state.texSrc = src;
  state.dirty = false;

  editor.loadBitmap(bitmap);
  // 这张贴图本次会话里改过：直接把草稿像素放回画布，切回来不会丢
  const draft = drafts.get(src, path);
  if (draft && draft.width && draft.height) {
    try {
      const blob = await (await fetch(draft.dataUrl)).blob();
      editor.loadBitmap(await createImageBitmap(blob));
    } catch {
      /* 草稿坏了就退回原图 */
    }
  }
  viewer.setTexture(editor.paint);
  document.getElementById('zoomLabel').textContent = '×' + editor.zoom;
  refreshActionButtons();
  status(from === 'pack' ? 'status.edited' : 'status.loaded', from === 'pack' ? 'ok' : '');
}

/**
 * 动作按钮的可用性集中判断：
 * - 导出模型：选中生物即可导出（之前一直禁用是缺陷）
 * - 写回 jar：只有「直接打开了 jar」时才有意义，实例模式下改动走资源包
 */
function refreshActionButtons() {
  const hasMob = Boolean(state.mob && state.texPath);
  document.getElementById('saveBtn').disabled = !hasMob;
  document.getElementById('revertBtn').disabled = !hasMob;
  document.getElementById('exportBtn').disabled = !hasMob;

  const pngBtn = document.getElementById('exportPngBtn');
  if (pngBtn) pngBtn.disabled = !hasMob;

  const wb = document.getElementById('writeBackBtn');
  const canWriteBack = hasMob && Boolean(state.externalPath);
  wb.disabled = !canWriteBack;
  wb.title = canWriteBack ? `写入 ${state.externalPath}` : t('ui.writebackHint');
}

// ---------------------------------------------------------------- 实例与语言


async function switchInstance(id) {
  status('status.loadingModel');
  await api('/api/instance', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  await reloadMobs();
}

async function fillLocales() {
  const select = $('localeSelect');
  select.textContent = '';
  for (const loc of availableLocales) {
    const opt = document.createElement('option');
    opt.value = loc.id;
    opt.textContent = loc.label;
    select.append(opt);
  }
}

async function reloadMobs() {
  const data = await api('/api/mobs');
  state.mobs = data.vanilla;
  state.mods = data.mods;
  const sourceLabel = data.source === 'external' ? (data.label || 'jar') : (data.version || '');
  { const bt = document.getElementById('buildTag'); if (bt) bt.textContent = (state.config && state.config.build) ? ('build ' + state.config.build) : ''; }
  $('versionTag').textContent = `${sourceLabel} · ${t('info.packFormat')} ${data.packFormat}`;
  $('modelInfo').textContent = '';
  $('packPath').textContent = state.config.instances.find((i) => i.id === state.config.current)?.packDir || '';
  renderMobList($('search').value);
  const pool = state.mobs.length ? state.mobs : state.mods;
  const first = state.mobs.find((m) => m.name === 'creeper') || pool[0];
  if (first) await selectMob(first);
}

// ---------------------------------------------------------------- 事件绑定

function bindEvents() {
  $('search').addEventListener('input', (e) => { rerenderList(e.target.value).catch(() => {}); });
  $('pickToggle').addEventListener('change', (e) => {
    // 关掉定位标记：3D 点选后的方框/圆圈不再压在贴图上，方便直接画
    editor.showPick = e.target.checked;
    editor.drawOverlay();
  });

  $('uvToggle').addEventListener('change', (e) => {
    editor.showUv = e.target.checked;
    editor.drawOverlay();
    editor.renderLegend();
  });
  $('color').addEventListener('input', (e) => { editor.color = e.target.value; });
  $('brush').addEventListener('input', (e) => {
    editor.brush = Number(e.target.value);
    $('brushLabel').textContent = `${editor.brush}px`;
  });
  $('zoomIn').addEventListener('click', () => { $('zoomLabel').textContent = `×${editor.setZoom(editor.zoom + 1)}`; });
  $('zoomOut').addEventListener('click', () => { $('zoomLabel').textContent = `×${editor.setZoom(editor.zoom - 1)}`; });

  for (const btn of document.querySelectorAll('.tool')) {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  }

  $('textureSelect').addEventListener('change', async (e) => {
    const [src, ...rest] = e.target.value.split('|');
    await loadTexture(rest.join('|'), src);
    // 多贴图模型：把编辑中的这张同步到对应的那一层
    if (viewer.jsonMode) viewer.updateJsonTexture(editor.paint, rest.join('|'));
  });

  $('undoBtn').addEventListener('click', () => {
    editor.undo();
    $('undoBtn').disabled = editor.undoStack.length === 0;
    $('redoBtn').disabled = editor.redoStack.length === 0;
  });
  $('redoBtn').addEventListener('click', () => {
    editor.redo();
    $('undoBtn').disabled = editor.undoStack.length === 0;
    $('redoBtn').disabled = editor.redoStack.length === 0;
  });

  $('saveBtn').addEventListener('click', async () => {
    if (!state.texPath) return;
    status('status.saving');
    try {
      const saved = await api('/api/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: state.texPath, dataUrl: editor.toDataUrl() }),
      });
      status('status.saved', 'ok', { file: saved.file });
      await loadTexture(state.texPath, state.texSrc);
    } catch (e) {
      status('status.failed', 'err', { reason: e.message });
    }
  });

  $('revertBtn').addEventListener('click', async () => {
    if (!state.texPath) return;
    try {
      await api('/api/revert', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: state.texPath }),
      });
      await loadTexture(state.texPath, state.texSrc);
      status('status.reverted', 'ok');
    } catch (e) {
      status('status.failed', 'err', { reason: e.message });
    }
  });


  $('localeSelect').addEventListener('change', async (e) => {
    await setLocale(e.target.value);
    renderMobList($('search').value);
    editor.renderLegend();
  });

  viewer.onPick = (x, y) => {
    const pick = viewer.pick(x, y, editor.width, editor.height);
    if (!pick) return;
    editor.markPick(pick);
    editor.hover(pick.part);
    $('pickInfo').textContent = `${pick.part.replace(/_/g, ' ')} → (${pick.x}, ${pick.y})`;
  };

  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('undoBtn').click(); }
    else if (k === 'y' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('redoBtn').click(); }
    else if (k === 'b') setTool('pencil');
    else if (k === 'e') setTool('eraser');
    else if (k === 'g') setTool('fill');
    else if (k === 'i') setTool('picker');
  });

  window.addEventListener('locale-changed', () => renderMobList($('search').value));
}

function setTool(name) {
  editor.tool = name;
  for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === name);
  // 手形工具是拖动画面，给个抓手光标；其它工具恢复默认
  if (editor.paint) editor.paint.style.cursor = name === 'hand' ? 'grab' : '';
}

// ---------------------------------------------------------------- 启动

/** 让整张纹理刚好装进可视区，并滚回左上角（解决缩放后无法复原）。 */
function fitCanvas() {
  const box = canvasScroll;
  const pad = 28;
  const availW = Math.max(64, box.clientWidth - pad);
  const availH = Math.max(64, box.clientHeight - pad);
  const fit = Math.floor(Math.min(availW / editor.width, availH / editor.height));
  editor.setZoom(Math.max(1, fit));
  document.getElementById('zoomLabel').textContent = '×' + editor.zoom;
  box.scrollTo({ left: 0, top: 0 });
  editor.relayout();
}

function bindAnimation() {
  const apply = (mode) => {
    viewer.setAnimation(mode);
    for (const [id, key] of [['animStill', 'still'], ['animWalk', 'walk'], ['animRun', 'run']]) {
      document.getElementById(id).classList.toggle('active', key === mode);
    }
  };
  document.getElementById('animStill').addEventListener('click', () => apply('still'));
  document.getElementById('animWalk').addEventListener('click', () => apply('walk'));
  document.getElementById('animRun').addEventListener('click', () => apply('run'));
  document.getElementById('fitBtn').addEventListener('click', fitCanvas);
  document.getElementById('animLook').addEventListener('change', (e) => viewer.setAnimation(viewer.anim.mode, e.target.checked));
  document.getElementById('animArms').addEventListener('change', (e) => viewer.setAnimation(viewer.anim.mode, null, e.target.checked));
  // 写回与导出
  document.getElementById('writeBackBtn').addEventListener('click', async () => {
    try {
      await source.writeBack(editor.toDataUrl());
      document.getElementById('writeBackBtn').disabled = true;
    } catch (e) {
      status('status.failed', 'err', { reason: e.message });
    }
  });

  document.getElementById('exportBtn').addEventListener('click', async () => {
    if (!state.mob) return;
    try {
      await source.exportModel(state.mob.mainLayer, state.texPath);
    } catch (e) {
      status('status.failed', 'err', { reason: e.message });
    }
  });
}


/** 批量导出控制器（boot 里创建）。 */
let batch = null;

const source = createSourceController({
  state,
  onMobsReload: () => reloadMobs(),
  onError: (msg) => status('status.failed', 'err', { reason: msg }),
  onStatus: (msg) => { const n = $('status'); n.textContent = msg; n.className = ''; },
});

async function boot() {
  await initI18n();
  await fillLocales();
  $('localeSelect').value = document.querySelector('#localeSelect option:checked')?.value || 'zh-CN';
  state.config = await api('/api/config');
  source.bind();
  await source.refreshHistory();
  // 唯一的数据源入口：原版 或 某个模组，二选一
  const picker = bindSingleFile({
    state,
    onMobsReload: () => reloadMobs(),
    onStatus: (msg) => { const n = $('status'); n.textContent = msg; n.className = ''; },
    onError: (msg) => { const n = $('status'); n.textContent = msg; n.className = 'err'; },
  });
  await picker.refreshHistory();
  $('authorLink').href = t('info.homepageUrl');
  bindSplitBar();
  batch = createBatchController({
    drafts,
    state,
    onStatus: (msg) => { const n = $('status'); n.textContent = msg; n.className = ''; },
    onError: (msg) => { const n = $('status'); n.textContent = msg; n.className = 'err'; },
    onChanged: () => refreshDraftBadge(),
  });
  drafts.onChange = () => refreshDraftBadge();
  // 刷新页面时把上次的草稿捡回来（关掉再开则会被清空）
  const restored = batch.restoreDrafts();
  if (restored > 0) {
    const n = $('status');
    n.textContent = t('batch.restored', { n: restored });
    n.className = 'ok';
  }
  refreshDraftBadge();
  bindEvents();
  bindAnimation();
  bindKindTabs();
  await reloadMobs();
}

boot().catch((e) => {
  console.error(e);
  status('status.failed', 'err', { reason: e.message });
});
























