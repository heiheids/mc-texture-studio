import * as THREE from 'three';

// ----------------------------------------------------------------- state

const state = {
  config: null,
  mobs: [],
  mods: [],
  mob: null,
  model: null,
  modelKey: null,
  textures: [],
  texPath: null,
  texSrc: null,
  texW: 1,
  texH: 1,
  zoom: 8,
  tool: 'pencil',
  color: '#7cb342',
  brush: 1,
  dirty: false,
  hoveredPart: null,
  pick: null,
};

const el = (id) => document.getElementById(id);
const paintCanvas = el('paint');
const overlayCanvas = el('overlay');
const paintCtx = paintCanvas.getContext('2d', { willReadFrequently: true });
const overlayCtx = overlayCanvas.getContext('2d');

function setStatus(msg, kind = '') {
  const s = el('status');
  s.textContent = msg;
  s.className = kind;
}

// ----------------------------------------------------------------- three.js scene

const viewerCanvas = el('viewer');
const renderer = new THREE.WebGLRenderer({ canvas: viewerCanvas, antialias: false, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 200);

const cam = { radius: 3.1, theta: 0.62, phi: 1.28, target: new THREE.Vector3(0, 0.86, 0) };
function updateCamera() {
  const s = Math.sin(cam.phi);
  camera.position.set(
    cam.target.x + cam.radius * s * Math.sin(cam.theta),
    cam.target.y + cam.radius * Math.cos(cam.phi),
    cam.target.z + cam.radius * s * Math.cos(cam.theta),
  );
  camera.lookAt(cam.target);
}

let mesh = null;

/** Full model-space -> world transform: y down, feet on the ground, facing +z. */
const MOB_ROOT = new THREE.Matrix4()
  .makeTranslation(0, 1.5, 0)
  .multiply(new THREE.Matrix4().makeScale(1 / 16, -1 / 16, -1 / 16));

function shade(n) {
  return Math.min(1, n.x * n.x * 0.6 + n.y * n.y * ((3 + n.y) / 4) + n.z * n.z * 0.8);
}

/**
 * Bakes a LayerJson into a BufferGeometry: quads with Minecraft's top-left UVs, per-vertex
 * directional shading and one part name per quad (so a hit can be traced back to its part).
 */
function buildGeometry(model) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const quadParts = [];
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();

  const walk = (part, parent, name) => {
    const [x, y, z, xr, yr, zr, xs, ys, zs] = part.pose;
    const m = parent
      .clone()
      .multiply(new THREE.Matrix4().makeTranslation(x, y, z))
      .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(xr, yr, zr, 'ZYX')))
      .multiply(new THREE.Matrix4().makeScale(xs, ys, zs));
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(m);

    for (const cube of part.cubes) {
      // cube centre, used to decide which way a face points
      const centre = new THREE.Vector3();
      let count = 0;
      for (const poly of cube) {
        for (let i = 0; i < 20; i += 5) {
          centre.add(tmpA.set(poly[i], poly[i + 1], poly[i + 2]));
          count++;
        }
      }
      centre.divideScalar(count || 1);

      for (const poly of cube) {
        const corners = [0, 5, 10, 15].map((i) => new THREE.Vector3(poly[i], poly[i + 1], poly[i + 2]));
        const normal = new THREE.Vector3()
          .subVectors(corners[1], corners[0])
          .cross(new THREE.Vector3().subVectors(corners[2], corners[0]));
        if (normal.lengthSq() === 0) continue; // degenerate face
        const faceCentre = corners
          .reduce((acc, v) => acc.add(v), new THREE.Vector3())
          .divideScalar(4);
        if (normal.dot(faceCentre.sub(centre)) < 0) normal.negate();
        normal.applyMatrix3(normalMatrix).normalize();

        const s = shade(normal);
        // Minecraft's quad winding (0,1,2,3) is the reverse of ours
        const order = [0, 3, 2, 1];
        const quadUv = order.map((i) => [poly[i * 5 + 3], 1 - poly[i * 5 + 4]]);
        const quadPos = order.map((i) => corners[i].clone().applyMatrix4(m));

        for (const tri of [[0, 1, 2], [0, 2, 3]]) {
          for (const k of tri) {
            const p = quadPos[k];
            positions.push(p.x, p.y, p.z);
            normals.push(normal.x, normal.y, normal.z);
            uvs.push(quadUv[k][0], quadUv[k][1]);
            colors.push(s, s, s);
          }
          quadParts.push(name);
        }
      }
    }
    for (const [child, p] of Object.entries(part.children)) {
      walk(p, m, name ? `${name}/${child}` : child);
    }
  };

  walk(model.root, MOB_ROOT.clone(), '');
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeBoundingSphere();
  g.userData.quadParts = quadParts;
  return g;
}

function makeTextureFromImage(img) {
  const t = new THREE.Texture(img);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function disposeMesh() {
  if (!mesh) return;
  scene.remove(mesh);
  mesh.geometry.dispose();
  mesh.material.map?.dispose();
  mesh.material.dispose();
  mesh = null;
}

function rebuildMesh() {
  disposeMesh();
  if (!state.model) return;
  const geometry = buildGeometry(state.model);
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide, // entity textures are cutout and drawn without culling in game
    transparent: false,
    alphaTest: 0.02,
  });
  mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  frameModel(geometry);
  el('modelInfo').textContent =
    `${state.mob?.name ?? ''} · ${state.model.tex[0]}×${state.model.tex[1]} · ${geometry.userData.quadParts.length / 2} quads`;
}

/** Aim the camera at the model and back off far enough to see all of it. */
function frameModel(geometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  cam.target.copy(centre);
  const extent = Math.max(size.x, size.y, size.z);
  cam.radius = ((extent * 0.5) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.5;
  cam.radius = Math.max(0.5, cam.radius);
  updateCamera();
}

function updateMeshTexture() {
  if (!mesh) return;
  const old = mesh.material.map;
  const t = makeTextureFromImage(paintCanvas);
  t.needsUpdate = true;
  mesh.material.map = t;
  mesh.material.needsUpdate = true;
  old?.dispose();
}

// ---- camera controls

let drag = null;
viewerCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
viewerCanvas.addEventListener('pointerdown', (e) => {
  viewerCanvas.setPointerCapture(e.pointerId);
  drag = { button: e.button, x: e.clientX, y: e.clientY, moved: 0, startX: e.clientX, startY: e.clientY };
});
viewerCanvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  drag.x = e.clientX;
  drag.y = e.clientY;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  if (drag.button === 2) {
    const pan = 0.0024 * cam.radius;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
    cam.target.addScaledVector(right, -dx * pan).addScaledVector(up, dy * pan);
  } else {
    cam.theta -= dx * 0.008;
    cam.phi = Math.max(0.12, Math.min(Math.PI - 0.12, cam.phi - dy * 0.008));
  }
  updateCamera();
});
viewerCanvas.addEventListener('pointerup', (e) => {
  const wasClick = drag && drag.moved < 5 && drag.button === 0;
  drag = null;
  if (wasClick) pickAt(e.clientX, e.clientY);
});
viewerCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  cam.radius = Math.max(0.6, Math.min(14, cam.radius * (1 + Math.sign(e.deltaY) * 0.1)));
  updateCamera();
}, { passive: false });

function pickAt(clientX, clientY) {
  if (!mesh) return;
  const rect = viewerCanvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(mesh, false);
  if (!hits.length) return;
  const hit = hits[0];
  if (!hit.uv) return;
  const u = Math.min(0.9999, Math.max(0, hit.uv.x));
  const v = Math.min(0.9999, Math.max(0, 1 - hit.uv.y));
  const px = Math.floor(u * state.texW);
  const py = Math.floor(v * state.texH);
  const part = mesh.geometry.userData.quadParts[Math.floor(hit.faceIndex / 2)] ?? '';
  const top = part.split('/')[0] || 'root';
  state.pick = { x: px, y: py, part: top };
  state.hoveredPart = top;
  drawOverlay();
  renderLegend();
  el('pickInfo').textContent = `${top.replace(/_/g, ' ')} → (${px}, ${py})`;
  // bring the pixel into view
  const scroll = el('canvasScroll');
  const cx = (px + 0.5) * state.zoom;
  const cy = (py + 0.5) * state.zoom;
  scroll.scrollLeft = cx - scroll.clientWidth / 2;
  scroll.scrollTop = cy - scroll.clientHeight / 2;
}

// ---- render loop

const resizeObserver = new ResizeObserver(() => {
  const wrap = el('viewerWrap');
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w === 0 || h === 0) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
});
resizeObserver.observe(el('viewerWrap'));

function tick() {
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

// ----------------------------------------------------------------- texture canvas

let undoStack = [];
let redoStack = [];

function setZoom(z) {
  state.zoom = Math.max(1, Math.min(48, z));
  el('zoomLabel').textContent = `×${state.zoom}`;
  layoutCanvases();
  redrawFromImageData();
  drawOverlay();
}

function layoutCanvases() {
  const w = state.texW * state.zoom;
  const h = state.texH * state.zoom;
  el('canvasStack').style.width = `${w}px`;
  el('canvasStack').style.height = `${h}px`;
  for (const c of [paintCanvas, overlayCanvas]) {
    c.width = w;
    c.height = h;
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
  paintCtx.imageSmoothingEnabled = false;
  overlayCtx.imageSmoothingEnabled = false;
}

/** The pixel buffer we edit. Kept at texture resolution, drawn scaled on screen. */
let pixels = null;

function imageDataOf() {
  return paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);
}

function redrawFromImageData() {
  if (!pixels) return;
  const tmp = document.createElement('canvas');
  tmp.width = state.texW;
  tmp.height = state.texH;
  tmp.getContext('2d').putImageData(pixels, 0, 0);
  paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
  paintCtx.imageSmoothingEnabled = false;
  paintCtx.drawImage(tmp, 0, 0, paintCanvas.width, paintCanvas.height);
}

function pushUndo() {
  undoStack.push(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height));
  if (undoStack.length > 40) undoStack.shift();
  redoStack.length = 0;
  syncUndoButtons();
}

function syncUndoButtons() {
  el('undoBtn').disabled = undoStack.length === 0;
  el('redoBtn').disabled = redoStack.length === 0;
}

function commitPixels() {
  redrawFromImageData();
  updateMeshTexture();
  drawOverlay();
  state.dirty = true;
  el('saveBtn').disabled = false;
}

function texelFromEvent(e) {
  const rect = paintCanvas.getBoundingClientRect();
  const x = Math.floor(((e.clientX - rect.left) / rect.width) * state.texW);
  const y = Math.floor(((e.clientY - rect.top) / rect.height) * state.texH);
  return { x, y };
}

function hexToRgba(hex, alpha = 255) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
}

function setPixel(x, y, rgba) {
  if (x < 0 || y < 0 || x >= state.texW || y >= state.texH) return;
  const i = (y * state.texW + x) * 4;
  pixels.data[i] = rgba[0];
  pixels.data[i + 1] = rgba[1];
  pixels.data[i + 2] = rgba[2];
  pixels.data[i + 3] = rgba[3];
}

function stamp(x, y, rgba) {
  const size = state.brush;
  const off = Math.floor((size - 1) / 2);
  for (let by = 0; by < size; by++) {
    for (let bx = 0; bx < size; bx++) setPixel(x - off + bx, y - off + by, rgba);
  }
}

function line(x0, y0, x1, y1, rgba) {
  // Bresenham so fast strokes do not leave gaps, one stamp per texel
  let dx = Math.abs(x1 - x0);
  let dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    stamp(x0, y0, rgba);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

function floodFill(sx, sy, rgba) {
  const w = state.texW;
  const h = state.texH;
  const at = (x, y) => (y * w + x) * 4;
  const start = at(sx, sy);
  const target = [pixels.data[start], pixels.data[start + 1], pixels.data[start + 2], pixels.data[start + 3]];
  if (target[0] === rgba[0] && target[1] === rgba[1] && target[2] === rgba[2] && target[3] === rgba[3]) return;
  const same = (i) =>
    pixels.data[i] === target[0] && pixels.data[i + 1] === target[1] &&
    pixels.data[i + 2] === target[2] && pixels.data[i + 3] === target[3];
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop();
    const x = stack.pop();
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    if (!same(at(x, y))) continue;
    setPixel(x, y, rgba);
    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
  }
}

// ---- painting events

let stroke = null;

paintCanvas.addEventListener('pointerdown', (e) => {
  if (!pixels) return;
  paintCanvas.setPointerCapture(e.pointerId);
  const { x, y } = texelFromEvent(e);
  if (state.tool === 'picker') {
    const i = (y * state.texW + x) * 4;
    const [r, g, b] = [pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]];
    state.color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    el('color').value = state.color;
    return;
  }
  pushUndo();
  if (state.tool === 'fill') {
    floodFill(x, y, hexToRgba(state.color));
    commitPixels();
    return;
  }
  stroke = { last: { x, y } };
  stamp(x, y, state.tool === 'eraser' ? [0, 0, 0, 0] : hexToRgba(state.color));
  commitPixels();
});

paintCanvas.addEventListener('pointermove', (e) => {
  if (!stroke || !pixels) return;
  const { x, y } = texelFromEvent(e);
  if (x === stroke.last.x && y === stroke.last.y) return;
  line(stroke.last.x, stroke.last.y, x, y, state.tool === 'eraser' ? [0, 0, 0, 0] : hexToRgba(state.color));
  stroke.last = { x, y };
  commitPixels();
});

paintCanvas.addEventListener('pointerup', () => { stroke = null; });
paintCanvas.addEventListener('pointerleave', () => { stroke = null; });

// ----------------------------------------------------------------- UV overlay

const PART_COLORS = ['#ef4444', '#f59e0b', '#84cc16', '#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#f97316', '#14b8a6', '#a855f7', '#eab308'];

function uvRects(model) {
  const [w, h] = model.tex;
  const rects = [];
  const walk = (part, name) => {
    for (const cube of part.cubes) {
      for (const poly of cube) {
        const us = [0, 1, 2, 3].map((k) => poly[k * 5 + 3] * w);
        const vs = [0, 1, 2, 3].map((k) => poly[k * 5 + 4] * h);
        const x0 = Math.max(0, Math.min(...us));
        const y0 = Math.max(0, Math.min(...vs));
        const x1 = Math.min(w, Math.max(...us));
        const y1 = Math.min(h, Math.max(...vs));
        if (x1 > x0 && y1 > y0) rects.push({ part: name, x0, y0, x1, y1 });
      }
    }
    for (const [child, p] of Object.entries(part.children)) walk(p, name ? `${name}/${child}` : child);
  };
  walk(model.root, '');
  return rects;
}

let cachedRects = [];

function drawOverlay() {
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  if (!el('uvToggle').checked || !state.model) return;
  const z = state.zoom;
  const parts = [...new Set(cachedRects.map((r) => r.part.split('/')[0] || 'root'))];
  const colorOf = (p) => PART_COLORS[parts.indexOf(p.split('/')[0] || 'root') % PART_COLORS.length];
  const hot = state.hoveredPart;
  overlayCtx.lineWidth = Math.max(1, z / 8);
  for (const r of cachedRects) {
    const top = r.part.split('/')[0] || 'root';
    const active = !hot || hot === top;
    overlayCtx.fillStyle = colorOf(r.part);
    overlayCtx.globalAlpha = hot ? (active ? 0.22 : 0.05) : 0.12;
    overlayCtx.fillRect(r.x0 * z, r.y0 * z, (r.x1 - r.x0) * z, (r.y1 - r.y0) * z);
    overlayCtx.globalAlpha = active ? 0.9 : 0.15;
    overlayCtx.strokeRect(r.x0 * z, r.y0 * z, (r.x1 - r.x0) * z, (r.y1 - r.y0) * z);
  }
  overlayCtx.globalAlpha = 1;

  if (state.pick) {
    const z2 = state.zoom;
    const px = state.pick.x * z2;
    const py = state.pick.y * z2;
    const ring = Math.max(6, z2 * 1.6);
    for (const [style, width] of [['#000', Math.max(2, z2 / 5)], ['#fff', Math.max(1, z2 / 10)]]) {
      overlayCtx.strokeStyle = style;
      overlayCtx.lineWidth = width;
      overlayCtx.strokeRect(px, py, z2, z2);
      overlayCtx.beginPath();
      overlayCtx.arc(px + z2 / 2, py + z2 / 2, ring, 0, Math.PI * 2);
      overlayCtx.stroke();
    }
  }
}

function renderLegend() {
  const box = el('legend');
  if (!state.model || !el('uvToggle').checked) { box.innerHTML = ''; return; }
  const parts = [...new Set(cachedRects.map((r) => r.part.split('/')[0] || 'root'))];
  box.innerHTML = '';
  for (const p of parts) {
    const chip = document.createElement('span');
    chip.className = 'chip' + (state.hoveredPart === p ? ' hot' : '');
    const swatch = document.createElement('i');
    swatch.style.background = PART_COLORS[parts.indexOf(p) % PART_COLORS.length];
    chip.append(swatch, document.createTextNode(p.replace(/_/g, ' ')));
    chip.addEventListener('mouseenter', () => { state.hoveredPart = p; drawOverlay(); renderLegend(); });
    chip.addEventListener('mouseleave', () => { state.hoveredPart = null; drawOverlay(); renderLegend(); });
    box.append(chip);
  }
}

// ----------------------------------------------------------------- loading

async function api(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `${r.status} ${path}`);
  return r.json();
}

async function loadTexture(path, src) {
  setStatus('载入纹理…');
  const url = `/api/texture?path=${encodeURIComponent(path)}&src=${encodeURIComponent(src)}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error('纹理载入失败');
  const from = r.headers.get('x-source');
  const blob = await r.blob();
  const bitmap = await createImageBitmap(blob);
  state.texW = bitmap.width;
  state.texH = bitmap.height;
  state.texPath = path;
  state.texSrc = src;

  // draw at native resolution into a temp canvas to get the pixel buffer
  const tmp = document.createElement('canvas');
  tmp.width = state.texW;
  tmp.height = state.texH;
  const tc = tmp.getContext('2d', { willReadFrequently: true });
  tc.drawImage(bitmap, 0, 0);
  pixels = tc.getImageData(0, 0, state.texW, state.texH);

  undoStack = [];
  redoStack = [];
  syncUndoButtons();

  const ideal = Math.max(2, Math.floor(460 / Math.max(state.texW, state.texH)));
  state.zoom = Math.min(16, ideal);
  el('zoomLabel').textContent = `×${state.zoom}`;
  layoutCanvases();
  redrawFromImageData();
  drawOverlay();
  renderLegend();
  updateMeshTexture();
  state.dirty = false;
  el('saveBtn').disabled = false;
  el('revertBtn').disabled = false;
  setStatus(from === 'pack' ? '当前显示：资源包内已改版本' : `当前显示：原始纹理（${from}）`, from === 'pack' ? 'ok' : '');
}

async function selectMob(mob) {
  state.mob = mob;
  state.pick = null;
  state.hoveredPart = null;
  el('pickInfo').textContent = '';
  for (const node of document.querySelectorAll('.mob')) {
    node.classList.toggle('active', node.dataset.id === mob.id);
  }
  setStatus(`载入模型 ${mob.name}…`);
  try {
    const model = await api(`/api/model?key=${encodeURIComponent(mob.mainLayer)}`);
    state.model = model;
    state.modelKey = mob.mainLayer;
    rebuildMesh();
    cachedRects = uvRects(model);

    // texture choices: this mob's matched textures
    const sel = el('textureSelect');
    sel.innerHTML = '';
    for (const t of mob.textures) {
      const opt = document.createElement('option');
      opt.value = `${t.src}|${t.path}`;
      opt.textContent = `${t.label}.png`;
      sel.append(opt);
    }
    sel.disabled = mob.textures.length === 0;
    if (!mob.textures.length) {
      setStatus('这个模型没有找到纹理', 'err');
      return;
    }
    const first = mob.textures[0];
    await loadTexture(first.path, first.src);
    rebuildMesh(); // texture now exists -> attach
    updateMeshTexture();
    drawOverlay();
    renderLegend();
  } catch (e) {
    console.error(e);
    setStatus(String(e.message || e), 'err');
  }
}

function renderMobList(filter = '') {
  const box = el('mobList');
  box.innerHTML = '';
  const f = filter.trim().toLowerCase();
  const section = (title, list) => {
    if (!list.length) return;
    const h = document.createElement('div');
    h.className = 'groupTitle';
    h.textContent = `${title} (${list.length})`;
    box.append(h);
    for (const mob of list) {
      const row = document.createElement('div');
      row.className = 'mob';
      row.dataset.id = mob.id;
      if (state.mob?.id === mob.id) row.classList.add('active');
      const img = document.createElement('img');
      const tex = mob.textures[0];
      if (tex) img.src = `/api/texture?path=${encodeURIComponent(tex.path)}&src=${encodeURIComponent(tex.src)}`;
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = mob.name;
      const cnt = document.createElement('span');
      cnt.className = 'cnt';
      cnt.textContent = mob.textures.length > 1 ? `${mob.textures.length}` : '';
      row.append(img, nm, cnt);
      row.addEventListener('click', () => selectMob(mob));
      box.append(row);
    }
  };
  const match = (m) => !f || m.name.toLowerCase().includes(f);
  section('原版生物', state.mobs.filter(match));
  section('模组', state.mods.filter(match));
}

// ----------------------------------------------------------------- wiring

el('search').addEventListener('input', (e) => renderMobList(e.target.value));
el('uvToggle').addEventListener('change', () => { drawOverlay(); renderLegend(); });
el('color').addEventListener('input', (e) => { state.color = e.target.value; });
el('brush').addEventListener('input', (e) => {
  state.brush = Number(e.target.value);
  el('brushLabel').textContent = `${state.brush}px`;
});
el('zoomIn').addEventListener('click', () => setZoom(state.zoom + 1));
el('zoomOut').addEventListener('click', () => setZoom(state.zoom - 1));

for (const btn of document.querySelectorAll('.tool')) {
  btn.addEventListener('click', () => {
    state.tool = btn.dataset.tool;
    for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b === btn);
  });
}

el('textureSelect').addEventListener('change', async (e) => {
  const [src, ...rest] = e.target.value.split('|');
  await loadTexture(rest.join('|'), src);
  drawOverlay();
});

el('undoBtn').addEventListener('click', () => {
  if (!undoStack.length) return;
  redoStack.push(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height));
  pixels = undoStack.pop();
  syncUndoButtons();
  commitPixels();
});

el('redoBtn').addEventListener('click', () => {
  if (!redoStack.length) return;
  undoStack.push(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height));
  pixels = redoStack.pop();
  syncUndoButtons();
  commitPixels();
});

el('saveBtn').addEventListener('click', async () => {
  if (!state.texPath) return;
  setStatus('保存中…');
  try {
    const dataUrl = paintCanvas.toDataURL('image/png');
    const r = await fetch('/api/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: state.texPath, dataUrl }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    setStatus('已保存 → ' + j.file, 'ok');
    state.dirty = false;
    // reload so the "from pack" badge is accurate
    await loadTexture(state.texPath, state.texSrc);
    drawOverlay();
  } catch (e) {
    setStatus('保存失败: ' + e.message, 'err');
  }
});

el('revertBtn').addEventListener('click', async () => {
  if (!state.texPath) return;
  setStatus('还原中…');
  try {
    await fetch('/api/revert', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: state.texPath }),
    });
    await loadTexture(state.texPath, state.texSrc);
    drawOverlay();
    setStatus('已还原为原始纹理', 'ok');
  } catch (e) {
    setStatus('还原失败: ' + e.message, 'err');
  }
});

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (k === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); el('undoBtn').click(); }
  else if (k === 'y' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); el('redoBtn').click(); }
  else if (k === 'b') setTool('pencil');
  else if (k === 'e') setTool('eraser');
  else if (k === 'g') setTool('fill');
  else if (k === 'i') setTool('picker');
});

function setTool(name) {
  state.tool = name;
  for (const b of document.querySelectorAll('.tool')) b.classList.toggle('active', b.dataset.tool === name);
}

async function boot() {
  updateCamera();
  tick();
  try {
    state.config = await api('/api/config');
    el('versionTag').textContent = `${state.config.version} · pack ${state.config.packFormat}`;
    el('packPath').textContent = state.config.packDir;
    const data = await api('/api/mobs');
    state.mobs = data.vanilla;
    state.mods = data.mods;
    renderMobList();
    setStatus(`已发现 ${state.mobs.length} 个原版模型、${state.mods.length} 个模组模型`);
    // pick something recognisable on first run
    const first = state.mobs.find((m) => m.name === 'creeper') || state.mobs[0];
    if (first) await selectMob(first);
  } catch (e) {
    console.error(e);
    setStatus(String(e.message || e), 'err');
  }
}

boot();

