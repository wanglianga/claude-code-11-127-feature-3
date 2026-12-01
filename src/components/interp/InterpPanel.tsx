/**
 * InterpPanel.tsx —— 双母版插值工作台主面板。
 *
 * 串起题面全流程：
 *  选示例 → 准入报告 → 锁定（可撤销）→ 预算内分支限界配对（看映射/代价/展开工作）
 *  → 仅 provenOptimal 可确认 → 拖 t（对应线/中间轮廓/样句联动，异步校验带过期门）
 *  → 验证簿按实际计算的 t 记账 → 合法 t 才可导出。
 */

import { useRef } from 'react';
import GlyphSvg from '../GlyphSvg';
import SampleLine from '../SampleLine';
import MasterOverlaySvg from './MasterOverlaySvg';
import LockEditor from './LockEditor';
import { useInterpSession, type ScenarioId } from '../../hooks/useInterpSession';
import { downloadText, exportGlyphSvg } from '../../core/svg';

const SCENARIOS: { id: ScenarioId; label: string }[] = [
  { id: 'threeHole', label: '三孔双打乱' },
  { id: 'unequalSeg', label: '段数不等' },
  { id: 'midCross', label: '中间相交' },
  { id: 'selfIntersect', label: '母版自交' },
];

function StatRow({ label, value }: { label: string; value: string | number }) {
  return (
    <tr>
      <th>{label}</th>
      <td>{value}</td>
    </tr>
  );
}

export default function InterpPanel() {
  const h = useInterpSession();
  const { session, report } = h;
  const fileRef = useRef<HTMLInputElement>(null);
  const labelOf = (side: 'light' | 'bold', id: string) => {
    const loops = side === 'light' ? report.lightLoops : report.boldLoops;
    const forest = side === 'light' ? report.lightForest : report.boldForest;
    const idx = loops.findIndex((l) => l.contourId === id);
    const depth = forest.get(id)?.depth ?? 0;
    return `${side === 'light' ? '细' : '粗'}[深${depth}·序${idx}]`;
  };

  const doExportSvg = () => {
    const r = h.exportSvg();
    if (r.ok) {
      downloadText(`intermediate-t${r.t.toFixed(2)}.svg`, exportGlyphSvg(r.glyph, { scale: 1 }), 'image/svg+xml');
      h.showToast('已导出该 t 的真实曲线 SVG（仅合法 t 可导出）');
    }
  };

  return (
    <div>
      <div className="section-title">① 选择可执行示例母版</div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {SCENARIOS.map((s) => (
          <button
            key={s.id}
            className={session.scenarioId === s.id ? 'toggled' : ''}
            onClick={() => h.loadScenario(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="section-title">② 母版准入校验</div>
      <div className={`check-card ${report.ok ? 'pass' : 'fail'}`}>
        <h4>
          状态：
          {report.ok ? <span className="pill ok">准入通过，可配对</span> : <span className="pill err">拒绝配对</span>}
          <span style={{ marginLeft: 8, color: 'var(--muted)', fontSize: 12 }}>
            细 {session.light.contours.length} 轮廓 / 粗 {session.bold.contours.length} 轮廓
          </span>
        </h4>
        <table className="stat-table">
          <tbody>
            <tr>
              <th>嵌套深度</th>
              {report.depthGroups.map((g) => (
                <th key={g.depth}>深度 {g.depth}</th>
              ))}
            </tr>
            <tr>
              <th>细/粗轮廓数</th>
              {report.depthGroups.map((g) => (
                <td key={g.depth}>
                  {g.light.length}/{g.bold.length}
                </td>
              ))}
            </tr>
            <tr>
              <th>细段数</th>
              {report.depthGroups.map((g) => (
                <td key={g.depth}>[{g.light.map((l) => l.n).join(',')}]</td>
              ))}
            </tr>
            <tr>
              <th>粗段数</th>
              {report.depthGroups.map((g) => (
                <td key={g.depth}>[{g.bold.map((l) => l.n).join(',')}]</td>
              ))}
            </tr>
          </tbody>
        </table>
        {report.reasons.map((r, i) => (
          <div className="reason" key={i}>
            {r}
          </div>
        ))}
      </div>

      <div className="section-title">③ 设计者锁定（可锁轮廓与起点；撤销锁定见按钮）</div>
      <LockEditor
        report={report}
        locks={session.locks}
        reasons={h.lockReasons}
        onChange={h.setLocks}
        onUndo={h.undoLocks}
        canUndo={session.lockPast.length > 0}
      />

      <div className="section-title">④ 配对搜索（同层排列 × 循环起点，方向不倒转）</div>
      <div className="check-card pass">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            节点预算
            <input
              type="number"
              value={session.budgetLimit}
              style={{ width: 110, marginLeft: 6 }}
              onChange={(e) => h.setBudget(Number(e.target.value))}
            />
          </label>
          <button className="primary" onClick={h.runSearch} disabled={!report.ok || h.lockReasons.length > 0}>
            运行分支限界配对
          </button>
          {h.pendingSolution && (
            <button onClick={h.confirm} disabled={!h.pendingSolution.provenOptimal}>
              确认映射
            </button>
          )}
          {session.confirmed && (
            <button className="danger" onClick={h.clearConfirmation}>
              取消确认
            </button>
          )}
        </div>

        {h.pendingSolution && (
          <>
            <h4 style={{ marginTop: 10 }}>
              结论：
              {h.pendingSolution.provenOptimal ? (
                <span className="pill ok">已证全局最优</span>
              ) : (
                <span className="pill err">未证最优 · 禁止确认/发布</span>
              )}
              <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--muted)' }}>{h.pendingSolution.message}</span>
            </h4>
            <table className="stat-table">
              <tbody>
                <tr>
                  <th>细体轮廓</th>
                  <th>粗体轮廓</th>
                  <th>段数 n</th>
                  <th>起点位移 shift</th>
                  <th>该轮廓代价</th>
                </tr>
                {h.pendingSolution.matches.map((m) => (
                  <tr key={m.lightContourId}>
                    <td>{labelOf('light', m.lightContourId)}</td>
                    <td>{labelOf('bold', m.boldContourId)}</td>
                    <td>{m.n}</td>
                    <td>{m.shift}</td>
                    <td>{m.cost.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ marginTop: 6 }}>
              实际位移总代价：<b className="ok">{h.pendingSolution.totalCost.toFixed(4)}</b>（端点+控制点欧氏距离平方和）
            </div>
            {h.pendingStats && (
              <table className="stat-table" style={{ marginTop: 8 }}>
                <tbody>
                  <StatRow label="搜索模式" value={h.pendingStats.mode === 'branch-bound' ? '分支限界（下界剪枝）' : '穷举'} />
                  <StatRow label="展开节点数" value={h.pendingStats.expandedNodes} />
                  <StatRow label="下界剪枝节点" value={h.pendingStats.prunedNodes} />
                  <StatRow label="下界计算次数" value={h.pendingStats.lowerBoundEvals} />
                  <StatRow label="循环起点求值次数" value={h.pendingStats.rotationEvaluations} />
                  <StatRow label="候选轮廓对" value={h.pendingStats.candidatePairs} />
                  <StatRow label="完整解命中" value={h.pendingStats.completeSolutions} />
                  <StatRow label="记忆化命中" value={h.pendingStats.memoHits} />
                  <StatRow label="预算是否用尽" value={h.pendingStats.budgetExhausted ? '是（仅保留候选）' : '否'} />
                </tbody>
              </table>
            )}
          </>
        )}
      </div>

      <div className="section-title">⑤ 参数 t 插值（确认映射后可用）</div>
      <div className={`check-card ${session.confirmed ? 'pass' : 'fail'}`}>
        {!session.confirmed ? (
          <div style={{ color: 'var(--muted)' }}>映射尚未确认。预算用尽或未运行配对时，不能插值、不能导出。</div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={session.activeT}
                style={{ flex: 1 }}
                onChange={(e) => h.setT(Number(e.target.value))}
              />
              <b style={{ width: 56 }}>t={session.activeT.toFixed(2)}</b>
            </div>
            <div style={{ display: 'flex', gap: 12, marginTop: 10, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>母版叠加 + 对应线（随 t 联动高亮当前中间态）</div>
                <MasterOverlaySvg light={session.light} bold={session.bold} solution={session.confirmed} lines={h.correspondence} />
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>
                  中间轮廓 t={session.activeT.toFixed(2)}
                  {h.current.checking && <span className="pill warn" style={{ marginLeft: 6 }}>校验中…</span>}
                  {!h.current.checking && h.current.check && (
                    <span className={`pill ${h.current.check.ok ? 'ok' : 'err'}`} style={{ marginLeft: 6 }}>
                      {h.current.check.ok ? '本 t 合法' : '本 t 非法'}
                    </span>
                  )}
                </div>
                {h.current.glyph ? (
                  <GlyphSvg glyph={h.current.glyph.glyph} size={320} fill="#e2e8f0" showAdvance />
                ) : (
                  <div style={{ width: 320, height: 320 }} />
                )}
                {h.current.check?.reasons.map((r, i) => (
                  <div className="reason" key={i}>
                    {r}
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 12, marginTop: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>细体 t=0</div>
                <GlyphSvg glyph={session.light} size={96} fill="#60a5fa" />
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>中间 t</div>
                {h.current.glyph && <GlyphSvg glyph={h.current.glyph.glyph} size={96} />}
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>粗体 t=1</div>
                <GlyphSvg glyph={session.bold} size={96} fill="#f59e0b" />
              </div>
              <div style={{ flex: 1, minWidth: 240 }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>样句联动（按插值字宽推进）</div>
                {h.current.glyph && (
                  <SampleLine glyphs={[h.current.glyph.glyph, h.current.glyph.glyph]} text={`${h.current.glyph.glyph.name}${h.current.glyph.glyph.name}`} height={80} />
                )}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="section-title">⑥ 逐 t 验证簿（只登记实际计算过的 t）</div>
      <div className="check-card pass">
        {session.ledger.length === 0 ? (
          <div style={{ color: 'var(--muted)' }}>尚无已计算的 t。拖动滑杆触发校验；未计算的 t 不会被标成已验证。</div>
        ) : (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {session.ledger.map((e, i) => (
              <span key={i} className={`pill ${e.ok ? 'ok' : 'err'}`} title={e.reasons.join('；')}>
                t={e.t.toFixed(2)} {e.ok ? '✓' : '✗'}
              </span>
            ))}
          </div>
        )}
        <div style={{ marginTop: 8, fontSize: 12 }}>
          当前 t={session.activeT.toFixed(2)}：
          <span className={`pill ${h.exportPermission.ok ? 'ok' : 'err'}`}>
            {h.exportPermission.ok ? '可导出' : `不可导出：${h.exportPermission.reason}`}
          </span>
        </div>
        <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
          <button onClick={doExportSvg} disabled={!h.exportPermission.ok}>
            导出当前 t 的 SVG
          </button>
          <button onClick={h.exportJson}>导出会话 JSON</button>
          <button onClick={() => fileRef.current?.click()}>导入会话 JSON</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) h.importJson(f);
              e.target.value = '';
            }}
          />
        </div>
        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--muted)' }}>
          持久化：会话（母版/锁定/确认映射/验证簿）自动写入 IndexedDB 对象库 interpSessions，重开页面恢复。状态：
          {h.saveState === 'saved' ? '已落盘' : h.saveState === 'saving' ? '保存中…' : h.saveState === 'error' ? '失败' : '空闲'}
        </div>
      </div>
    </div>
  );
}
