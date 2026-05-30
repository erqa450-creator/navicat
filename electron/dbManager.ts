/**
 * 数据库管理器（调度器）
 * 根据连接的 type 字段把请求分发到对应驱动。
 */

import {
  ConnectionConfig, DbDriver
} from './drivers/types';
import { MysqlDriver, closeAllMysql } from './drivers/mysql';
import { MariaDbDriver, closeAllMariaDb } from './drivers/mariadb';
import { PostgresDriver, closeAllPostgres } from './drivers/postgres';
import { SqliteDriver, closeAllSqlite } from './drivers/sqlite';
import { MssqlDriver, closeAllMssql } from './drivers/mssql';
import { MongoDriver, closeAllMongo } from './drivers/mongo';
import { RedisDriver, closeAllRedis } from './drivers/redis';
import { OracleDriver, closeAllOracle } from './drivers/oracle';
import { ClickHouseDriver, closeAllClickHouse } from './drivers/clickhouse';
import { CassandraDriver, closeAllCassandra } from './drivers/cassandra';
import { ElasticsearchDriver, closeAllElasticsearch } from './drivers/elasticsearch';
import { SnowflakeDriver, closeAllSnowflake } from './drivers/snowflake';
import {
  ensureTunnel,
  closeTunnel,
  closeAllTunnels,
  testSshConnection as testStandaloneSshConnection
} from './netHelpers';

/** 记录每个连接对应的驱动 */
const connDriver = new Map<string, DbDriver>();
const connectionEventListeners = new Set<(event: ConnectionEvent) => void>();

export interface ConnectionEvent {
  type: 'closed';
  name: string;
  reason: 'ssh-disconnected';
  message: string;
}

function pickDriver(type: ConnectionConfig['type']): DbDriver {
  switch (type) {
    case 'MySQL': return MysqlDriver;
    case 'MariaDB': return MariaDbDriver;
    case 'PostgreSQL': return PostgresDriver;
    case 'SQLite': return SqliteDriver;
    case 'SQL Server': return MssqlDriver;
    case 'MongoDB': return MongoDriver;
    case 'Redis': return RedisDriver;
    case 'Oracle': return OracleDriver;
    case 'ClickHouse': return ClickHouseDriver;
    case 'Cassandra': return CassandraDriver;
    case 'Elasticsearch': return ElasticsearchDriver;
    case 'Snowflake': return SnowflakeDriver;
    default:
      throw new Error(`不支持的数据库类型: ${type}`);
  }
}

/**
 * 主进程支持的连接类型字符串集合。
 * 与 pickDriver 内部的 case 严格保持一致，供测试 / 调试使用。
 */
export const SUPPORTED_TYPES: ReadonlyArray<ConnectionConfig['type']> = [
  'MySQL', 'MariaDB', 'PostgreSQL', 'SQLite', 'SQL Server',
  'Oracle', 'MongoDB', 'Redis', 'ClickHouse', 'Cassandra',
  'Elasticsearch', 'Snowflake'
] as const;

/** 是否能被 pickDriver 接受，不抛错。 */
export function isSupportedType(type: string | null | undefined): type is ConnectionConfig['type'] {
  return typeof type === 'string' && (SUPPORTED_TYPES as readonly string[]).includes(type);
}

function driverOf(name: string): DbDriver {
  const d = connDriver.get(name);
  if (!d) throw new Error(`连接 "${name}" 未打开`);
  return d;
}

function emitConnectionEvent(event: ConnectionEvent) {
  for (const listener of Array.from(connectionEventListeners)) {
    try {
      listener(event);
    } catch {
      /* ignore listener failures */
    }
  }
}

async function handleUnexpectedTunnelClose(connName: string, error?: string) {
  const drv = connDriver.get(connName);
  if (!drv) return;
  try {
    await drv.close(connName);
  } catch {
    /* ignore */
  }
  connDriver.delete(connName);
  emitConnectionEvent({
    type: 'closed',
    name: connName,
    reason: 'ssh-disconnected',
    message: error || `连接 "${connName}" 的 SSH 隧道已断开，数据库连接已关闭`
  });
}

// ==================== 公开 API ====================

/**
 * 如果启用了 SSH 隧道，先建好隧道，并把 cfg 的 host/port 改写为本地隧道地址。
 * 之后驱动看到的就是 127.0.0.1:<localPort>，对它们透明。
 */
async function applyTunnel(cfg: ConnectionConfig): Promise<ConnectionConfig> {
  if (!cfg.ssh || !cfg.ssh.enabled) return cfg;
  // SQLite 这种不需要网络的类型直接忽略 SSH；
  // Snowflake 走的是 HTTPS 到云端，host 是 account 标识不是 TCP host，也忽略 SSH
  if (cfg.type === 'SQLite' || cfg.type === 'Snowflake') return cfg;
  const local = await ensureTunnel(cfg.name, cfg.ssh, cfg.host, cfg.port, {
    onUnexpectedClose: ({ connName, error }) => {
      void handleUnexpectedTunnelClose(connName, error);
    }
  });
  return { ...cfg, host: local.host, port: local.port };
}

export async function testConnection(cfg: ConnectionConfig) {
  const drv = pickDriver(cfg.type);
  // 测试连接也要走隧道：用 cfg.name 作为隧道 key（即使连接还没保存，
  // 同一次 test 复用就够了；testConnection 完成后我们立即清理隧道）。
  let effective = cfg;
  let usedTunnel = false;
  try {
    if (cfg.ssh?.enabled && cfg.type !== 'SQLite' && cfg.type !== 'Snowflake') {
      const local = await ensureTunnel(`__test__:${cfg.name || cfg.host}`, cfg.ssh, cfg.host, cfg.port);
      effective = { ...cfg, host: local.host, port: local.port };
      usedTunnel = true;
    }
    return await drv.test(effective);
  } finally {
    if (usedTunnel) {
      try { await closeTunnel(`__test__:${cfg.name || cfg.host}`); } catch { /* ignore */ }
    }
  }
}

export async function testSshConnection(cfg: ConnectionConfig | Pick<ConnectionConfig, 'ssh'>) {
  const ssh = cfg.ssh;
  if (!ssh?.enabled) return { ok: true };
  try {
    await testStandaloneSshConnection(ssh);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
}

export async function openConnection(cfg: ConnectionConfig) {
  const drv = pickDriver(cfg.type);
  let effective: ConnectionConfig;
  try {
    effective = await applyTunnel(cfg);
  } catch (e: any) {
    return { ok: false, error: e?.message ?? String(e) };
  }
  const r = await drv.open(effective);
  if (r.ok) connDriver.set(cfg.name, drv);
  else {
    // 打开失败：把可能创建的隧道也拆掉，避免泄漏
    try { await closeTunnel(cfg.name); } catch { /* ignore */ }
  }
  return r;
}

export async function closeConnection(name: string) {
  const drv = connDriver.get(name);
  if (drv) {
    await drv.close(name);
    connDriver.delete(name);
  }
  // 关闭可能存在的 SSH 隧道
  try { await closeTunnel(name); } catch { /* ignore */ }
}

export function onConnectionEvent(listener: (event: ConnectionEvent) => void): () => void {
  connectionEventListeners.add(listener);
  return () => {
    connectionEventListeners.delete(listener);
  };
}

export const listDatabases = (n: string) => driverOf(n).listDatabases(n);
export const listTables = (n: string, db: string) => driverOf(n).listTables(n, db);
export const listViews = (n: string, db: string) => driverOf(n).listViews(n, db);
export const listFunctions = (n: string, db: string) => driverOf(n).listFunctions(n, db);
export const getTableColumns = (n: string, db: string, t: string) => driverOf(n).getTableColumns(n, db, t);
export const getTableIndexes = (n: string, db: string, t: string) => {
  const drv = driverOf(n);
  return drv.getTableIndexes ? drv.getTableIndexes(n, db, t) : Promise.resolve([]);
};
export const getTableForeignKeys = (n: string, db: string, t: string) => {
  const drv = driverOf(n);
  return drv.getTableForeignKeys ? drv.getTableForeignKeys(n, db, t) : Promise.resolve([]);
};
export const getTableData = (n: string, db: string, t: string, page: number, pageSize: number) => driverOf(n).getTableData(n, db, t, page, pageSize);
export const getAllTableData = (n: string, db: string, t: string) => driverOf(n).getAllTableData(n, db, t);
export const executeSQL = (n: string, sql: string, db?: string) => driverOf(n).execute(n, sql, db);
export const executeSqlScript = (n: string, sql: string, db?: string) => driverOf(n).executeScript(n, sql, db);

/** 可取消执行；不支持的驱动回退到普通 execute（无法取消） */
export const executeCancellable = (n: string, sql: string, db: string | undefined, queryId: string) => {
  const d = driverOf(n);
  if (d.executeCancellable) return d.executeCancellable(n, sql, db, queryId);
  return d.execute(n, sql, db);
};

/** 取消某个查询；不支持的驱动会返回 ok=false */
export const cancelQuery = (n: string, queryId: string) => {
  const d = driverOf(n);
  if (d.cancelQuery) return d.cancelQuery(n, queryId);
  return Promise.resolve({ ok: false, error: '当前驱动不支持服务端取消查询' });
};
export const getCreateTableDDL = (n: string, db: string, t: string) => driverOf(n).getCreateTableDDL(n, db, t);
export const createDatabase = (n: string, db: string, charset?: string, collation?: string) => driverOf(n).createDatabase(n, db, charset, collation);
export const dropDatabase = (n: string, db: string) => driverOf(n).dropDatabase(n, db);
export const dropTable = (n: string, db: string, t: string) => driverOf(n).dropTable(n, db, t);
export const truncateTable = (n: string, db: string, t: string) => driverOf(n).truncateTable(n, db, t);
export const dumpDatabase = (n: string, db: string, options?: any) => driverOf(n).dumpDatabase(n, db, options);
export const bulkInsert = (n: string, db: string, t: string, cols: string[], rows: Record<string, unknown>[], mode: any = 'append') => driverOf(n).bulkInsert(n, db, t, cols, rows, mode);
export const updateRow = (n: string, db: string, t: string, pkCols: string[], pkVals: Record<string, unknown>, changes: Record<string, unknown>) => driverOf(n).updateRow(n, db, t, pkCols, pkVals, changes);
export const deleteRows = (n: string, db: string, t: string, pkCols: string[], pkValsList: Record<string, unknown>[]) => driverOf(n).deleteRows(n, db, t, pkCols, pkValsList);
export const insertRow = (n: string, db: string, t: string, row: Record<string, unknown>) => driverOf(n).insertRow(n, db, t, row);
export const alterDatabase = (n: string, db: string, charset?: string, collation?: string) => driverOf(n).alterDatabase(n, db, charset, collation);
export const duplicateTable = (n: string, db: string, src: string, dst: string, withData: boolean) => driverOf(n).duplicateTable(n, db, src, dst, withData);
export const renameTable = (n: string, db: string, oldName: string, newName: string) => driverOf(n).renameTable(n, db, oldName, newName);
export const maintainTable = (n: string, db: string, t: string, op: 'analyze' | 'optimize' | 'check' | 'repair') => driverOf(n).maintainTable(n, db, t, op);
export const searchInDatabase = (n: string, db: string, keyword: string, options?: any) => driverOf(n).searchInDatabase(n, db, keyword, options);

// ===== 扩展能力（不一定每个驱动都实现） =====
function maybe<TArgs extends any[], TRet>(
  m: keyof DbDriver,
  fallback: () => TRet
) {
  return (n: string, ...args: TArgs): TRet => {
    const d = driverOf(n);
    const fn = (d as any)[m];
    if (typeof fn !== 'function') return fallback();
    return fn.call(d, n, ...args);
  };
}

export const listSequences = maybe<[string], Promise<any[]>>('listSequences', () => Promise.resolve([]));
export const createSequence = maybe<[string, string, any?], Promise<{ ok: boolean; error?: string }>>('createSequence', () => Promise.resolve({ ok: false, error: '当前驱动不支持序列' }));
export const dropSequence = maybe<[string, string], Promise<{ ok: boolean; error?: string }>>('dropSequence', () => Promise.resolve({ ok: false, error: '当前驱动不支持序列' }));

export const listTriggers = maybe<[string, string?], Promise<any[]>>('listTriggers', () => Promise.resolve([]));
export const setTriggerEnabled = maybe<[string, string, boolean], Promise<{ ok: boolean; error?: string }>>('setTriggerEnabled', () => Promise.resolve({ ok: false, error: '当前驱动不支持触发器开关' }));
export const dropTrigger = maybe<[string, string], Promise<{ ok: boolean; error?: string }>>('dropTrigger', () => Promise.resolve({ ok: false, error: '当前驱动不支持删除触发器' }));

export const listMaterializedViews = maybe<[string], Promise<any[]>>('listMaterializedViews', () => Promise.resolve([]));
export const refreshMaterializedView = maybe<[string, string, ('COMPLETE' | 'FAST')?], Promise<{ ok: boolean; error?: string }>>('refreshMaterializedView', () => Promise.resolve({ ok: false, error: '当前驱动不支持物化视图刷新' }));
export const dropMaterializedView = maybe<[string, string], Promise<{ ok: boolean; error?: string }>>('dropMaterializedView', () => Promise.resolve({ ok: false, error: '当前驱动不支持删除物化视图' }));

export const listSynonyms = maybe<[string], Promise<any[]>>('listSynonyms', () => Promise.resolve([]));
export const listPartitions = maybe<[string, string], Promise<any[]>>('listPartitions', () => Promise.resolve([]));

export const listSessions = (n: string) => {
  const d = driverOf(n);
  return d.listSessions ? d.listSessions(n) : Promise.resolve([]);
};
export const killSession = (n: string, sessionId: string | number) => {
  const d = driverOf(n);
  return d.killSession ? d.killSession(n, sessionId) : Promise.resolve({ ok: false, error: '当前驱动不支持杀会话' });
};

// ============ 监控 / 用户管理（跨方言） ============

import type { ServerStats, DbUserInfo, CreateUserOptions, PrivilegeChange } from './drivers/types';

const NOT_IMPLEMENTED = (op: string) => Promise.resolve({ ok: false, error: `当前驱动不支持${op}` });

export const serverStats = (n: string): Promise<ServerStats> => {
  const d = driverOf(n);
  return d.serverStats ? d.serverStats(n) : Promise.resolve({ variables: [], status: [] });
};

export const listUsers = (n: string, db?: string): Promise<DbUserInfo[]> => {
  const d = driverOf(n);
  return d.listUsers ? d.listUsers(n, db) : Promise.resolve([]);
};

export const createUser = (n: string, opts: CreateUserOptions) => {
  const d = driverOf(n);
  return d.createUser ? d.createUser(n, opts) : NOT_IMPLEMENTED('创建账号');
};

export const dropUser = (n: string, user: string, host?: string) => {
  const d = driverOf(n);
  return d.dropUser ? d.dropUser(n, user, host) : NOT_IMPLEMENTED('删除账号');
};

export const setUserPassword = (n: string, user: string, password: string, host?: string) => {
  const d = driverOf(n);
  return d.setUserPassword ? d.setUserPassword(n, user, password, host) : NOT_IMPLEMENTED('修改密码');
};

export const setUserLocked = (n: string, user: string, locked: boolean, host?: string) => {
  const d = driverOf(n);
  return d.setUserLocked ? d.setUserLocked(n, user, locked, host) : NOT_IMPLEMENTED('锁定 / 解锁账号');
};

export const listUserGrants = (n: string, user: string, host?: string): Promise<string[]> => {
  const d = driverOf(n);
  return d.listUserGrants ? d.listUserGrants(n, user, host) : Promise.resolve([]);
};

export const grantPrivileges = (n: string, change: PrivilegeChange) => {
  const d = driverOf(n);
  return d.grantPrivileges ? d.grantPrivileges(n, change) : NOT_IMPLEMENTED('授权');
};

export const revokePrivileges = (n: string, change: PrivilegeChange) => {
  const d = driverOf(n);
  return d.revokePrivileges ? d.revokePrivileges(n, change) : NOT_IMPLEMENTED('撤权');
};

export const getObjectDDL = (n: string, db: string, kind: any, objName: string) => {
  const d = driverOf(n);
  if (!d.getObjectDDL) throw new Error('当前驱动不支持通用 DDL 反查');
  return d.getObjectDDL(n, db, kind, objName);
};

export async function closeAll(): Promise<void> {
  await Promise.all([
    closeAllMysql(),
    closeAllMariaDb(),
    closeAllPostgres(),
    closeAllSqlite(),
    closeAllMssql(),
    closeAllMongo(),
    closeAllRedis(),
    closeAllOracle(),
    closeAllClickHouse(),
    closeAllCassandra(),
    closeAllElasticsearch(),
    closeAllSnowflake(),
    closeAllTunnels()
  ]);
  connDriver.clear();
}
