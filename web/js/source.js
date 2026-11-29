// 数据源与文件操作：打开 jar、历史记录、写回 jar、导出模型。
// 从 main.js 拆出来，避免主装配文件继续变长。

import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);

/** 统一的一组后端调用，失败时抛出带后端消息的错误。 */
async function api(path, body) {
  const res = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  // 后端也可能用 200 + error 字段表示业务失败，统一当成异常
  if (!res.ok || data.error) throw new Error(data.error || String(res.status));
  return data;
}

export function createSourceController({ state, onMobsReload, onError, onStatus }) {
  async function refreshHistory() {
    const select = $('historySelect');
    const { items } = await api('/api/history');
    select.textContent = '';

    const instanceOption = document.createElement('option');
    instanceOption.value = '__instance__';
    instanceOption.textContent = t('ui.instance');
    select.append(instanceOption);

    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.path;
      opt.textContent = item.label;
      opt.dataset.kind = item.kind;
      select.append(opt);
    }
    select.value = state.externalPath || '__instance__';
    const closeBtnEl = $('closeBtn');
    if (closeBtnEl) closeBtnEl.disabled = !state.externalPath;
    $('writeBackBtn').disabled = !state.externalPath || !state.texPath;
  }

  async function openPath(path) {
    onStatus(t('status.loadingModel'));
    const result = await api('/api/open', { path });
    state.externalPath = path;
    state.externalLabel = result.label;
    await refreshHistory();
    await onMobsReload();
    onStatus(`${t('status2.opened')}: ${result.label}`);
  }

  async function pickAndOpen() {
    try {
      const { path } = await api('/api/pick', {});
      if (!path) return; // 用户取消
      await openPath(path);
    } catch (e) {
      onError(e.message);
    }
  }

  async function closeSource() {
    await api('/api/close', {});
    state.externalPath = null;
    state.externalLabel = null;
    await refreshHistory();
    await onMobsReload();
  }

  async function writeBack(dataUrl) {
    if (!state.externalPath || !state.texPath) return;
    onStatus(t('status.saving'));
    const result = await api('/api/writeback', { path: state.texPath, dataUrl });
    const msg = `${t('status2.wroteback')} ${result.backup}`;
    onStatus(msg);
    const bar = document.getElementById('lastResult');
    if (bar) { bar.textContent = msg; bar.title = msg; }
    return result;
  }

  /**
   * 导出模型：先弹系统「另存为」让用户选位置，再把 zip 写过去。
   * 原来是浏览器直接下载（只能进「下载」目录），用户没法选地方。
   */
  async function exportModel(modelKey, texturePath) {
    onStatus(t('status2.exporting'));
    const name = modelKey.split('#')[0].split('.').pop().replace(/[^\w.-]/g, '_') || 'model';

    let target;
    try {
      const picked = await api('/api/picksave', { suggested: name + '.zip', kind: 'zip' });
      target = picked.path;
    } catch (e) {
      onError(e.message);
      return;
    }
    if (!target) {
      onStatus(t('status2.exportCancelled'));
      return;
    }

    const res = await fetch('/api/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelKey, texturePath }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status}`);
    const blob = await res.blob();

    const put = await fetch('/api/save-as?path=' + encodeURIComponent(target), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: blob,
    });
    const data = await put.json().catch(() => ({}));
    if (!put.ok || data.error) throw new Error(data.error || String(put.status));
    onStatus(`${t('status2.exported')} ${target}`);
  }

  function bind() {
    // 外部程序（如自动化测试）新增历史后，可发这个事件让下拉刷新
    window.addEventListener('history-refresh', () => {
      refreshHistory().catch(() => {});
    });
    // openBtn / closeBtn 已随界面精简移除，这里做空值保护，
    // 避免整个 boot 在 source.bind() 处中断（曾导致数据源下拉为空）。
    if ($('openBtn')) $('openBtn').addEventListener('click', pickAndOpen);
    if ($('closeBtn')) $('closeBtn').addEventListener('click', () => closeSource().catch((e) => onError(e.message)));
    $('historySelect').addEventListener('change', (e) => {
      const value = e.target.value;
      if (value === '__instance__') {
        closeSource().catch((err) => onError(err.message));
      } else {
        openPath(value).catch((err) => onError(err.message));
      }
    });
  }

  return { bind, refreshHistory, openPath, pickAndOpen, closeSource, writeBack, exportModel };
}



/** 手动输入路径的入口：不依赖系统对话框，直接填就能用。 */
export function bindManualPaths({ state, onMobsReload, onError, onStatus, refreshHistory, openJar }) {
  const hint = document.getElementById('pathHint');

  async function applyGameDir() {
    const input = document.getElementById('gameDirInput');
    const value = input.value.trim();
    if (!value) {
      hint.textContent = t('path.needDir');
      hint.className = 'pathHint err';
      return;
    }
    hint.textContent = t('path.working');
    hint.className = 'pathHint';
    try {
      const result = await api('/api/gamedir', { minecraftRoot: value });
      hint.textContent = `${t('path.applied')} ${result.root}（${result.instances.length} ${t('path.instances')}）`;
      hint.className = 'pathHint ok';
      // 刷新实例下拉
      const select = document.getElementById('instanceSelect');
      select.textContent = '';
      for (const inst of result.instances) {
        const opt = document.createElement('option');
        opt.value = inst.id;
        opt.textContent = inst.hasMods ? `${inst.id} +mods` : inst.id;
        opt.selected = inst.id === result.current;
        select.append(opt);
      }
      await refreshHistory();
      await onMobsReload();
      onStatus(t('path.applied'));
    } catch (e) {
      hint.textContent = e.message;
      hint.className = 'pathHint err';
    }
  }

  async function openJarFromPath() {
    const input = document.getElementById('jarPathInput');
    const value = input.value.trim();
    if (!value) {
      hint.textContent = t('path.needJar');
      hint.className = 'pathHint err';
      return;
    }
    hint.textContent = t('path.working');
    hint.className = 'pathHint';
    try {
      // 这里复用 source 控制器的打开逻辑，保证历史与列表都同步
      await openJar(value);
      const select = document.getElementById('historySelect');
      select.value = state.externalPath || '__instance__';
      hint.textContent = `${t('path.opened')} ${value}`;
      hint.className = 'pathHint ok';
    } catch (e) {
      hint.textContent = e.message;
      hint.className = 'pathHint err';
    }
  }

  document.getElementById('applyGameDir').addEventListener('click', applyGameDir);
  document.getElementById('openJarPath').addEventListener('click', openJarFromPath);
  for (const id of ['gameDirInput', 'jarPathInput']) {
    document.getElementById(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (id === 'gameDirInput') applyGameDir();
        else openJarFromPath();
      }
    });
  }

  /** 初始值：把当前配置显示出来，方便直接改。 */
  function fill(config) {
    const gameInput = document.getElementById('gameDirInput');
    if (config.minecraftRoot) gameInput.value = config.minecraftRoot;
    else if (config.instances?.length) {
      // 从实例目录反推 .minecraft 根
      const first = config.instances[0].packDir || '';
      const idx = first.replace(/\\/g, '/').indexOf('/versions/');
      if (idx > 0) gameInput.value = first.slice(0, idx);
    }
  }

  return { applyGameDir, openJarFromPath, fill };
}



/** 浏览按钮：jar 直接选文件；游戏目录通过选一个版本 jar 反推 .minecraft 根。 */
export async function bindBrowseButtons({ onPickedFile }) {
  const jarBrowse = document.getElementById('browseJar');
  if (jarBrowse) {
    jarBrowse.addEventListener('click', async () => {
      try {
        const { path } = await api('/api/pick', {});
        if (!path) return;
        document.getElementById('jarPathInput').value = path;
        if (onPickedFile) await onPickedFile(path);
      } catch (e) {
        const hint = document.getElementById('pathHint');
        hint.textContent = e.message;
        hint.className = 'pathHint err';
      }
    });
  }

  const dirBrowse = document.getElementById('browseGameDir');
  if (dirBrowse) {
    dirBrowse.addEventListener('click', async () => {
      const hint = document.getElementById('pathHint');
      try {
        // 选任意一个 jar（通常是 versions/<版本>/<版本>.jar），自动上溯出版本目录与 .minecraft
        const { path } = await api('/api/pick', {});
        if (!path) return;
        const normalized = path.replace(/\\/g, '/');
        const marker = '/versions/';
        const idx = normalized.indexOf(marker);
        let root = path;
        if (idx > 0) root = path.slice(0, idx);
        else {
          // 选的是版本目录里的 jar：去掉最后两级
          const parts = normalized.split('/');
          if (parts.length >= 3) root = parts.slice(0, -2).join('\\');
        }
        document.getElementById('gameDirInput').value = root;
        hint.textContent = `${t('path.picked')} ${root}`;
        hint.className = 'pathHint ok';
      } catch (e) {
        hint.textContent = e.message;
        hint.className = 'pathHint err';
      }
    });
  }
}

/** 路径设置弹窗：三项都能手填，也能用系统对话框选。 */
export function bindSettingsModal({ state, onStatus, openJar, onMobsReload }) {
  const modal = document.getElementById('settingsModal');
  const hint = document.getElementById('settingsHint');
  const $id = (x) => document.getElementById(x);

  const say = (msg, kind = '') => { hint.textContent = msg; hint.className = `modalHint ${kind}`; };

  async function pickInto(which) {
    try {
      if (which === 'dir') {
        const { path } = await api('/api/pickdir', {});
        if (path) $id('setGameDir').value = path;
        return;
      }
      const { path } = await api('/api/pick', {});
      if (!path) return;
      if (which === 'game') $id('setGameJar').value = path;
      else $id('setModJar').value = path;
    } catch (e) {
      say(e.message, 'err');
    }
  }

  async function applyDir() {
    const value = $id('setGameDir').value.trim();
    if (!value) { say('请填写游戏目录', 'err'); return; }
    say('处理中…');
    try {
      const result = await api('/api/gamedir', { minecraftRoot: value });
      say(`已应用 ${result.root}（${result.instances.length} 个实例，当前 ${result.current}）`, 'ok');
      const select = $id('instanceSelect');
      select.textContent = '';
      for (const inst of result.instances) {
        const opt = document.createElement('option');
        opt.value = inst.id;
        opt.textContent = inst.hasMods ? `${inst.id} +mods` : inst.id;
        opt.selected = inst.id === result.current;
        select.append(opt);
      }
      await onMobsReload();
      onStatus('已应用游戏目录');
    } catch (e) {
      say(e.message, 'err');
    }
  }

  async function openJarField(fieldId) {
    const value = $id(fieldId).value.trim();
    if (!value) { say('请先填写或选择文件路径', 'err'); return; }
    say('打开中…');
    try {
      await openJar(value);
      say(`已打开 ${value}`, 'ok');
      onStatus('已打开文件');
    } catch (e) {
      say(e.message, 'err');
    }
  }

  function open() {
    modal.classList.remove('hidden');
    // 回填当前值
    if (!$id('setGameDir').value && state.config?.minecraftRoot) {
      $id('setGameDir').value = state.config.minecraftRoot;
    }
    if (!$id('setModJar').value && state.externalPath) $id('setModJar').value = state.externalPath;
    say('');
  }
  function close() { modal.classList.add('hidden'); }

  $id('settingsBtn').addEventListener('click', open);
  $id('settingsClose').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  $id('setGameDirBrowse').addEventListener('click', () => pickInto('dir'));
  $id('setGameJarBrowse').addEventListener('click', () => pickInto('game'));
  $id('setModJarBrowse').addEventListener('click', () => pickInto('mod'));
  $id('settingsApplyDir').addEventListener('click', applyDir);
  $id('settingsOpenGameJar').addEventListener('click', () => openJarField('setGameJar'));
  $id('settingsOpenModJar').addEventListener('click', () => openJarField('setModJar'));

  return { open, close };
}

/** 左侧数据源区块：下拉选游戏版本、下拉选模组文件。 */
export function bindSourceBox({ state, openJar, onMobsReload, onStatus }) {
  const $id = (x) => document.getElementById(x);

  async function fillVersions() {
    const select = $id('srcVersion');
    select.textContent = '';
    const cfg = await api('/api/config');
    state.config = cfg;
    for (const inst of cfg.instances) {
      const opt = document.createElement('option');
      opt.value = inst.id;
      opt.textContent = inst.hasMods ? `${inst.id}（含模组）` : inst.id;
      opt.selected = inst.id === cfg.current;
      select.append(opt);
    }
    await fillMods();
  }

  async function fillMods() {
    const select = $id('srcMod');
    select.textContent = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = '(不打开模组)';
    select.append(empty);
    const { items } = await api('/api/modlist');
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.path;
      opt.textContent = item.name;
      select.append(opt);
    }
    // 当前已打开的模组高亮
    if (state.externalPath) {
      const hit = [...select.options].find((o) => o.value === state.externalPath);
      if (hit) select.value = state.externalPath;
    }
    refreshTag();
  }

  function refreshTag() {
    const tag = $id('srcTag');
    if (!tag) return;
    tag.textContent = state.externalPath
      ? `${t('source.current')}: ${state.externalPath.split('\\').pop()}`
      : `${t('source.current')}: ${$id('srcVersion').value || ''}`;
  }

  async function switchVersion(id) {
    await api('/api/instance', { id });
    await fillMods();
    await onMobsReload();
    onStatus(`${t('source.version')}: ${id}`);
  }

  async function openSelectedMod() {
    const value = $id('srcMod').value;
    if (!value) {
      await api('/api/close', {});
      state.externalPath = null;
      await onMobsReload();
      refreshTag();
      return;
    }
    await openJar(value);
    refreshTag();
  }

  $id('srcVersion').addEventListener('change', (e) => switchVersion(e.target.value).catch((err) => onStatus(err.message)));
  $id('srcOpenMod').addEventListener('click', () => openSelectedMod().catch((err) => onStatus(err.message)));

  return { fillVersions, fillMods, refreshTag };
}

/**
 * 浏览器内选文件打开 jar。不依赖任何系统对话框，任何浏览器都能用。
 * 选中的 jar 会作为副本存到工程 data/opened/ 下，改完后可下载回本地覆盖原文件。
 */
export function bindBrowserFilePicker({ state, onOpened, onStatus }) {
  const input = document.getElementById('jarFileInput');
  const btn = document.getElementById('browserPickJar');
  if (!btn || !input) return;

  btn.addEventListener('click', () => input.click());

  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    onStatus(`读取 ${file.name}…`);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch(`/api/open-upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: buf,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.error) throw new Error(data.error || String(res.status));

      state.externalPath = data.path;   // 指向 data/opened/ 里的副本
      state.externalLabel = data.label;
      state.uploadedCopy = true;
      onStatus(`已载入副本 ${data.label}（${data.mobs} 个模型）`);
      await onOpened(data);
    } catch (e) {
      onStatus(`打开失败：${e.message}`);
    } finally {
      input.value = '';
    }
  });
}

/** 把副本 jar 下载回本地（用户自己覆盖回原位置）。 */
export function downloadJar(path) {
  const url = `/api/download-jar?path=${encodeURIComponent(path)}`;
  const a = document.createElement('a');
  a.href = url;
  a.download = path.split('\\').pop() || 'mod.jar';
  a.click();
}


/**
 * 统一的数据源选择器。
 * 一个下拉里同时列出「原版（各实例）」与「各模组」，选中即切换；
 * 「选择文件…」用浏览器自带的文件选择，挑游戏版本 jar 或任意模组 jar。
 * 以此为唯一入口，不再有混合打开的各种按钮。
 */
export function bindSourcePicker({ state, onMobsReload, onStatus, onError }) {
  const $id = (x) => document.getElementById(x);

  async function fill() {
    const cfg = await api('/api/config');
    state.config = cfg;
    const select = $id('sourceSelect');
    select.textContent = '';

    // 原版：每个实例一项
    const vanillaGroup = document.createElement('optgroup');
    vanillaGroup.label = '原版';
    for (const inst of cfg.instances) {
      const opt = document.createElement('option');
      opt.value = 'vanilla:' + inst.id;
      opt.textContent = '原版 · ' + inst.id;
      opt.selected = !state.externalPath && inst.id === cfg.current;
      vanillaGroup.append(opt);
    }
    select.append(vanillaGroup);

    // 模组：当前实例 mods 目录下的 jar
    try {
      const { items } = await api('/api/modlist');
      const modGroup = document.createElement('optgroup');
      modGroup.label = '模组';
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = 'mod:' + item.path;
        opt.textContent = '模组 · ' + item.name;
        modGroup.append(opt);
      }
      if (items.length) select.append(modGroup);
    } catch {
      /* 没有实例时忽略 */
    }
    refreshTag();
  }

  function refreshTag() {
    const tag = $id('sourceTag');
    if (!tag) return;
    if (state.externalPath) {
      tag.textContent = state.externalPath.split(/[\\/]/).pop() || '';
      tag.title = state.externalPath;
    } else {
      tag.textContent = state.config?.current ? '原版 · ' + state.config.current : '';
      tag.title = '';
    }
  }

  async function apply(value) {
    if (!value) return;
    onStatus('切换中…');
    try {
      if (value.startsWith('vanilla:')) {
        const id = value.slice('vanilla:'.length);
        // 关键：切回原版时必须显式关闭外部 jar，
        // 否则会出现「选的是原版、看到的还是模组贴图」。
        await api('/api/close', {});
        state.externalPath = null;
        state.uploadedCopy = false;
        await api('/api/instance', { id });
      } else {
        const path = value.slice('mod:'.length);
        const data = await api('/api/open', { path });
        state.externalPath = path;
        state.uploadedCopy = false;
        state.externalLabel = data.label;
      }
      refreshTag();
      await onMobsReload();
      onStatus('已切换数据源');
    } catch (e) {
      onError(e.message);
    }
  }

  $id('sourceSelect').addEventListener('change', (e) => apply(e.target.value));

  // 选择文件…：浏览器自带选择器，任何环境都能弹
  $id('sourceBrowse').addEventListener('click', () => $id('jarFileInput').click());
  $id('jarFileInput').addEventListener('change', async () => {
    const file = $id('jarFileInput').files?.[0];
    if (!file) return;
    onStatus('读取 ' + file.name + '…');
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/open-upload?name=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: buf,
      });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || String(res.status));
      state.externalPath = data.path;
      state.uploadedCopy = true;
      state.externalLabel = data.label;
      refreshTag();
      await onMobsReload();
      onStatus('已载入 ' + data.label + '（' + data.mobs + ' 个模型）');
    } catch (e) {
      onError(e.message);
    } finally {
      $id('jarFileInput').value = '';
    }
  });

  return { fill, refreshTag, apply };
}


/**
 * 单文件数据源。
 * 用户只指定一个 jar（原版或某个模组），工具只从这一个文件取模型与贴图，
 * 不做原版与模组的混合。
 */
export function bindSingleFile({ state, onMobsReload, onStatus, onError }) {
  const $id = (x) => document.getElementById(x);

  async function refreshHistory() {
    const select = $id('historySelect');
    if (!select) return;
    select.textContent = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = '最近打开…';
    select.append(empty);
    try {
      const data = await api('/api/history');
      for (const item of data.items || []) {
        const opt = document.createElement('option');
        opt.value = item.path;
        opt.textContent = item.label || String(item.path).split(/[\\/]/).pop();
        select.append(opt);
      }
    } catch {
      /* 历史读不到不影响主流程 */
    }
  }

  function refreshTag() {
    const tag = $id('sourceTag');
    const input = $id('filePath');
    const path = state.externalPath || '';
    if (tag) {
      tag.textContent = path ? String(path).split(/[\\/]/).pop() : '未打开文件';
      tag.title = path;
    }
    if (input && path && !input.value) input.value = path;
  }

  async function open(target) {
    const path = (target || '').trim();
    if (!path) {
      onError('请先填写或选择文件路径');
      return;
    }
    onStatus('打开中…');
    try {
      const data = await api('/api/open', { path });
      state.externalPath = path;
      state.uploadedCopy = false;
      state.externalLabel = data.label;
      const input = $id('filePath');
      if (input) input.value = path;
      refreshTag();
      await refreshHistory();
      await onMobsReload();
      const n = data.mobs ?? 0;
      onStatus('已打开 ' + (data.label || path) + '（' + n + ' 个模型）');
    } catch (e) {
      onError(e.message);
    }
  }

  const openBtn = $id('openFile');
  if (openBtn) openBtn.addEventListener('click', () => open($id('filePath')?.value));

  const fileInput = $id('filePath');
  if (fileInput) {
    fileInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') open(fileInput.value);
    });
  }

  const browseBtn = $id('browseFile');
  const upload = $id('jarFileInput');
  if (browseBtn && upload) browseBtn.addEventListener('click', () => upload.click());
  if (upload) {
    upload.addEventListener('change', async () => {
      const file = upload.files && upload.files[0];
      if (!file) return;
      onStatus('读取 ' + file.name + '…');
      try {
        const buf = await file.arrayBuffer();
        const res = await fetch('/api/open-upload?name=' + encodeURIComponent(file.name), {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: buf,
        });
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || String(res.status));
        state.externalPath = data.path;
        state.uploadedCopy = true;
        state.externalLabel = data.label;
        const inp = $id('filePath');
        if (inp) inp.value = data.path;
        refreshTag();
        await refreshHistory();
        await onMobsReload();
        onStatus('已载入 ' + data.label + '（' + data.mobs + ' 个模型）');
      } catch (e) {
        onError(e.message);
      } finally {
        upload.value = '';
      }
    });
  }

  const hist = $id('historySelect');
  if (hist) {
    hist.addEventListener('change', (e) => {
      const p = e.target.value;
      if (p) open(p);
    });
  }

  return { refreshHistory, refreshTag, open };
}
