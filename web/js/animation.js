// 程序化动画：按部件名驱动走路/待机/转头。
// 不追求逐生物还原原版 setupAnim，而是让所有生物（含模组）都動起来：
// 腿部前后交替、手臂反相摆动、身体轻微起伏、头部左右扫视、翅膀/尾巴摆动。

const DEG = Math.PI / 180;

/** 手臂前伸的姿态角：绕 X 轴抬到前方（僵尸、女鬼这类）。 */
const ARM_FORWARD = -Math.PI / 2;

/** 部件名归类：不同生物的叫法都覆盖到。 */
const GROUPS = {
  legL: [/^left_?leg(_|$)/, /^left_?hind_?leg(_|$)/, /^left_?front_?leg(_|$)/, /^leg_?left(_|$)/, /^left_?foot(_|$)/],
  legR: [/^right_?leg(_|$)/, /^right_?hind_?leg(_|$)/, /^right_?front_?leg(_|$)/, /^leg_?right(_|$)/, /^right_?foot(_|$)/],
  armL: [/^left_?arm$/, /^arm_?left(_|$)/, /^left_?arm(_|$)/],
  armR: [/^right_?arm$/, /^arm_?right(_|$)/, /^right_?arm(_|$)/],
  head: [/^head$/, /^skull$/, /^neck$/],
  body: [/^body$/, /^torso$/, /^chest$/, /^trunk$/],
  tail: [/^tail$/, /^tail_?.*/],
  wingL: [/^left_?wing$/, /^wing_?left$/],
  wingR: [/^right_?wing$/, /^wing_?right$/],
  earL: [/^left_?ear$/, /^ear_?left$/],
  earR: [/^right_?ear$/, /^ear_?right$/],
};

/** 部件的叶子名（最后一段）。像 `torso/arm_left_upper` 这种深层嵌套，真正有意义的是叶子。 */
function leafName(part) {
  const segs = (part || '').split('/');
  return segs[segs.length - 1] || '';
}

/**
 * 判断部件属于哪个动画组。
 * 先看叶子名，再看顶层名——模组常把部件挂在 `torso/...` 下，只看顶层会全部误判成身体。
 */
export function groupOf(part) {
  const segs = (part || '').split('/');
  const candidates = [segs[segs.length - 1], segs[0]].filter(Boolean).map((s) => s.toLowerCase());
  for (const name of candidates) {
    for (const [group, patterns] of Object.entries(GROUPS)) {
      if (patterns.some((re) => re.test(name))) return group;
    }
  }
  return null;
}

/** 是否是「手臂的根」，用于前伸姿态——只旋转根，子部件跟着走，避免转两次。 */
function isArmRoot(part) {
  const leaf = leafName(part).toLowerCase();
  if (!/arm/.test(leaf)) return false;
  return !/(lower|upper_child|cuff|hand|fore)/.test(leaf);
}

/**
 * 计算某一时刻各部件的附加旋转与位移。
 * @param {object} model 烘焙模型（含 root 树）
 * @param {{mode:'still'|'walk'|'run', t:number, look:number}} opts
 * @returns {Map<string, {rx:number, ry:number, rz:number, dy:number}>}
 */
export function computePose(model, { mode, t, look, armsForward }) {
  const pose = new Map();
  if (!model || mode === 'still') {
    // 待机：轻微呼吸 + 头部缓慢扫视
    const breath = Math.sin(t * 1.6);
    const yaw = Math.sin(t * 0.55) * (look ? 12 : 0);
    walkTree(model.root, '', (part, path) => {
      const group = groupOf(path);
      if (!group) return;
      if (group === 'body') pose.set(path, { rx: 0, ry: 0, rz: 0, dy: breath * 0.06 });
      else if (group === 'head') pose.set(path, { rx: 0, ry: yaw * DEG, rz: 0, dy: 0 });
      else if (group === 'tail') pose.set(path, { rx: Math.sin(t * 2.1) * 0.12, ry: 0, rz: 0, dy: 0 });
      else if ((group === 'armL' || group === 'armR') && armsForward && isArmRoot(path)) pose.set(path, { rx: ARM_FORWARD, ry: 0, rz: 0, dy: 0 });
      else if (group === 'earL' || group === 'earR') pose.set(path, { rx: Math.sin(t * 2.4) * 0.08, ry: 0, rz: 0, dy: 0 });
    });
    return pose;
  }

  const speed = mode === 'run' ? 2.2 : 1.25;
  const phase = t * speed * Math.PI * 2;
  const swing = Math.sin(phase);
  const amp = mode === 'run' ? 1.05 : 0.62;

  walkTree(model.root, '', (part, path) => {
    const group = groupOf(path);
    if (!group) return;
    switch (group) {
      case 'legL':
        pose.set(path, { rx: swing * amp, ry: 0, rz: 0, dy: 0 });
        break;
      case 'legR':
        pose.set(path, { rx: -swing * amp, ry: 0, rz: 0, dy: 0 });
        break;
      case 'armL':
        if (armsForward) { if (isArmRoot(path)) pose.set(path, { rx: ARM_FORWARD - swing * 0.12, ry: 0, rz: 0, dy: 0 }); }
        else pose.set(path, { rx: -swing * amp * 0.8, ry: 0, rz: 0, dy: 0 });
        break;
      case 'armR':
        if (armsForward) { if (isArmRoot(path)) pose.set(path, { rx: ARM_FORWARD + swing * 0.12, ry: 0, rz: 0, dy: 0 }); }
        else pose.set(path, { rx: swing * amp * 0.8, ry: 0, rz: 0, dy: 0 });
        break;
      case 'body':
        // 身体上下起伏，频率是步频的两倍
        pose.set(path, { rx: 0, ry: 0, rz: 0, dy: Math.abs(Math.sin(phase)) * 0.35 });
        break;
      case 'head':
        pose.set(path, { rx: -swing * 0.08, ry: Math.sin(t * 0.55) * (look ? 10 : 0) * DEG, rz: 0, dy: 0 });
        break;
      case 'tail':
        pose.set(path, { rx: swing * 0.25, ry: 0, rz: 0, dy: 0 });
        break;
      case 'wingL':
      case 'wingR': {
        const flap = Math.sin(phase * 1.5) * (mode === 'run' ? 0.5 : 0.25);
        pose.set(path, { rx: 0, ry: 0, rz: (group === 'wingL' ? flap : -flap), dy: 0 });
        break;
      }
      default:
        break;
    }
  });
  return pose;
}

/** 遍历部件树，回调带完整路径（与几何构建时的命名一致）。 */
function walkTree(part, path, visit) {
  if (path) visit(part, path);
  for (const [child, node] of Object.entries(part.children || {})) {
    walkTree(node, path ? `${path}/${child}` : child, visit);
  }
}

/** 模型里可动的部件数量，界面上用来提示「这个模型没有可动部件」。 */
export function animatableParts(model) {
  let count = 0;
  walkTree(model.root, '', (_, path) => {
    if (groupOf(path)) count++;
  });
  return count;
}


