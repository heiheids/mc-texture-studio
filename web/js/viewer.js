// 三维预览：把烘焙好的模型层装配成 three.js 几何，提供相机控制与点选定位。
// 几何数学对齐游戏：部件位移 → ZYX 欧拉旋转 → 缩放，整体再做 y 轴翻转（模型空间 y 向下）。

import * as THREE from 'three';
import { computePose } from './animation.js';

/** 模型空间 → 世界空间：脚底落在 y=0，面朝 +z。 */
const MOB_ROOT = new THREE.Matrix4()
  .makeTranslation(0, 1.5, 0)
  .multiply(new THREE.Matrix4().makeScale(1 / 16, -1 / 16, -1 / 16));

/** 游戏的方向性明暗：顶 1.0、底 0.5、南北 0.8、东西 0.6。 */
function shade(n) {
  return Math.min(1, n.x * n.x * 0.6 + n.y * n.y * ((3 + n.y) / 4) + n.z * n.z * 0.8);
}

/**
 * 把一层模型烘焙成 BufferGeometry。
 * 每个立方体拆成若干四边形；每个四边形记录所属部件名，供点选反查。
 * `pose` 可传入动画附加姿态（path → {rx, ry, rz, dy}），为 undefined 时是静态姿态。
 */
export function buildGeometry(model, pose) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const quadParts = [];

  const walk = (part, parent, name) => {
    const [x, y, z, xr, yr, zr, xs, ys, zs] = part.pose;
    const extra = pose ? pose.get(name) : undefined;
    const dy = extra?.dy ?? 0;
    const m = parent
      .clone()
      .multiply(new THREE.Matrix4().makeTranslation(x, y + dy, z))
      .multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
        xr + (extra?.rx ?? 0),
        yr + (extra?.ry ?? 0),
        zr + (extra?.rz ?? 0),
        'ZYX',
      )))
      .multiply(new THREE.Matrix4().makeScale(xs, ys, zs));
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(m);

    for (const cube of part.cubes) {
      const centre = new THREE.Vector3();
      let count = 0;
      for (const poly of cube) {
        for (let i = 0; i < 20; i += 5) {
          centre.x += poly[i];
          centre.y += poly[i + 1];
          centre.z += poly[i + 2];
          count++;
        }
      }
      if (count) centre.divideScalar(count);

      for (const poly of cube) {
        const corners = [0, 5, 10, 15].map((i) => new THREE.Vector3(poly[i], poly[i + 1], poly[i + 2]));
        const normal = new THREE.Vector3()
          .subVectors(corners[1], corners[0])
          .cross(new THREE.Vector3().subVectors(corners[2], corners[0]));
        if (normal.lengthSq() === 0) continue; // 退化面（零厚度）直接丢弃
        const faceCentre = corners.reduce((acc, v) => acc.add(v), new THREE.Vector3()).divideScalar(4);
        if (normal.dot(faceCentre.sub(centre)) < 0) normal.negate();
        normal.applyMatrix3(normalMatrix).normalize();

        const s = shade(normal);
        // 游戏的四边形绕序与我们相反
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
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.userData.quadParts = quadParts;
  return g;
}

/** 每个面用到的纹理区域（像素坐标），给 UV 分区图例用。 */
export function uvRects(model) {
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

export { PART_COLORS } from './palette.js';

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.05, 200);
    this.cam = { radius: 3.1, theta: 0.62, phi: 1.28, target: new THREE.Vector3(0, 0.86, 0) };
    this.mesh = null;
    this.onPick = null;
    this.modelJson = null;
    // JSON 模型（方块/物品）可能有多张贴图，单独用一组网格渲染，
    // 不干扰生物模型那条单层路径。
    this.jsonGroup = new THREE.Group();
    this.scene.add(this.jsonGroup);
    this.jsonLayers = [];
    this.anim = { mode: 'still', look: true, armsForward: false };
    this.animTime = 0;
    this.lastFrame = 0;

    // 便于自动化测试读取网格状态（只读句柄）
    if (typeof window !== 'undefined') window.__mobtexViewer = this;

    this._bindControls();
    this._bindResize();
    this._tick();
    this.updateCamera();
  }

  updateCamera() {
    const { radius, theta, phi, target } = this.cam;
    const s = Math.sin(phi);
    this.camera.position.set(
      target.x + radius * s * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * s * Math.cos(theta),
    );
    this.camera.lookAt(target);
  }

  /** 换模型：重建几何并把相机调到刚好装下整个模型。 */
  setModel(model) {
    // 先清掉 JSON 方块图层：否则从方块切到生物时方块会留在场景里，两者同屏。
    this.clearJson();
    this.dispose();
    if (!model) return;
    this.modelJson = model;
    this.animTime = 0;
    const geometry = buildGeometry(model);
    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide, // 生物纹理是 cutout，游戏里也不做背面剔除
      alphaTest: 0.02,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.scene.add(this.mesh);
    this.frame(geometry);
    return geometry;
  }

  frame(target) {
    const box = new THREE.Box3();
    if (target.isObject3D) {
      target.updateMatrixWorld(true);
      box.setFromObject(target);
    } else {
      target.computeBoundingBox();
      box.copy(target.boundingBox);
    }
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    this.cam.target.copy(centre);
    const extent = Math.max(size.x, size.y, size.z);
    this.cam.radius = Math.max(0.5, ((extent * 0.5) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.5);
    this.updateCamera();
  }

  /** 用当前画布内容替换贴图（每次落笔后调用）。 */
  setTexture(sourceCanvas) {
    if (!this.mesh) return;
    const tex = new THREE.Texture(sourceCanvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const old = this.mesh.material.map;
    this.mesh.material.map = tex;
    this.mesh.material.needsUpdate = true;
    if (old) old.dispose();
  }

  /** 清空 JSON 模型的多图层网格。 */
  clearJson() {
    for (const layer of this.jsonLayers) {
      this.jsonGroup.remove(layer.mesh);
      layer.mesh.geometry.dispose();
      if (layer.mesh.material.map) layer.mesh.material.map.dispose();
      layer.mesh.material.dispose();
    }
    this.jsonLayers = [];
  }

  /**
   * 用多图层渲染一个 JSON 模型。每层一张贴图，各自成为独立网格，
   * 这样 crafting_table 这类多贴图模型能完整显示。
   */
  async setJsonLayers(layers, fetchTexture) {
    this.clearJson();
    this.dispose();
    if (!layers || !layers.length) return 0;

    let totalQuads = 0;
    for (const layer of layers) {
      const geometry = buildGeometry({ tex: layer.tex, root: layer.root });
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        alphaTest: 0.02,
      });
      const mesh = new THREE.Mesh(geometry, material);
      totalQuads += geometry.userData.quadParts.length / 2;
      this.jsonGroup.add(mesh);
      const entry = { mesh, texture: layer.texture, geometry };
      this.jsonLayers.push(entry);

      try {
        const bitmap = await fetchTexture(layer.texture);
        if (bitmap) {
          const tex = new THREE.Texture(bitmap);
          tex.magFilter = THREE.NearestFilter;
          tex.minFilter = THREE.NearestFilter;
          tex.generateMipmaps = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          mesh.material.map = tex;
          mesh.material.needsUpdate = true;
        }
      } catch {
        /* 某张贴图取不到就留空，其它层照常显示 */
      }
    }
    this.frame(this.jsonGroup);
    return totalQuads;
  }

  /** 当前是否处于「JSON 多图层」模式。 */
  get jsonMode() {
    return this.jsonLayers.length > 0;
  }

  /** 只更新与当前编辑贴图相同的层（其它层的贴图保持不变）。 */
  updateJsonTexture(canvas, texturePath) {
    for (const layer of this.jsonLayers) {
      if (texturePath && layer.texture !== texturePath) continue;
      const tex = new THREE.Texture(canvas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      const old = layer.mesh.material.map;
      layer.mesh.material.map = tex;
      layer.mesh.material.needsUpdate = true;
      if (old) old.dispose();
    }
  }
  dispose() {
    if (!this.mesh) return;
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    if (this.mesh.material.map) this.mesh.material.map.dispose();
    this.mesh.material.dispose();
    this.mesh = null;
    this.modelJson = null;
  }

  /** 点击位置的纹理像素与所属部件；返回 null 表示没打到。 */
  pick(clientX, clientY, texW, texH) {
    // 注意：不能因为 this.mesh 为空就直接返回。
    // 方块/物品走的是 jsonLayers 多图层模式，setJsonLayers 里已经 dispose 掉 mesh，
    // 若在这里提前退出，这些模型就永远点不到（剑、方块都定位不了）。
    if (!this.mesh && !this.jsonLayers.length) return null;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const target = this.jsonLayers.length ? this.jsonGroup : this.mesh;
    if (!target) return null;
    const hits = raycaster.intersectObject(target, true);
    if (!hits.length || !hits[0].uv) return null;
    const hit = hits[0];
    const u = Math.min(0.9999, Math.max(0, hit.uv.x));
    const v = Math.min(0.9999, Math.max(0, 1 - hit.uv.y));
    const owner = hit.object && hit.object.geometry ? hit.object : this.mesh;
    const part = owner.geometry.userData.quadParts[Math.floor(hit.faceIndex / 2)] ?? '';
    return { x: Math.floor(u * texW), y: Math.floor(v * texH), part: part.split('/')[0] || 'root' };
  }

  _bindControls() {
    const c = this.canvas;
    let drag = null;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      drag = { button: e.button, x: e.clientX, y: e.clientY, moved: 0 };
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.button === 2) {
        const pan = 0.0024 * this.cam.radius;
        const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
        this.cam.target.addScaledVector(right, -dx * pan).addScaledVector(up, dy * pan);
      } else {
        this.cam.theta -= dx * 0.008;
        this.cam.phi = Math.max(0.12, Math.min(Math.PI - 0.12, this.cam.phi - dy * 0.008));
      }
      this.updateCamera();
    });
    c.addEventListener('pointerup', (e) => {
      const wasClick = drag && drag.moved < 5 && drag.button === 0;
      drag = null;
      if (wasClick && this.onPick) this.onPick(e.clientX, e.clientY);
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.cam.radius = Math.max(0.6, Math.min(14, this.cam.radius * (1 + Math.sign(e.deltaY) * 0.1)));
      this.updateCamera();
    }, { passive: false });
  }

  /** 当前有效的设备像素比（浏览器缩放会改变它）。 */
  dpr() {
    return Math.max(1, Math.min(window.devicePixelRatio || 1, 3));
  }

  /**
   * 重算绘制缓冲尺寸。浏览器缩放后 devicePixelRatio 会变，
   * 若不同步更新 pixelRatio，画面会一直被拉伸 → 表现为「模糊」。
   */
  applySize() {
    const host = this.canvas.parentElement;
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    this.renderer.setPixelRatio(this.dpr());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _bindResize() {
    const host = this.canvas.parentElement;
    new ResizeObserver(() => this.applySize()).observe(host);

    // 缩放（或拖到不同 DPI 的显示器）会让 dpr 变化，这里持续监听并重算
    const watchDpr = () => {
      const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      const onChange = () => {
        this.applySize();
        if (this.onDprChange) this.onDprChange();
        watchDpr();
      };
      try { mq.addEventListener('change', onChange, { once: true }); } catch { mq.addListener(onChange); }
    };
    watchDpr();
    window.addEventListener('resize', () => this.applySize());
  }

  /** 设置动画模式：still（待机）/ walk / run。 */
  setAnimation(mode, look = null, armsForward = null) {
    this.anim.mode = mode;
    if (look !== null) this.anim.look = look;
    if (armsForward !== null) this.anim.armsForward = armsForward;
    this.animTime = 0;
    this.repose();
  }

  /** 按当前动画状态重算顶点，写回既有 buffer（不重建几何）。 */
  repose() {
    if (this.jsonLayers.length) return; // 方块不做程序化动画
    if (!this.mesh || !this.modelJson) return;
    const pose = computePose(this.modelJson, {
      mode: this.anim.mode,
      t: this.animTime,
      look: this.anim.look,
      armsForward: this.anim.armsForward,
    });
    const fresh = buildGeometry(this.modelJson, pose);
    const pos = this.mesh.geometry.getAttribute('position');
    const col = this.mesh.geometry.getAttribute('color');
    if (fresh.getAttribute('position').count !== pos.count) return; // 部件数变了就跳过这一帧
    pos.array.set(fresh.getAttribute('position').array);
    col.array.set(fresh.getAttribute('color').array);
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }

  _tick() {
    const now = performance.now();
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;
    if (this.mesh && this.anim.mode !== 'still') {
      this.animTime += dt;
      this.repose();
    } else if (this.mesh && this.anim.look) {
      // 待机也会呼吸与转头
      this.animTime += dt;
      this.repose();
    }
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(() => this._tick());
  }
}





