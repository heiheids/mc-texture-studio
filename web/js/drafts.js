// 多文件编辑缓冲：一次会话里可以改很多张贴图，各自保留改动。
//
// 设计要点：
// - 键用 `数据源|贴图路径`，换生物、换贴图、换 jar 都不会串味。
// - 每个缓冲记录原始像素快照，用来判断「是否真的改过」以及支持还原。
// - 提供批量导出所需的全部数据（path / src / dataUrl）。
// - 自动临时保存到 localStorage，关页面后清空。

const LS_KEY = 'mobtex.drafts';

/** 一次编辑会话里的全部改动。 */
export class DraftStore {
  constructor() {
    /** @type {Map<string, {path: string, src: string, label: string, dataUrl: string, width: number, height: number, saved: boolean}>} */
    this.items = new Map();
    this.onChange = null;
  }

  static key(src, path) {
    return `${src || 'vanilla'}|${path}`;
  }

  /** 记录/更新一张改过的贴图。 */
  put({ src, path, label, dataUrl, width, height, modelKey }) {
    const key = DraftStore.key(src, path);
    const prev = this.items.get(key);
    this.items.set(key, {
      path,
      src: src || 'vanilla',
      label: label || String(path).split('/').pop() || path,
      dataUrl,
      width,
      height,
      // 生物没有 JSON 模型文件，几何在 Java 类里；记下烘焙用的 key，
      // 导出时才能把几何一并写出来。
      modelKey: modelKey ?? prev?.modelKey ?? null,
      saved: prev?.saved ?? false,
    });
    this._changed();
  }

  get(src, path) {
    return this.items.get(DraftStore.key(src, path)) || null;
  }

  has(src, path) {
    return this.items.has(DraftStore.key(src, path));
  }

  remove(src, path) {
    const ok = this.items.delete(DraftStore.key(src, path));
    if (ok) this._changed();
    return ok;
  }

  /** 标记为已写盘（写回 jar / 存资源包 / 导出之后）。 */
  markSaved(src, path) {
    const item = this.get(src, path);
    if (item) {
      item.saved = true;
      this._changed();
    }
  }

  markAllSaved() {
    for (const item of this.items.values()) item.saved = true;
    this._changed();
  }

  /** 还没落盘的改动（关页面前就靠它判断要不要提示）。 */
  unsaved() {
    return [...this.items.values()].filter((i) => !i.saved);
  }

  list() {
    return [...this.items.values()];
  }

  size() {
    return this.items.size;
  }

  clear() {
    const had = this.items.size > 0;
    this.items.clear();
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* 隐私模式写不了，忽略 */
    }
    if (had) this._changed();
    return had;
  }

  // ------------------------------------------------------------ 临时保存

  /** 把改动写进 localStorage，刷新页面还能继续改。 */
  persist() {
    try {
      // 只存还没落盘的部分，避免把已经写进 jar 的又存一份
      const data = this.unsaved().map((i) => ({
        path: i.path,
        src: i.src,
        label: i.label,
        dataUrl: i.dataUrl,
        width: i.width,
        height: i.height,
      }));
      if (!data.length) {
        localStorage.removeItem(LS_KEY);
        return;
      }
      localStorage.setItem(LS_KEY, JSON.stringify({ at: Date.now(), items: data }));
    } catch {
      // 超过配额（5 MB 左右）时退化成只存路径清单，至少提醒用户还有未保存项
      try {
        localStorage.setItem(
          LS_KEY,
          JSON.stringify({ at: Date.now(), items: this.unsaved().map((i) => ({ path: i.path, src: i.src, label: i.label })) }),
        );
      } catch {
        /* 彻底写不了就算了 */
      }
    }
  }

  /** 读回上次的临时改动（返回元信息列表，位图由调用方按需取）。 */
  static restore() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.items) ? parsed.items : [];
    } catch {
      return [];
    }
  }

  static clearPersisted() {
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* ignore */
    }
  }

  _changed() {
    this.persist();
    this.onChange?.(this);
  }
}
