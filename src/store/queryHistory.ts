/**
 * 查询历史记录 - 跨标签页共享，最多保留 200 条。
 * 持久化到 localStorage，便于刷新后仍可看。
 */
import { create } from 'zustand';

export interface QueryHistoryEntry {
  id: string;
  /** 时间戳（Date.now()） */
  ts: number;
  /** 连接名 */
  connection?: string;
  /** 数据库 / schema */
  database?: string;
  sql: string;
  durationMs: number;
  /** 'ok' 表示成功；非空字符串表示错误信息（首行） */
  status: 'ok' | 'error';
  errorMessage?: string;
  rowCount?: number;
  affectedRows?: number;
}

interface State {
  list: QueryHistoryEntry[];
  add: (entry: Omit<QueryHistoryEntry, 'id' | 'ts'>) => void;
  remove: (id: string) => void;
  clear: () => void;
}

const KEY = 'navicat.queryHistory';
const MAX = 200;

function loadInitial(): QueryHistoryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr.slice(0, MAX);
  } catch { /* ignore */ }
  return [];
}

function persist(list: QueryHistoryEntry[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); }
  catch { /* ignore quota errors */ }
}

export const useQueryHistory = create<State>((set, get) => ({
  list: loadInitial(),
  add: (entry) => {
    const next: QueryHistoryEntry = {
      ...entry,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      ts: Date.now()
    };
    const list = [next, ...get().list].slice(0, MAX);
    persist(list);
    set({ list });
  },
  remove: (id) => {
    const list = get().list.filter((e) => e.id !== id);
    persist(list);
    set({ list });
  },
  clear: () => {
    persist([]);
    set({ list: [] });
  }
}));
