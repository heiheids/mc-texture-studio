// 物品 / 方块 浏览：列贴图并直接进入绘图。
// 这两类在 Java 版里是 JSON 模型（assets/minecraft/models/{item,block}），
// 与生物的硬编码模型不是一套；当前版本先支持贴图编辑，3D 预览留待后续。

import { t } from './i18n.js';

const $ = (id) => document.getElementById(id);

/**
 * 渲染贴图清单。
 * @param {'item'|'block'} kind
 * @param {string} filter
 * @param {object} deps  { api, onSelect }
 */
let renderToken = 0;
const MAX_ROWS = 400;

export async function renderTextureList(kind, filter, deps) {
  // 每次渲染拿一个令牌：异步返回时如果已经不是最新一次，就丢弃结果，
  // 否则快速输入会叠出成倍重复的行。
  // 单一数据源：原版或某个模组，二者不混用。
  const src = deps.src || '';
  const token = ++renderToken;

  const data = await deps.api('/api/catalog?kind=' + kind + (src ? '&src=' + encodeURIComponent(src) : ''));
  if (token !== renderToken) return;

  const box = $('mobList');
  while (box.firstChild) box.removeChild(box.firstChild);

  const f = (filter || '').trim().toLowerCase();
  const all = (data.items || []).filter((it) => !f || it.name.toLowerCase().includes(f));
  const list = all.slice(0, MAX_ROWS);

  const head = document.createElement('div');
  head.className = 'groupTitle';
  head.textContent =
    t('kind.' + kind) +
    ' (' +
    (all.length > list.length ? list.length + '/' + all.length : String(all.length)) +
    ')';
  box.append(head);

  const frag = document.createDocumentFragment();
  for (const it of list) {
    const row = document.createElement('div');
    row.className = 'mob';
    row.dataset.id = it.id;

    const img = document.createElement('img');
    img.src = '/api/texture?path=' + encodeURIComponent(it.path) +
      '&src=' + encodeURIComponent(it.src || src || 'vanilla');
    img.loading = 'lazy';

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = it.name;

    row.append(img, nm);
    row.addEventListener('click', () => deps.onSelect(it));
    frag.append(row);
  }
  box.append(frag);
}

/**
 * 物品/方块选中后的处理：先载入贴图，再尝试取 JSON 模型做 3D 预览。
 * 部分名字（如 *_spawn_egg）没有对应的 block/item 模型，此时保持纯贴图模式。
 */
export async function loadJsonModel(kind, name, texturePath, src) {
  // src 决定读哪个 jar：原版条目读客户端 jar，模组条目读模组 jar。
  // 不传的话模组打开时原版物品会取不到几何。
  const query =
    '/api/jsonmodel?kind=' + kind +
    '&id=' + encodeURIComponent(name) +
    '&tex=' + encodeURIComponent(texturePath) +
    (src ? '&src=' + encodeURIComponent(src) : '');
  const res = await fetch(query);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) return null;
  return data;
}

