import { create } from 'zustand';

/**
 * 连接分组 (group) 状态。
 *
 * - 持久化在 localStorage（不需要走 IPC，与 settings/queries 隔离）。
 * - 提供"按组聚合连接"的纯函数 helper，给侧边栏直接消费。
 *
 * 数据形态：
 *   groups: 组名按顺序保存
 *   assign: 连接名 → 所属组名；不在 assign 中即视为"未分组"。
 */

const KEY = 'navicat_conn_groups';

export const UNGROUPED = '__ungrouped__';

interface GroupsState {
  groups: string[];
  /** 连接 -> 组名 映射 */
  assign: Record<string, string>;

  addGroup: (name: string) => void;
  renameGroup: (old: string, neu: string) => void;
  removeGroup: (name: string) => void;
  reorderGroups: (next: string[]) => void;
  /** 把连接放进组；group 为 null 等同于"移出所有组" */
  assignConnection: (conn: string, group: string | null) => void;
  /** 批量分配 */
  assignMany: (assignments: { conn: string; group: string | null }[]) => void;
}

function load(): { groups: string[]; assign: Record<string, string> } {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const data = JSON.parse(raw);
      return {
        groups: Array.isArray(data?.groups) ? data.groups : [],
        assign: data?.assign && typeof data.assign === 'object' ? data.assign : {}
      };
    }
  } catch { /* ignore */ }
  return { groups: [], assign: {} };
}

function save(s: Pick<GroupsState, 'groups' | 'assign'>) {
  try { localStorage.setItem(KEY, JSON.stringify({ groups: s.groups, assign: s.assign })); } catch { /* ignore */ }
}

const initial = load();

export const useGroups = create<GroupsState>((set, get) => ({
  groups: initial.groups,
  assign: initial.assign,

  addGroup: (name) => {
    const trimmed = name.trim();
    if (!trimmed || get().groups.includes(trimmed)) return;
    const next = [...get().groups, trimmed];
    save({ groups: next, assign: get().assign });
    set({ groups: next });
  },
  renameGroup: (oldName, newName) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    if (oldName === trimmed) return;
    if (get().groups.includes(trimmed)) return; // 防重名
    const groups = get().groups.map((g) => g === oldName ? trimmed : g);
    const assign: Record<string, string> = { ...get().assign };
    Object.entries(assign).forEach(([k, v]) => { if (v === oldName) assign[k] = trimmed; });
    save({ groups, assign });
    set({ groups, assign });
  },
  removeGroup: (name) => {
    const groups = get().groups.filter((g) => g !== name);
    const assign = { ...get().assign };
    Object.entries(assign).forEach(([k, v]) => { if (v === name) delete assign[k]; });
    save({ groups, assign });
    set({ groups, assign });
  },
  reorderGroups: (next) => {
    const set0 = new Set(get().groups);
    const valid = next.filter((g) => set0.has(g));
    if (valid.length !== get().groups.length) return;
    save({ groups: valid, assign: get().assign });
    set({ groups: valid });
  },
  assignConnection: (conn, group) => {
    const assign = { ...get().assign };
    if (group === null) delete assign[conn];
    else assign[conn] = group;
    save({ groups: get().groups, assign });
    set({ assign });
  },
  assignMany: (assignments) => {
    const assign = { ...get().assign };
    for (const a of assignments) {
      if (a.group === null) delete assign[a.conn];
      else assign[a.conn] = a.group;
    }
    save({ groups: get().groups, assign });
    set({ assign });
  }
}));

/**
 * 把一组连接按 store 的 group 信息聚合。返回顺序：
 *   1) 按 useGroups.groups 顺序
 *   2) 末尾追加 "未分组" 桶（如果有）
 * 若都没分组，返回单一桶 [{ name: UNGROUPED, connections }]。
 */
export function groupConnections<T extends { name: string }>(
  connections: T[],
  state: { groups: string[]; assign: Record<string, string> }
): { name: string; isUngrouped: boolean; connections: T[] }[] {
  const buckets = new Map<string, T[]>();
  for (const g of state.groups) buckets.set(g, []);
  const ungrouped: T[] = [];
  for (const c of connections) {
    const g = state.assign[c.name];
    if (g && buckets.has(g)) buckets.get(g)!.push(c);
    else ungrouped.push(c);
  }
  const out: { name: string; isUngrouped: boolean; connections: T[] }[] = [];
  for (const g of state.groups) {
    out.push({ name: g, isUngrouped: false, connections: buckets.get(g) ?? [] });
  }
  if (ungrouped.length > 0 || state.groups.length === 0) {
    out.push({ name: '未分组', isUngrouped: true, connections: ungrouped });
  }
  return out;
}
