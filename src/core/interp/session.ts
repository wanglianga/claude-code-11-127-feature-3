/**
 * session.ts —— 双母版插值会话的纯函数状态机（无 React，可单测）。
 *
 * 关键纪律：
 *  - 锁定变更会使已确认映射失效（清 confirmed 与验证簿），但保留锁定撤销栈；
 *  - 只有 provenOptimal 的映射才能 confirm；预算用尽的候选只能停在 pending，
 *    绝不进入 confirmed，也就不可能被插值/导出（“不允许用尚未确认的映射发布”）；
 *  - 验证簿按 t 记账，每个实际计算过的 t 一条结论，未计算的 t 不会出现、更不标已验证。
 */

import type { Glyph } from '../geometry';
import type { LockedPair, MatchSolution } from './types';
import type { MatchStats } from './matching';

export interface LedgerEntry {
  t: number;
  ok: boolean;
  reasons: string[];
  /** 生成该结论时所用映射的规范化键，映射一变旧结论即作废 */
  mappingKey: string;
}

export interface PendingOutcome {
  solution: MatchSolution;
  stats: MatchStats;
}

export interface InterpSession {
  id: string;
  name: string;
  scenarioId: string;
  light: Glyph;
  bold: Glyph;
  locks: LockedPair[];
  lockPast: LockedPair[][];
  budgetLimit: number;
  /** 已确认、可用于插值/导出的映射（仅 provenOptimal 才能写入） */
  confirmed: MatchSolution | null;
  confirmedKey: string | null;
  /** 最近一次搜索（含预算用尽的未证最优候选），仅展示，不参与发布 */
  pending: PendingOutcome | null;
  ledger: LedgerEntry[];
  activeT: number;
  updatedAt: number;
}

export type SessionAction =
  | { type: 'setLocks'; locks: LockedPair[] }
  | { type: 'undoLocks' }
  | { type: 'setBudget'; limit: number }
  | { type: 'searchCompleted'; outcome: PendingOutcome }
  | { type: 'confirmMapping' }
  | { type: 'clearConfirmation' }
  | { type: 'setT'; t: number }
  | { type: 'recordValidation'; t: number; ok: boolean; reasons: string[] }
  | { type: 'clearLedger' }
  | { type: 'replaceMasters'; light: Glyph; bold: Glyph; scenarioId: string };

function stamp<T extends InterpSession>(s: T): T {
  return { ...s, updatedAt: Date.now() };
}

export function createSession(
  id: string,
  name: string,
  scenarioId: string,
  light: Glyph,
  bold: Glyph,
  budgetLimit = 200000,
): InterpSession {
  return {
    id,
    name,
    scenarioId,
    light,
    bold,
    locks: [],
    lockPast: [],
    budgetLimit,
    confirmed: null,
    confirmedKey: null,
    pending: null,
    ledger: [],
    activeT: 0.5,
    updatedAt: Date.now(),
  };
}

/** 锁定/母版变化后，所有依赖旧映射的结论全部作废 */
function invalidateMapping(s: InterpSession): InterpSession {
  return { ...s, confirmed: null, confirmedKey: null, pending: null, ledger: [] };
}

export function sessionReducer(session: InterpSession, action: SessionAction): InterpSession {
  switch (action.type) {
    case 'setLocks': {
      const next = invalidateMapping(session);
      return stamp({
        ...next,
        locks: action.locks,
        lockPast: [...session.lockPast, session.locks].slice(-50),
      });
    }
    case 'undoLocks': {
      if (session.lockPast.length === 0) return session;
      const prev = session.lockPast[session.lockPast.length - 1]!;
      const next = invalidateMapping(session);
      return stamp({ ...next, locks: prev, lockPast: session.lockPast.slice(0, -1) });
    }
    case 'setBudget':
      return stamp({ ...session, budgetLimit: Math.max(1, Math.floor(action.limit)) });
    case 'searchCompleted': {
      // 无论是否最优都只落到 pending；是否可确认由 provenOptimal 决定
      return stamp({ ...session, pending: action.outcome });
    }
    case 'confirmMapping': {
      if (!session.pending || !session.pending.solution.provenOptimal) return session;
      const sol = session.pending.solution;
      return stamp({
        ...session,
        confirmed: sol,
        confirmedKey: `${session.id}:${sol.totalCost.toFixed(6)}:${sol.matches.map((m) => `${m.lightContourId}>${m.boldContourId}@${m.shift}`).join('|')}`,
        ledger: [],
      });
    }
    case 'clearConfirmation':
      return stamp({ ...session, confirmed: null, confirmedKey: null, ledger: [] });
    case 'setT':
      return { ...session, activeT: Math.min(1, Math.max(0, action.t)) };
    case 'recordValidation': {
      if (!session.confirmedKey) return session;
      const entry: LedgerEntry = {
        t: action.t,
        ok: action.ok,
        reasons: action.reasons,
        mappingKey: session.confirmedKey,
      };
      const rest = session.ledger.filter((e) => Math.abs(e.t - action.t) > 1e-9);
      return stamp({ ...session, ledger: [...rest, entry].sort((a, b) => a.t - b.t) });
    }
    case 'clearLedger':
      return stamp({ ...session, ledger: [] });
    case 'replaceMasters': {
      const next = invalidateMapping(session);
      return stamp({
        ...next,
        light: action.light,
        bold: action.bold,
        scenarioId: action.scenarioId,
        locks: [],
        lockPast: [],
      });
    }
    default:
      return session;
  }
}

/** 该 t 是否在验证簿中有“当前映射下”的合法结论 */
export function isVerified(session: InterpSession, t: number): boolean {
  if (!session.confirmedKey) return false;
  const e = session.ledger.find((x) => Math.abs(x.t - t) < 1e-9 && x.mappingKey === session.confirmedKey);
  return Boolean(e && e.ok);
}

/** 导出许可：必须映射已确认、且该 t 经验证合法（每个请求的 t 都查簿） */
export function canExportAt(session: InterpSession, t: number): { ok: boolean; reason: string } {
  if (!session.confirmed) return { ok: false, reason: '映射尚未确认（预算用尽或未运行配对），不能导出' };
  const e = session.ledger.find((x) => Math.abs(x.t - t) < 1e-9 && x.mappingKey === session.confirmedKey);
  if (!e) return { ok: false, reason: `t=${t} 尚未实际校验，未计算的 t 不能标成已验证` };
  if (!e.ok) return { ok: false, reason: `t=${t} 校验未通过：${e.reasons.join('；')}` };
  return { ok: true, reason: 'ok' };
}

/** 持久化用的精简结构（JSON 安全） */
export interface SessionSnapshot {
  id: string;
  name: string;
  scenarioId: string;
  light: Glyph;
  bold: Glyph;
  locks: LockedPair[];
  lockPast: LockedPair[][];
  budgetLimit: number;
  confirmed: MatchSolution | null;
  confirmedKey: string | null;
  ledger: LedgerEntry[];
  activeT: number;
  updatedAt: number;
}

export function toSnapshot(s: InterpSession): SessionSnapshot {
  const { pending: _pending, ...rest } = s;
  void _pending;
  return { ...rest };
}

export function fromSnapshot(snap: SessionSnapshot): InterpSession {
  return { ...snap, pending: null };
}
