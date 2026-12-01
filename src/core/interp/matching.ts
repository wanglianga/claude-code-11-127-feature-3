/**
 * matching.ts —— 双母版轮廓配对搜索引擎。
 *
 * 搜索空间（题面约束）：
 *  - 最外层轮廓先配对；孔只在“已配对父轮廓”的子轮廓集合内排列；
 *  - 同层做轮廓排列（permutation），每个候选轮廓对再做循环起点移动（rotation）；
 *  - 方向永不倒转：只循环位移，不做反向序列；
 *  - 代价 = 对应端点与控制点欧氏距离平方之和。
 *
 * 算法：基于嵌套森林的记忆化递归分配。
 *   subtreeCost(Li, Bj) = 最小循环位移代价
 *       + min_π Σ subtreeCost(Li 的子 k, Bj 的子 π(k))
 * 一旦 (Li,Bj) 这对父轮廓固定，其子树之间彼此独立，因此子问题可记忆化，
 * 既严格遵守“子轮廓只在已配对父轮廓的子集合内排列”，又能求得真正的全局最优。
 *
 * 两套实现：
 *  - matchBranchBound（生产）：先算分配问题可用下界再分支剪枝，受预算约束；
 *  - matchExhaustive（参考）：穷举排列 × 全部循环位移，测试中与分支限界对照。
 *
 * 平局裁决：完整解按“细体来源轮廓身份序 → 粗体来源轮廓身份序 → 循环位移序”
 * 字典序取最小，保证同代价下结果唯一、可复现。
 */

import type { AdmissionReport } from './admission';
import { rotateCyclic, sequenceCostSq, type Loop } from './loop';
import type { ContourMatch, LockedPair, MatchSolution } from './types';

export interface MatchStats {
  mode: 'branch-bound' | 'exhaustive';
  /** 实际展开的分配节点数 */
  expandedNodes: number;
  /** 被下界剪枝的节点数 */
  prunedNodes: number;
  /** 下界计算次数（“先计算可用下界”的证据） */
  lowerBoundEvals: number;
  /** 循环起点代价计算次数（每次 = 一次 n 点序列平方距离求和） */
  rotationEvaluations: number;
  /** 进入比较的候选轮廓对数 */
  candidatePairs: number;
  /** 完整解命中次数 */
  completeSolutions: number;
  /** 记忆化命中的子问题数 */
  memoHits: number;
  budgetLimit: number;
  budgetExhausted: boolean;
}

export interface MatchOutcome {
  solution: MatchSolution;
  stats: MatchStats;
}

interface CellChoice {
  shift: number;
  /** 仅该轮廓对自身的位移代价 */
  rotationCost: number;
}

interface SubtreeResult {
  feasible: boolean;
  /** 含全部后代的子树总代价 */
  totalCost: number;
  /** 本轮廓对选择 + 递归后代配对（按细体身份序） */
  matches: ContourMatch[];
}

const INF = Number.POSITIVE_INFINITY;

/** 一个候选轮廓对的全部循环位移代价（不倒转） */
function rotationCosts(light: Loop, bold: Loop): number[] {
  const costs: number[] = new Array(bold.n);
  for (let shift = 0; shift < bold.n; shift++) {
    const rb = {
      anchors: rotateCyclic(bold.anchors, shift),
      controls: rotateCyclic(bold.controls, shift),
    };
    costs[shift] = sequenceCostSq({ anchors: light.anchors, controls: light.controls }, rb);
  }
  return costs;
}

/** 最小位移；平局取最小 shift（循环位移序裁决） */
function bestRotation(costs: number[]): CellChoice {
  let shift = 0;
  let rotationCost = costs[0]!;
  for (let k = 1; k < costs.length; k++) {
    if (costs[k]! < rotationCost) {
      rotationCost = costs[k]!;
      shift = k;
    }
  }
  return { shift, rotationCost };
}

interface SearchContext {
  report: AdmissionReport;
  lockByLight: Map<string, LockedPair>;
  lockByBold: Map<string, LockedPair>;
  stats: MatchStats;
  budget: { limit: number; used: number; exhausted: boolean };
  memo: Map<string, SubtreeResult>;
}

/** 锁定是否允许 (li,bj) 配对，以及强制位移 */
function lockConstraint(ctx: SearchContext, li: string, bj: string): { allowed: boolean; forcedShift: number | null } {
  const lkL = ctx.lockByLight.get(li);
  const lkB = ctx.lockByBold.get(bj);
  if (lkL && lkL.boldContourId !== bj) return { allowed: false, forcedShift: null };
  if (lkB && lkB.lightContourId !== li) return { allowed: false, forcedShift: null };
  return { allowed: true, forcedShift: lkL?.shift ?? null };
}

function childrenOf(forestSide: 'light' | 'bold', ctx: SearchContext, contourId: string): Loop[] {
  const forest = forestSide === 'light' ? ctx.report.lightForest : ctx.report.boldForest;
  const loops = forestSide === 'light' ? ctx.report.lightLoops : ctx.report.boldLoops;
  const node = forest.get(contourId)!;
  return node.childIds.map((id) => loops.find((l) => l.contourId === id)!);
}

/** 单个轮廓对 (li,bj) 的可行位移选择（含段数/锁定过滤） */
function cellChoices(ctx: SearchContext, li: Loop, bj: Loop): CellChoice[] | null {
  ctx.stats.candidatePairs++;
  if (li.n !== bj.n) return null;
  const lk = lockConstraint(ctx, li.contourId, bj.contourId);
  if (!lk.allowed) return null;
  const costs = rotationCosts(li, bj);
  ctx.stats.rotationEvaluations += costs.length;
  if (lk.forcedShift !== null) {
    const shift = lk.forcedShift;
    if (shift < 0 || shift >= li.n) return null;
    return [{ shift, rotationCost: costs[shift]! }];
  }
  return [bestRotation(costs)];
}

/**
 * 记忆化子问题：在 (li,bj) 已配对的前提下，求其两层子轮廓集合的最优分配，
 * 并递归每个子轮廓对的后代。
 * own 由父节点预先计算后传入，保证每个候选轮廓对的位移代价只计算一次。
 */
function solveSubtree(ctx: SearchContext, li: Loop, bj: Loop, own?: CellChoice[] | null): SubtreeResult {
  const key = `${li.contourId}|${bj.contourId}`;
  const cached = ctx.memo.get(key);
  if (cached) {
    ctx.stats.memoHits++;
    return cached;
  }

  const ownCell = own === undefined ? cellChoices(ctx, li, bj) : own;
  if (!ownCell) return infeasible(ctx, key);
  const ownChoice = ownCell[0]!;

  const lChildren = childrenOf('light', ctx, li.contourId);
  const bChildren = childrenOf('bold', ctx, bj.contourId);
  if (lChildren.length !== bChildren.length) return infeasible(ctx, key);
  if (lChildren.length === 0) {
    const r: SubtreeResult = {
      feasible: true,
      totalCost: ownChoice.rotationCost,
      matches: [makeMatch(li, bj, ownChoice)],
    };
    ctx.memo.set(key, r);
    return r;
  }

  // 子分配的单元代价矩阵：sub.totalCost 已含该轮廓对自身位移 + 全部后代代价
  const n = lChildren.length;
  const cells: ({ choice: CellChoice; sub: SubtreeResult } | null)[][] = [];
  for (let i = 0; i < n; i++) {
    const row: ({ choice: CellChoice; sub: SubtreeResult } | null)[] = [];
    for (let j = 0; j < n; j++) {
      // 该子轮廓对的位移选择只在这里计算一次，并随递归下传
      const choice = cellChoices(ctx, lChildren[i]!, bChildren[j]!);
      if (!choice) {
        row.push(null);
        continue;
      }
      const sub = solveSubtree(ctx, lChildren[i]!, bChildren[j]!, choice);
      row.push(sub.feasible ? { choice: choice[0]!, sub } : null);
    }
    cells.push(row);
  }

  const matrix: number[][] = cells.map((row) => row.map((c) => (c ? c.sub.totalCost : INF)));
  const assignment = ctx.stats.mode === 'exhaustive' ? assignExhaustive(ctx, matrix, n) : assignBranchBound(ctx, matrix, n);
  if (!assignment) return infeasible(ctx, key);

  let totalCost = ownChoice.rotationCost;
  const matches: ContourMatch[] = [makeMatch(li, bj, ownChoice)];
  assignment.order.forEach((bjIdx, liIdx) => {
    const cell = cells[liIdx]![bjIdx]!;
    totalCost += cell.sub.totalCost;
    matches.push(...cell.sub.matches);
  });

  const r: SubtreeResult = { feasible: true, totalCost, matches };
  ctx.memo.set(key, r);
  return r;
}

function infeasible(ctx: SearchContext, key: string): SubtreeResult {
  const r: SubtreeResult = { feasible: false, totalCost: INF, matches: [] };
  ctx.memo.set(key, r);
  return r;
}

function makeMatch(li: Loop, bj: Loop, choice: CellChoice): ContourMatch {
  return {
    lightContourId: li.contourId,
    boldContourId: bj.contourId,
    shift: choice.shift,
    n: li.n,
    cost: choice.rotationCost,
  };
}

/** 分配问题分支限界：下界 = 剩余每行可用列的最小单元代价之和 */
function assignBranchBound(ctx: SearchContext, matrix: number[][], n: number): { order: number[]; cost: number } | null {
  const lowerBound = (fromRow: number, used: boolean[]): number => {
    ctx.stats.lowerBoundEvals++;
    let lb = 0;
    for (let i = fromRow; i < n; i++) {
      let min = INF;
      for (let j = 0; j < n; j++) if (!used[j] && matrix[i]![j]! < min) min = matrix[i]![j]!;
      if (!Number.isFinite(min)) return INF;
      lb += min;
    }
    return lb;
  };

  const order = new Array<number>(n).fill(-1);
  const used = new Array<boolean>(n).fill(false);
  let bestOrder: number[] | null = null;
  let bestCost = INF;

  const dfs = (row: number, acc: number): void => {
    if (ctx.budget.exhausted) return;
    if (row === n) {
      ctx.stats.completeSolutions++;
      if (acc < bestCost || (acc === bestCost && orderKey(order) < orderKey(bestOrder!))) {
        bestCost = acc;
        bestOrder = [...order];
      }
      return;
    }
    ctx.budget.used++;
    ctx.stats.expandedNodes++;
    if (ctx.budget.used >= ctx.budget.limit) {
      ctx.budget.exhausted = true;
      return;
    }
    if (!Number.isFinite(lowerBound(row, used))) return;

    const cand: number[] = [];
    for (let j = 0; j < n; j++) if (!used[j] && Number.isFinite(matrix[row]![j])) cand.push(j);
    cand.sort((a, b) => matrix[row]![a]! - matrix[row]![b]!);
    for (const j of cand) {
      used[j] = true;
      order[row] = j;
      const tentative = [...used];
      const lb = acc + matrix[row]![j]! + lowerBound(row + 1, tentative);
      if (Number.isFinite(bestCost) && lb > bestCost) {
        ctx.stats.prunedNodes++;
      } else {
        dfs(row + 1, acc + matrix[row]![j]!);
      }
      used[j] = false;
      if (ctx.budget.exhausted) return;
    }
  };
  dfs(0, 0);
  return bestOrder === null ? null : { order: bestOrder, cost: bestCost };
}

/** 穷举参考：排列全展开、不用下界剪枝（平局仍按身份序裁决） */
function assignExhaustive(ctx: SearchContext, matrix: number[][], n: number): { order: number[]; cost: number } | null {
  const order = new Array<number>(n).fill(-1);
  const used = new Array<boolean>(n).fill(false);
  let bestOrder: number[] | null = null;
  let bestCost = INF;

  const dfs = (row: number, acc: number): void => {
    if (row === n) {
      ctx.stats.completeSolutions++;
      if (acc < bestCost || (acc === bestCost && orderKey(order) < orderKey(bestOrder!))) {
        bestCost = acc;
        bestOrder = [...order];
      }
      return;
    }
    ctx.stats.expandedNodes++;
    for (let j = 0; j < n; j++) {
      if (used[j] || !Number.isFinite(matrix[row]![j])) continue;
      used[j] = true;
      order[row] = j;
      dfs(row + 1, acc + matrix[row]![j]!);
      used[j] = false;
    }
  };
  dfs(0, 0);
  return bestOrder === null ? null : { order: bestOrder, cost: bestCost };
}

function orderKey(order: number[]): string {
  return order.join(',');
}

function emptyStats(mode: MatchStats['mode'], budgetLimit: number): MatchStats {
  return {
    mode,
    expandedNodes: 0,
    prunedNodes: 0,
    lowerBoundEvals: 0,
    rotationEvaluations: 0,
    candidatePairs: 0,
    completeSolutions: 0,
    memoHits: 0,
    budgetLimit,
    budgetExhausted: false,
  };
}

function makeContext(report: AdmissionReport, locks: LockedPair[], mode: MatchStats['mode'], budgetLimit: number): SearchContext {
  return {
    report,
    lockByLight: new Map(locks.map((l) => [l.lightContourId, l])),
    lockByBold: new Map(locks.map((l) => [l.boldContourId, l])),
    stats: emptyStats(mode, budgetLimit),
    budget: { limit: budgetLimit, used: 0, exhausted: false },
    memo: new Map(),
  };
}

/** 顶层：对最外层轮廓做分配，递归进入各自子树 */
function runSearch(ctx: SearchContext): MatchOutcome {
  const lRoots = ctx.report.lightLoops.filter((l) => ctx.report.lightForest.get(l.contourId)!.depth === 0);
  const bRoots = ctx.report.boldLoops.filter((l) => ctx.report.boldForest.get(l.contourId)!.depth === 0);
  if (lRoots.length !== bRoots.length) {
    return conflict(ctx, '最外层轮廓数量不一致，无法配对');
  }
  const n = lRoots.length;
  const cells: ({ choice: CellChoice; sub: SubtreeResult } | null)[][] = [];
  for (let i = 0; i < n; i++) {
    const row: ({ choice: CellChoice; sub: SubtreeResult } | null)[] = [];
    for (let j = 0; j < n; j++) {
      const choice = cellChoices(ctx, lRoots[i]!, bRoots[j]!);
      if (!choice) {
        row.push(null);
        continue;
      }
      // 根轮廓对的位移选择已在此计算，下传避免重复求值
      const sub = solveSubtree(ctx, lRoots[i]!, bRoots[j]!, choice);
      row.push(sub.feasible ? { choice: choice[0]!, sub } : null);
    }
    cells.push(row);
  }
  const matrix = cells.map((row) => row.map((c) => (c ? c.sub.totalCost : INF)));
  const assignment = ctx.stats.mode === 'exhaustive' ? assignExhaustive(ctx, matrix, n) : assignBranchBound(ctx, matrix, n);
  ctx.stats.budgetExhausted = ctx.budget.exhausted;

  if (ctx.budget.exhausted) {
    // 预算用尽：若已拿到完整可行候选则保留它，但明确标记未证最优、禁止发布
    let candidate: ContourMatch[] = [];
    let candidateCost = 0;
    if (assignment) {
      let ms: ContourMatch[] = [];
      assignment.order.forEach((bjIdx, liIdx) => {
        const cell = cells[liIdx]![bjIdx]!;
        candidateCost += cell.sub.totalCost;
        ms = ms.concat(cell.sub.matches);
      });
      const lightOrder = new Map(ctx.report.lightLoops.map((l, i) => [l.contourId, i]));
      ms.sort((a, b) => lightOrder.get(a.lightContourId)! - lightOrder.get(b.lightContourId)!);
      candidate = ms;
    }
    return {
      solution: {
        matches: candidate,
        totalCost: candidateCost,
        provenOptimal: false,
        reason: 'budget-exhausted',
        message: `预算 ${ctx.budget.limit} 个节点已用尽：仅保留当前候选（${candidate.length} 条轮廓对，代价上界 ${candidateCost.toFixed(
          2,
        )}），最优性未证明，禁止用尚未确认的映射发布`,
      },
      stats: ctx.stats,
    };
  }
  if (!assignment) return conflict(ctx, '锁定约束互相冲突或段数不等，无可行完整映射');

  let totalCost = 0;
  let matches: ContourMatch[] = [];
  assignment.order.forEach((bjIdx, liIdx) => {
    const cell = cells[liIdx]![bjIdx]!;
    totalCost += cell.sub.totalCost;
    matches = matches.concat(cell.sub.matches);
  });
  // 按细体来源轮廓身份序输出，匹配表稳定可读
  const lightOrder = new Map(ctx.report.lightLoops.map((l, i) => [l.contourId, i]));
  matches.sort((a, b) => lightOrder.get(a.lightContourId)! - lightOrder.get(b.lightContourId)!);

  return {
    solution: {
      matches,
      totalCost,
      provenOptimal: true,
      reason: 'optimal',
      message:
        ctx.stats.mode === 'exhaustive'
          ? `穷举确认全局最低代价 ${totalCost.toFixed(2)}`
          : `已证明全局最低代价 ${totalCost.toFixed(2)}（端点+控制点平方距离和）`,
    },
    stats: ctx.stats,
  };
}

function conflict(ctx: SearchContext, message: string): MatchOutcome {
  return {
    solution: { matches: [], totalCost: 0, provenOptimal: false, reason: 'lock-conflict', message },
    stats: ctx.stats,
  };
}

/** 生产入口：分支限界 + 预算。预算用尽只保留候选与未证最优状态。 */
export function matchBranchBound(report: AdmissionReport, locks: LockedPair[], budgetLimit = 200000): MatchOutcome {
  const stats = emptyStats('branch-bound', budgetLimit);
  if (!report.ok) {
    return {
      solution: { matches: [], totalCost: 0, provenOptimal: false, reason: 'invalid-masters', message: '母版未通过准入校验，不能配对' },
      stats,
    };
  }
  const ctx = makeContext(report, locks, 'branch-bound', budgetLimit);
  const outcome = runSearch(ctx);
  return outcome;
}

/** 参考入口：完整穷举，无预算截断，供测试与教学对照。 */
export function matchExhaustive(report: AdmissionReport, locks: LockedPair[]): MatchOutcome {
  if (!report.ok) {
    return {
      solution: { matches: [], totalCost: 0, provenOptimal: false, reason: 'invalid-masters', message: '母版未通过准入校验，不能配对' },
      stats: emptyStats('exhaustive', INF),
    };
  }
  const ctx = makeContext(report, locks, 'exhaustive', INF);
  return runSearch(ctx);
}

/** 解的规范化身份键（保存/对照用）：细身份:粗身份:位移，按细身份排序 */
export function canonicalSolutionKey(report: AdmissionReport, matches: ContourMatch[]): string {
  const lightOrder = new Map(report.lightLoops.map((l, i) => [l.contourId, i]));
  const boldOrder = new Map(report.boldLoops.map((l, i) => [l.contourId, i]));
  return [...matches]
    .sort((a, b) => lightOrder.get(a.lightContourId)! - lightOrder.get(b.lightContourId)!)
    .map((m) => `${lightOrder.get(m.lightContourId)!}:${boldOrder.get(m.boldContourId)!}:${m.shift}`)
    .join('|');
}
