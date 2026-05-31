import { create } from 'zustand';
import type { MockConnection } from '../data/mockConnections';
import {
  listDatabases as svcListDatabases,
  listTables as svcListTables,
  getTableColumns as svcGetTableColumns,
  getTableData as svcGetTableData,
  listViews as svcListViews,
  listFunctions as svcListFunctions,
  openConnectionRemote,
  closeConnectionRemote,
  RemoteColumn,
  RemoteTableMeta,
  RemoteDataPage
} from '../services/dbService';
import { loadConnections, saveConnections, debounce } from '../services/storageService';
import { normalizeRuntimeType } from '../data/dbTypes';

/**
 * 连接信息（含真实凭证，主进程会用来建池）。
 * 注意：密码只存在内存中，刷新页面后丢失（这是渲染端 store，不持久化）。
 */
export interface ConnectionInfo {
  name: string;
  type: MockConnection['type'];
  host: string;
  port: number;
  user: string;
  password: string;
  /** 数据库名 / SQLite 文件路径 / Mongo 默认库 */
  database?: string;
  /** 驱动级高级连接选项 */
  advanced?: {
    settingsLocation?: string;
    clientCharset?: string;
    autoConnect?: boolean;
    keepAliveEnabled?: boolean;
    keepAliveSeconds?: number;
    sessionLimitEnabled?: boolean;
    sessionLimit?: number;
    clientDriver?: 'default';
    connectTimeoutEnabled?: boolean;
    connectTimeoutSeconds?: number;
    readTimeoutEnabled?: boolean;
    readTimeoutSeconds?: number;
    writeTimeoutEnabled?: boolean;
    writeTimeoutSeconds?: number;
    compress?: boolean;
    socketEnabled?: boolean;
    socketPath?: string;
    compatibilityMode?: 'default';
    role?: 'default' | 'SYSDBA' | 'SYSOPER' | 'SYSASM' | 'SYSBACKUP' | 'SYSDG' | 'SYSKM' | 'SYSRAC';
    osAuthentication?: boolean;
  };
  /** SSL/TLS 选项 */
  ssl?: {
    enabled: boolean;
    key?: string;
    cert?: string;
    ca?: string;
    rejectUnauthorized?: boolean;
    servername?: string;
  };
  /** SSH 隧道 */
  ssh?: {
    enabled: boolean;
    host: string;
    port: number;
    user: string;
    timeoutSeconds?: number;
    password?: string;
    privateKeyFile?: string;
    privateKeyText?: string;
    passphrase?: string;
    authMethod?: 'password' | 'privateKeyFile' | 'privateKeyText';
  };
  /** HTTP/HTTPS 选项 */
  http?: {
    https?: boolean;
    pathPrefix?: string;
    headers?: Record<string, string>;
  };
  status: 'connected' | 'disconnected';
}

export type LoadState = 'unloaded' | 'loading' | 'loaded' | 'error';

interface DbCache {
  state: LoadState;
  error?: string;
  databases: string[];
  tablesByDb: Record<string, { state: LoadState; error?: string; tables: RemoteTableMeta[] }>;
  viewsByDb: Record<string, { state: LoadState; error?: string; views: string[] }>;
  funcsByDb: Record<string, { state: LoadState; error?: string; functions: string[]; procedures: string[] }>;
  columnsByTable: Record<string, { state: LoadState; error?: string; columns: RemoteColumn[] }>;
  dataByTable: Record<string, { state: LoadState; error?: string; page: number; pageSize: number; rows: Record<string, unknown>[]; total: number }>;
}

interface ConnectionsState {
  connections: ConnectionInfo[];
  opened: Set<string>;
  cache: Record<string, DbCache>;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  addConnection: (conn: ConnectionInfo) => void;
  removeConnection: (name: string) => Promise<void>;
  toggleStatus: (name: string) => void;

  /** 打开连接：调用主进程建池，然后拉数据库列表 */
  openConnection: (name: string) => Promise<void>;
  closeConnection: (name: string) => Promise<void>;
  handleRemoteDisconnect: (name: string) => void;

  loadTables: (conn: string, db: string) => Promise<void>;
  loadViews: (conn: string, db: string) => Promise<void>;
  loadFunctions: (conn: string, db: string) => Promise<void>;
  loadColumns: (conn: string, db: string, table: string) => Promise<void>;
  loadTableData: (conn: string, db: string, table: string, page: number, pageSize: number) => Promise<void>;
  refreshConnection: (name: string) => Promise<void>;
  /** 关闭所有已打开的连接 */
  closeAllConnections: () => Promise<void>;
  /** 刷新所有已打开的连接 */
  refreshAllConnections: () => Promise<void>;
}

function emptyCache(): DbCache {
  return {
    state: 'unloaded',
    databases: [],
    tablesByDb: {},
    viewsByDb: {},
    funcsByDb: {},
    columnsByTable: {},
    dataByTable: {}
  };
}

function looksLikePem(v: unknown): v is string {
  return typeof v === 'string' && /-----BEGIN [A-Z ]+-----/.test(v);
}

function toPositiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function normalizeAdvanced(raw: any): ConnectionInfo['advanced'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  return {
    settingsLocation: typeof raw.settingsLocation === 'string' ? raw.settingsLocation : '',
    clientCharset: typeof raw.clientCharset === 'string' && raw.clientCharset.trim() ? raw.clientCharset : 'auto',
    autoConnect: raw.autoConnect === true,
    keepAliveEnabled: raw.keepAliveEnabled === true,
    keepAliveSeconds: toPositiveInt(raw.keepAliveSeconds, 240),
    sessionLimitEnabled: raw.sessionLimitEnabled === true,
    sessionLimit: toPositiveInt(raw.sessionLimit, 10),
    clientDriver: 'default',
    connectTimeoutEnabled: raw.connectTimeoutEnabled !== false,
    connectTimeoutSeconds: toPositiveInt(raw.connectTimeoutSeconds, 30),
    readTimeoutEnabled: raw.readTimeoutEnabled === true,
    readTimeoutSeconds: toPositiveInt(raw.readTimeoutSeconds, 30),
    writeTimeoutEnabled: raw.writeTimeoutEnabled !== false,
    writeTimeoutSeconds: toPositiveInt(raw.writeTimeoutSeconds, 30),
    compress: raw.compress === true,
    socketEnabled: raw.socketEnabled === true,
    socketPath: typeof raw.socketPath === 'string' ? raw.socketPath : '',
    compatibilityMode: 'default',
    role: typeof raw.role === 'string' ? raw.role : 'default',
    osAuthentication: raw.osAuthentication === true
  };
}

function normalizeSsh(raw: any): ConnectionInfo['ssh'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const legacyKey = typeof raw.privateKey === 'string' ? raw.privateKey : undefined;
  let authMethod: NonNullable<ConnectionInfo['ssh']>['authMethod'] = 'password';
  let privateKeyFile: string | undefined;
  let privateKeyText: string | undefined;

  if (raw.authMethod === 'privateKeyFile' || typeof raw.privateKeyFile === 'string') {
    authMethod = 'privateKeyFile';
    privateKeyFile = typeof raw.privateKeyFile === 'string' ? raw.privateKeyFile : undefined;
  } else if (raw.authMethod === 'privateKeyText' || typeof raw.privateKeyText === 'string') {
    authMethod = 'privateKeyText';
    privateKeyText = typeof raw.privateKeyText === 'string' ? raw.privateKeyText : undefined;
  } else if (raw.authMethod === 'key' || legacyKey) {
    authMethod = looksLikePem(legacyKey) ? 'privateKeyText' : 'privateKeyFile';
    if (authMethod === 'privateKeyText') privateKeyText = legacyKey;
    else privateKeyFile = legacyKey;
  }

  return {
    enabled: raw.enabled !== false,
    host: String(raw.host ?? ''),
    port: Number(raw.port ?? 22) || 22,
    user: String(raw.user ?? ''),
    timeoutSeconds: Number(raw.timeoutSeconds ?? 10) || 10,
    password: typeof raw.password === 'string' ? raw.password : undefined,
    privateKeyFile,
    privateKeyText,
    passphrase: typeof raw.passphrase === 'string' ? raw.passphrase : undefined,
    authMethod
  };
}

/** 把 ConnectionInfo[] 转成可持久化的纯 JSON。status / 缓存等运行态字段不存。 */
function toPersistable(list: ConnectionInfo[]): any[] {
  return list.map((c) => ({
    name: c.name,
    type: c.type,
    host: c.host,
    port: c.port,
    user: c.user,
    password: c.password ?? '',
    database: c.database ?? '',
    advanced: c.advanced,
    ssl: c.ssl,
    ssh: c.ssh,
    http: c.http
  }));
}

const persistConnections = debounce((list: ConnectionInfo[]) => {
  saveConnections(toPersistable(list));
}, 250);

export const useConnections = create<ConnectionsState>((set, get) => ({
  connections: [],
  opened: new Set<string>(),
  cache: {},
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    const raw = await loadConnections<any[]>([]);
    if (Array.isArray(raw) && raw.length > 0) {
      const seen = new Set<string>();
      const restored: ConnectionInfo[] = [];
      for (const r of raw) {
        if (!r || typeof r.name !== 'string') continue;
        const name = String(r.name).trim();
        if (!name || seen.has(name)) continue;
        // 严格规范化 type：识别不出来的连接直接丢弃，
        // 而不是悄悄回退到 MySQL（旧版本"Microsoft SQL Server"曾导致这个问题）。
        const normalized = normalizeRuntimeType(typeof r.type === 'string' ? r.type : null);
        if (!normalized) {
          // eslint-disable-next-line no-console
          console.warn(`[connections] 丢弃未识别类型的连接 "${name}": type=${r.type}`);
          continue;
        }
        seen.add(name);
        restored.push({
          name,
          type: normalized as ConnectionInfo['type'],
          host: String(r.host ?? 'localhost'),
          port: Number(r.port ?? 3306) || 3306,
          user: String(r.user ?? 'root'),
          password: typeof r.password === 'string' ? r.password : '',
          database: typeof r.database === 'string' ? r.database : '',
          advanced: normalizeAdvanced(r.advanced),
          ssl: r.ssl && typeof r.ssl === 'object' ? r.ssl : undefined,
          ssh: normalizeSsh(r.ssh),
          http: r.http && typeof r.http === 'object' ? r.http : undefined,
          status: 'disconnected' as const
        });
      }
      const cache: Record<string, DbCache> = {};
      for (const c of restored) cache[c.name] = emptyCache();
      set({ connections: restored, cache, hydrated: true });
      const autoConnectTargets = restored.filter((c) => c.advanced?.autoConnect).map((c) => c.name);
      await Promise.allSettled(autoConnectTargets.map((name) => get().openConnection(name)));
    } else {
      set({ hydrated: true });
    }
  },

  addConnection: (conn) => {
    const name = (conn?.name ?? '').trim();
    if (!name) {
      throw new Error('连接名不能为空');
    }
    if (get().connections.some((c) => c.name === name)) {
      throw new Error(`已存在同名连接: ${name}`);
    }
    if (!normalizeRuntimeType(conn.type)) {
      throw new Error(`未识别的数据库类型: ${conn.type}`);
    }
    const sanitized: ConnectionInfo = { ...conn, name };
    const next = [...get().connections, sanitized];
    set({
      connections: next,
      cache: { ...get().cache, [name]: emptyCache() }
    });
    persistConnections(next);
  },

  removeConnection: async (name) => {
    try { await closeConnectionRemote(name); } catch { /* ignore */ }
    const nextOpened = new Set(get().opened);
    nextOpened.delete(name);
    const { [name]: _drop, ...restCache } = get().cache;
    const nextList = get().connections.filter((c) => c.name !== name);
    set({
      connections: nextList,
      opened: nextOpened,
      cache: restCache
    });
    persistConnections(nextList);
  },

  toggleStatus: (name) => {
    set({
      connections: get().connections.map((c) =>
        c.name === name
          ? { ...c, status: c.status === 'connected' ? 'disconnected' : 'connected' }
          : c
      )
    });
  },

  openConnection: async (name) => {
    const conn = get().connections.find((c) => c.name === name);
    if (!conn) return;
    const cache = get().cache[name] ?? emptyCache();

    // 打开节点 + 标记 connected
    const nextOpened = new Set(get().opened);
    nextOpened.add(name);
    set({
      opened: nextOpened,
      connections: get().connections.map((c) => c.name === name ? { ...c, status: 'connected' } : c)
    });

    if (cache.state === 'loaded' || cache.state === 'loading') return;

    set({ cache: { ...get().cache, [name]: { ...cache, state: 'loading', error: undefined } } });

    try {
      // 1. 主进程建池（如果还没建）— 传入 type 让主进程选对应驱动
      await openConnectionRemote({
        name: conn.name,
        type: conn.type,
        host: conn.host,
        port: conn.port,
        user: conn.user,
        password: conn.password,
        database: conn.database,
        advanced: conn.advanced,
        ssl: conn.ssl,
        ssh: conn.ssh,
        http: conn.http
      });
      // 2. 拉数据库列表
      const dbs = await svcListDatabases(name);
      set({
        cache: {
          ...get().cache,
          [name]: { ...get().cache[name], state: 'loaded', databases: dbs }
        }
      });
    } catch (e: any) {
      const failedOpened = new Set(get().opened);
      failedOpened.delete(name);
      set({
        opened: failedOpened,
        connections: get().connections.map((c) => c.name === name ? { ...c, status: 'disconnected' } : c),
        cache: {
          ...get().cache,
          [name]: { ...get().cache[name], state: 'error', error: e?.message ?? String(e) }
        }
      });
    }
  },

  closeConnection: async (name) => {
    try { await closeConnectionRemote(name); } catch { /* ignore */ }
    const nextOpened = new Set(get().opened);
    nextOpened.delete(name);
    set({
      opened: nextOpened,
      cache: { ...get().cache, [name]: emptyCache() },
      connections: get().connections.map((c) => c.name === name ? { ...c, status: 'disconnected' } : c)
    });
  },

  handleRemoteDisconnect: (name) => {
    const nextOpened = new Set(get().opened);
    if (!nextOpened.has(name)) return;
    nextOpened.delete(name);
    set({
      opened: nextOpened,
      cache: { ...get().cache, [name]: emptyCache() },
      connections: get().connections.map((c) => c.name === name ? { ...c, status: 'disconnected' } : c)
    });
  },

  loadTables: async (conn, db) => {
    const cache = get().cache[conn];
    if (!cache) return;
    const cur = cache.tablesByDb[db];
    if (cur && (cur.state === 'loaded' || cur.state === 'loading')) return;

    set({
      cache: {
        ...get().cache,
        [conn]: { ...cache, tablesByDb: { ...cache.tablesByDb, [db]: { state: 'loading', tables: [] } } }
      }
    });

    try {
      const tables = await svcListTables(conn, db);
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            tablesByDb: { ...get().cache[conn].tablesByDb, [db]: { state: 'loaded', tables } }
          }
        }
      });
    } catch (e: any) {
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            tablesByDb: { ...get().cache[conn].tablesByDb, [db]: { state: 'error', tables: [], error: e?.message } }
          }
        }
      });
    }
  },

  loadViews: async (conn, db) => {
    const cache = get().cache[conn];
    if (!cache) return;
    const cur = cache.viewsByDb[db];
    if (cur && (cur.state === 'loaded' || cur.state === 'loading')) return;

    set({
      cache: {
        ...get().cache,
        [conn]: { ...cache, viewsByDb: { ...cache.viewsByDb, [db]: { state: 'loading', views: [] } } }
      }
    });
    try {
      const views = await svcListViews(conn, db);
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            viewsByDb: { ...get().cache[conn].viewsByDb, [db]: { state: 'loaded', views } }
          }
        }
      });
    } catch (e: any) {
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            viewsByDb: { ...get().cache[conn].viewsByDb, [db]: { state: 'error', views: [], error: e?.message } }
          }
        }
      });
    }
  },

  loadFunctions: async (conn, db) => {
    const cache = get().cache[conn];
    if (!cache) return;
    const cur = cache.funcsByDb[db];
    if (cur && (cur.state === 'loaded' || cur.state === 'loading')) return;

    set({
      cache: {
        ...get().cache,
        [conn]: {
          ...cache,
          funcsByDb: { ...cache.funcsByDb, [db]: { state: 'loading', functions: [], procedures: [] } }
        }
      }
    });
    try {
      const r = await svcListFunctions(conn, db);
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            funcsByDb: { ...get().cache[conn].funcsByDb, [db]: { state: 'loaded', ...r } }
          }
        }
      });
    } catch (e: any) {
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            funcsByDb: { ...get().cache[conn].funcsByDb, [db]: { state: 'error', functions: [], procedures: [], error: e?.message } }
          }
        }
      });
    }
  },

  loadColumns: async (conn, db, table) => {
    const cache = get().cache[conn];
    if (!cache) return;
    const tkey = `${db}.${table}`;
    const cur = cache.columnsByTable[tkey];
    if (cur && (cur.state === 'loaded' || cur.state === 'loading')) return;

    set({
      cache: {
        ...get().cache,
        [conn]: { ...cache, columnsByTable: { ...cache.columnsByTable, [tkey]: { state: 'loading', columns: [] } } }
      }
    });
    try {
      const columns = await svcGetTableColumns(conn, db, table);
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            columnsByTable: { ...get().cache[conn].columnsByTable, [tkey]: { state: 'loaded', columns } }
          }
        }
      });
    } catch (e: any) {
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            columnsByTable: { ...get().cache[conn].columnsByTable, [tkey]: { state: 'error', columns: [], error: e?.message } }
          }
        }
      });
    }
  },

  loadTableData: async (conn, db, table, page, pageSize) => {
    const cache = get().cache[conn];
    if (!cache) return;
    const tkey = `${db}.${table}`;
    const cur = cache.dataByTable[tkey];
    if (cur && cur.state === 'loaded' && cur.page === page && cur.pageSize === pageSize) return;

    set({
      cache: {
        ...get().cache,
        [conn]: {
          ...cache,
          dataByTable: {
            ...cache.dataByTable,
            [tkey]: { state: 'loading', page, pageSize, rows: cur?.rows ?? [], total: cur?.total ?? 0 }
          }
        }
      }
    });
    try {
      const r: RemoteDataPage = await svcGetTableData(conn, db, table, page, pageSize);
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            dataByTable: {
              ...get().cache[conn].dataByTable,
              [tkey]: { state: 'loaded', page, pageSize, rows: r.rows, total: r.total }
            }
          }
        }
      });
    } catch (e: any) {
      set({
        cache: {
          ...get().cache,
          [conn]: {
            ...get().cache[conn],
            dataByTable: {
              ...get().cache[conn].dataByTable,
              [tkey]: { state: 'error', page, pageSize, rows: [], total: 0, error: e?.message }
            }
          }
        }
      });
    }
  },

  refreshConnection: async (name) => {
    set({ cache: { ...get().cache, [name]: emptyCache() } });
    await get().openConnection(name);
  },

  closeAllConnections: async () => {
    const opened = Array.from(get().opened);
    for (const n of opened) {
      try { await closeConnectionRemote(n); } catch { /* ignore */ }
    }
    set({
      opened: new Set(),
      connections: get().connections.map((c) => ({ ...c, status: 'disconnected' as const })),
      cache: Object.fromEntries(Object.keys(get().cache).map((k) => [k, emptyCache()]))
    });
  },

  refreshAllConnections: async () => {
    const opened = Array.from(get().opened);
    for (const n of opened) {
      set({ cache: { ...get().cache, [n]: emptyCache() } });
      await get().openConnection(n);
    }
  }
}));
