import { create } from 'zustand';
import { loadJSON, saveJSON, debounce } from '../services/storageService';

export interface SavedQuery {
  id: string;
  name: string;
  /** 关联的连接名（可选） */
  connection?: string;
  /** 关联的库名（可选） */
  database?: string;
  /** SQL 内容 */
  content: string;
  /** ISO 字符串 */
  createdAt: string;
  updatedAt: string;
}

interface SavedQueriesState {
  list: SavedQuery[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  save: (q: Omit<SavedQuery, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => SavedQuery;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  get: (id: string) => SavedQuery | undefined;
  /** 名称是否已经被使用（同名禁止保存）*/
  hasName: (name: string, excludeId?: string) => boolean;
}

const FILE_KEY = 'queries';

const persist = debounce((list: SavedQuery[]) => {
  saveJSON(FILE_KEY, list);
}, 250);

function genId(): string {
  return 'q_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export const useSavedQueries = create<SavedQueriesState>((set, get) => ({
  list: [],
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const data = await loadJSON<SavedQuery[]>(FILE_KEY, []);
    set({ list: Array.isArray(data) ? data : [], hydrated: true });
  },
  save: ({ id, name, connection, database, content }) => {
    const cur = get().list;
    const now = new Date().toISOString();
    if (id) {
      const idx = cur.findIndex((q) => q.id === id);
      if (idx >= 0) {
        const updated: SavedQuery = { ...cur[idx], name, connection, database, content, updatedAt: now };
        const next = cur.slice();
        next[idx] = updated;
        set({ list: next });
        persist(next);
        return updated;
      }
    }
    const created: SavedQuery = {
      id: genId(),
      name,
      connection,
      database,
      content,
      createdAt: now,
      updatedAt: now
    };
    const next = [...cur, created];
    set({ list: next });
    persist(next);
    return created;
  },
  rename: (id, name) => {
    const cur = get().list;
    const next = cur.map((q) => (q.id === id ? { ...q, name, updatedAt: new Date().toISOString() } : q));
    set({ list: next });
    persist(next);
  },
  remove: (id) => {
    const next = get().list.filter((q) => q.id !== id);
    set({ list: next });
    persist(next);
  },
  get: (id) => get().list.find((q) => q.id === id),
  hasName: (name, excludeId) =>
    get().list.some((q) => q.name === name && q.id !== excludeId)
}));
