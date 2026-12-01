/**
 * intersect.ts —— 设计空间二次贝塞尔的自交、互交与接触判定。
 *
 * 不做“只看端点”的近似：每条二次段按其真实曲线包围盒（含内部极值，
 * 见 geometry.segBounds）自适应细分到扁平阈值，再对扁平弦做线段求交。
 * 这样端点合法而曲线中段相交的情形（插值蝴蝶结）会被抓住。
 *
 * 接触 vs 相交：
 *  - 两条不同轮廓的曲线在非端点处相切/相碰（距离 ≤ tol）记为“接触”；
 *  - 存在横截交点（弦相交且交点不是两条弦的公共端点）记为“相交”；
 * 同一轮廓内相邻段共享端点属于正常闭合，不计自交。
 */

import type { Pt } from '../geometry';
import { EPS, quadAt, segBounds, splitQuad } from '../geometry';
import type { Loop } from './loop';
import { segTriples } from './loop';

/** 设计空间扁平阈值（单位：设计单位，1000 单位字身） */
export const FLAT_TOL = 0.05;
/** 接触判定阈值（设计单位） */
export const CONTACT_TOL = 1e-3;

interface FlatSeg {
  a: Pt;
  b: Pt;
  /** 来源段下标与本弦在该段细分链中的深度，用于端点归属判断 */
  segIdx: number;
  depth: number;
}

function bboxOf(p: Pt[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const q of p) {
    if (q.x < minX) minX = q.x;
    if (q.x > maxX) maxX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.y > maxY) maxY = q.y;
  }
  return { minX, maxX, minY, maxY };
}

function bboxesOverlap(
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
  gap = 0,
): boolean {
  return !(a.maxX < b.minX - gap || b.maxX < a.minX - gap || a.maxY < b.minY - gap || b.maxY < a.minY - gap);
}

/**
 * 把一条二次段自适应细分为折线弦。
 * 口径与 flatten.ts 同源：最大偏差 0.5·|C−弦中点|，≤ FLAT_TOL 即停；
 * 深度耗尽强制收尾并标记（调用方可据 depthCapped 决定是否继续收紧）。
 */
function flattenOne(p0: Pt, c: Pt, p2: Pt, segIdx: number): { segs: FlatSeg[]; depthCapped: boolean } {
  const out: FlatSeg[] = [];
  let depthCapped = false;
  const MAX_DEPTH = 20;

  const rec = (a: Pt, cc: Pt, b: Pt, depth: number) => {
    const chordMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dev = 0.5 * Math.hypot(cc.x - chordMid.x, cc.y - chordMid.y);
    if (dev <= FLAT_TOL) {
      out.push({ a, b, segIdx, depth });
      return;
    }
    if (depth >= MAX_DEPTH) {
      depthCapped = true;
      out.push({ a, b, segIdx, depth });
      return;
    }
    const { left, right } = splitQuad(a, cc, b, 0.5);
    rec(left[0], left[1], left[2], depth + 1);
    rec(right[0], right[1], right[2], depth + 1);
  };
  rec(p0, c, p2, 0);
  return { segs: out, depthCapped };
}

function flattenLoop(loop: Loop): { flat: FlatSeg[]; depthCapped: boolean } {
  const flat: FlatSeg[] = [];
  let depthCapped = false;
  for (let i = 0; i < loop.n; i++) {
    const t = segTriples(loop)[i]!;
    const r = flattenOne(t.p0, t.c, t.p2, i);
    flat.push(...r.segs);
    if (r.depthCapped) depthCapped = true;
  }
  return { flat, depthCapped };
}

/** 线段求交：返回参数 u,v（a+u(b-a)），平行/共线返回 null */
function lineIntersect(a: Pt, b: Pt, c: Pt, d: Pt): { u: number; v: number } | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < EPS) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const u = (qpx * sy - qpy * sx) / denom;
  const v = (qpx * ry - qpy * rx) / denom;
  return { u, v };
}

function ptSegDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return Math.hypot(p.x - a.x, p.y - a.y);
  let u = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
}

export interface IntersectionEvent {
  kind: 'cross' | 'contact';
  /** 涉及的轮廓 id（自交时两个相同） */
  contourA: string;
  contourB: string;
  /** 来源段下标（各自轮廓内） */
  segA: number;
  segB: number;
  point: Pt;
}

/** 两组扁平弦之间求交（sameLoop=true 时跳过相邻段共享端点与自身） */
function intersectFlatSets(
  flatA: FlatSeg[],
  loopA: Loop,
  flatB: FlatSeg[],
  loopB: Loop,
  sameLoop: boolean,
): IntersectionEvent[] {
  const events: IntersectionEvent[] = [];
  const seen = new Set<string>();
  const push = (ev: IntersectionEvent) => {
    const key = `${ev.kind}:${ev.segA}-${ev.segB}:${ev.point.x.toFixed(3)},${ev.point.y.toFixed(3)}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push(ev);
  };

  // 包围盒分桶粗筛，避免平方级全比对
  for (const s of flatA) {
    const sb = bboxOf([s.a, s.b]);
    for (const t of flatB) {
      if (sameLoop) {
        if (s.segIdx === t.segIdx) continue;
        // 相邻二次段共享端点是闭合环的正常结构，不算自交（含首尾相邻）
        if (
          (s.segIdx + 1) % loopA.n === t.segIdx ||
          (t.segIdx + 1) % loopA.n === s.segIdx
        ) {
          if (shareEndpoint(s, t)) continue;
        }
      }
      const tb = bboxOf([t.a, t.b]);
      if (!bboxesOverlap(sb, tb, CONTACT_TOL)) continue;

      const hit = lineIntersect(s.a, s.b, t.a, t.b);
      if (hit && hit.u >= -1e-7 && hit.u <= 1 + 1e-7 && hit.v >= -1e-7 && hit.v <= 1 + 1e-7) {
        const interior = hit.u > 1e-6 && hit.u < 1 - 1e-6 && hit.v > 1e-6 && hit.v < 1 - 1e-6;
        const p = { x: s.a.x + hit.u * (s.b.x - s.a.x), y: s.a.y + hit.u * (s.b.y - s.a.y) };
        if (!sameLoop || interior) {
          push({
            kind: 'cross',
            contourA: loopA.contourId,
            contourB: loopB.contourId,
            segA: s.segIdx,
            segB: t.segIdx,
            point: p,
          });
        } else {
          // 同环、交点落在弦端点且来源段非相邻（相邻情形上面已跳过）=> 自接触
          push({
            kind: 'contact',
            contourA: loopA.contourId,
            contourB: loopB.contourId,
            segA: s.segIdx,
            segB: t.segIdx,
            point: p,
          });
        }
      } else {
        // 平行/近接：四端点到另一弦的最小距离 ≤ 接触阈值 => 相切/接触
        const d = Math.min(ptSegDist(s.a, t.a, t.b), ptSegDist(s.b, t.a, t.b), ptSegDist(t.a, s.a, s.b), ptSegDist(t.b, s.a, s.b));
        if (d <= CONTACT_TOL) {
          push({
            kind: 'contact',
            contourA: loopA.contourId,
            contourB: loopB.contourId,
            segA: s.segIdx,
            segB: t.segIdx,
            point: midpointish(s, t),
          });
        }
      }
    }
  }
  return events;
}

function shareEndpoint(s: FlatSeg, t: FlatSeg): boolean {
  const close = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) <= CONTACT_TOL;
  return close(s.a, t.a) || close(s.a, t.b) || close(s.b, t.a) || close(s.b, t.b);
}

function midpointish(s: FlatSeg, t: FlatSeg): Pt {
  return { x: (s.a.x + s.b.x + t.a.x + t.b.x) / 4, y: (s.a.y + s.b.y + t.a.y + t.b.y) / 4 };
}

/** 单个轮廓是否自交（含非相邻段接触） */
export function contourSelfIntersects(loop: Loop): { selfIntersect: boolean; contact: boolean; events: IntersectionEvent[] } {
  const { flat } = flattenLoop(loop);
  const events = intersectFlatSets(flat, loop, flat, loop, true);
  const cross = events.some((e) => e.kind === 'cross');
  const contact = events.some((e) => e.kind === 'contact');
  return { selfIntersect: cross, contact, events };
}

/** 两个不同轮廓是否相交或接触 */
export function contoursIntersect(
  loopA: Loop,
  loopB: Loop,
): { intersect: boolean; contact: boolean; events: IntersectionEvent[] } {
  const fa = flattenLoop(loopA);
  const fb = flattenLoop(loopB);
  const events = intersectFlatSets(fa.flat, loopA, fb.flat, loopB, false);
  return {
    intersect: events.some((e) => e.kind === 'cross'),
    contact: events.some((e) => e.kind === 'contact'),
    events,
  };
}

/** 整字形：每轮廓自交 + 轮廓两两不接触不相交的汇总 */
export function glyphIntersectionReport(loops: Loop[]): {
  selfIntersecting: string[];
  contactingPairs: [string, string][];
  crossingPairs: [string, string][];
  events: IntersectionEvent[];
} {
  const selfIntersecting: string[] = [];
  const contactingPairs: [string, string][] = [];
  const crossingPairs: [string, string][] = [];
  const events: IntersectionEvent[] = [];

  for (const loop of loops) {
    const r = contourSelfIntersects(loop);
    events.push(...r.events);
    if (r.selfIntersect || r.contact) selfIntersecting.push(loop.contourId);
  }
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      const r = contoursIntersect(loops[i]!, loops[j]!);
      events.push(...r.events);
      if (r.intersect) crossingPairs.push([loops[i]!.contourId, loops[j]!.contourId]);
      if (r.contact) contactingPairs.push([loops[i]!.contourId, loops[j]!.contourId]);
    }
  }
  return { selfIntersecting, contactingPairs, crossingPairs, events };
}

/** 供校验/插值复用：单点是否落在某条二次段上（容差内） */
export function pointOnQuad(p: Pt, p0: Pt, c: Pt, p2: Pt, tol = CONTACT_TOL): boolean {
  for (let k = 0; k <= 24; k++) {
    const q = quadAt(p0, c, p2, k / 24);
    if (Math.hypot(q.x - p.x, q.y - p.y) <= tol) return true;
  }
  return false;
}

/** 包围盒工具导出（嵌套判定复用） */
export { bboxOf, bboxesOverlap, segBounds };
