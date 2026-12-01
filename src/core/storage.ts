/**
 * storage.ts —— IndexedDB 持久化。
 *
 * 库名 glyph-workbench，对象库 projects（keyPath=id）。
 * 整个工程（含已确认字形、点表、段 id、度量、版本号）结构化克隆落盘，
 * 重新打开后曲线与填充结果不发生任何改变。
 */

import type { Project } from './project';
import type { SessionSnapshot } from './interp/session';

const DB_NAME = 'glyph-workbench';
const DB_VERSION = 2;
const STORE = 'projects';
const INTERP_STORE = 'interpSessions';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
      // v2：双母版插值会话库（旧库 v1 平滑升级，工程数据不动）
      if (!db.objectStoreNames.contains(INTERP_STORE)) {
        db.createObjectStore(INTERP_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>, storeName = STORE): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(storeName, mode);
        const req = run(t.objectStore(storeName));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function saveProject(project: Project): Promise<void> {
  const record: Project = { ...project, updatedAt: Date.now() };
  await tx('readwrite', (s) => s.put(record));
}

export async function loadAllProjects(): Promise<Project[]> {
  return tx('readonly', (s) => s.getAll() as IDBRequest<Project[]>);
}

export async function loadProject(id: string): Promise<Project | undefined> {
  return tx('readonly', (s) => s.get(id) as IDBRequest<Project | undefined>);
}

export async function deleteProject(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

/** 工程文件导出为 JSON（含格式版本，供印刷方/再编辑使用） */
export function projectToJson(project: Project): string {
  return JSON.stringify({ kind: 'glyph-workbench-project', ...project }, null, 2);
}

/** 工程文件导入（做最基本的结构校验） */
export function projectFromJson(text: string): Project {
  const data = JSON.parse(text) as Project & { kind?: string };
  if (!data.id || !Array.isArray(data.glyphs)) {
    throw new Error('不是有效的字形工作台工程文件');
  }
  return {
    id: data.id,
    name: data.name ?? '导入的工程',
    glyphs: data.glyphs,
    formatVersion: data.formatVersion ?? 1,
    updatedAt: data.updatedAt ?? Date.now(),
  };
}

// ===== 双母版插值会话持久化（独立对象库，JSON 安全结构） =====

export async function saveInterpSession(snap: SessionSnapshot): Promise<void> {
  await tx('readwrite', (s) => s.put(snap), INTERP_STORE);
}

export async function loadInterpSessions(): Promise<SessionSnapshot[]> {
  return tx('readonly', (s) => s.getAll() as IDBRequest<SessionSnapshot[]>, INTERP_STORE);
}

export async function loadInterpSession(id: string): Promise<SessionSnapshot | undefined> {
  return tx('readonly', (s) => s.get(id) as IDBRequest<SessionSnapshot | undefined>, INTERP_STORE);
}

export async function deleteInterpSession(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id), INTERP_STORE);
}

/** 会话快照导出为 JSON（含母版几何、锁定、已确认映射与验证簿） */
export function interpSessionToJson(snap: SessionSnapshot): string {
  return JSON.stringify({ kind: 'glyph-workbench-interp-session', ...snap }, null, 2);
}

/** 会话快照导入（结构校验） */
export function interpSessionFromJson(text: string): SessionSnapshot {
  const data = JSON.parse(text) as SessionSnapshot & { kind?: string };
  if (!data.id || !data.light || !data.bold || !Array.isArray(data.light.contours)) {
    throw new Error('不是有效的插值会话文件');
  }
  return {
    id: data.id,
    name: data.name ?? '导入的插值会话',
    scenarioId: data.scenarioId ?? 'custom',
    light: data.light,
    bold: data.bold,
    locks: Array.isArray(data.locks) ? data.locks : [],
    lockPast: Array.isArray(data.lockPast) ? data.lockPast : [],
    budgetLimit: typeof data.budgetLimit === 'number' ? data.budgetLimit : 200000,
    confirmed: data.confirmed ?? null,
    confirmedKey: data.confirmedKey ?? null,
    ledger: Array.isArray(data.ledger) ? data.ledger : [],
    activeT: typeof data.activeT === 'number' ? data.activeT : 0.5,
    updatedAt: data.updatedAt ?? Date.now(),
  };
}
