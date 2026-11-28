// 程序图标：像素风"方块头 + 画笔"，与工具定位（重绘方块生物纹理）对应。
// 16×16 网格，深色底 + 绿色头 + 斜置画笔，结构简明、缩到 16px 仍可辨认。

const svg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges">
  <rect width="16" height="16" rx="3" fill="#1e2128"/>
  <!-- 方块生物的头 -->
  <rect x="2" y="2" width="10" height="10" fill="#5b9e37"/>
  <rect x="2" y="2" width="10" height="2" fill="#79c24a"/>
  <rect x="2" y="10" width="10" height="2" fill="#3f7326"/>
  <!-- 两只眼睛 -->
  <rect x="4" y="5" width="2" height="3" fill="#16181d"/>
  <rect x="8" y="5" width="2" height="3" fill="#16181d"/>
  <!-- 斜置画笔 -->
  <rect x="10" y="10" width="2" height="2" fill="#e0e4ea"/>
  <rect x="11" y="11" width="2" height="2" fill="#c9ced6"/>
  <rect x="12" y="12" width="2" height="2" fill="#7cb342"/>
  <rect x="13" y="13" width="2" height="2" fill="#4f8ef7"/>
</svg>`;

export default svg;
