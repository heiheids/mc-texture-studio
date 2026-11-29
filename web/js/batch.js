// 批量导出与未保存提醒：把本次会话改过的贴图一次性交出去。
//
// 三种出口：
// - 全部保存到资源包（一次请求，后端循环写）
// - 全部写回 jar（一次请求，只备份一次、只重打包一次）
// - 导出为 zip（先弹系统「另存为」让用户选位置，再写盘）
//
// 另外负责关闭页面时的「有未保存改动」提示，以及关闭后清空临时储存。

import { t } from './i18n.js';
import { DraftStore } from './drafts.js';
import { pickSaveTarget, writeBlobTo } from './savefile.js';

const $ = (id) => document.getElementById(id);

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || String(res.status));
  return data;
}

/** 简单 zip 打包（store 模式，不压缩；贴图本身已是 PNG）。 */

export function createBatchController({ drafts, state, onStatus, onError, onChanged }) {
  const modal = $('batchModal');
  const listEl = $('batchList');
  const hintEl = $('batchHint');

  const say = (msg, kind = '') => {
    if (!hintEl) return;
    hintEl.textContent = msg;
    hintEl.className = `modalHint ${kind}`;
  };

  /** 刷新界面上的数量徽标与按钮可用性。 */
  function refreshBadge() {
    const countEl = $('draftCount');
    const btn = $('batchBtn');
    const n = drafts.size();
    if (countEl) countEl.textContent = String(n);
    if (btn) {
      btn.disabled = n === 0;
      btn.title = n ? t('batch.tip', { n }) : t('ui.batch');
    }
    onChanged?.();
  }

  function renderList() {
    if (!listEl) return;
    listEl.textContent = '';
    const items = drafts.list();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'modalHint';
      empty.textContent = t('batch.empty');
      listEl.append(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'row';

      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = item.label;
      nm.title = item.path;

      const src = document.createElement('span');
      src.className = 'src';
      src.textContent = String(item.src).startsWith('mod:')
        ? String(item.src).split('mod:')[1].split(/[\\/]/).pop()
        : t('batch.vanilla');
      src.title = item.src;

      const tag = document.createElement('span');
      tag.className = item.saved ? 'tagSaved' : 'tagDirty';
      tag.textContent = item.saved ? t('batch.saved') : t('batch.dirty');

      const del = document.createElement('button');
      del.className = 'ghost';
      del.textContent = '✕';
      del.title = t('batch.drop');
      del.addEventListener('click', () => {
        drafts.remove(item.src, item.path);
        renderList();
        refreshBadge();
        syncCurrentToDraft();
        say('');
      });

      row.append(nm, src, tag, del);
      listEl.append(row);
    }
  }

  /** 当前画布如果正在编辑某张已记录的贴图，把最新像素同步进缓冲。 */
  function syncCurrentToDraft() {
    if (!state.texPath) return;
    const item = drafts.get(state.texSrc || 'vanilla', state.texPath);
    if (!item) return;
    const editor = window.__mobtexEditor;
    if (!editor || !editor.pixels) return;
    drafts.put({
      src: item.src,
      path: item.path,
      label: item.label,
      dataUrl: editor.toDataUrl(),
      width: editor.width,
      height: editor.height,
    });
  }

  function open() {
    modal?.classList.remove('hidden');
    renderList();
    const n = drafts.unsaved().length;
    say(n ? t('batch.hint', { n }) : t('batch.hintNone'));
  }
  function close() {
    modal?.classList.add('hidden');
  }

  // ------------------------------------------------------------ 三种出口

  async function saveAllToPack() {
    const items = drafts.list();
    if (!items.length) return;
    say(t('status.saving'));
    try {
      const payload = items.map((i) => ({ path: i.path, dataUrl: i.dataUrl }));
      const res = await api('/api/save-batch', { items: payload });
      drafts.markAllSaved();
      renderList();
      refreshBadge();
      say(`${t('batch.donePack')} ${res.count}`, 'ok');
      onStatus?.(`${t('batch.donePack')} ${res.count}`);
      if (res.errors?.length) say(res.errors.join('; '), 'err');
    } catch (e) {
      say(e.message, 'err');
      onError?.(e.message);
    }
  }

  async function writeAllToJar() {
    const items = drafts.list();
    if (!items.length) return;
    if (!state.externalPath) {
      say(t('batch.needJar'), 'err');
      return;
    }
    say(t('batch.writing'));
    try {
      const payload = items.map((i) => ({ path: i.path, dataUrl: i.dataUrl }));
      const res = await api('/api/writeback-batch', { items: payload });
      drafts.markAllSaved();
      renderList();
      refreshBadge();
      say(`${t('batch.doneJar')} ${res.count} → ${res.backup}`, 'ok');
      onStatus?.(`${t('batch.doneJar')} ${res.count}`);
    } catch (e) {
      say(e.message, 'err');
      onError?.(e.message);
    }
  }

  async function exportZip() {
    const items = drafts.list();
    if (!items.length) return;

    // 先选位置；取消就什么都不做
    let target;
    try {
      target = await pickSaveTarget(`mob-textures-${new Date().toISOString().slice(0, 10)}.zip`, 'zip');
    } catch (e) {
      say(e.message, 'err');
      return;
    }
    if (target.cancelled) {
      say(t('batch.cancelled'));
      return;
    }

    // 由后端打包：它会为每张贴图找回对应的模型 JSON 与 parent 链，
    // 目录沿用 jar 里的原始位置（assets/<ns>/textures、assets/<ns>/models）。
    try {
      const res = await fetch('/api/export-batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          items: items.map((i) => ({
            path: i.path,
            src: i.src,
            dataUrl: i.dataUrl,
            modelKey: i.modelKey || null,
          })),
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || String(res.status));
      const blob = await res.blob();
      const where = await writeBlobTo(target, blob);
      drafts.markAllSaved();
      renderList();
      refreshBadge();
      say(`${t('batch.doneZip')} ${where}`, 'ok');
      onStatus?.(`${t('batch.doneZip')} ${where}`);
    } catch (e) {
      say(e.message, 'err');
      onError?.(e.message);
    }
  }

  function clearAll() {
    if (!drafts.size()) return;
    drafts.clear();
    renderList();
    refreshBadge();
    say(t('batch.cleared'), 'ok');
  }

  // ------------------------------------------------------------ 绑定

  $('batchBtn')?.addEventListener('click', open);
  $('batchClose')?.addEventListener('click', close);
  modal?.addEventListener('click', (e) => { if (e.target === modal) close(); });
  $('batchSavePack')?.addEventListener('click', saveAllToPack);
  $('batchWriteBack')?.addEventListener('click', writeAllToJar);
  $('batchExportZip')?.addEventListener('click', exportZip);
  $('batchClear')?.addEventListener('click', clearAll);

  // 导出单张贴图为 PNG（可选位置）
  $('exportPngBtn')?.addEventListener('click', async () => {
    if (!state.texPath) return;
    const editor = window.__mobtexEditor;
    if (!editor?.pixels) return;
    const suggested = `${String(state.texPath).split('/').pop() || 'texture'}`.replace(/\.png$/i, '') + '.png';

    let target;
    try {
      target = await pickSaveTarget(suggested, 'png');
    } catch (e) {
      onError?.(e.message);
      return;
    }
    if (target.cancelled) return;

    try {
      const blob = await (await fetch(editor.toDataUrl())).blob();
      const where = await writeBlobTo(target, blob);
      drafts.markSaved(state.texSrc || 'vanilla', state.texPath);
      refreshBadge();
      const msg = `${t('status2.exported')} ${where}`;
      onStatus?.(msg);
      const bar = $('lastResult');
      if (bar) { bar.textContent = msg; bar.title = msg; }
    } catch (e) {
      onError?.(e.message);
    }
  });

  // 有未保存改动时，关页面前让浏览器拦一下
  window.addEventListener('beforeunload', (e) => {
    if (drafts.unsaved().length === 0) return;
    e.preventDefault();
    e.returnValue = t('batch.beforeUnload');
    return e.returnValue;
  });

  // 会话标记：sessionStorage 在同一标签页里刷新仍在、关掉标签页就消失。
  // 靠它区分「刷新」和「重新打开」：
  //   刷新 → 标记还在 → 保留草稿并恢复
  //   关掉 → 标记消失 → 下次启动时清空临时储存
  let sameSession = false;
  try {
    sameSession = sessionStorage.getItem('mobtex.session') === '1';
    sessionStorage.setItem('mobtex.session', '1');
  } catch {
    /* 隐私模式下用不了，退化成不保留 */
  }

  /** 启动时把上次的临时草稿捡回来（只在同一标签页刷新时）。 */
  function restoreDrafts() {
    if (!sameSession) {
      // 新的标签页/新的会话：旧草稿一律清掉，避免拿到过期的改动
      DraftStore.clearPersisted();
      return 0;
    }
    const saved = DraftStore.restore();
    let n = 0;
    for (const item of saved) {
      if (!item?.path || !item?.dataUrl) continue;
      drafts.put({
        src: item.src || 'vanilla',
        path: item.path,
        label: item.label,
        dataUrl: item.dataUrl,
        width: item.width,
        height: item.height,
      });
      n++;
    }
    return n;
  }

  return { open, close, refreshBadge, renderList, saveAllToPack, writeAllToJar, exportZip, clearAll, restoreDrafts };
}
