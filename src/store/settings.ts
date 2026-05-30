import { create } from 'zustand';
import type { ThemeMode } from '../theme/tokens';
import { applyTokens } from '../theme/tokens';
import { loadJSON, saveJSON, debounce } from '../services/storageService';

interface PanelSizes {
  sidebar: number;
  inspector: number;
}

interface PersistedSettings {
  theme: ThemeMode;
  showSidebar: boolean;
  showInspector: boolean;
  sizes: PanelSizes;
}

interface SettingsState extends PersistedSettings {
  hydrated: boolean;
  hydrate: () => Promise<void>;
  setTheme: (m: ThemeMode) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
  setSize: (key: keyof PanelSizes, v: number) => void;
}

const initialTheme: ThemeMode = 'light';
applyTokens(initialTheme);

const FILE_KEY = 'settings';

const persistDebounced = debounce((data: PersistedSettings) => {
  saveJSON(FILE_KEY, data);
}, 250);

function snapshot(s: PersistedSettings): PersistedSettings {
  return {
    theme: s.theme,
    showSidebar: s.showSidebar,
    showInspector: s.showInspector,
    sizes: { ...s.sizes }
  };
}

export const useSettings = create<SettingsState>((set, get) => ({
  theme: initialTheme,
  showSidebar: true,
  showInspector: true,
  sizes: { sidebar: 220, inspector: 260 },
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    const data = await loadJSON<PersistedSettings | null>(FILE_KEY, null);
    if (data) {
      const next: PersistedSettings = {
        theme: data.theme === 'dark' ? 'dark' : 'light',
        showSidebar: typeof data.showSidebar === 'boolean' ? data.showSidebar : true,
        showInspector: typeof data.showInspector === 'boolean' ? data.showInspector : true,
        sizes: {
          sidebar: clamp(data.sizes?.sidebar ?? 220, 180, 520),
          inspector: clamp(data.sizes?.inspector ?? 260, 200, 520)
        }
      };
      applyTokens(next.theme);
      set({ ...next, hydrated: true });
      return;
    }
    set({ hydrated: true });
  },

  setTheme: (m) => {
    applyTokens(m);
    set({ theme: m });
    persistDebounced(snapshot(get()));
  },
  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'light' ? 'dark' : 'light';
    applyTokens(next);
    set({ theme: next });
    persistDebounced(snapshot(get()));
  },
  toggleSidebar: () => {
    set({ showSidebar: !get().showSidebar });
    persistDebounced(snapshot(get()));
  },
  toggleInspector: () => {
    set({ showInspector: !get().showInspector });
    persistDebounced(snapshot(get()));
  },
  setSize: (key, v) => {
    set({ sizes: { ...get().sizes, [key]: v } });
    persistDebounced(snapshot(get()));
  }
}));

function clamp(v: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return min;
  return Math.min(Math.max(v, min), max);
}
