/**
 * interpolate.ts —— 确认映射后的纯线性插值与逐 t 合法性校验。
 *
 * 铁律：
 *  - 映射确认后，参数 t∈[0,1]，全部对应点一律 P(t)=(1-t)P细 + tP粗，
 *    控制点、端点、字宽 advance 同法插值，插完后绝不“修孔”；
 *  - 每个被请求的 t 都独立检查零面积、自交、轮廓接触、孔嵌套，合法才可导出；
 *  - 只检查两个端点不代表整个区间安全，未计算的 t 不标成已验证（由会话层记账）。
 */

import type { Contour, Glyph, Pt, QuadSeg } from '../geometry';
import { clamp01, contourSignedArea, lerp, mid } from '../geometry';
import { uid } from '../ids';
import { glyphIntersectionReport } from './intersect';
import { glyphLoops, rotateCyclic, type Loop } from './loop';
import { nestingForest, pointInLoop, windingAlternation } from './topology';
import type { MatchSolution } from './types';

export interface InterpolatedContour {
  lightContourId: string;
  boldContourId: string;
  shift: number;
  contour: Contour;
}

export interface InterpolationResult {
  glyph: Glyph;
  contours: InterpolatedContour[];
  t: number;
}

/**
 * 按已确认映射在参数 t 处生成中间字形。
 * 粗轮廓先按 shift 循环对齐（不倒转），再与细轮廓逐点/逐控制点线性插值。
 */
export function interpolateGlyph(light: Glyph, bold: Glyph, solution: MatchSolution, t: number): InterpolationResult {
  const tt = clamp01(t);
  if (solution.matches.length === 0) {
    throw new Error('映射为空，不能插值（未确认或预算用尽的映射禁止使用）');
  }
  const boldLoops = new Map(glyphLoops(bold).map((l) => [l.contourId, l]));
  const lightLoopById = new Map(glyphLoops(light).map((l) => [l.contourId, l]));

  const points: Record<string, Pt> = {};
  const outContours: InterpolatedContour[] = [];

  for (const m of solution.matches) {
    const lLoop = lightLoopById.get(m.lightContourId)!;
    const bLoop = boldLoops.get(m.boldContourId)!;
    if (lLoop.n !== bLoop.n || m.n !== lLoop.n) {
      throw new Error(`轮廓对 ${m.lightContourId}↔${m.boldContourId} 段数不一致，不能插值`);
    }
    const bAnchors = rotateCyclic(bLoop.anchors, m.shift);
    const bControls = rotateCyclic(bLoop.controls, m.shift);

    // 插值后的端点（n 个，循环闭合）
    const anchorIds = lLoop.anchors.map(() => uid('pt'));
    const interpAnchors: Pt[] = lLoop.anchors.map((p, i) => lerp(p, bAnchors[i]!, tt));
    interpAnchors.forEach((p, i) => {
      points[anchorIds[i]!] = p;
    });

    // 段：细轮廓顺序不变，粗轮廓按 shift 对齐
    const lightContour = light.contours.find((c) => c.id === m.lightContourId)!;
    const boldContour = bold.contours.find((c) => c.id === m.boldContourId)!;
    const bSegKinds = rotateCyclic(
      boldContour.segments.map((s) => s.kind),
      m.shift,
    );
    const segments: QuadSeg[] = lightContour.segments.map((lSeg, i) => {
      const aId = anchorIds[i]!;
      const bId = anchorIds[(i + 1) % m.n]!;
      const c = lerp(lSeg.c, bControls[i]!, tt);
      // 两侧都是直线时插值控制必为中点，显式维持 line 不变量
      const bothLine = lSeg.kind === 'line' && bSegKinds[i] === 'line';
      const kind: QuadSeg['kind'] = bothLine ? 'line' : 'curve';
      return {
        id: uid('seg'),
        aId,
        bId,
        c: bothLine ? mid(points[aId]!, points[bId]!) : c,
        kind,
      };
    });

    const contour: Contour = { id: uid('ct'), startId: anchorIds[0]!, segments };
    outContours.push({ lightContourId: m.lightContourId, boldContourId: m.boldContourId, shift: m.shift, contour });
  }

  const glyph: Glyph = {
    id: uid('g'),
    name: light.name,
    points,
    contours: outContours.map((c) => c.contour),
    advance: lerp({ x: light.advance, y: 0 }, { x: bold.advance, y: 0 }, tt).x,
    version: 0,
  };
  return { glyph, contours: outContours, t: tt };
}

export interface TChecks {
  zeroArea: boolean;
  selfIntersect: boolean;
  contact: boolean;
  cross: boolean;
  nesting: boolean;
}

export interface TValidation {
  t: number;
  ok: boolean;
  checks: TChecks;
  reasons: string[];
}

const AREA_EPS = 1e-4;

/**
 * 对某个已生成的中间字形做完整合法性检查（每个请求的 t 独立调用）。
 * 覆盖：零面积、自交、轮廓接触、轮廓相交、孔嵌套（含父子包含与绕向交替）。
 */
export function validateIntermediate(glyph: Glyph, t: number): TValidation {
  const reasons: string[] = [];
  const loops: Loop[] = glyphLoops(glyph);

  // 1) 零面积
  let zeroArea = false;
  for (const loop of loops) {
    if (Math.abs(contourSignedArea(glyph, glyph.contours.find((c) => c.id === loop.contourId)!)) < AREA_EPS) {
      zeroArea = true;
      reasons.push(`t=${fmt(t)}：轮廓 ${loop.contourId} 面积塌缩为零`);
    }
  }

  // 2) 自交 / 轮廓间接触 / 相交（真实曲线细分判定，非端点近似）
  const rep = glyphIntersectionReport(loops);
  const selfIntersect = rep.selfIntersecting.length > 0;
  const contact = rep.contactingPairs.length > 0;
  const cross = rep.crossingPairs.length > 0;
  for (const id of rep.selfIntersecting) reasons.push(`t=${fmt(t)}：轮廓 ${id} 自交或自接触`);
  for (const [a, b] of rep.crossingPairs) reasons.push(`t=${fmt(t)}：轮廓 ${a} 与 ${b} 相交`);
  for (const [a, b] of rep.contactingPairs) reasons.push(`t=${fmt(t)}：轮廓 ${a} 与 ${b} 接触`);

  // 3) 孔嵌套：森林父子包含关系 + 绕向交替
  const forest = nestingForest(loops);
  let nesting = true;
  const alt = windingAlternation(forest);
  if (!alt.ok) {
    nesting = false;
    reasons.push(...alt.reasons.map((r) => `t=${fmt(t)}：${r}`));
  }
  for (const node of forest.values()) {
    if (node.parentId === null) continue;
    const parent = loops.find((l) => l.contourId === node.parentId)!;
    const child = loops.find((l) => l.contourId === node.contourId)!;
    if (!pointInLoop(parent, child.anchors[0]!)) {
      nesting = false;
      reasons.push(`t=${fmt(t)}：子轮廓 ${node.contourId} 已脱离父轮廓 ${node.parentId}，孔嵌套被破坏`);
    }
  }

  const checks: TChecks = { zeroArea, selfIntersect, contact, cross, nesting };
  return { t, ok: reasons.length === 0, checks, reasons };
}

function fmt(t: number): string {
  return t.toFixed(3);
}

export interface CorrespondenceLine {
  lightContourId: string;
  boldContourId: string;
  kind: 'anchor' | 'control';
  from: Pt;
  to: Pt;
}

/**
 * 母版对应线：把粗轮廓按 shift 对齐后，逐条给出细→粗的端点/控制点连线。
 * 两母版共享同一设计空间（1000 UPM），可直接叠加显示。
 */
export function correspondenceLines(light: Glyph, bold: Glyph, solution: MatchSolution): CorrespondenceLine[] {
  const boldLoops = new Map(glyphLoops(bold).map((l) => [l.contourId, l]));
  const lightLoops = new Map(glyphLoops(light).map((l) => [l.contourId, l]));
  const lines: CorrespondenceLine[] = [];
  for (const m of solution.matches) {
    const l = lightLoops.get(m.lightContourId)!;
    const b = boldLoops.get(m.boldContourId)!;
    const bAnchors = rotateCyclic(b.anchors, m.shift);
    const bControls = rotateCyclic(b.controls, m.shift);
    l.anchors.forEach((p, i) =>
      lines.push({ lightContourId: m.lightContourId, boldContourId: m.boldContourId, kind: 'anchor', from: p, to: bAnchors[i]! }),
    );
    l.controls.forEach((p, i) =>
      lines.push({ lightContourId: m.lightContourId, boldContourId: m.boldContourId, kind: 'control', from: p, to: bControls[i]! }),
    );
  }
  return lines;
}

/**
 * 异步过期门：拖滑杆时旧 t 的异步结果不能覆盖新 t。
 * 每次发起取 next() 得到令牌，回包时 isCurrent(token) 为 false 即丢弃。
 */
export function asyncGate(): { next: () => number; isCurrent: (token: number) => boolean } {
  let seq = 0;
  return {
    next: () => ++seq,
    isCurrent: (token: number) => token === seq,
  };
}

/** 把一次（可能较重的）校验放到宏任务，返回可被过期门裁决的 Promise */
export function scheduleValidation(glyph: Glyph, t: number): Promise<TValidation> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(validateIntermediate(glyph, t)), 0);
  });
}
