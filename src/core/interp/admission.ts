/**
 * admission.ts —— 双母版准入校验（题面硬性门槛，任一不满足即拒绝配对）。
 *
 * 只接受同时满足以下条件的一对母版：
 *  1. 两母版轮廓数量相同，且每个轮廓闭合、非零面积；
 *  2. 对应层轮廓的二次段数存在可行的等量配对（同深度段数多重集一致）；
 *  3. 每层嵌套关系与绕向一致（深度分组数量一致、绕向多重集一致、孔反向交替）；
 *  4. 各轮廓自身无自交，且轮廓之间彼此不接触、不相交；
 *  5. 每个轮廓仍是独立封闭环（不依赖组合字/布尔运算）。
 *
 * 校验在设计空间直接对真实二次曲线进行（intersect 模块自适应细分），
 * 不做端点级近似。
 */

import type { Glyph } from '../geometry';
import { checkClosure, contourWinding } from '../geometry';
import { glyphIntersectionReport } from './intersect';
import { glyphLoops, type Loop } from './loop';
import { groupByDepth, nestingConsistency, nestingForest, windingAlternation, type NestForest } from './topology';
import type { LockedPair } from './types';

export interface DepthGroup {
  depth: number;
  light: Loop[];
  bold: Loop[];
}

export interface AdmissionReport {
  ok: boolean;
  reasons: string[];
  lightLoops: Loop[];
  boldLoops: Loop[];
  lightForest: NestForest;
  boldForest: NestForest;
  depthGroups: DepthGroup[];
  segmentFeasible: boolean;
}

function multisetEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((v, i) => v === sb[i]);
}

export function validateMasters(light: Glyph, bold: Glyph): AdmissionReport {
  const reasons: string[] = [];
  const labelL = `细体「${light.name}」`;
  const labelB = `粗体「${bold.name}」`;

  if (light.contours.length === 0 || bold.contours.length === 0) {
    reasons.push('母版必须至少包含一个封闭轮廓');
  }
  if (light.contours.length !== bold.contours.length) {
    reasons.push(`轮廓数量不一致：${labelL} 有 ${light.contours.length} 个，${labelB} 有 ${bold.contours.length} 个`);
  }

  // 闭合与零面积
  for (const [glyph, label] of [
    [light, labelL],
    [bold, labelB],
  ] as const) {
    for (const c of glyph.contours) {
      if (!checkClosure(c)) reasons.push(`${label} 轮廓 ${c.id} 未闭合`);
      const w = contourWinding(glyph, c);
      if (w === 0) reasons.push(`${label} 轮廓 ${c.id} 面积为零（不能作为母版）`);
    }
  }

  // 构造循环环（未闭合会抛错，这里先兜底）
  let lightLoops: Loop[] = [];
  let boldLoops: Loop[] = [];
  try {
    lightLoops = glyphLoops(light);
    boldLoops = glyphLoops(bold);
  } catch (e) {
    reasons.push((e as Error).message);
  }

  // 自交 / 轮廓间接触 / 相交（两母版分别检查）
  for (const [loops, label] of [
    [lightLoops, labelL],
    [boldLoops, labelB],
  ] as const) {
    if (loops.length === 0) continue;
    const rep = glyphIntersectionReport(loops);
    for (const id of rep.selfIntersecting) reasons.push(`${label} 轮廓 ${id} 存在自交或自接触`);
    for (const [a, b] of rep.crossingPairs) reasons.push(`${label} 轮廓 ${a} 与 ${b} 相交`);
    for (const [a, b] of rep.contactingPairs) reasons.push(`${label} 轮廓 ${a} 与 ${b} 接触（轮廓间不得接触）`);
  }

  // 嵌套森林与绕向
  const lightForest = nestingForest(lightLoops);
  const boldForest = nestingForest(boldLoops);
  const altL = windingAlternation(lightForest);
  const altB = windingAlternation(boldForest);
  reasons.push(...altL.reasons.map((r) => `${labelL}: ${r}`));
  reasons.push(...altB.reasons.map((r) => `${labelB}: ${r}`));
  const nest = nestingConsistency(lightForest, boldForest, labelL, labelB);
  reasons.push(...nest.reasons);

  // 同深度分组
  const groupsL = groupByDepth(lightLoops, lightForest);
  const groupsB = groupByDepth(boldLoops, boldForest);
  const depthGroups: DepthGroup[] = [];
  const depthCount = Math.max(groupsL.length, groupsB.length);
  let segmentFeasible = true;
  for (let d = 0; d < depthCount; d++) {
    const lg = groupsL[d] ?? [];
    const bg = groupsB[d] ?? [];
    depthGroups.push({ depth: d, light: lg, bold: bg });
    if (lg.length !== bg.length) {
      segmentFeasible = false;
      continue;
    }
    if (!multisetEqual(lg.map((x) => x.n), bg.map((x) => x.n))) {
      segmentFeasible = false;
      reasons.push(
        `嵌套深度 ${d} 的二次段数无法等量配对：${labelL} 段数 [${lg.map((x) => x.n).join(',')}]，${labelB} 段数 [${bg
          .map((x) => x.n)
          .join(',')}]`,
      );
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    lightLoops,
    boldLoops,
    lightForest,
    boldForest,
    depthGroups,
    segmentFeasible,
  };
}

/**
 * 校验设计者锁定：
 *  - 锁定的两个轮廓必须存在；
 *  - 必须位于同一嵌套深度（只在已配对父轮廓的子轮廓集合内排列）；
 *  - 二次段数必须相等；
 *  - 同一母版轮廓不得被锁两次；
 *  - 若给定位移，必须落在 [0,n)。
 * 锁错孔/段数不等都会在这里给出可执行样例所需的明确原因。
 */
export function validateLocks(report: AdmissionReport, locks: LockedPair[]): string[] {
  const reasons: string[] = [];
  const usedL = new Set<string>();
  const usedB = new Set<string>();
  const loopL = new Map(report.lightLoops.map((l) => [l.contourId, l]));
  const loopB = new Map(report.boldLoops.map((l) => [l.contourId, l]));

  locks.forEach((lock, idx) => {
    const tag = `锁定 #${idx + 1}（细 ${lock.lightContourId} ↔ 粗 ${lock.boldContourId}）`;
    const l = loopL.get(lock.lightContourId);
    const b = loopB.get(lock.boldContourId);
    if (!l) return reasons.push(`${tag}：细体轮廓不存在`);
    if (!b) return reasons.push(`${tag}：粗体轮廓不存在`);
    if (usedL.has(l.contourId)) reasons.push(`${tag}：细体轮廓被重复锁定`);
    if (usedB.has(b.contourId)) reasons.push(`${tag}：粗体轮廓被重复锁定`);
    usedL.add(l.contourId);
    usedB.add(b.contourId);
    const dl = report.lightForest.get(l.contourId)!.depth;
    const db = report.boldForest.get(b.contourId)!.depth;
    if (dl !== db) reasons.push(`${tag}：嵌套深度不一致（细在深度 ${dl}，粗在深度 ${db}），不能跨层配对`);
    if (l.n !== b.n) reasons.push(`${tag}：二次段数不等（细 ${l.n} 段，粗 ${b.n} 段），禁止配对`);
    if (lock.shift !== null && (lock.shift < 0 || lock.shift >= l.n)) {
      reasons.push(`${tag}：起点位移 ${lock.shift} 超出范围 [0,${l.n - 1}]`);
    }
  });
  return reasons;
}
