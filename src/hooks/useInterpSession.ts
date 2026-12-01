/**
 * useInterpSession.ts —— 双母版插值工作台的状态编排 hook。
 *
 * 把纯函数核心（admission/matching/interpolate/session）接到 React：
 *  - 准入报告与锁定原因由母版/锁定派生（memo）；
 *  - 配对搜索受预算约束，结果先落 pending，只有 provenOptimal 才允许确认；
 *  - 映射确认后拖 t：同步生成中间字形预览，异步做逐 t 合法性校验，
 *    用 asyncGate 保证“旧 t 的异步结果不能覆盖新 t”；
 *  - 会话快照防抖写入 IndexedDB，并支持 JSON 导出/导入（保存恢复可执行）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Glyph } from '../core/geometry';
import { validateLocks, validateMasters, type AdmissionReport } from '../core/interp/admission';
import { matchBranchBound, type MatchStats } from '../core/interp/matching';
import {
  asyncGate,
  correspondenceLines,
  interpolateGlyph,
  scheduleValidation,
  type CorrespondenceLine,
  type InterpolationResult,
  type TValidation,
} from '../core/interp/interpolate';
import {
  makeMidCrossingPair,
  makeSelfIntersectingGlyph,
  makeThreeHolePair,
  makeUnequalSegmentPair,
} from '../core/interp/sampleMasters';
import {
  canExportAt,
  createSession,
  fromSnapshot,
  isVerified,
  sessionReducer,
  toSnapshot,
  type InterpSession,
} from '../core/interp/session';
import type { LockedPair, MatchSolution } from '../core/interp/types';
import * as storage from '../core/storage';

export type ScenarioId = 'threeHole' | 'unequalSeg' | 'midCross' | 'selfIntersect';

export interface ScenarioSeed {
  id: ScenarioId;
  label: string;
  light: Glyph;
  bold: Glyph;
}

export function scenarioSeed(id: ScenarioId): ScenarioSeed {
  switch (id) {
    case 'threeHole': {
      const p = makeThreeHolePair();
      return { id, label: '三孔双打乱（顺序+起点）', light: p.light, bold: p.bold };
    }
    case 'unequalSeg': {
      const p = makeUnequalSegmentPair();
      return { id, label: '段数不等（B 孔 4↔8）', light: p.light, bold: p.bold };
    }
    case 'midCross': {
      const p = makeMidCrossingPair();
      return { id, label: '端点合法·中间相交', light: p.light, bold: p.bold };
    }
    case 'selfIntersect': {
      const g = makeSelfIntersectingGlyph();
      return { id, label: '母版自交（准入拒绝）', light: g, bold: g };
    }
  }
}

export interface CurrentTState {
  glyph: InterpolationResult | null;
  check: TValidation | null;
  checking: boolean;
}

export function useInterpSession() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<InterpSession>(() => {
    const seed = scenarioSeed('threeHole');
    return createSession('interp_default', '默认插值会话', seed.id, seed.light, seed.bold);
  });
  const [current, setCurrent] = useState<CurrentTState>({ glyph: null, check: null, checking: false });
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [toast, setToast] = useState<string | null>(null);
  const gateRef = useRef(asyncGate());
  const saveTimer = useRef<number | undefined>(undefined);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  // 启动恢复
  useEffect(() => {
    let alive = true;
    storage
      .loadInterpSessions()
      .then((all) => {
        if (!alive) return;
        const snap = all[0];
        if (snap) setSession(fromSnapshot(snap));
        setReady(true);
      })
      .catch(() => alive && setReady(true));
    return () => {
      alive = false;
    };
  }, []);

  // 防抖落盘
  useEffect(() => {
    if (!ready) return;
    setSaveState('saving');
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      storage
        .saveInterpSession(toSnapshot(session))
        .then(() => setSaveState('saved'))
        .catch(() => setSaveState('error'));
    }, 400);
    return () => window.clearTimeout(saveTimer.current);
  }, [session, ready]);

  const report: AdmissionReport = useMemo(
    () => validateMasters(session.light, session.bold),
    [session.light, session.bold],
  );
  const lockReasons = useMemo(() => (report.ok ? validateLocks(report, session.locks) : []), [report, session.locks]);

  const dispatch = useCallback((action: Parameters<typeof sessionReducer>[1]) => {
    setSession((s) => sessionReducer(s, action));
  }, []);

  const loadScenario = useCallback(
    (id: ScenarioId) => {
      const seed = scenarioSeed(id);
      setSession(createSession('interp_default', seed.label, seed.id, seed.light, seed.bold));
      setCurrent({ glyph: null, check: null, checking: false });
      showToast(`已载入示例：${seed.label}`);
    },
    [showToast],
  );

  const setLocks = useCallback((locks: LockedPair[]) => dispatch({ type: 'setLocks', locks }), [dispatch]);
  const undoLocks = useCallback(() => dispatch({ type: 'undoLocks' }), [dispatch]);
  const setBudget = useCallback((limit: number) => dispatch({ type: 'setBudget', limit }), [dispatch]);
  const clearConfirmation = useCallback(() => dispatch({ type: 'clearConfirmation' }), [dispatch]);

  const runSearch = useCallback(() => {
    if (!report.ok) {
      showToast('母版未通过准入，不能配对');
      return;
    }
    if (lockReasons.length > 0) {
      showToast(`锁定无效：${lockReasons[0]}`);
      return;
    }
    const outcome = matchBranchBound(report, session.locks, session.budgetLimit);
    dispatch({ type: 'searchCompleted', outcome });
    showToast(outcome.solution.provenOptimal ? '配对完成，已证明最优' : '预算用尽，候选未证最优，禁止确认');
  }, [report, lockReasons, session.locks, session.budgetLimit, dispatch, showToast]);

  const confirm = useCallback(() => {
    if (!session.pending?.solution.provenOptimal) {
      showToast('未证最优或尚无候选，不能确认映射（预算用尽的映射禁止确认）');
      return;
    }
    dispatch({ type: 'confirmMapping' });
    showToast('映射已确认，可拖动 t 插值');
  }, [dispatch, session.pending, showToast]);

  const setT = useCallback((t: number) => dispatch({ type: 'setT', t }), [dispatch]);

  // 映射确认后：同步预览 + 异步逐 t 校验（过期门）
  const confirmed = session.confirmed;
  const t = session.activeT;
  useEffect(() => {
    if (!confirmed) {
      setCurrent({ glyph: null, check: null, checking: false });
      return;
    }
    let glyph: InterpolationResult;
    try {
      glyph = interpolateGlyph(session.light, session.bold, confirmed, t);
    } catch (e) {
      showToast((e as Error).message);
      setCurrent({ glyph: null, check: null, checking: false });
      return;
    }
    setCurrent({ glyph, check: null, checking: true });
    const token = gateRef.current.next();
    scheduleValidation(glyph.glyph, t).then((check) => {
      // 旧 t 的异步结果不能覆盖新 t
      if (!gateRef.current.isCurrent(token)) return;
      setCurrent({ glyph, check, checking: false });
      setSession((s) =>
        sessionReducer(s, { type: 'recordValidation', t, ok: check.ok, reasons: check.reasons }),
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed, t, session.light, session.bold]);

  const correspondence: CorrespondenceLine[] = useMemo(
    () => (confirmed ? correspondenceLines(session.light, session.bold, confirmed) : []),
    [confirmed, session.light, session.bold],
  );

  const verifiedTs = useMemo(
    () => session.ledger.filter((e) => e.ok && e.mappingKey === session.confirmedKey).map((e) => e.t),
    [session.ledger, session.confirmedKey],
  );

  const exportPermission = useMemo(() => canExportAt(session, t), [session, t]);
  const currentVerified = useMemo(() => isVerified(session, t), [session, t]);

  const exportSvg = useCallback(() => {
    if (!confirmed || !current.glyph) return { ok: false as const };
    const perm = canExportAt(session, t);
    if (!perm.ok) {
      showToast(`导出被拦截：${perm.reason}`);
      return { ok: false as const };
    }
    return { ok: true as const, glyph: current.glyph.glyph, t };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed, current, session, t, showToast]);

  const exportJson = useCallback(() => {
    const text = storage.interpSessionToJson(toSnapshot(session));
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interp-session-${session.scenarioId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('会话 JSON 已导出');
  }, [session, showToast]);

  const importJson = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const snap = storage.interpSessionFromJson(String(reader.result));
          setSession(fromSnapshot(snap));
          setCurrent({ glyph: null, check: null, checking: false });
          showToast('会话已导入恢复');
        } catch (e) {
          showToast(`导入失败：${(e as Error).message}`);
        }
      };
      reader.readAsText(file);
    },
    [showToast],
  );

  const pendingStats: MatchStats | null = session.pending?.stats ?? null;
  const pendingSolution: MatchSolution | null = session.pending?.solution ?? null;

  return {
    ready,
    session,
    report,
    lockReasons,
    pendingSolution,
    pendingStats,
    current,
    correspondence,
    verifiedTs,
    currentVerified,
    exportPermission,
    saveState,
    toast,
    loadScenario,
    setLocks,
    undoLocks,
    setBudget,
    runSearch,
    confirm,
    clearConfirmation,
    setT,
    exportSvg,
    exportJson,
    importJson,
    showToast,
  };
}
