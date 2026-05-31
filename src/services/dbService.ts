/**
 * 渲染进程数据库服务 - 全部走 IPC 到主进程的 mysql2。
 * 没有任何 mock 数据。
 */

export interface RemoteColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk?: boolean;
  comment?: string;
  defaultValue?: string | null;
  autoIncrement?: boolean;
  unsigned?: boolean;
  zerofill?: boolean;
  virtual?: boolean;
  charset?: string | null;
  collation?: string | null;
}

export interface RemoteIndex {
  name: string;
  type: string;
  method?: string;
  columns: string[];
  unique: boolean;
  comment?: string;
}

export interface RemoteForeignKey {
  name: string;
  columns: string[];
  referencedSchema?: string;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate?: string;
  onDelete?: string;
}

export interface RemoteSequence {
  name: string;
  lastValue?: number | null;
  minValue?: number | null;
  maxValue?: number | null;
  incrementBy?: number;
  cycleFlag?: boolean;
  cacheSize?: number;
  comment?: string;
}

export interface RemoteTrigger {
  name: string;
  table: string;
  timing: string;
  event: string;
  body?: string;
  enabled?: boolean;
}

export interface RemoteMaterializedView {
  name: string;
  refreshMode?: string;
  refreshMethod?: string;
  lastRefresh?: string;
  query?: string;
  comment?: string;
}

export interface RemoteSynonym {
  name: string;
  targetSchema?: string;
  targetObject: string;
  isPublic?: boolean;
}

export interface RemotePartition {
  name: string;
  partitionType: string;
  highValue?: string;
  rows?: number;
  tablespace?: string;
}

export interface RemoteSession {
  id: string | number;
  user?: string;
  host?: string;
  db?: string;
  command?: string;
  state?: string;
  durationSec?: number;
  sql?: string;
}

export interface ServerKV {
  name: string;
  value: string;
  group?: string;
}

export interface ServerStats {
  variables: ServerKV[];
  status: ServerKV[];
}

export interface DbUser {
  user: string;
  host?: string;
  plugin?: string;
  expires?: string;
  locked?: boolean;
  superuser?: boolean;
  comment?: string;
}

export interface CreateUserOptions {
  user: string;
  host?: string;
  password?: string;
  plugin?: string;
  defaultDb?: string;
  superuser?: boolean;
}

export interface PrivilegeChange {
  user: string;
  host?: string;
  privileges: string[] | 'ALL';
  db?: string;
  table?: string;
  withGrantOption?: boolean;
}

export type DDLKind = 'TABLE' | 'VIEW' | 'TRIGGER' | 'SEQUENCE' | 'FUNCTION' | 'PROCEDURE' | 'PACKAGE' | 'PACKAGE_BODY' | 'MATERIALIZED_VIEW' | 'SYNONYM';

export interface RemoteTableMeta {
  name: string;
  rows: number;
  engine?: string;
  comment?: string;
  createdAt?: string;
}

export interface RemoteDataPage {
  rows: Record<string, unknown>[];
  total: number;
}

export interface ConnConfig {
  name: string;
  type: 'MySQL' | 'PostgreSQL' | 'SQLite' | 'SQL Server' | 'Oracle' | 'MariaDB' | 'MongoDB' | 'Redis' | 'ClickHouse' | 'Cassandra' | 'Elasticsearch' | 'Snowflake';
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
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
  ssl?: {
    enabled: boolean;
    key?: string;
    cert?: string;
    ca?: string;
    rejectUnauthorized?: boolean;
    servername?: string;
  };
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
  http?: {
    https?: boolean;
    pathPrefix?: string;
    headers?: Record<string, string>;
  };
}

export type ConnectionEvent =
  | {
      type: 'ssh-disconnected';
      name: string;
      reason: string;
    };

export interface ScriptResult {
  results: { sql: string; ok: boolean; affectedRows?: number; rowCount?: number; error?: string }[];
  totalOk: number;
  totalFail: number;
}

declare global {
  interface Window {
    navicat?: {
      version: string;
      db?: {
        test(cfg: Omit<ConnConfig, 'name'>): Promise<{ ok: boolean; error?: string }>;
        testSsh(cfg: Pick<ConnConfig, 'ssh'> & { ssh: NonNullable<ConnConfig['ssh']> }): Promise<{ ok: boolean; error?: string }>;
        open(cfg: ConnConfig): Promise<{ ok: boolean; error?: string }>;
        close(name: string): Promise<{ ok: boolean }>;
        onConnectionEvent?(listener: (event: ConnectionEvent) => void): () => void;
        listDatabases(name: string): Promise<string[]>;
        listTables(name: string, db: string): Promise<RemoteTableMeta[]>;
        listViews(name: string, db: string): Promise<string[]>;
        listFunctions(name: string, db: string): Promise<{ functions: string[]; procedures: string[] }>;
        getTableColumns(name: string, db: string, table: string): Promise<RemoteColumn[]>;
        getTableIndexes(name: string, db: string, table: string): Promise<RemoteIndex[]>;
        getTableForeignKeys(name: string, db: string, table: string): Promise<RemoteForeignKey[]>;
        getTableData(name: string, db: string, table: string, page: number, pageSize: number): Promise<RemoteDataPage>;
        getAllTableData(name: string, db: string, table: string): Promise<Record<string, unknown>[]>;
        execute(name: string, sql: string, db?: string): Promise<{ rows?: Record<string, unknown>[]; affectedRows?: number; columns?: string[]; error?: string }>;
        executeScript(name: string, sql: string, db?: string): Promise<ScriptResult>;
        executeCancellable(name: string, sql: string, db: string | undefined, queryId: string): Promise<{ rows?: Record<string, unknown>[]; affectedRows?: number; columns?: string[]; error?: string }>;
        cancelQuery(name: string, queryId: string): Promise<{ ok: boolean; error?: string }>;
        getCreateTableDDL(name: string, db: string, table: string): Promise<string>;
        createDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;
        dropDatabase(name: string, db: string): Promise<{ ok: boolean; error?: string }>;
        dropTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;
        truncateTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;
        dumpDatabase(name: string, db: string, options?: { includeStructure?: boolean; includeData?: boolean; addDropTable?: boolean }): Promise<string>;
        bulkInsert(name: string, db: string, table: string, columns: string[], rows: Record<string, unknown>[], mode?: 'append' | 'replace' | 'update' | 'copy'): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
        updateRow(name: string, db: string, table: string, pkCols: string[], pkVals: Record<string, unknown>, changes: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
        deleteRows(name: string, db: string, table: string, pkCols: string[], pkValsList: Record<string, unknown>[]): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
        insertRow(name: string, db: string, table: string, row: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; insertedId?: unknown; error?: string }>;
        alterDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;
        duplicateTable(name: string, db: string, src: string, dst: string, withData: boolean): Promise<{ ok: boolean; error?: string }>;
        renameTable(name: string, db: string, oldName: string, newName: string): Promise<{ ok: boolean; error?: string }>;
        maintainTable(name: string, db: string, table: string, op: 'analyze' | 'optimize' | 'check' | 'repair'): Promise<{ ok: boolean; output: string; error?: string }>;
        searchInDatabase(name: string, db: string, keyword: string, options?: { searchObjectNames?: boolean; searchData?: boolean; caseSensitive?: boolean }): Promise<{
          objects: { type: 'table' | 'column' | 'view' | 'function'; table?: string; column?: string; name: string }[];
          rows: { table: string; column: string; value: string; pk?: Record<string, unknown> }[];
        }>;
        listSequences(name: string, db: string): Promise<RemoteSequence[]>;
        createSequence(name: string, db: string, seq: string, opts?: { startWith?: number; incrementBy?: number; minValue?: number; maxValue?: number; cache?: number; cycle?: boolean }): Promise<{ ok: boolean; error?: string }>;
        dropSequence(name: string, db: string, seq: string): Promise<{ ok: boolean; error?: string }>;
        listTriggers(name: string, db: string, table?: string): Promise<RemoteTrigger[]>;
        setTriggerEnabled(name: string, db: string, trigger: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>;
        dropTrigger(name: string, db: string, trigger: string): Promise<{ ok: boolean; error?: string }>;
        listMaterializedViews(name: string, db: string): Promise<RemoteMaterializedView[]>;
        refreshMaterializedView(name: string, db: string, mv: string, method?: 'COMPLETE' | 'FAST'): Promise<{ ok: boolean; error?: string }>;
        dropMaterializedView(name: string, db: string, mv: string): Promise<{ ok: boolean; error?: string }>;
        listSynonyms(name: string, db: string): Promise<RemoteSynonym[]>;
        listPartitions(name: string, db: string, table: string): Promise<RemotePartition[]>;
        listSessions(name: string): Promise<RemoteSession[]>;
        killSession(name: string, sessionId: string | number): Promise<{ ok: boolean; error?: string }>;
        getObjectDDL(name: string, db: string, kind: DDLKind, objName: string): Promise<string>;

        // 监控 / 用户管理
        serverStats(name: string): Promise<ServerStats>;
        listUsers(name: string, db?: string): Promise<DbUser[]>;
        createUser(name: string, opts: CreateUserOptions): Promise<{ ok: boolean; error?: string }>;
        dropUser(name: string, user: string, host?: string): Promise<{ ok: boolean; error?: string }>;
        setUserPassword(name: string, user: string, password: string, host?: string): Promise<{ ok: boolean; error?: string }>;
        setUserLocked(name: string, user: string, locked: boolean, host?: string): Promise<{ ok: boolean; error?: string }>;
        listUserGrants(name: string, user: string, host?: string): Promise<string[]>;
        grantPrivileges(name: string, change: PrivilegeChange): Promise<{ ok: boolean; error?: string }>;
        revokePrivileges(name: string, change: PrivilegeChange): Promise<{ ok: boolean; error?: string }>;
      };
      storage?: {
        read<T = unknown>(key: 'settings' | 'queries' | 'preferences'): Promise<T | null>;
        write(key: 'settings' | 'queries' | 'preferences', data: unknown): Promise<{ ok: boolean }>;
        readConnections(): Promise<any[]>;
        writeConnections(list: any[]): Promise<{ ok: boolean }>;
        userDataPath(): Promise<string>;
      };
      file?: {
        chooseExportDirectory(): Promise<string | null>;
        chooseOpenFile(options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
        writeExportFile(directory: string, filename: string, data: string | Uint8Array): Promise<{ ok: boolean; path: string }>;
        startExportFile(directory: string, filename: string): Promise<{ id: string; path: string }>;
        appendExportFile(id: string, chunk: string | Uint8Array): Promise<{ ok: boolean }>;
        finishExportFile(id: string): Promise<{ ok: boolean; path?: string }>;
        abortExportFile(id: string): Promise<{ ok: boolean }>;
      };
    };
  }
}

function api() {
  const a = window.navicat?.db;
  if (!a) throw new Error('数据库 IPC 未就绪。请在 Electron 内运行（不要在浏览器直接打开）。');
  return a;
}

export async function testConnection(cfg: Omit<ConnConfig, 'name'> & { name?: string }): Promise<boolean> {
  // 主进程在用 SSH 隧道时需要一个稳定的 key，传 name 进去更可靠；不传时也能工作
  const r = await api().test(cfg as any);
  if (!r.ok) throw new Error(r.error ?? '连接失败');
  return true;
}

export async function testSshConnection(cfg: Pick<ConnConfig, 'ssh'> & { ssh: NonNullable<ConnConfig['ssh']> }): Promise<boolean> {
  const r = await api().testSsh(cfg as any);
  if (!r.ok) throw new Error(r.error ?? 'SSH 连接失败');
  return true;
}

export async function openConnectionRemote(cfg: ConnConfig): Promise<void> {
  const r = await api().open(cfg);
  if (!r.ok) throw new Error(r.error ?? '打开连接失败');
}

export async function closeConnectionRemote(name: string): Promise<void> {
  await api().close(name);
}

export function subscribeConnectionEvents(listener: (event: ConnectionEvent) => void): (() => void) | null {
  const a = window.navicat?.db;
  return a?.onConnectionEvent ? a.onConnectionEvent(listener) : null;
}

export async function listDatabases(connName: string): Promise<string[]> {
  return api().listDatabases(connName);
}

export async function listTables(connName: string, db: string): Promise<RemoteTableMeta[]> {
  return api().listTables(connName, db);
}

export async function listViews(connName: string, db: string): Promise<string[]> {
  return api().listViews(connName, db);
}

export async function listFunctions(connName: string, db: string): Promise<{ functions: string[]; procedures: string[] }> {
  return api().listFunctions(connName, db);
}

export async function getTableColumns(connName: string, db: string, table: string): Promise<RemoteColumn[]> {
  return api().getTableColumns(connName, db, table);
}

export async function getTableIndexes(connName: string, db: string, table: string): Promise<RemoteIndex[]> {
  return api().getTableIndexes(connName, db, table);
}

export async function getTableForeignKeys(connName: string, db: string, table: string): Promise<RemoteForeignKey[]> {
  return api().getTableForeignKeys(connName, db, table);
}

export async function getTableData(connName: string, db: string, table: string, page: number, pageSize: number): Promise<RemoteDataPage> {
  return api().getTableData(connName, db, table, page, pageSize);
}

export async function getAllTableData(connName: string, db: string, table: string): Promise<Record<string, unknown>[]> {
  return api().getAllTableData(connName, db, table);
}

export async function executeSQL(connName: string, sql: string, db?: string) {
  return api().execute(connName, sql, db);
}

export async function executeScript(connName: string, sql: string, db?: string): Promise<ScriptResult> {
  return api().executeScript(connName, sql, db);
}

export async function executeCancellable(connName: string, sql: string, db: string | undefined, queryId: string) {
  return api().executeCancellable(connName, sql, db, queryId);
}

export async function cancelQuery(connName: string, queryId: string): Promise<{ ok: boolean; error?: string }> {
  return api().cancelQuery(connName, queryId);
}

export async function getCreateTableDDL(connName: string, db: string, table: string): Promise<string> {
  return api().getCreateTableDDL(connName, db, table);
}

export async function createDatabase(connName: string, db: string, charset?: string, collation?: string): Promise<void> {
  const r = await api().createDatabase(connName, db, charset, collation);
  if (!r.ok) throw new Error(r.error ?? '创建数据库失败');
}

export async function dropDatabase(connName: string, db: string): Promise<void> {
  const r = await api().dropDatabase(connName, db);
  if (!r.ok) throw new Error(r.error ?? '删除数据库失败');
}

export async function dropTable(connName: string, db: string, table: string): Promise<void> {
  const r = await api().dropTable(connName, db, table);
  if (!r.ok) throw new Error(r.error ?? '删除表失败');
}

export async function truncateTable(connName: string, db: string, table: string): Promise<void> {
  const r = await api().truncateTable(connName, db, table);
  if (!r.ok) throw new Error(r.error ?? '清空表失败');
}

export async function dumpDatabase(
  connName: string, db: string,
  options?: { includeStructure?: boolean; includeData?: boolean; addDropTable?: boolean }
): Promise<string> {
  return api().dumpDatabase(connName, db, options);
}

export async function bulkInsert(
  connName: string, db: string, table: string,
  columns: string[], rows: Record<string, unknown>[],
  mode: 'append' | 'replace' | 'update' | 'copy' = 'append'
): Promise<{ affectedRows: number }> {
  const r = await api().bulkInsert(connName, db, table, columns, rows, mode);
  if (!r.ok) throw new Error(r.error ?? '插入失败');
  return { affectedRows: r.affectedRows };
}

export async function updateRow(
  connName: string, db: string, table: string,
  pkCols: string[], pkVals: Record<string, unknown>, changes: Record<string, unknown>
): Promise<{ affectedRows: number }> {
  const r = await api().updateRow(connName, db, table, pkCols, pkVals, changes);
  if (!r.ok) throw new Error(r.error ?? '更新失败');
  return { affectedRows: r.affectedRows };
}

export async function deleteRows(
  connName: string, db: string, table: string,
  pkCols: string[], pkValsList: Record<string, unknown>[]
): Promise<{ affectedRows: number }> {
  const r = await api().deleteRows(connName, db, table, pkCols, pkValsList);
  if (!r.ok) throw new Error(r.error ?? '删除失败');
  return { affectedRows: r.affectedRows };
}

export async function insertRow(
  connName: string, db: string, table: string, row: Record<string, unknown>
): Promise<{ affectedRows: number; insertedId?: unknown }> {
  const r = await api().insertRow(connName, db, table, row);
  if (!r.ok) throw new Error(r.error ?? '插入失败');
  return { affectedRows: r.affectedRows, insertedId: r.insertedId };
}

export async function alterDatabase(connName: string, db: string, charset?: string, collation?: string): Promise<void> {
  const r = await api().alterDatabase(connName, db, charset, collation);
  if (!r.ok) throw new Error(r.error ?? '修改失败');
}

export async function duplicateTable(connName: string, db: string, src: string, dst: string, withData: boolean): Promise<void> {
  const r = await api().duplicateTable(connName, db, src, dst, withData);
  if (!r.ok) throw new Error(r.error ?? '复制失败');
}

export async function renameTable(connName: string, db: string, oldName: string, newName: string): Promise<void> {
  const r = await api().renameTable(connName, db, oldName, newName);
  if (!r.ok) throw new Error(r.error ?? '重命名失败');
}

export async function maintainTable(connName: string, db: string, table: string, op: 'analyze' | 'optimize' | 'check' | 'repair'): Promise<string> {
  const r = await api().maintainTable(connName, db, table, op);
  if (!r.ok) throw new Error(r.error ?? '操作失败');
  return r.output;
}

export async function searchInDatabase(
  connName: string, db: string, keyword: string,
  options?: { searchObjectNames?: boolean; searchData?: boolean; caseSensitive?: boolean }
) {
  return api().searchInDatabase(connName, db, keyword, options);
}

// ============ 扩展能力 (Oracle / PostgreSQL 等) ============

export async function listSequences(connName: string, db: string): Promise<RemoteSequence[]> {
  return api().listSequences(connName, db);
}

export async function createSequence(
  connName: string, db: string, seq: string,
  opts?: { startWith?: number; incrementBy?: number; minValue?: number; maxValue?: number; cache?: number; cycle?: boolean }
): Promise<void> {
  const r = await api().createSequence(connName, db, seq, opts);
  if (!r.ok) throw new Error(r.error ?? '创建序列失败');
}

export async function dropSequence(connName: string, db: string, seq: string): Promise<void> {
  const r = await api().dropSequence(connName, db, seq);
  if (!r.ok) throw new Error(r.error ?? '删除序列失败');
}

export async function listTriggers(connName: string, db: string, table?: string): Promise<RemoteTrigger[]> {
  return api().listTriggers(connName, db, table);
}

export async function setTriggerEnabled(connName: string, db: string, trigger: string, enabled: boolean): Promise<void> {
  const r = await api().setTriggerEnabled(connName, db, trigger, enabled);
  if (!r.ok) throw new Error(r.error ?? '切换触发器状态失败');
}

export async function dropTrigger(connName: string, db: string, trigger: string): Promise<void> {
  const r = await api().dropTrigger(connName, db, trigger);
  if (!r.ok) throw new Error(r.error ?? '删除触发器失败');
}

export async function listMaterializedViews(connName: string, db: string): Promise<RemoteMaterializedView[]> {
  return api().listMaterializedViews(connName, db);
}

export async function refreshMaterializedView(connName: string, db: string, mv: string, method?: 'COMPLETE' | 'FAST'): Promise<void> {
  const r = await api().refreshMaterializedView(connName, db, mv, method);
  if (!r.ok) throw new Error(r.error ?? '刷新物化视图失败');
}

export async function dropMaterializedView(connName: string, db: string, mv: string): Promise<void> {
  const r = await api().dropMaterializedView(connName, db, mv);
  if (!r.ok) throw new Error(r.error ?? '删除物化视图失败');
}

export async function listSynonyms(connName: string, db: string): Promise<RemoteSynonym[]> {
  return api().listSynonyms(connName, db);
}

export async function listPartitions(connName: string, db: string, table: string): Promise<RemotePartition[]> {
  return api().listPartitions(connName, db, table);
}

export async function listSessions(connName: string): Promise<RemoteSession[]> {
  return api().listSessions(connName);
}

export async function killSession(connName: string, sessionId: string | number): Promise<void> {
  const r = await api().killSession(connName, sessionId);
  if (!r.ok) throw new Error(r.error ?? '杀会话失败');
}

export async function getObjectDDL(connName: string, db: string, kind: DDLKind, objName: string): Promise<string> {
  return api().getObjectDDL(connName, db, kind, objName);
}

// ============ 监控 / 用户管理 ============

export async function fetchServerStats(connName: string): Promise<ServerStats> {
  return api().serverStats(connName);
}

export async function listUsers(connName: string, db?: string): Promise<DbUser[]> {
  return api().listUsers(connName, db);
}

export async function createUserAccount(connName: string, opts: CreateUserOptions): Promise<void> {
  const r = await api().createUser(connName, opts);
  if (!r.ok) throw new Error(r.error ?? '创建账号失败');
}

export async function dropUserAccount(connName: string, user: string, host?: string): Promise<void> {
  const r = await api().dropUser(connName, user, host);
  if (!r.ok) throw new Error(r.error ?? '删除账号失败');
}

export async function setUserPassword(connName: string, user: string, password: string, host?: string): Promise<void> {
  const r = await api().setUserPassword(connName, user, password, host);
  if (!r.ok) throw new Error(r.error ?? '修改密码失败');
}

export async function setUserLocked(connName: string, user: string, locked: boolean, host?: string): Promise<void> {
  const r = await api().setUserLocked(connName, user, locked, host);
  if (!r.ok) throw new Error(r.error ?? '锁定 / 解锁失败');
}

export async function listUserGrants(connName: string, user: string, host?: string): Promise<string[]> {
  return api().listUserGrants(connName, user, host);
}

export async function grantPrivileges(connName: string, change: PrivilegeChange): Promise<void> {
  const r = await api().grantPrivileges(connName, change);
  if (!r.ok) throw new Error(r.error ?? '授权失败');
}

export async function revokePrivileges(connName: string, change: PrivilegeChange): Promise<void> {
  const r = await api().revokePrivileges(connName, change);
  if (!r.ok) throw new Error(r.error ?? '撤权失败');
}


// =============================================================================
// 高级表数据查询 - 走 executeSQL 自己拼 SELECT，让数据库做排序/筛选/分页
// =============================================================================

import { buildPagedSelectSQL, buildCountSQL, buildLikeClause, DbType } from '../utils/sqlDialects';

export interface PagedQueryOptions {
  page: number;
  pageSize: number;
  /** 多列排序 */
  orderBy?: { column: string; dir: 'asc' | 'desc' }[];
  /** 自定义 WHERE 文本（高级用户填，已是 SQL 文本） */
  whereClause?: string;
  /** 简易关键词：转成 col1 LIKE %kw% OR col2 LIKE %kw% ... */
  keyword?: string;
  /** 用于 keyword 模式的列名清单 */
  keywordColumns?: string[];
}

/** 服务端分页 + 排序 + 筛选；返回行 + 总数。 */
export async function queryTablePage(
  connName: string,
  type: DbType | undefined,
  db: string,
  table: string,
  opts: PagedQueryOptions
): Promise<{ rows: Record<string, unknown>[]; total: number; columns?: string[]; error?: string }> {
  const { page, pageSize, orderBy, whereClause, keyword, keywordColumns } = opts;

  // ---- NoSQL 驱动 (Redis / MongoDB) 走原生 getTableData，自带分页与排序 ----
  if (type === 'Redis' || type === 'MongoDB') {
    try {
      const r = await getTableData(connName, db, table, page, pageSize);
      let rows = r.rows;
      const kw = (keyword ?? '').trim().toLowerCase();
      if (kw) {
        const cols = keywordColumns && keywordColumns.length > 0 ? keywordColumns : Object.keys(rows[0] ?? {});
        rows = rows.filter((row) => cols.some((c) => {
          const v = row[c];
          if (v === null || v === undefined) return false;
          return String(typeof v === 'object' ? JSON.stringify(v) : v).toLowerCase().includes(kw);
        }));
      }
      if (orderBy && orderBy.length > 0) {
        rows = [...rows].sort((a, b) => {
          for (const ob of orderBy) {
            const av = a[ob.column];
            const bv = b[ob.column];
            if (av == bv) continue;
            const cmp = av == null ? -1 : bv == null ? 1 : av < bv ? -1 : 1;
            return ob.dir === 'asc' ? cmp : -cmp;
          }
          return 0;
        });
      }
      return { rows, total: r.total };
    } catch (e: any) {
      return { rows: [], total: 0, error: e?.message ?? String(e) };
    }
  }

  // 拼 WHERE：用户自定义 + keyword
  const whereParts: string[] = [];
  if (whereClause && whereClause.trim()) whereParts.push(`(${whereClause.trim()})`);
  if (keyword && keyword.trim() && keywordColumns && keywordColumns.length > 0) {
    const like = buildLikeClause(type, keywordColumns, keyword.trim());
    if (like) whereParts.push(`(${like})`);
  }
  const where = whereParts.length > 0 ? whereParts.join(' AND ') : undefined;

  const offset = Math.max(0, (page - 1) * pageSize);
  const selectSql = buildPagedSelectSQL({ type, db, table, orderBy, whereClause: where, limit: pageSize, offset });
  const countSql = buildCountSQL(type, db, table, where);

  const [pageR, countR] = await Promise.all([
    executeSQL(connName, selectSql, db),
    executeSQL(connName, countSql, db)
  ]);

  if (pageR.error) return { rows: [], total: 0, error: pageR.error };
  if (countR.error) {
    // count 出错时仍然返回当前页，但 total 标记为 -1
    return {
      rows: pageR.rows ?? [],
      total: -1,
      columns: pageR.columns,
      error: countR.error
    };
  }
  const cntRow = (countR.rows ?? [])[0] as any;
  const total = Number(cntRow?.c ?? cntRow?.C ?? 0);
  return {
    rows: pageR.rows ?? [],
    total,
    columns: pageR.columns
  };
}

// =============================================================================
// 流式表数据读取 - 通过既有的 getTableData(page, pageSize) IPC 分页拉取
// =============================================================================

export interface StreamTableOptions {
  /** 每批多少行，默认 2000；行数大或字段宽时调小 */
  pageSize?: number;
  /** 早停：返回 true 终止迭代 */
  signal?: { aborted: boolean };
}

/**
 * 流式遍历整张表，每批回调一次。绝不在内存里持有整表。
 *
 * 实现策略：复用驱动的 getTableData(page, pageSize) —— 它已经是按页 LIMIT/OFFSET，
 * 比把一整张表 SELECT * 拉到 Electron 主进程再 IPC 一次性返回安全得多。
 *
 * 注意：各驱动的 getTableData 没有强制 ORDER BY；并发写入时分页可能漂移。
 * 导出 / 备份场景里这个假设是合理的；强一致需求请在数据库层用快照隔离。
 */
export async function streamTableRows(
  connName: string,
  db: string,
  table: string,
  onChunk: (rows: Record<string, unknown>[], info: { offset: number; total: number }) => void | Promise<void>,
  opts: StreamTableOptions = {}
): Promise<{ totalRows: number }> {
  const pageSize = Math.max(1, opts.pageSize ?? 2000);
  let page = 1;
  let total = -1;
  let scanned = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (opts.signal?.aborted) break;
    const r = await api().getTableData(connName, db, table, page, pageSize);
    if (total < 0) total = r.total ?? 0;
    const rows = r.rows ?? [];
    if (rows.length === 0) break;
    await onChunk(rows, { offset: scanned, total });
    scanned += rows.length;
    page++;
    // 已遍历完所有行（按总数判断或取到的少于 pageSize）
    if (total >= 0 && scanned >= total) break;
    if (rows.length < pageSize) break;
  }
  return { totalRows: scanned };
}

/**
 * 流式批量插入：调用方通过 nextChunk() 持续返回数据，每批立即写入。
 * 插入失败立即抛错；调用方决定是否在失败前回滚。
 */
export async function bulkInsertChunked(
  connName: string,
  db: string,
  table: string,
  columns: string[],
  iter: AsyncIterable<Record<string, unknown>[]> | Iterable<Record<string, unknown>[]>,
  mode: 'append' | 'replace' | 'update' | 'copy' = 'append'
): Promise<{ affectedRows: number }> {
  let total = 0;
  // 第一批使用调用方指定的 mode（如 'replace' 会先 TRUNCATE），后续仅追加
  let isFirst = true;
  for await (const chunk of iter as AsyncIterable<Record<string, unknown>[]>) {
    if (chunk.length === 0) continue;
    const m = isFirst ? mode : (mode === 'replace' ? 'append' : mode);
    const r = await bulkInsert(connName, db, table, columns, chunk, m);
    total += r.affectedRows;
    isFirst = false;
  }
  return { affectedRows: total };
}

// =============================================================================
// 流式整库 dump - 只用元数据 + 分页 IPC，不在进程里持有任何整张表
// =============================================================================

import { quoteIdent } from '../utils/sqlDialects';
import { insertSqlChunk } from '../utils/fileIO';

export interface StreamDumpOptions {
  includeStructure?: boolean;
  includeData?: boolean;
  addDropTable?: boolean;
  /** 行批大小：每次取多少行写一条 INSERT */
  pageSize?: number;
  /** 单条 INSERT 里塞多少 VALUES，避免单条 SQL 过长 */
  rowsPerStatement?: number;
}

/**
 * 流式整库 dump。每写完一个 chunk 就 onChunk(text)。
 * 调用方负责把 chunk 拼成最终 Blob / 写到文件。
 */
export async function streamDumpDatabase(
  connName: string,
  type: DbType | undefined,
  db: string,
  onChunk: (chunk: string) => void | Promise<void>,
  options: StreamDumpOptions = {},
  onProgress?: (info: { tableIndex: number; totalTables: number; tableName: string; rowsDone: number; totalRows: number }) => void
): Promise<{ totalRows: number; totalTables: number }> {
  // ---- NoSQL：转发到驱动的 dumpDatabase（Redis 文本命令 / Mongo insertMany） ----
  if (type === 'Redis' || type === 'MongoDB') {
    const text = await dumpDatabase(connName, db, options);
    await onChunk(text);
    const lineCount = text.split('\n').length;
    onProgress?.({ tableIndex: 0, totalTables: 1, tableName: db, rowsDone: lineCount, totalRows: lineCount });
    return { totalRows: lineCount, totalTables: 1 };
  }

  const opts = {
    includeStructure: true,
    includeData: true,
    addDropTable: false,
    pageSize: 2000,
    rowsPerStatement: 200,
    ...options
  };

  // 引号风格按方言；MySQL 反引号，PG/SQLite/MSSQL 双引号，Oracle 也是双引号
  const quote: '`' | '"' = (type === 'MySQL' || type === 'MariaDB') ? '`' : '"';

  const tables = await listTables(connName, db);
  await onChunk(`-- Navicat 流式数据库导出\n-- Source: ${db}${type ? ` (${type})` : ''}\n-- Generated: ${new Date().toISOString()}\n\n`);
  if (type === 'MySQL' || type === 'MariaDB') {
    await onChunk(`SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n`);
  }

  let totalRows = 0;
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    await onChunk(`-- ----- Table: ${t.name} -----\n`);
    if (opts.addDropTable) {
      await onChunk(`DROP TABLE IF EXISTS ${quoteIdent(type, t.name)};\n`);
    }
    if (opts.includeStructure) {
      try {
        const ddl = await getCreateTableDDL(connName, db, t.name);
        if (ddl) {
          // DDL 通常已结尾，但有的驱动没带分号
          const trimmed = ddl.trimEnd();
          await onChunk(trimmed.endsWith(';') ? trimmed + '\n\n' : trimmed + ';\n\n');
        }
      } catch (e: any) {
        await onChunk(`-- ! 获取建表语句失败: ${e?.message ?? e}\n\n`);
      }
    }
    if (opts.includeData) {
      let columns: string[] | null = null;
      let rowsDone = 0;
      try {
        await streamTableRows(connName, db, t.name, async (rows, info) => {
          if (!columns) columns = Object.keys(rows[0] ?? {});
          if (columns.length === 0) return;
          await onChunk(insertSqlChunk(t.name, columns, rows, { quote, rowsPerStatement: opts.rowsPerStatement }));
          rowsDone += rows.length;
          totalRows += rows.length;
          onProgress?.({
            tableIndex: i,
            totalTables: tables.length,
            tableName: t.name,
            rowsDone,
            totalRows: info.total
          });
        }, { pageSize: opts.pageSize });
      } catch (e: any) {
        await onChunk(`-- ! 导出 ${t.name} 数据失败: ${e?.message ?? e}\n`);
      }
      await onChunk('\n');
    }
  }

  if (type === 'MySQL' || type === 'MariaDB') {
    await onChunk(`SET FOREIGN_KEY_CHECKS = 1;\n`);
  }
  return { totalRows, totalTables: tables.length };
}


import { buildUpdateSQL, buildDeleteSQL, buildMatchCountSQL } from '../utils/sqlDialects';

/** 用快照（任意列等值匹配）做行更新。匹配多于 1 行会拒绝。返回受影响行。 */
export async function updateRowBySnapshot(
  connName: string,
  type: DbType | undefined,
  db: string,
  table: string,
  whereSnapshot: Record<string, unknown>,
  whereCols: string[],
  changes: Record<string, unknown>
): Promise<{ affectedRows: number; error?: string }> {
  if (whereCols.length === 0) return { affectedRows: 0, error: '没有可用于匹配的列' };

  // ---- NoSQL：用驱动的 updateRow 即可，主键就是 key / _id ----
  if (type === 'Redis' || type === 'MongoDB') {
    try {
      const pkCols = type === 'Redis' ? ['key'] : (whereCols.includes('_id') ? ['_id'] : whereCols);
      const r = await updateRow(connName, db, table, pkCols, whereSnapshot, changes);
      return { affectedRows: r.affectedRows };
    } catch (e: any) {
      return { affectedRows: 0, error: e?.message ?? String(e) };
    }
  }

  // 先做 COUNT 校验，避免误更新
  const countSql = buildMatchCountSQL({ type, db, table, whereSnapshot, whereCols });
  const countR = await executeSQL(connName, countSql, db);
  if (countR.error) return { affectedRows: 0, error: countR.error };
  const matched = Number((countR.rows ?? [])[0]?.c ?? (countR.rows ?? [])[0]?.C ?? 0);
  if (matched === 0) return { affectedRows: 0, error: '快照无法匹配任何行（可能数据已被其他人修改）' };
  if (matched > 1) return { affectedRows: 0, error: `快照匹配到 ${matched} 行，拒绝更新（请用 SQL 编辑器手动 UPDATE）` };

  const updateSql = buildUpdateSQL({ type, db, table, changes, whereSnapshot, whereCols });
  const r = await executeSQL(connName, updateSql, db);
  if (r.error) return { affectedRows: 0, error: r.error };
  return { affectedRows: r.affectedRows ?? 0 };
}

/** 用快照做行删除。同样会先 COUNT 校验。 */
export async function deleteRowBySnapshot(
  connName: string,
  type: DbType | undefined,
  db: string,
  table: string,
  whereSnapshot: Record<string, unknown>,
  whereCols: string[]
): Promise<{ affectedRows: number; error?: string }> {
  if (whereCols.length === 0) return { affectedRows: 0, error: '没有可用于匹配的列' };

  // ---- NoSQL：用驱动的 deleteRows ----
  if (type === 'Redis' || type === 'MongoDB') {
    try {
      const pkCols = type === 'Redis' ? ['key'] : (whereCols.includes('_id') ? ['_id'] : whereCols);
      const r = await deleteRows(connName, db, table, pkCols, [whereSnapshot]);
      return { affectedRows: r.affectedRows };
    } catch (e: any) {
      return { affectedRows: 0, error: e?.message ?? String(e) };
    }
  }

  const countSql = buildMatchCountSQL({ type, db, table, whereSnapshot, whereCols });
  const countR = await executeSQL(connName, countSql, db);
  if (countR.error) return { affectedRows: 0, error: countR.error };
  const matched = Number((countR.rows ?? [])[0]?.c ?? (countR.rows ?? [])[0]?.C ?? 0);
  if (matched === 0) return { affectedRows: 0, error: '快照无法匹配任何行（可能数据已被其他人修改/删除）' };
  if (matched > 1) return { affectedRows: 0, error: `快照匹配到 ${matched} 行，拒绝删除（请用 SQL 编辑器手动 DELETE）` };

  const deleteSql = buildDeleteSQL({ type, db, table, whereSnapshot, whereCols });
  const r = await executeSQL(connName, deleteSql, db);
  if (r.error) return { affectedRows: 0, error: r.error };
  return { affectedRows: r.affectedRows ?? 0 };
}
