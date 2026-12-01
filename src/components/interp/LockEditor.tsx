/**
 * LockEditor.tsx —— 设计者锁定轮廓对应与起点位移。
 *
 * 只在同一嵌套深度内选择（孔只在已配对父轮廓的子集合内排列）；
 * 可只锁轮廓（起点仍自动循环）或连起点位移一起锁。
 * 锁错孔/跨层/段数不等的原因由 admission.validateLocks 给出并即时显示。
 */

import type { AdmissionReport } from '../../core/interp/admission';
import type { LockedPair } from '../../core/interp/types';

function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 10)}…` : id;
}

export default function LockEditor({
  report,
  locks,
  reasons,
  onChange,
  onUndo,
  canUndo,
}: {
  report: AdmissionReport;
  locks: LockedPair[];
  reasons: string[];
  onChange: (locks: LockedPair[]) => void;
  onUndo: () => void;
  canUndo: boolean;
}) {
  const usedLight = new Set(locks.map((l) => l.lightContourId));
  const usedBold = new Set(locks.map((l) => l.boldContourId));

  const update = (idx: number, patch: Partial<LockedPair>) => {
    onChange(locks.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };
  const remove = (idx: number) => onChange(locks.filter((_, i) => i !== idx));
  const add = () => {
    const group = report.depthGroups[0];
    if (!group || group.light.length === 0) return;
    const freeLight = group.light.find((l) => !usedLight.has(l.contourId));
    const freeBold = group.bold.find((b) => !usedBold.has(b.contourId));
    if (!freeLight || !freeBold) return;
    onChange([...locks, { lightContourId: freeLight.contourId, boldContourId: freeBold.contourId, shift: null }]);
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ color: 'var(--muted)', fontSize: 12 }}>
          已锁 {locks.length} 对（锁定变更会使已确认映射与验证簿失效）
        </span>
        <span style={{ display: 'flex', gap: 6 }}>
          <button onClick={add} disabled={!report.ok}>
            + 锁定一对
          </button>
          <button onClick={onUndo} disabled={!canUndo}>
            撤销锁定
          </button>
        </span>
      </div>

      {locks.map((lock, idx) => {
        const group = report.depthGroups.find((g) => g.light.some((l) => l.contourId === lock.lightContourId));
        const lightLoop = group?.light.find((l) => l.contourId === lock.lightContourId);
        return (
          <div key={idx} className="check-card" style={{ padding: 8, marginBottom: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr auto', gap: 6, alignItems: 'center' }}>
              <select value={lock.lightContourId} onChange={(e) => update(idx, { lightContourId: e.target.value })}>
                {report.depthGroups.map((g) =>
                  g.light.map((l, i) => (
                    <option key={l.contourId} value={l.contourId}>
                      细 深{g.depth}.{i} {shortId(l.contourId)}（{l.n}段）
                    </option>
                  )),
                )}
              </select>
              <span>↔</span>
              <select value={lock.boldContourId} onChange={(e) => update(idx, { boldContourId: e.target.value, shift: null })}>
                {report.depthGroups.map((g) =>
                  g.bold.map((b, j) => (
                    <option key={b.contourId} value={b.contourId}>
                      粗 深{g.depth}.{j} {shortId(b.contourId)}（{b.n}段）
                    </option>
                  )),
                )}
              </select>
              <button className="danger" onClick={() => remove(idx)}>
                删
              </button>
            </div>
            <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
              <label style={{ color: 'var(--muted)', fontSize: 11 }}>起点位移</label>
              <select
                value={lock.shift === null ? 'auto' : String(lock.shift)}
                onChange={(e) => update(idx, { shift: e.target.value === 'auto' ? null : Number(e.target.value) })}
              >
                <option value="auto">自动（参与循环搜索）</option>
                {Array.from({ length: lightLoop?.n ?? 0 }, (_, k) => (
                  <option key={k} value={k}>
                    锁定 shift={k}
                  </option>
                ))}
              </select>
            </div>
          </div>
        );
      })}

      {reasons.length > 0 && (
        <div className="check-card fail" style={{ padding: 8 }}>
          {reasons.map((r, i) => (
            <div className="reason" key={i}>
              {r}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
