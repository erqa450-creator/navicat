import { create } from 'zustand';
import { applyTokens, type ThemeMode } from '../theme/tokens';
import { loadJSON, saveJSON, debounce } from '../services/storageService';
import { useSettings } from './settings';

/**
 * 偏好设置（持久化到 userdata/preferences.json）。
 * 与运行时的 useSettings 解耦：useSettings 只持有"会话级"显隐 / 尺寸；
 * 偏好里的字段是用户长期偏好（编辑器、网格、外观、自动化、外部工具路径等）。
 *
 * 主题字段 mode 与 useSettings.theme 双向同步，避免两边漂移。
 */

export interface GeneralPrefs {
  language: 'zh-CN' | 'en' | 'ja';
  showWelcomeOnStartup: boolean;
  autoCheckUpdate: boolean;
  useSystemTitleBar: boolean;
}

export interface EditorPrefs {
  fontFamily: string;
  fontSize: number;
  tabSize: number;
  autoCompletion: boolean;
  showLineNumbers: boolean;
  wordWrap: boolean;
}

export interface RecordsPrefs {
  /** 默认每页行数 */
  pageSize: number;
  /** 自动刷新间隔（秒），0 = 关闭 */
  autoRefreshSec: number;
  /** 编辑保存时弹出确认 */
  confirmEdit: boolean;
}

export interface ThemePrefs {
  mode: ThemeMode | 'auto';
  primaryColor: string;
}

export interface AutoSavePrefs {
  /** 自动保存间隔（秒），0 = 关闭；适用于查询编辑器 / 模型 */
  intervalSec: number;
}

export interface EnvPrefs {
  /** 外部工具路径，启动 CLI / 命令行界面时使用 */
  mysqlPath: string;
  pgPath: string;
}

export interface ShortcutPrefs {
  /** 一组可自定义的快捷键 ID → 组合键字符串（仅展示用，监听仍走 useGlobalShortcuts 默认） */
  bindings: Record<string, string>;
}

export interface Preferences {
  general: GeneralPrefs;
  editor: EditorPrefs;
  records: RecordsPrefs;
  theme: ThemePrefs;
  autosave: AutoSavePrefs;
  env: EnvPrefs;
  shortcut: ShortcutPrefs;
}

export const DEFAULT_PREFS: Preferences = {
  general: {
    language: 'zh-CN',
    showWelcomeOnStartup: true,
    autoCheckUpdate: true,
    useSystemTitleBar: false
  },
  editor: {
    fontFamily: 'Consolas, "Cascadia Mono", monospace',
    fontSize: 13,
    tabSize: 2,
    autoCompletion: true,
    showLineNumbers: true,
    wordWrap: true
  },
  records: {
    pageSize: 200,
    autoRefreshSec: 0,
    confirmEdit: true
  },
  theme: {
    mode: 'light',
    primaryColor: '#1f6feb'
  },
  autosave: {
    intervalSec: 60
  },
  env: {
    mysqlPath: '',
    pgPath: ''
  },
  shortcut: {
    bindings: {
      'query.run': 'F9',
      'query.runAll': 'Ctrl+Shift+Enter',
      'query.runSelection': 'Ctrl+Enter',
      'query.stop': 'Ctrl+Shift+C',
      'query.new': 'Ctrl+Q',
      'tab.close': 'Ctrl+W',
      'tab.next': 'Ctrl+Tab',
      'tab.prev': 'Ctrl+Shift+Tab',
      'connection.refresh': 'F5',
      'cli.open': 'F6',
      'sidebar.toggle': 'F10',
      'preferences.open': 'Ctrl+,'
    }
  }
};

interface PreferencesState extends Preferences {
  hydrated: boolean;
  hydrate: () => Promise<void>;
  /** 部分更新；浅合并到对应 section */
  update: <K extends keyof Preferences>(section: K, patch: Partial<Preferences[K]>) => void;
  /** 用整组替换某 section（较少用） */
  set: <K extends keyof Preferences>(section: K, value: Preferences[K]) => void;
  /** 把所有偏好恢复为默认值 */
  reset: () => void;
}

const FILE_KEY = 'preferences';

const persistDebounced = debounce((data: Preferences) => {
  saveJSON(FILE_KEY, data);
}, 250);

function snapshot(s: Preferences): Preferences {
  return {
    general: { ...s.general },
    editor: { ...s.editor },
    records: { ...s.records },
    theme: { ...s.theme },
    autosave: { ...s.autosave },
    env: { ...s.env },
    shortcut: { ...s.shortcut, bindings: { ...s.shortcut.bindings } }
  };
}

function mergeWithDefaults(loaded: Partial<Preferences> | null): Preferences {
  if (!loaded) return snapshot(DEFAULT_PREFS);
  return {
    general: { ...DEFAULT_PREFS.general, ...(loaded.general ?? {}) },
    editor: { ...DEFAULT_PREFS.editor, ...(loaded.editor ?? {}) },
    records: { ...DEFAULT_PREFS.records, ...(loaded.records ?? {}) },
    theme: { ...DEFAULT_PREFS.theme, ...(loaded.theme ?? {}) },
    autosave: { ...DEFAULT_PREFS.autosave, ...(loaded.autosave ?? {}) },
    env: { ...DEFAULT_PREFS.env, ...(loaded.env ?? {}) },
    shortcut: {
      bindings: { ...DEFAULT_PREFS.shortcut.bindings, ...(loaded.shortcut?.bindings ?? {}) }
    }
  };
}

function applyPrefsThemeToDom(theme: ThemePrefs) {
  const mode: ThemeMode = theme.mode === 'auto'
    ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme.mode;
  applyTokens(mode);
  // 同步到 useSettings.theme，让 Monaco / StatusBar / 主题感知组件统一读取
  try {
    const cur = useSettings.getState();
    if (cur.theme !== mode && typeof cur.setTheme === 'function') cur.setTheme(mode);
  } catch { /* useSettings 尚未就绪时忽略 */ }
  // 主色调通过 CSS 变量直接生效，方便跨组件读取
  try { document.documentElement.style.setProperty('--nv-brand', theme.primaryColor); } catch { /* ignore */ }
}

export const usePreferences = create<PreferencesState>((set, get) => ({
  ...snapshot(DEFAULT_PREFS),
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    const data = await loadJSON<Partial<Preferences> | null>(FILE_KEY, null);
    const merged = mergeWithDefaults(data);
    applyPrefsThemeToDom(merged.theme);
    set({ ...merged, hydrated: true });
  },

  update: (section, patch) => {
    const cur = get()[section];
    const next = { ...(cur as object), ...(patch as object) } as Preferences[typeof section];
    set({ [section]: next } as any);
    if (section === 'theme') applyPrefsThemeToDom(next as ThemePrefs);
    persistDebounced(snapshot(get()));
  },

  set: (section, value) => {
    set({ [section]: value } as any);
    if (section === 'theme') applyPrefsThemeToDom(value as ThemePrefs);
    persistDebounced(snapshot(get()));
  },

  reset: () => {
    const fresh = snapshot(DEFAULT_PREFS);
    applyPrefsThemeToDom(fresh.theme);
    set({ ...fresh });
    persistDebounced(fresh);
  }
}));

/**
 * 监听系统主题变化（仅在 mode === 'auto' 时生效）。
 * 不在 store 内调用，避免 SSR / 测试环境出错。
 */
export function bindAutoThemeListener(): () => void {
  if (!window.matchMedia) return () => undefined;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    const t = usePreferences.getState().theme;
    if (t.mode === 'auto') applyPrefsThemeToDom(t);
  };
  mq.addEventListener?.('change', handler);
  return () => mq.removeEventListener?.('change', handler);
}
