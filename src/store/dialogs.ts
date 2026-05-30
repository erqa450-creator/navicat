import { create } from 'zustand';

export type GlobalDialog =
  | { kind: 'new-database'; connection?: string }
  | { kind: 'edit-database'; connection?: string; database?: string }
  | { kind: 'dump-sql'; connection?: string; database?: string }
  | { kind: 'run-sql-file'; connection?: string; database?: string }
  | { kind: 'export-wizard'; connection?: string; database?: string }
  | { kind: 'import-wizard'; connection?: string; database?: string }
  | { kind: 'search-in-database'; connection?: string; database?: string }
  | { kind: 'table-maintenance'; connection?: string; database?: string; table?: string }
  | { kind: 'data-generate'; connection?: string; database?: string; table?: string }
  | { kind: 'group-manage' }
  | { kind: 'save-as'; title: string; label?: string; placeholder?: string; initial?: string; onConfirm: (v: string) => void }
  | null;

interface DialogStore {
  current: GlobalDialog;
  open: (d: NonNullable<GlobalDialog>) => void;
  close: () => void;
}

export const useDialogs = create<DialogStore>((set) => ({
  current: null,
  open: (d) => set({ current: d }),
  close: () => set({ current: null })
}));
