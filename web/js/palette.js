// 调色板：UV 分区与图例共用同一组颜色，保证 3D/2D 对应关系一致。

export const PART_COLORS = [
  '#ef4444', '#f59e0b', '#84cc16', '#10b981', '#06b6d4', '#3b82f6',
  '#8b5cf6', '#ec4899', '#f97316', '#14b8a6', '#a855f7', '#eab308',
];

/** 部件名取顶层，例如 head/hat 归到 head。 */
export function topPart(part) {
  return (part || '').split('/')[0] || 'root';
}

/** 稳定的颜色分配：按出现顺序取色。 */
export function colorFor(partList, part) {
  const i = partList.indexOf(topPart(part));
  return PART_COLORS[(i < 0 ? 0 : i) % PART_COLORS.length];
}
