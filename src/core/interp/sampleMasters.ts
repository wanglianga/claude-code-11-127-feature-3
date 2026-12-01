/**
 * sampleMasters.ts —— 双母版插值的可执行示例集（确定性几何，无随机）。
 *
 * 三套场景：
 *  A. threeHole ：两母版都有 1 外框 + 3 个同段数内孔，粗体的孔顺序与起点全部打乱，
 *     但两母版各自通过准入（孔互不接触、孔在外框内、外 CCW 内 CW）；
 *  B. unequalSeg：粗体某个孔被细分成 8 段，与细体 4 段不等，准入必须拒绝；
 *  C. midCross ：两个母版各自是两个互不接触的独立封闭环（均合法），
 *     但 t=0 与 t=1 合法、中间 t 两环相交——端点合法不代表整个区间安全。
 */

import type { Contour, Glyph, Pt, QuadSeg } from '../geometry';
import { mid } from '../geometry';
import { seededId } from '../ids';

interface RawLoop {
  anchors: Pt[];
  controls: Pt[];
  ccw: boolean;
}

let rawCounter = 0;
function nextId(prefix: 'pt' | 'seg' | 'ct' | 'g'): string {
  rawCounter += 1;
  return seededId(prefix, rawCounter);
}

/**
 * N 段二次贝塞尔近似圆（控制点距离 h = r(2−cos(π/n))，保证每段中点在圆弧上）。
 * startAngle 为起点相对 +x 轴的角度（度）；ccw=false 时整体反转为 CW 环（孔），
 * 反转后起点 anchors[0] 保持不变。
 */
export function circleLoopN(cx: number, cy: number, r: number, n: number, startAngleDeg: number, ccw: boolean): RawLoop {
  const delta = (2 * Math.PI) / n;
  const start = (startAngleDeg * Math.PI) / 180;
  const h = r * (2 - Math.cos(delta / 2));
  const anchors: Pt[] = [];
  const controls: Pt[] = [];
  // 先统一构造 CCW（角度递增）序列
  for (let k = 0; k < n; k++) {
    const ang = start + k * delta;
    anchors.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
    const bis = ang + delta / 2;
    controls.push({ x: cx + h * Math.cos(bis), y: cy + h * Math.sin(bis) });
  }
  if (!ccw) return reverseRaw(anchors, controls);
  return { anchors, controls, ccw: true };
}

/** 反转环（保持 anchors[0] 为起点）：CCW 圆由此得到 CW 孔 */
function reverseRaw(anchors: Pt[], controls: Pt[]): RawLoop {
  const n = anchors.length;
  const aRev: Pt[] = [anchors[0]!];
  const cRev: Pt[] = [];
  for (let k = n - 1; k >= 1; k--) aRev.push(anchors[k]!);
  for (let k = n - 1; k >= 0; k--) cRev.push(controls[k]!);
  return { anchors: aRev, controls: cRev, ccw: false };
}

function buildGlyph(name: string, loops: RawLoop[], advance: number): Glyph {
  rawCounter = 0;
  const points: Record<string, Pt> = {};
  const contours: Contour[] = [];
  for (const loop of loops) {
    const n = loop.anchors.length;
    const anchorIds = loop.anchors.map((p) => {
      const id = nextId('pt');
      points[id] = p;
      return id;
    });
    const segments: QuadSeg[] = [];
    for (let i = 0; i < n; i++) {
      const aId = anchorIds[i]!;
      const bId = anchorIds[(i + 1) % n]!;
      const c = loop.controls[i]!;
      const chordMid = mid(points[aId]!, points[bId]!);
      const isLine = Math.hypot(c.x - chordMid.x, c.y - chordMid.y) < 1e-9;
      segments.push({ id: nextId('seg'), aId, bId, c: isLine ? chordMid : c, kind: isLine ? 'line' : 'curve' });
    }
    contours.push({ id: nextId('ct'), startId: anchorIds[0]!, segments });
  }
  return { id: nextId('g'), name, points, contours, advance, version: 1 };
}

/** 三孔布局的几何参数（外框圆心 (500,500)，三孔呈三角形） */
export const THREE_HOLE = {
  outerCx: 500,
  outerCy: 500,
  holes: [
    { label: 'A', cx: 300, cy: 500, rLight: 95, rBold: 78 },
    { label: 'B', cx: 620, cy: 660, rLight: 88, rBold: 70 },
    { label: 'C', cx: 620, cy: 340, rLight: 82, rBold: 64 },
  ],
  lightOuterR: 430,
  boldOuterR: 452,
} as const;

export interface ThreeHolePair {
  light: Glyph;
  bold: Glyph;
  /** 粗体轮廓数组位置 k 对应的细体孔下标（perm[k]） */
  boldHolePerm: number[];
  /** 每个细体孔在粗体中的起点角度（度）；细体孔起点均为 0°（东） */
  boldStartAngles: number[];
  /** 粗体外框起点角度（细体外框起点为 0°） */
  boldOuterStart: number;
}

/**
 * 场景 A：三孔顺序 + 起点双打乱。
 * 粗体孔数组顺序按 perm 重排，且每个孔给不同起点角；外框起点也旋转。
 * 几何上三个孔仍互不接触、各自完整落在外框内，故两母版都通过准入。
 */
export function makeThreeHolePair(): ThreeHolePair {
  const T = THREE_HOLE;
  // 细体：外框 CCW（起点东 0°）+ 三孔 CW（起点均东 0°），顺序 A,B,C
  const lightLoops: RawLoop[] = [
    circleLoopN(T.outerCx, T.outerCy, T.lightOuterR, 4, 0, true),
    ...T.holes.map((h) => circleLoopN(h.cx, h.cy, h.rLight, 4, 0, false)),
  ];
  const light = buildGlyph('三', lightLoops, 900);

  // 粗体：孔顺序打乱为 C,A,B（perm：粗数组 0->细C(2), 1->细A(0), 2->细B(1)）
  const perm = [2, 0, 1];
  const boldStartAngles = [90, 180, 270]; // 对应细体孔 A,B,C 各自在粗体中的起点角
  const boldOuterStart = 45;
  const boldLoops: RawLoop[] = [
    circleLoopN(T.outerCx, T.outerCy, T.boldOuterR, 4, boldOuterStart, true),
  ];
  for (const lightHoleIdx of perm) {
    const h = T.holes[lightHoleIdx]!;
    const start = boldStartAngles[lightHoleIdx]!;
    boldLoops.push(circleLoopN(h.cx, h.cy, h.rBold, 4, start, false));
  }
  const bold = buildGlyph('三', boldLoops, 960);
  return { light, bold, boldHolePerm: perm, boldStartAngles, boldOuterStart };
}

export interface UnequalPair {
  light: Glyph;
  bold: Glyph;
  /** 段数不一致的孔下标（细体轮廓数组下标） */
  mismatchedHoleIndex: number;
}

/** 场景 B：粗体把 B 孔细分成 8 段，与细体 4 段不等 → 准入拒绝 */
export function makeUnequalSegmentPair(): UnequalPair {
  const T = THREE_HOLE;
  const lightLoops: RawLoop[] = [
    circleLoopN(T.outerCx, T.outerCy, T.lightOuterR, 4, 0, true),
    ...T.holes.map((h) => circleLoopN(h.cx, h.cy, h.rLight, 4, 0, false)),
  ];
  const light = buildGlyph('异', lightLoops, 900);

  const boldLoops: RawLoop[] = [circleLoopN(T.outerCx, T.outerCy, T.boldOuterR, 4, 0, true)];
  T.holes.forEach((h, idx) => {
    const segs = idx === 1 ? 8 : 4; // B 孔 8 段
    boldLoops.push(circleLoopN(h.cx, h.cy, h.rBold, segs, 0, false));
  });
  const bold = buildGlyph('异', boldLoops, 960);
  return { light, bold, mismatchedHoleIndex: 2 }; // 轮廓数组：0 外框，1=A，2=B
}

export interface MidCrossPair {
  light: Glyph;
  bold: Glyph;
  /** 预计发生相交的中间参数（测试围绕它取点） */
  crossingT: number;
}

/**
 * 场景 C：两个独立外环，用“不同段数（8 段 vs 4 段）”强制配对身份，
 * 再让对应两环的圆心轨迹在中点横交。
 * t=0、t=1 两环都互不接触；t=0.5 圆心距 150 落在 (|120−90|, 120+90) 之间，
 * 两圆必然横交——端点合法不代表整个区间安全。
 * 若两环段数相同，最低代价配对会自动交换身份走短路而不相交，
 * 这正是“不能按下标插值、必须先配对”的体现。
 */
export function makeMidCrossingPair(): MidCrossPair {
  // 细体：8 段大环在左、4 段小环在右，中心距 600 > 120+90=210
  const light = buildGlyph(
    '交',
    [circleLoopN(200, 500, 120, 8, 0, true), circleLoopN(800, 500, 90, 4, 0, true)],
    1000,
  );
  // 粗体：同段数对应（8↔8 大环，4↔4 小环），位置换到对角，中点处两圆横交
  const bold = buildGlyph(
    '交',
    [circleLoopN(800, 650, 120, 8, 0, true), circleLoopN(200, 350, 90, 4, 0, true)],
    1000,
  );
  return { light, bold, crossingT: 0.5 };
}

/** 自交母版示例：用一个蝴蝶结（bowtie）四边形构造自身相交的轮廓，准入必须拒绝 */
export function makeSelfIntersectingGlyph(): Glyph {
  // 顺序 v0(左下)→v1(右上)→v2(右下)→v3(左上)：边 v0v1 与 v2v3 横交
  const anchors: Pt[] = [
    { x: 200, y: 200 },
    { x: 800, y: 800 },
    { x: 800, y: 200 },
    { x: 200, y: 800 },
  ];
  const controls = anchors.map((a, i) => mid(a, anchors[(i + 1) % anchors.length]!));
  return buildGlyph('结', [{ anchors, controls, ccw: false }], 900);
}
