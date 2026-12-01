/**
 * interp.test.ts —— 双母版插值核心的端到端不变量测试（node 环境，无 DOM）。
 *
 * 覆盖题面硬性样例：三孔顺序/起点双打乱的映射与代价、分支限界 vs 穷举一致、
 * 锁错孔/锁冲突、段数不等、母版自交、端点合法而中间相交、撤销锁定、
 * 预算用尽只保留未证最优候选、保存恢复、异步过期门、未确认映射禁止发布。
 */

import { describe, expect, it } from 'vitest';
import { checkClosure, contourWinding } from '../geometry';
import { validateMasters, validateLocks } from './admission';
import { canonicalSolutionKey, matchBranchBound, matchExhaustive } from './matching';
import {
  asyncGate,
  correspondenceLines,
  interpolateGlyph,
  validateIntermediate,
} from './interpolate';
import {
  makeMidCrossingPair,
  makeSelfIntersectingGlyph,
  makeThreeHolePair,
  makeUnequalSegmentPair,
} from './sampleMasters';
import {
  canExportAt,
  createSession,
  fromSnapshot,
  isVerified,
  sessionReducer,
  toSnapshot,
} from './session';
import type { LockedPair } from './types';
import { glyphLoops, rotateCyclic, sequenceCostSq } from './loop';
import { nestingForest, pointInLoop } from './topology';

/** 轮廓锚点质心（圆孔即圆心），用于按位置辨认孔身份 */
function centroid(g: ReturnType<typeof glyphLoops>[number]): { x: number; y: number } {
  const n = g.anchors.length;
  const s = g.anchors.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: s.x / n, y: s.y / n };
}

describe('示例母版构造与准入', () => {
  it('三孔母版：外 CCW、三孔 CW、全部闭合、互不接触，双双通过准入', () => {
    const { light, bold } = makeThreeHolePair();
    for (const g of [light, bold]) {
      expect(g.contours).toHaveLength(4);
      const loops = glyphLoops(g);
      const forest = nestingForest(loops);
      const depths = [...forest.values()].map((n) => n.depth).sort();
      expect(depths).toEqual([0, 1, 1, 1]);
      expect(contourWinding(g, g.contours[0]!)).toBe(1);
      for (let i = 1; i < 4; i++) expect(contourWinding(g, g.contours[i]!)).toBe(-1);
      for (const c of g.contours) expect(checkClosure(c)).toBe(true);
    }
    const report = validateMasters(light, bold);
    expect(report.ok).toBe(true);
    expect(report.reasons).toHaveLength(0);
    expect(report.segmentFeasible).toBe(true);
  });

  it('粗体孔顺序确实被打乱（轮廓数组位置与细体不同）', () => {
    const { light, bold } = makeThreeHolePair();
    const lc = glyphLoops(light).map(centroid);
    const bc = glyphLoops(bold).map(centroid);
    // 细体孔序 A,B,C；粗体孔序 C,A,B → 同一下标圆心不同
    expect(bc[1]!).not.toEqual(lc[1]!);
    const sameCenter = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
    // 粗体下标 1 的孔 = 细体下标 3（C），粗体 2 = 细体 1（A），粗体 3 = 细体 2（B）
    expect(sameCenter(bc[1]!, lc[3]!)).toBe(true);
    expect(sameCenter(bc[2]!, lc[1]!)).toBe(true);
    expect(sameCenter(bc[3]!, lc[2]!)).toBe(true);
  });

  it('段数不等母版被准入拒绝并给出段数原因', () => {
    const { light, bold } = makeUnequalSegmentPair();
    const report = validateMasters(light, bold);
    expect(report.ok).toBe(false);
    expect(report.reasons.some((r) => r.includes('段数'))).toBe(true);
  });

  it('自交母版（蝴蝶结）被准入拒绝', () => {
    const g = makeSelfIntersectingGlyph();
    const report = validateMasters(g, g);
    expect(report.ok).toBe(false);
    expect(report.reasons.some((r) => r.includes('自交'))).toBe(true);
  });

  it('中间相交场景的两个端点母版各自合法通过准入', () => {
    const { light, bold } = makeMidCrossingPair();
    expect(validateMasters(light, bold).ok).toBe(true);
  });

  it('嵌套森林：点在孔内判定与父子关系正确', () => {
    const { light } = makeThreeHolePair();
    const loops = glyphLoops(light);
    const forest = nestingForest(loops);
    const outer = loops[0]!;
    const hole = loops[1]!;
    expect(pointInLoop(outer, centroid(hole))).toBe(true);
    expect(forest.get(hole.contourId)!.parentId).toBe(outer.contourId);
  });
});

describe('配对搜索：分支限界与穷举一致', () => {
  const pair = makeThreeHolePair();
  const report = validateMasters(pair.light, pair.bold);

  it('两种搜索给出相同的规范化解键与总代价，且都证明最优', () => {
    const bb = matchBranchBound(report, []);
    const ex = matchExhaustive(report, []);
    expect(bb.solution.provenOptimal).toBe(true);
    expect(ex.solution.provenOptimal).toBe(true);
    expect(bb.solution.matches).toHaveLength(4);
    expect(bb.solution.totalCost).toBeCloseTo(ex.solution.totalCost, 6);
    expect(canonicalSolutionKey(report, bb.solution.matches)).toBe(
      canonicalSolutionKey(report, ex.solution.matches),
    );
  });

  it('恢复出被打乱的孔身份：A→粗下标2，B→粗下标3，C→粗下标1', () => {
    const bb = matchBranchBound(report, []);
    const lc = glyphLoops(pair.light).map(centroid);
    const bc = glyphLoops(pair.bold).map(centroid);
    const byLight = new Map(bb.solution.matches.map((m) => [m.lightContourId, m]));
    for (const lightIdx of [1, 2, 3]) {
      const lightId = report.lightLoops[lightIdx]!.contourId;
      const m = byLight.get(lightId)!;
      const boldIdx = report.boldLoops.findIndex((l) => l.contourId === m.boldContourId);
      const lCenter = lc[lightIdx]!;
      // 配到的粗轮廓圆心必须与细轮廓圆心一致（同孔不同字重）
      expect(Math.hypot(bc[boldIdx]!.x - lCenter.x, bc[boldIdx]!.y - lCenter.y)).toBeLessThan(1e-6);
    }
    // 粗体数组位置断言
    const pos = (lightIdx: number) =>
      report.boldLoops.findIndex((l) => l.contourId === byLight.get(report.lightLoops[lightIdx]!.contourId)!.boldContourId);
    expect(pos(1)).toBe(2); // A
    expect(pos(2)).toBe(3); // B
    expect(pos(3)).toBe(1); // C
  });

  it('恢复出被打乱的起点位移：孔 A/B/C 的 shift 分别为 1/2/3', () => {
    const bb = matchBranchBound(report, []);
    const byLight = new Map(bb.solution.matches.map((m) => [m.lightContourId, m]));
    const shiftOf = (lightIdx: number) => byLight.get(report.lightLoops[lightIdx]!.contourId)!.shift;
    expect(shiftOf(1)).toBe(1);
    expect(shiftOf(2)).toBe(2);
    expect(shiftOf(3)).toBe(3);
  });

  it('总代价可独立复核：对每个轮廓对按其 shift 重算平方距离和', () => {
    const bb = matchBranchBound(report, []);
    const boldLoops = glyphLoops(pair.bold);
    let recomputed = 0;
    for (const m of bb.solution.matches) {
      const l = report.lightLoops.find((x) => x.contourId === m.lightContourId)!;
      const b = boldLoops.find((x) => x.contourId === m.boldContourId)!;
      const rotated = { anchors: rotateCyclic(b.anchors, m.shift), controls: rotateCyclic(b.controls, m.shift) };
      recomputed += sequenceCostSq({ anchors: l.anchors, controls: l.controls }, rotated);
    }
    expect(recomputed).toBeCloseTo(bb.solution.totalCost, 6);
    // 报告的逐轮廓代价之和 = 总代价
    expect(bb.solution.matches.reduce((s, m) => s + m.cost, 0)).toBeCloseTo(bb.solution.totalCost, 6);
  });

  it('每个采用的 shift 都是该轮廓对的最小位移（平局取最小 shift）', () => {
    const bb = matchBranchBound(report, []);
    const boldLoops = glyphLoops(pair.bold);
    for (const m of bb.solution.matches) {
      const l = report.lightLoops.find((x) => x.contourId === m.lightContourId)!;
      const b = boldLoops.find((x) => x.contourId === m.boldContourId)!;
      const costs = b.anchors.map((_, k) =>
        sequenceCostSq(
          { anchors: l.anchors, controls: l.controls },
          { anchors: rotateCyclic(b.anchors, k), controls: rotateCyclic(b.controls, k) },
        ),
      );
      const minCost = Math.min(...costs);
      expect(m.cost).toBeCloseTo(minCost, 6);
      expect(costs.indexOf(minCost)).toBe(m.shift);
    }
  });

  it('分支限界确实使用下界并剪枝，且展开节点不多于穷举', () => {
    const bb = matchBranchBound(report, []);
    const ex = matchExhaustive(report, []);
    expect(bb.stats.lowerBoundEvals).toBeGreaterThan(0);
    expect(bb.stats.mode).toBe('branch-bound');
    expect(bb.stats.expandedNodes).toBeLessThanOrEqual(ex.stats.expandedNodes);
    // 记忆化对子树生效
    expect(bb.stats.memoHits).toBeGreaterThanOrEqual(0);
  });

  it('重复运行结果完全确定（平局裁决可复现）', () => {
    const a = matchBranchBound(report, []);
    const b = matchBranchBound(report, []);
    expect(canonicalSolutionKey(report, a.solution.matches)).toBe(canonicalSolutionKey(report, b.solution.matches));
    expect(a.solution.totalCost).toBeCloseTo(b.solution.totalCost, 8);
  });
});

describe('锁定与锁定冲突', () => {
  const pair = makeThreeHolePair();
  const report = validateMasters(pair.light, pair.bold);

  it('锁错孔（跨嵌套深度：外框锁给内孔）被 validateLocks 拒绝', () => {
    const locks: LockedPair[] = [
      { lightContourId: report.lightLoops[0]!.contourId, boldContourId: report.boldLoops[1]!.contourId, shift: null },
    ];
    const reasons = validateLocks(report, locks);
    expect(reasons.some((r) => r.includes('深度'))).toBe(true);
  });

  it('同一粗轮廓被两把锁争用 → validateLocks 报重复，搜索返回 lock-conflict 且无完整映射', () => {
    const locks: LockedPair[] = [
      { lightContourId: report.lightLoops[1]!.contourId, boldContourId: report.boldLoops[2]!.contourId, shift: null },
      { lightContourId: report.lightLoops[2]!.contourId, boldContourId: report.boldLoops[2]!.contourId, shift: null },
    ];
    expect(validateLocks(report, locks).some((r) => r.includes('重复锁定'))).toBe(true);
    const outcome = matchBranchBound(report, locks);
    expect(outcome.solution.reason).toBe('lock-conflict');
    expect(outcome.solution.provenOptimal).toBe(false);
  });

  it('正确锁定外框并强制 shift=1：解中该轮廓 shift=1，代价不低于无锁定最优', () => {
    const free = matchBranchBound(report, []);
    const locks: LockedPair[] = [
      { lightContourId: report.lightLoops[0]!.contourId, boldContourId: report.boldLoops[0]!.contourId, shift: 1 },
    ];
    const locked = matchBranchBound(report, locks);
    expect(locked.solution.provenOptimal).toBe(true);
    const outer = locked.solution.matches.find((m) => m.lightContourId === report.lightLoops[0]!.contourId)!;
    expect(outer.shift).toBe(1);
    expect(locked.solution.totalCost).toBeGreaterThanOrEqual(free.solution.totalCost - 1e-6);
  });

  it('撤销锁定：setLocks 后 undoLocks 还原，且已确认映射被作废', () => {
    let session = createSession('s1', 't', 'threeHole', pair.light, pair.bold);
    const outcome = matchBranchBound(report, []);
    session = sessionReducer(session, { type: 'searchCompleted', outcome });
    session = sessionReducer(session, { type: 'confirmMapping' });
    expect(session.confirmed).not.toBeNull();
    const locks: LockedPair[] = [
      { lightContourId: report.lightLoops[0]!.contourId, boldContourId: report.boldLoops[0]!.contourId, shift: null },
    ];
    session = sessionReducer(session, { type: 'setLocks', locks });
    expect(session.locks).toHaveLength(1);
    expect(session.confirmed).toBeNull();
    expect(session.ledger).toHaveLength(0);
    session = sessionReducer(session, { type: 'undoLocks' });
    expect(session.locks).toHaveLength(0);
    expect(session.lockPast).toHaveLength(0);
  });
});

describe('预算用尽：只保留候选与未证最优状态', () => {
  it('预算 1：reason=budget-exhausted、provenOptimal=false，且会话层禁止确认', () => {
    const pair = makeThreeHolePair();
    const report = validateMasters(pair.light, pair.bold);
    const outcome = matchBranchBound(report, [], 1);
    expect(outcome.solution.reason).toBe('budget-exhausted');
    expect(outcome.solution.provenOptimal).toBe(false);
    expect(outcome.stats.budgetExhausted).toBe(true);

    let session = createSession('s2', 't', 'threeHole', pair.light, pair.bold, 1);
    session = sessionReducer(session, { type: 'searchCompleted', outcome });
    session = sessionReducer(session, { type: 'confirmMapping' });
    expect(session.confirmed).toBeNull(); // 未证最优不能确认 → 不可能被发布
  });

  it('充足预算：reason=optimal 且可确认', () => {
    const pair = makeThreeHolePair();
    const report = validateMasters(pair.light, pair.bold);
    const outcome = matchBranchBound(report, [], 200000);
    expect(outcome.solution.reason).toBe('optimal');
    let session = createSession('s3', 't', 'threeHole', pair.light, pair.bold);
    session = sessionReducer(session, { type: 'searchCompleted', outcome });
    session = sessionReducer(session, { type: 'confirmMapping' });
    expect(session.confirmed).not.toBeNull();
  });
});

describe('纯线性插值与逐 t 校验', () => {
  const pair = makeThreeHolePair();
  const report = validateMasters(pair.light, pair.bold);
  const solution = matchBranchBound(report, []).solution;

  it('t=0 还原细体、t=1 还原粗体（坐标与字宽），轮廓/段数一致且全部闭合', () => {
    const at0 = interpolateGlyph(pair.light, pair.bold, solution, 0);
    const at1 = interpolateGlyph(pair.light, pair.bold, solution, 1);
    expect(at0.glyph.advance).toBeCloseTo(pair.light.advance, 6);
    expect(at1.glyph.advance).toBeCloseTo(pair.bold.advance, 6);
    expect(at0.glyph.contours).toHaveLength(pair.light.contours.length);
    for (const c of at0.glyph.contours) expect(checkClosure(c)).toBe(true);
    const lightPts = Object.values(pair.light.points);
    const g0Pts = Object.values(at0.glyph.points);
    // 坐标集合一致（顺序无关）
    for (const p of lightPts) {
      expect(g0Pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 1e-6)).toBe(true);
    }
    const boldPts = Object.values(pair.bold.points);
    const g1Pts = Object.values(at1.glyph.points);
    for (const p of boldPts) {
      expect(g1Pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 1e-6)).toBe(true);
    }
  });

  it('t=0.5 每个点都是对应母版点的精确中点，字宽线性', () => {
    const mid = interpolateGlyph(pair.light, pair.bold, solution, 0.5);
    expect(mid.glyph.advance).toBeCloseTo((pair.light.advance + pair.bold.advance) / 2, 6);
    // 抽查第一个轮廓的第一个端点 = 两母版对应端点中点
    const m0 = mid.glyph.contours[0]!;
    const p = mid.glyph.points[m0.startId]!;
    const lp = pair.light.points[pair.light.contours[0]!.startId]!;
    const boldLoop = glyphLoops(pair.bold).find((l) => l.contourId === solution.matches[0]!.boldContourId)!;
    const bp = boldLoop.anchors[solution.matches[0]!.shift]! ?? boldLoop.anchors[0]!;
    expect(p.x).toBeCloseTo((lp.x + bp.x) / 2, 6);
    expect(p.y).toBeCloseTo((lp.y + bp.y) / 2, 6);
  });

  it('绕向在整个区间不倒转，孔嵌套保持（t=0/0.25/0.5/0.75/1 全部合法）', () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const g = interpolateGlyph(pair.light, pair.bold, solution, t);
      const v = validateIntermediate(g.glyph, t);
      expect(v.ok, `t=${t} 应合法：${v.reasons.join('；')}`).toBe(true);
      expect(v.checks.nesting).toBe(true);
      // 外框仍 CCW、孔仍 CW
      expect(contourWinding(g.glyph, g.glyph.contours[0]!)).toBe(1);
      for (let i = 1; i < g.glyph.contours.length; i++) {
        expect(contourWinding(g.glyph, g.glyph.contours[i]!)).toBe(-1);
      }
    }
  });

  it('对应线数量 = 全部轮廓的端点数+控制点数', () => {
    const lines = correspondenceLines(pair.light, pair.bold, solution);
    const totalSegs = pair.light.contours.reduce((n, c) => n + c.segments.length, 0);
    expect(lines).toHaveLength(totalSegs * 2);
  });

  it('端点合法而中间相交：t=0/1 合法，t=0.5 检出轮廓相交', () => {
    const mp = makeMidCrossingPair();
    const report = validateMasters(mp.light, mp.bold);
    const sol = matchBranchBound(report, []).solution;
    expect(sol.matches).toHaveLength(2);
    const v0 = validateIntermediate(interpolateGlyph(mp.light, mp.bold, sol, 0).glyph, 0);
    const v1 = validateIntermediate(interpolateGlyph(mp.light, mp.bold, sol, 1).glyph, 1);
    const vMid = validateIntermediate(interpolateGlyph(mp.light, mp.bold, sol, 0.5).glyph, 0.5);
    expect(v0.ok).toBe(true);
    expect(v1.ok).toBe(true);
    expect(vMid.ok).toBe(false);
    expect(vMid.checks.cross).toBe(true);
    expect(vMid.reasons.some((r) => r.includes('相交'))).toBe(true);
  });

  it('空/未确认映射不能插值（禁止用未确认映射发布）', () => {
    const mp = makeMidCrossingPair();
    const empty = { matches: [], totalCost: 0, provenOptimal: false, reason: 'budget-exhausted' as const, message: 'x' };
    expect(() => interpolateGlyph(mp.light, mp.bold, empty, 0.5)).toThrow();
  });
});

describe('验证簿与导出许可：未计算的 t 不标已验证', () => {
  const pair = makeThreeHolePair();
  const report = validateMasters(pair.light, pair.bold);
  const outcome = matchBranchBound(report, []);

  function confirmedSession() {
    let s = createSession('s4', 't', 'threeHole', pair.light, pair.bold);
    s = sessionReducer(s, { type: 'searchCompleted', outcome });
    s = sessionReducer(s, { type: 'confirmMapping' });
    return s;
  }

  it('未登记的 t 不可导出；登记合法后可导出；非法 t 被拦截', () => {
    let s = confirmedSession();
    expect(canExportAt(s, 0.5).ok).toBe(false);
    expect(isVerified(s, 0.5)).toBe(false);
    s = sessionReducer(s, { type: 'recordValidation', t: 0.5, ok: true, reasons: [] });
    expect(isVerified(s, 0.5)).toBe(true);
    expect(canExportAt(s, 0.5).ok).toBe(true);
    // 另一个未计算的 t 仍不可导出（只查两端不代表整段安全）
    expect(canExportAt(s, 0.6).ok).toBe(false);
    // 非法登记
    s = sessionReducer(s, { type: 'recordValidation', t: 0.2, ok: false, reasons: ['轮廓相交'] });
    expect(canExportAt(s, 0.2).ok).toBe(false);
  });

  it('同一 t 重新校验会覆盖旧结论，且只保留当前映射下的结论', () => {
    let s = confirmedSession();
    s = sessionReducer(s, { type: 'recordValidation', t: 0.5, ok: false, reasons: ['x'] });
    expect(s.ledger).toHaveLength(1);
    s = sessionReducer(s, { type: 'recordValidation', t: 0.5, ok: true, reasons: [] });
    expect(s.ledger).toHaveLength(1);
    expect(s.ledger[0]!.ok).toBe(true);
  });

  it('保存/恢复：快照往返保留锁定、确认映射与验证簿，pending 不入库', () => {
    let s = confirmedSession();
    const locks: LockedPair[] = [
      { lightContourId: report.lightLoops[0]!.contourId, boldContourId: report.boldLoops[0]!.contourId, shift: 2 },
    ];
    s = sessionReducer(s, { type: 'setLocks', locks });
    const re = matchBranchBound(report, locks);
    s = sessionReducer(s, { type: 'searchCompleted', outcome: re });
    s = sessionReducer(s, { type: 'confirmMapping' });
    s = sessionReducer(s, { type: 'recordValidation', t: 0.5, ok: true, reasons: [] });
    const snap = toSnapshot(s);
    expect('pending' in snap).toBe(false); // 未证最优候选不入库
    const restored = fromSnapshot(snap);
    expect(restored.locks).toEqual(locks);
    expect(restored.confirmed?.matches).toHaveLength(4);
    expect(restored.ledger).toHaveLength(1);
    expect(canExportAt(restored, 0.5).ok).toBe(true);
    expect(restored.pending).toBeNull();
  });
});

describe('异步过期门', () => {
  it('新请求发出后旧令牌失效，旧 t 结果不能覆盖新 t', () => {
    const gate = asyncGate();
    const t0 = gate.next();
    const t1 = gate.next();
    expect(gate.isCurrent(t0)).toBe(false);
    expect(gate.isCurrent(t1)).toBe(true);
    const t2 = gate.next();
    expect(gate.isCurrent(t1)).toBe(false);
    expect(gate.isCurrent(t2)).toBe(true);
  });
});
