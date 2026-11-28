// 纹理画布：像素级绘制、工具、撤销重做，以及 UV 分区叠加层。
// 所有绘制都在纹理原始分辨率上完成（ImageData），显示时用最近邻放大，保证像素精确。

import { colorFor, topPart } from './palette.js';

export class TextureEditor {
  constructor({ paintCanvas, overlayCanvas, stackEl, scrollEl, legendEl, onChange }) {
    this.paint = paintCanvas;
    this.overlay = overlayCanvas;
    this.stack = stackEl;
    this.scroll = scrollEl;
    this.legendEl = legendEl;
    this.ctx = paintCanvas.getContext('2d', { willReadFrequently: true });
    this.octx = overlayCanvas.getContext('2d');
    this.onChange = onChange || (() => {});

    this.width = 1;
    this.height = 1;
    this.pixels = null;
    this.zoom = 8;
    this.tool = 'pencil';
    this.color = '#7cb342';
    this.brush = 1;
    this.undoStack = [];
    this.redoStack = [];
    this.rects = [];
    this.hovered = null;
    this.pick = null;
    this.showPick = true; // 3D 点选标记是否显示（可关掉，避免挡着画）
    this.stroke = null;

    this._bind();
  }

  // ---------------------------------------------------------------- 载入

  /** 从一张位图初始化编辑缓冲。 */
  loadBitmap(bitmap) {
    this.width = bitmap.width;
    this.height = bitmap.height;
    const tmp = document.createElement('canvas');
    tmp.width = this.width;
    tmp.height = this.height;
    const tc = tmp.getContext('2d', { willReadFrequently: true });
    tc.drawImage(bitmap, 0, 0);
    this.pixels = tc.getImageData(0, 0, this.width, this.height);
    this.undoStack = [];
    this.redoStack = [];
    this.pick = null;
    this.zoom = Math.min(16, Math.max(2, Math.floor(460 / Math.max(this.width, this.height))));
    this.layout();
    this.redraw();
    this.drawOverlay();
  }

  setUvRects(rects) {
    this.rects = rects || [];
    this.drawOverlay();
  }

  get parts() {
    return [...new Set(this.rects.map((r) => topPart(r.part)))];
  }

  // ---------------------------------------------------------------- 布局与绘制

  /** 当前设备像素比；浏览器缩放会改变它。 */
  dpr() {
    return Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  }

  /**
   * 布尺寸 = 纹理像素 × 缩放（逻辑像素）；
   * 画布 backing store = 逻辑尺寸 × dpr，这样浏览器缩放后仍是 1:1 设备像素，不会发虚。
   */
  layout() {
    const cssW = this.width * this.zoom;
    const cssH = this.height * this.zoom;
    const ratio = this.dpr();
    this.cssW = cssW;
    this.cssH = cssH;
    this.stack.style.width = `${cssW}px`;
    this.stack.style.height = `${cssH}px`;
    for (const c of [this.paint, this.overlay]) {
      c.width = Math.round(cssW * ratio);
      c.height = Math.round(cssH * ratio);
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
    }
    this.ctx.imageSmoothingEnabled = false;
    this.octx.imageSmoothingEnabled = false;
  }

  /** 浏览器缩放/换屏后重算，并保持当前像素缓冲不丢。 */
  relayout() {
    this.layout();
    this.redraw();
    this.drawOverlay();
  }

  setZoom(z) {
    this.zoom = Math.max(1, Math.min(48, z));
    this.layout();
    this.redraw();
    this.drawOverlay();
    return this.zoom;
  }

  /** 像素缓冲 → 屏幕（最近邻放大）。 */
  redraw() {
    if (!this.pixels) return;
    const tmp = document.createElement('canvas');
    tmp.width = this.width;
    tmp.height = this.height;
    tmp.getContext('2d').putImageData(this.pixels, 0, 0);
    this.ctx.clearRect(0, 0, this.paint.width, this.paint.height);
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(tmp, 0, 0, this.paint.width, this.paint.height);
  }

  drawOverlay() {
    // 画布 backing store 已按 dpr 放大，绘制坐标要跟着乘回去
    const z = this.zoom * this.dpr();
    this.octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    // UV 关掉时仍要能画定位标记，所以不能在这里直接 return
    if (!this.showUv && !(this.pick && this.showPick)) return;

    const parts = this.parts;
    const hot = this.hovered;
    this.octx.lineWidth = Math.max(1, z / 8);
    for (const r of this.showUv ? this.rects : []) {
      const top = topPart(r.part);
      const active = !hot || hot === top;
      this.octx.fillStyle = colorFor(parts, r.part);
      this.octx.globalAlpha = hot ? (active ? 0.22 : 0.05) : 0.12;
      this.octx.fillRect(r.x0 * z, r.y0 * z, (r.x1 - r.x0) * z, (r.y1 - r.y0) * z);
      this.octx.globalAlpha = active ? 0.9 : 0.15;
      this.octx.strokeRect(r.x0 * z, r.y0 * z, (r.x1 - r.x0) * z, (r.y1 - r.y0) * z);
    }
    this.octx.globalAlpha = 1;

    if (this.pick && this.showPick) {
      const px = this.pick.x * z;
      const py = this.pick.y * z;
      const ring = Math.max(6, z * 1.6);
      for (const [style, width] of [['#000', Math.max(2, z / 5)], ['#fff', Math.max(1, z / 10)]]) {
        this.octx.strokeStyle = style;
        this.octx.lineWidth = width;
        this.octx.strokeRect(px, py, z, z);
        this.octx.beginPath();
        this.octx.arc(px + z / 2, py + z / 2, ring, 0, Math.PI * 2);
        this.octx.stroke();
      }
    }
  }

  renderLegend() {
    const parts = this.parts;
    this.legendEl.textContent = '';
    for (const p of parts) {
      const chip = document.createElement('span');
      chip.className = `chip${this.hovered === p ? ' hot' : ''}`;
      const swatch = document.createElement('i');
      swatch.style.background = colorFor(parts, p);
      chip.append(swatch, document.createTextNode(p.replace(/_/g, ' ')));
      chip.addEventListener('mouseenter', () => this.hover(p));
      chip.addEventListener('mouseleave', () => this.hover(null));
      this.legendEl.append(chip);
    }
  }

  hover(part) {
    this.hovered = part;
    this.drawOverlay();
    this.renderLegend();
  }

  // ---------------------------------------------------------------- 像素操作

  pushUndo() {
    this.undoStack.push(new ImageData(new Uint8ClampedArray(this.pixels.data), this.width, this.height));
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(new ImageData(new Uint8ClampedArray(this.pixels.data), this.width, this.height));
    this.pixels = this.undoStack.pop();
    this.redraw();
    this.onChange();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(new ImageData(new Uint8ClampedArray(this.pixels.data), this.width, this.height));
    this.pixels = this.redoStack.pop();
    this.redraw();
    this.onChange();
    return true;
  }

  hexToRgba(hex, alpha = 255) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
  }

  setPixel(x, y, rgba) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    this.pixels.data[i] = rgba[0];
    this.pixels.data[i + 1] = rgba[1];
    this.pixels.data[i + 2] = rgba[2];
    this.pixels.data[i + 3] = rgba[3];
  }

  stamp(x, y, rgba) {
    const size = this.brush;
    const off = Math.floor((size - 1) / 2);
    for (let by = 0; by < size; by++) {
      for (let bx = 0; bx < size; bx++) this.setPixel(x - off + bx, y - off + by, rgba);
    }
  }

  line(x0, y0, x1, y1, rgba) {
    let dx = Math.abs(x1 - x0);
    let dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.stamp(x0, y0, rgba);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  floodFill(sx, sy, rgba) {
    const w = this.width;
    const h = this.height;
    const at = (x, y) => (y * w + x) * 4;
    const start = at(sx, sy);
    const target = [
      this.pixels.data[start], this.pixels.data[start + 1],
      this.pixels.data[start + 2], this.pixels.data[start + 3],
    ];
    if (target.every((v, i) => v === rgba[i])) return;
    const same = (i) =>
      this.pixels.data[i] === target[0] && this.pixels.data[i + 1] === target[1] &&
      this.pixels.data[i + 2] === target[2] && this.pixels.data[i + 3] === target[3];
    const stack = [sx, sy];
    while (stack.length) {
      const y = stack.pop();
      const x = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      if (!same(at(x, y))) continue;
      this.setPixel(x, y, rgba);
      stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
    }
  }

  texelAt(clientX, clientY) {
    const rect = this.paint.getBoundingClientRect();
    return {
      x: Math.floor(((clientX - rect.left) / rect.width) * this.width),
      y: Math.floor(((clientY - rect.top) / rect.height) * this.height),
    };
  }

  /**
   * 导出 PNG dataURL —— 必须按**纹理原生尺寸**导出，而不是屏幕上的放大尺寸。
   * 直接把显示画布转 PNG 会把纹理放大成 448×224、1792×896 之类，游戏里画质与体积都会出问题。
   */
  toDataUrl() {
    const out = document.createElement('canvas');
    out.width = this.width;
    out.height = this.height;
    const ctx = out.getContext('2d');
    ctx.putImageData(this.pixels, 0, 0);
    return out.toDataURL('image/png');
  }

  /** 标记 3D 点选到的像素，并滚动到可见位置。 */
  markPick(pick) {
    this.pick = pick;
    this.drawOverlay();
    if (!pick) return;
    this.scroll.scrollLeft = (pick.x + 0.5) * this.zoom - this.scroll.clientWidth / 2;
    this.scroll.scrollTop = (pick.y + 0.5) * this.zoom - this.scroll.clientHeight / 2;
  }

  _bind() {
    // 滚轮缩放：以光标所在位置为锚点，缩放时鼠标下的像素尽量不动。
    this.paint.addEventListener(
      'wheel',
      (e) => {
        if (!this.pixels) return;
        e.preventDefault();
        const before = this.zoom;
        const step = e.deltaY < 0 ? 1 : -1;
        // 小倍率时按 1 递增，大倍率时按 10% 递增，手感更均匀
        const delta = before >= 8 ? Math.max(1, Math.round(before * 0.1)) : 1;
        const next = Math.max(1, Math.min(48, before + step * delta));
        if (next === before) return;

        // 记录光标下的纹理像素坐标，缩放后调整滚动条把它保持在原处
        const rect = this.paint.getBoundingClientRect();
        const px = (e.clientX - rect.left) / before;
        const py = (e.clientY - rect.top) / before;

        this.setZoom(next);

        const stack = this.scroll || this.stack;
        if (stack) {
          const after = this.paint.getBoundingClientRect();
          const dx = px * next - (e.clientX - after.left);
          const dy = py * next - (e.clientY - after.top);
          stack.scrollLeft += dx;
          stack.scrollTop += dy;
        }
      },
      { passive: false },
    );

    this.paint.addEventListener('pointerdown', (e) => {
      if (!this.pixels) return;
      // 右键按住 = 拖动图片位置（不绘制）
      if (e.button === 2) {
        e.preventDefault();
        this.pan = {
          x: e.clientX,
          y: e.clientY,
          left: this.scroll.scrollLeft,
          top: this.scroll.scrollTop,
        };
        this.paint.style.cursor = 'grabbing';
        return;
      }
      // 手形工具：左键直接拖动图片位置（不绘制）
      if (this.tool === 'hand') {
        this.pan = {
          x: e.clientX,
          y: e.clientY,
          left: this.scroll.scrollLeft,
          top: this.scroll.scrollTop,
        };
        this.paint.style.cursor = 'grabbing';
        return;
      }
      this.paint.setPointerCapture(e.pointerId);
      const { x, y } = this.texelAt(e.clientX, e.clientY);

      if (this.tool === 'picker') {
        const i = (y * this.width + x) * 4;
        const [r, g, b] = [this.pixels.data[i], this.pixels.data[i + 1], this.pixels.data[i + 2]];
        this.color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        this.onColorPicked?.(this.color);
        return;
      }
      this.pushUndo();
      if (this.tool === 'fill') {
        this.floodFill(x, y, this.hexToRgba(this.color));
        this.redraw();
        this.onChange();
        return;
      }
      this.stroke = { x, y };
      this.stamp(x, y, this.tool === 'eraser' ? [0, 0, 0, 0] : this.hexToRgba(this.color));
      this.redraw();
      this.onChange();
    });

    this.paint.addEventListener('pointermove', (e) => {
      if (this.pan) {
        const stack = this.scroll || this.stack;
        if (stack) {
          stack.scrollLeft = this.pan.left - (e.clientX - this.pan.x);
          stack.scrollTop = this.pan.top - (e.clientY - this.pan.y);
        }
        return;
      }
      if (!this.stroke || !this.pixels) return;
      const { x, y } = this.texelAt(e.clientX, e.clientY);
      if (x === this.stroke.x && y === this.stroke.y) return;
      this.line(this.stroke.x, this.stroke.y, x, y, this.tool === 'eraser' ? [0, 0, 0, 0] : this.hexToRgba(this.color));
      this.stroke = { x, y };
      this.redraw();
      this.onChange();
    });

    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      this.paint.addEventListener(ev, () => {
        this.stroke = null;
        if (this.pan) {
          this.pan = null;
          this.paint.style.cursor = '';
        }
      });
    }

    // 右键用于拖动，屏蔽系统右键菜单
    this.paint.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}




