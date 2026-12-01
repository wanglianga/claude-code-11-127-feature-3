/**
 * loop.ts —— 轮廓的“循环有序几何环”视图。
 *
 * 配对/插值不直接依赖点表 id，而是把每个轮廓摊平成等长的循环环：
 *   anchors[i] = 第 i 段的起点（on-curve 端点），anchors[n] === anchors[0]
 *   controls[i] = 第 i 段的二次控制点
 * 这样“循环移动起点”只是对两个等长数组做 rotate，绕向保持原序，绝不倒转。
 */

import type { Contour, Glyph, Pt } from '../geometry';
import { checkClosure, contourSignedArea } from '../geometry';

export interface Loop {
  contourId: string;
  /** 段数（二次段数量，等于端点数） */
  n: number;
  /** 长度 n 的循环端点：anchor[i] 是 seg[i] 的起点 */
  anchors: Pt[];
  /** 长度 n 的控制点：control[i] 对应 seg[i] */
  controls: Pt[];
  /** 设计空间有向面积（正=CCW 外框，负=CW 内孔） */
  area: number;
}

/** 把一个轮廓摊平成循环环（不修改原字形） */
export function toLoop(glyph: Glyph, contour: Contour): Loop {
  if (!checkClosure(contour)) {
    throw new Error(`轮廓 ${contour.id} 未闭合，无法构造循环环`);
  }
  const anchors: Pt[] = [];
  const controls: Pt[] = [];
  for (const seg of contour.segments) {
    anchors.push(glyph.points[seg.aId]!);
    controls.push(seg.c);
  }
  return {
    contourId: contour.id,
    n: contour.segments.length,
    anchors,
    controls,
    area: contourSignedArea(glyph, contour),
  };
}

/** 字形全部轮廓的循环环，顺序与 glyph.contours 一致 */
export function glyphLoops(glyph: Glyph): Loop[] {
  return glyph.contours.map((c) => toLoop(glyph, c));
}

/** 循环右移 k 位：rotate[k][i] = base[(i+k) mod n]（起点搬到下标 0） */
export function rotateCyclic<T>(base: readonly T[], k: number): T[] {
  const n = base.length;
  const kk = ((k % n) + n) % n;
  const out: T[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = base[(i + kk) % n]!;
  return out;
}

/** 段按循环位移 k 重排后的视图（仅读取用，不写回字形） */
export function rotatedLoop(loop: Loop, k: number): { anchors: Pt[]; controls: Pt[] } {
  return { anchors: rotateCyclic(loop.anchors, k), controls: rotateCyclic(loop.controls, k) };
}

/** 两个端点/控制点序列的欧氏距离平方总和（匹配代价口径） */
export function sequenceCostSq(a: { anchors: Pt[]; controls: Pt[] }, b: { anchors: Pt[]; controls: Pt[] }): number {
  let sum = 0;
  for (let i = 0; i < a.anchors.length; i++) {
    const pa = a.anchors[i]!;
    const pb = b.anchors[i]!;
    sum += (pa.x - pb.x) ** 2 + (pa.y - pb.y) ** 2;
    const ca = a.controls[i]!;
    const cb = b.controls[i]!;
    sum += (ca.x - cb.x) ** 2 + (ca.y - cb.y) ** 2;
  }
  return sum;
}

/** 段的三元组（起点、控制点、终点），供求交使用 */
export function segTriples(loop: Loop): { p0: Pt; c: Pt; p2: Pt }[] {
  const out: { p0: Pt; c: Pt; p2: Pt }[] = [];
  for (let i = 0; i < loop.n; i++) {
    out.push({ p0: loop.anchors[i]!, c: loop.controls[i]!, p2: loop.anchors[(i + 1) % loop.n]! });
  }
  return out;
}
