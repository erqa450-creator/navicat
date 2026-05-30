import { create } from 'zustand';

export type TabKind =
  | 'object-list'
  | 'data-grid'
  | 'sql-editor'
  | 'table-designer'
  | 'view-designer'
  | 'function-designer'
  | 'er-diagram'
  | 'model'
  | 'report'
  | 'chart'
  | 'backup'
  | 'data-transfer'
  | 'data-sync'
  | 'structure-sync'
  | 'server-monitor'
  | 'user-management'
  | 'cli';

export interface WorkTab {
  key: string;
  title: string;
  kind: TabKind;
  connection?: string;
  database?: string;
  object?: string;
  /** 可选：在表设计器中预先聚焦的字段名（点击左侧字段节点时使用） */
  field?: string;
  closable?: boolean;
}

interface WorkspaceState {
  tabs: WorkTab[];
  activeKey: string;
  selectedNode?: { connection: string; database?: string; group?: string; object?: string };
  openTab: (tab: WorkTab) => void;
  closeTab: (key: string) => void;
  closeOthers: (key: string) => void;
  closeRight: (key: string) => void;
  closeAll: () => void;
  setActive: (key: string) => void;
  selectNode: (node: WorkspaceState['selectedNode']) => void;
}

const fallbackTab: WorkTab = { key: 'welcome', title: '欢迎', kind: 'object-list', closable: false };

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  tabs: [fallbackTab],
  activeKey: 'welcome',
  selectedNode: undefined,
  openTab: (tab) => {
    const { tabs } = get();
    const existing = tabs.find((t) => t.key === tab.key);
    if (existing) {
      // 已存在的 tab：更新 field 等可变属性，让"点击不同字段"能聚焦到对应字段
      const updated = tabs.map((t) =>
        t.key === tab.key
          ? { ...t, field: tab.field, title: tab.title ?? t.title }
          : t
      );
      set({ tabs: updated, activeKey: tab.key });
      return;
    }
    set({ tabs: [...tabs, { closable: true, ...tab }], activeKey: tab.key });
  },
  closeTab: (key) => {
    const { tabs, activeKey } = get();
    const next = tabs.filter((t) => t.key !== key);
    let nextActive = activeKey;
    if (activeKey === key) {
      const idx = tabs.findIndex((t) => t.key === key);
      nextActive = next[Math.max(0, idx - 1)]?.key ?? next[0]?.key ?? 'welcome';
    }
    set({ tabs: next.length ? next : [fallbackTab], activeKey: nextActive });
  },
  closeOthers: (key) => {
    const { tabs } = get();
    const kept = tabs.filter((t) => t.closable === false || t.key === key);
    set({ tabs: kept.length ? kept : [fallbackTab], activeKey: key });
  },
  closeRight: (key) => {
    const { tabs } = get();
    const idx = tabs.findIndex((t) => t.key === key);
    if (idx === -1) return;
    const kept = tabs.filter((t, i) => i <= idx || t.closable === false);
    set({ tabs: kept });
  },
  closeAll: () => set({ tabs: [fallbackTab], activeKey: 'welcome' }),
  setActive: (key) => set({ activeKey: key }),
  selectNode: (node) => set({ selectedNode: node })
}));
