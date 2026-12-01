/**
 * topology.ts —— 设计空间的轮廓嵌套森林与绕向层级。
 *
 * 准入前提（admission 已保证）：每个轮廓自身无自交、轮廓之间不接触不相交。
 * 因此轮廓只可能“严格包含 / 严格分离”，用任一锚点做射线法即可断定包含关系，
 * 嵌套关系是一片森林：深度 0 = 最外层，深度 d+1 的轮廓是某个深度 d 轮廓的孔/岛。
 */

import type { Pt } from '../geometry';
import { splitQuad } from '../geometry';
import { FLAT_TOL } from './intersect';
import type { Loop } from './loop';
import { segTriples } from './loop';

/** 设计空间自适应细分：把一条二次段展成折线点（含起点，逐段追加终点） */
function flattenLoopPoints(loop: Loop): Pt[] {
  const pts: Pt[] = [];
  const rec = (p0: Pt, c: Pt, p2: Pt, depth: number) => {
    const chordMid = { x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2 };
    const dev = 0.5 * Math.hypot(c.x - chordMid.x, c.y - chordMid.y);
    if (dev <= FLAT_TOL || depth >= 20) {
      pts.push(p2);
      return;
    }
    const { left, right } = splitQuad(p0, c, p2, 0.5);
    rec(left[0], left[1], left[2], depth + 1);
    rec(right[0], right[1], right[2], depth + 1);
  };
  pts.push(loop.anchors[0]!);
  for (const t of segTriples(loop)) rec(t.p0, t.c, t.p2, 0);
  const last = pts[pts.length - 1]!;
  const first = pts[0]!;
  if (Math.hypot(last.x - first.x, last.y - first.y) < 1e-9) pts.pop();
  return pts;
}

/**
 * 点是否在轮廓内（射线朝 +x，半开 y 区间，与 rasterize 的绕数口径一致）。
 * 调用前应保证点不落在轮廓上（准入已排除轮廓接触）。
 */
export function pointInLoop(loop: Loop, p: Pt): boolean {
  const poly = flattenLoopPoints(loop);
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    // 半开：min(y) <= p.y < max(y)
    if (p.y < Math.min(a.y, b.y) || p.y >= Math.max(a.y, b.y)) continue;
    const xAt = a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x);
    if (xAt < p.x) inside = !inside;
  }
  return inside;
}

export interface NestNode {
  contourId: string;
  depth: number;
  parentId: string | null;
  childIds: string[];
  /** +1 CCW，-1 CW，0 零面积 */
  winding: 1 | -1 | 0;
}

export type NestForest = Map<string, NestNode>;

/** 构建嵌套森林：深度=包含该轮廓的轮廓数，父=直接包含者中最深的那个 */
export function nestingForest(loops: Loop[]): NestForest {
  const contains = (outer: Loop, inner: Loop): boolean => {
    // 轮廓互不接触，取 inner 的第一个锚点判定即确定
    return pointInLoop(outer, inner.anchors[0]!);
  };

  const forest: NestForest = new Map();
  for (const loop of loops) {
    const containers: Loop[] = [];
    for (const other of loops) {
      if (other.contourId === loop.contourId) continue;
      if (contains(other, loop)) containers.push(other);
    }
    const depth = containers.length;
    let parentId: string | null = null;
    if (depth > 0) {
      // 直接父轮廓：包含者中包含层级最深者（即包含容器数最多者）
      let best: Loop | null = null;
      let bestDepth = -1;
      for (const c of containers) {
        // c 的深度 = 包含 c 的轮廓数
        let cDepth = 0;
        for (const x of loops) if (x.contourId !== c.contourId && contains(x, c)) cDepth++;
        if (cDepth > bestDepth) {
          bestDepth = cDepth;
          best = c;
        }
      }
      parentId = best!.contourId;
    }
    const winding: 1 | -1 | 0 = loop.area > 1e-6 ? 1 : loop.area < -1e-6 ? -1 : 0;
    forest.set(loop.contourId, { contourId: loop.contourId, depth, parentId, childIds: [], winding });
  }
  // 回填 children
  for (const node of forest.values()) {
    if (node.parentId) forest.get(node.parentId)!.childIds.push(node.contourId);
  }
  return forest;
}

/** 按深度分组（保持轮廓在原数组中的相对次序，供“同层排列”使用） */
export function groupByDepth(loops: Loop[], forest: NestForest): Loop[][] {
  const groups: Loop[][] = [];
  for (const loop of loops) {
    const d = forest.get(loop.contourId)!.depth;
    (groups[d] ??= []).push(loop);
  }
  return groups.filter((g): g is Loop[] => Boolean(g));
}

export interface NestingConsistency {
  ok: boolean;
  reasons: string[];
}

/**
 * 两套母版的嵌套层级与绕向必须逐层一致：
 * 同深度轮廓数量相同，且同深度绕向多重集一致（外框 CCW、孔 CW、孔中岛 CCW…）。
 */
export function nestingConsistency(forestA: NestForest, forestB: NestForest, labelA: string, labelB: string): NestingConsistency {
  const reasons: string[] = [];
  const byDepth = (f: NestForest) => {
    const m = new Map<number, NestNode[]>();
    for (const n of f.values()) {
      const arr = m.get(n.depth) ?? [];
      arr.push(n);
      m.set(n.depth, arr);
    }
    return m;
  };
  const da = byDepth(forestA);
  const db = byDepth(forestB);
  const depths = new Set([...da.keys(), ...db.keys()]);
  for (const d of depths) {
    const a = da.get(d) ?? [];
    const b = db.get(d) ?? [];
    if (a.length !== b.length) {
      reasons.push(`嵌套深度 ${d} 的轮廓数量不一致：${labelA} 有 ${a.length} 个，${labelB} 有 ${b.length} 个`);
      continue;
    }
    const sig = (arr: NestNode[]) =>
      arr
        .map((n) => n.winding)
        .sort((x, y) => x - y)
        .join(',');
    if (sig(a) !== sig(b)) {
      reasons.push(`嵌套深度 ${d} 的绕向不一致：${labelA}=[${sig(a)}]，${labelB}=[${sig(b)}]（不得倒转方向）`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/** 校验一个嵌套森林内部：子轮廓绕向必须与父轮廓相反（孔反向），同层互不包含异常 */
export function windingAlternation(forest: NestForest): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const node of forest.values()) {
    if (node.parentId === null) {
      if (node.winding !== 1) reasons.push(`最外层轮廓 ${node.contourId} 应为 CCW（正面积），实际为 ${node.winding}`);
    } else {
      const parent = forest.get(node.parentId)!;
      if (node.winding !== 0 && parent.winding !== 0 && node.winding === parent.winding) {
        reasons.push(`轮廓 ${node.contourId} 与其父轮廓 ${node.parentId} 绕向相同，孔嵌套反向关系不成立`);
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}
