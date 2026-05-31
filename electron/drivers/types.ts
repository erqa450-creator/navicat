/**
 * 所有数据库驱动需要实现的统一接口。
 * dbManager 根据连接类型分发到对应驱动。
 */

export interface ConnectionConfig {
  name: string;
  type: 'MySQL' | 'PostgreSQL' | 'SQLite' | 'SQL Server' | 'Oracle' | 'MariaDB' | 'MongoDB' | 'Redis' | 'ClickHouse' | 'Cassandra' | 'Elasticsearch' | 'Snowflake';
  host: string;
  port: number;
  user: string;
  password: string;
  /** SQLite: 数据库文件路径；MongoDB: 默认数据库；其他可选 */
  database?: string;
  /** 驱动级高级连接选项 */
  advanced?: ConnectionAdvancedOptions;
  /** SSL/TLS 选项 - 适用于支持 TLS 的网络数据库（MySQL/PG/MSSQL/Mongo/Redis/CH） */
  ssl?: SslOptions;
  /** SSH 隧道选项 - 启用后会先建立隧道，再用本地端口连接到远端数据库 */
  ssh?: SshTunnelOptions;
  /** HTTP/HTTPS 选项（HTTP-native 驱动如 ClickHouse 使用） */
  http?: HttpOptions;
}

export interface SslOptions {
  enabled: boolean;
  /** 客户端密钥（PEM 内容或文件路径，路径以 file:// 开头或绝对路径开头） */
  key?: string;
  /** 客户端证书（PEM 内容或文件路径） */
  cert?: string;
  /** CA 证书（PEM 内容或文件路径） */
  ca?: string;
  /** 是否拒绝未授权证书。默认 true（更安全）。自签名证书时可关闭。 */
  rejectUnauthorized?: boolean;
  /** SNI - 服务器名指示，缺省由 host 推断 */
  servername?: string;
}

export type SshAuthMethod = 'password' | 'privateKeyFile' | 'privateKeyText';

export interface SshTunnelOptions {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  /** SSH 连接超时（秒），默认 10 秒 */
  timeoutSeconds?: number;
  /** 认证方式 */
  authMethod?: SshAuthMethod;
  /** 密码登录的密码 */
  password?: string;
  /** 私钥文件路径 */
  privateKeyFile?: string;
  /** 私钥文本内容 */
  privateKeyText?: string;
  /** 私钥的口令（如有） */
  passphrase?: string;
}

export interface HttpOptions {
  /** 是否启用 HTTPS（默认根据 url 推断） */
  https?: boolean;
  /** 自定义路径前缀（如 /chproxy） */
  pathPrefix?: string;
  /** 额外 HTTP 头 */
  headers?: Record<string, string>;
}

export type OracleConnectionRole =
  | 'default'
  | 'SYSDBA'
  | 'SYSOPER'
  | 'SYSASM'
  | 'SYSBACKUP'
  | 'SYSDG'
  | 'SYSKM'
  | 'SYSRAC';

export interface ConnectionAdvancedOptions {
  /** Navicat 本地设置位置，仅作连接元数据持久化 */
  settingsLocation?: string;
  /** 客户端字符集；'auto' 表示沿用驱动默认 */
  clientCharset?: string;
  /** 自动连接：应用启动后自动打开该连接 */
  autoConnect?: boolean;
  /** 是否启用 keepalive / ping 间隔 */
  keepAliveEnabled?: boolean;
  /** keepalive / ping 间隔秒数 */
  keepAliveSeconds?: number;
  /** 是否限制连接会话数 */
  sessionLimitEnabled?: boolean;
  /** 连接池 / 会话上限 */
  sessionLimit?: number;
  /** MySQL 客户端驱动程序；当前只有默认实现 */
  clientDriver?: 'default';
  /** MySQL 连接超时开关 */
  connectTimeoutEnabled?: boolean;
  /** MySQL 连接超时秒数 */
  connectTimeoutSeconds?: number;
  /** MySQL 读取超时开关 */
  readTimeoutEnabled?: boolean;
  /** MySQL 读取超时秒数 */
  readTimeoutSeconds?: number;
  /** MySQL 写入超时开关 */
  writeTimeoutEnabled?: boolean;
  /** MySQL 写入超时秒数 */
  writeTimeoutSeconds?: number;
  /** MySQL 压缩协议 */
  compress?: boolean;
  /** MySQL 命名管道 / 套接字 */
  socketEnabled?: boolean;
  /** 命名管道 / 套接字路径 */
  socketPath?: string;
  /** MySQL 兼容性选项；当前仅保留默认模式 */
  compatibilityMode?: 'default';
  /** Oracle 连接角色 */
  role?: OracleConnectionRole;
  /** Oracle 操作系统验证 */
  osAuthentication?: boolean;
}

export interface ColumnMeta {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
  comment?: string;
  defaultValue?: string | null;
  /** 是否自动递增（MySQL: EXTRA 含 auto_increment） */
  autoIncrement?: boolean;
  /** 是否 unsigned（MySQL：数值类型 + COLUMN_TYPE 含 unsigned） */
  unsigned?: boolean;
  /** 是否 zerofill（MySQL：数值类型 + COLUMN_TYPE 含 zerofill） */
  zerofill?: boolean;
  /** 是否虚拟列（MySQL: EXTRA 含 VIRTUAL GENERATED / STORED GENERATED） */
  virtual?: boolean;
  /** 字符集 */
  charset?: string | null;
  /** 排序规则 */
  collation?: string | null;
}

export interface IndexMeta {
  name: string;
  type: string;       // BTREE / HASH / FULLTEXT / SPATIAL ...
  columns: string[];  // 索引涉及的列
  unique: boolean;    // 是否唯一
  method?: string;    // 索引方法（多数情况下与 type 相同）
  comment?: string;
}

export interface ForeignKeyMeta {
  name: string;
  columns: string[];
  referencedSchema?: string;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate?: string;
  onDelete?: string;
}

/** Oracle/PostgreSQL 风格的序列 */
export interface SequenceMeta {
  name: string;
  /** 当前最近一次的值（如取不到则为 null） */
  lastValue?: number | null;
  minValue?: number | null;
  maxValue?: number | null;
  incrementBy?: number;
  cycleFlag?: boolean;
  cacheSize?: number;
  comment?: string;
}

/** 触发器（DDL 触发器 / 行触发器） */
export interface TriggerMeta {
  name: string;
  /** 触发表名称（可能跨 schema） */
  table: string;
  /** BEFORE / AFTER / INSTEAD OF */
  timing: string;
  /** INSERT/UPDATE/DELETE 等触发事件 */
  event: string;
  /** 触发器主体（PL/SQL 等），可选 */
  body?: string;
  /** 是否启用 */
  enabled?: boolean;
}

/** 物化视图 */
export interface MaterializedViewMeta {
  name: string;
  /** 刷新模式：ON DEMAND / ON COMMIT / NEVER */
  refreshMode?: string;
  /** 刷新方式：COMPLETE / FAST / FORCE */
  refreshMethod?: string;
  /** 上次刷新时间（字符串，便于跨驱动统一） */
  lastRefresh?: string;
  query?: string;
  comment?: string;
}

/** 同义词（Oracle / DB2 / SQL Server 都有此概念） */
export interface SynonymMeta {
  name: string;
  /** 指向的对象 schema */
  targetSchema?: string;
  targetObject: string;
  /** 公共/私有 */
  isPublic?: boolean;
}

/** 表分区信息 */
export interface PartitionMeta {
  name: string;
  /** RANGE / LIST / HASH / INTERVAL ... */
  partitionType: string;
  /** 高边界（RANGE）/ 列值（LIST）等 */
  highValue?: string;
  /** 数据行数（如可获取） */
  rows?: number;
  tablespace?: string;
}

/** 数据库会话 / 进程（Oracle V$SESSION、PG pg_stat_activity、MySQL processlist） */
export interface DbSessionInfo {
  id: string | number;
  user?: string;
  host?: string;
  db?: string;
  command?: string;
  state?: string;
  /** 已连接秒数 */
  durationSec?: number;
  sql?: string;
}

/** 服务端键值对（变量 / 状态指标） */
export interface ServerKV {
  name: string;
  value: string;
  /** 可选分组，便于 UI 折叠（如 "Connections", "InnoDB", "Replication"） */
  group?: string;
}

/** 服务端统计（变量 + 运行时指标） */
export interface ServerStats {
  variables: ServerKV[];
  status: ServerKV[];
}

/** 数据库账号 / 用户元信息（跨方言取最大公约数） */
export interface DbUserInfo {
  user: string;
  /** MySQL/MariaDB 的 Host；其他方言通常为空 */
  host?: string;
  /** 认证方式 / 插件 / 角色类型 */
  plugin?: string;
  /** 'Y' / 'N' 或方言原值；UI 视情况标红 */
  expires?: string;
  locked?: boolean;
  /** 该账号是否为超级用户 / role / sysadmin */
  superuser?: boolean;
  comment?: string;
}

/** 创建用户的参数（最大公约数） */
export interface CreateUserOptions {
  user: string;
  host?: string;
  password?: string;
  /** MySQL 认证插件，PG 角色属性等；驱动按需解释 */
  plugin?: string;
  /** 默认数据库 / 默认 schema（可选） */
  defaultDb?: string;
  /** 是否赋予超级用户/角色（默认 false） */
  superuser?: boolean;
}

/** 授权 / 撤权参数 */
export interface PrivilegeChange {
  user: string;
  host?: string;
  /** 'ALL' 或具体权限列表（如 ['SELECT','INSERT']） */
  privileges: string[] | 'ALL';
  /** scope: { db, table } */
  db?: string;
  table?: string;
  withGrantOption?: boolean;
}

export interface TableMeta {
  name: string;
  rows: number;
  engine?: string;
  comment?: string;
  createdAt?: string;
}

export interface ExecuteResult {
  rows?: Record<string, unknown>[];
  affectedRows?: number;
  columns?: string[];
  error?: string;
}

export interface ScriptStatementResult {
  sql: string;
  ok: boolean;
  affectedRows?: number;
  rowCount?: number;
  error?: string;
}

export interface ScriptResult {
  results: ScriptStatementResult[];
  totalOk: number;
  totalFail: number;
}

/** 所有驱动都要实现的最小接口集 */
export interface DbDriver {
  type: ConnectionConfig['type'];

  /** 测试连接 */
  test(cfg: ConnectionConfig): Promise<{ ok: boolean; error?: string }>;

  /** 建立持久连接（池） */
  open(cfg: ConnectionConfig): Promise<{ ok: boolean; error?: string }>;

  /** 关闭连接 */
  close(name: string): Promise<void>;

  /** 列出所有数据库 / namespace */
  listDatabases(name: string): Promise<string[]>;

  /** 列出某库下的所有表 / 集合 */
  listTables(name: string, db: string): Promise<TableMeta[]>;

  /** 列出视图（不支持的返回空） */
  listViews(name: string, db: string): Promise<string[]>;

  /** 列出函数和过程 */
  listFunctions(name: string, db: string): Promise<{ functions: string[]; procedures: string[] }>;

  /** 表的列定义 */
  getTableColumns(name: string, db: string, table: string): Promise<ColumnMeta[]>;

  /** 表的索引定义。SQLite/Mongo/Redis 等可返回空数组。 */
  getTableIndexes?(name: string, db: string, table: string): Promise<IndexMeta[]>;

  /** 表的外键定义。不支持的驱动可返回空数组。 */
  getTableForeignKeys?(name: string, db: string, table: string): Promise<ForeignKeyMeta[]>;

  /** 取一页表数据 */
  getTableData(name: string, db: string, table: string, page: number, pageSize: number): Promise<{ rows: Record<string, unknown>[]; total: number }>;

  /** 取整表数据 */
  getAllTableData(name: string, db: string, table: string): Promise<Record<string, unknown>[]>;

  /** 执行单条 SQL（NoSQL 驱动可以解释为命令） */
  execute(name: string, sql: string, db?: string): Promise<ExecuteResult>;

  /** 执行多条 SQL 脚本 */
  executeScript(name: string, sql: string, db?: string): Promise<ScriptResult>;

  /** 可取消的执行：driver 在内部跟踪 queryId 与会话/请求的关系，方便后续 cancelQuery 中止它。
   *  不支持的 driver 可以省略；调用方应该回退到普通 execute。 */
  executeCancellable?(name: string, sql: string, db: string | undefined, queryId: string): Promise<ExecuteResult>;

  /** 取消正在执行的查询。返回 ok=true 表示取消信号已发出。 */
  cancelQuery?(name: string, queryId: string): Promise<{ ok: boolean; error?: string }>;

  /** SHOW CREATE TABLE / pg_dump 等 */
  getCreateTableDDL(name: string, db: string, table: string): Promise<string>;

  /** 创建数据库 */
  createDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;

  /** 删除数据库 */
  dropDatabase(name: string, db: string): Promise<{ ok: boolean; error?: string }>;

  /** 删除表 */
  dropTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;

  /** 清空表 */
  truncateTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;

  /** 整库 dump 成 SQL 脚本 */
  dumpDatabase(name: string, db: string, options?: { includeStructure?: boolean; includeData?: boolean; addDropTable?: boolean }): Promise<string>;

  /** 批量插入 */
  bulkInsert(name: string, db: string, table: string, columns: string[], rows: Record<string, unknown>[], mode: 'append' | 'replace' | 'update' | 'copy'): Promise<{ ok: boolean; affectedRows: number; error?: string }>;

  /** 更新单行（用主键定位） */
  updateRow(name: string, db: string, table: string, pkColumns: string[], pkValues: Record<string, unknown>, changes: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; error?: string }>;

  /** 删除多行 */
  deleteRows(name: string, db: string, table: string, pkColumns: string[], pkValuesList: Record<string, unknown>[]): Promise<{ ok: boolean; affectedRows: number; error?: string }>;

  /** 插入单行 */
  insertRow(name: string, db: string, table: string, row: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; insertedId?: unknown; error?: string }>;

  // ============ 扩展能力 ============

  /** 修改数据库字符集/排序规则 */
  alterDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;

  /** 复制表（结构 + 可选数据） */
  duplicateTable(name: string, db: string, srcTable: string, newTable: string, includeData: boolean): Promise<{ ok: boolean; error?: string }>;

  /** 重命名表 */
  renameTable(name: string, db: string, oldName: string, newName: string): Promise<{ ok: boolean; error?: string }>;

  /** 表维护：ANALYZE / OPTIMIZE / CHECK / REPAIR */
  maintainTable(name: string, db: string, table: string, op: 'analyze' | 'optimize' | 'check' | 'repair'): Promise<{ ok: boolean; output: string; error?: string }>;

  /** 全库搜索：在所有表的所有 varchar/text 字段中搜索关键字 */
  searchInDatabase(name: string, db: string, keyword: string, options?: { searchObjectNames?: boolean; searchData?: boolean; caseSensitive?: boolean }): Promise<{
    objects: { type: 'table' | 'column' | 'view' | 'function'; table?: string; column?: string; name: string }[];
    rows: { table: string; column: string; value: string; pk?: Record<string, unknown> }[];
  }>;

  // ============ 增量扩展能力（按需实现） ============

  /** 列出 schema/数据库下的所有序列（Oracle / PostgreSQL） */
  listSequences?(name: string, db: string): Promise<SequenceMeta[]>;
  /** 创建序列 */
  createSequence?(name: string, db: string, seq: string, opts?: { startWith?: number; incrementBy?: number; minValue?: number; maxValue?: number; cache?: number; cycle?: boolean }): Promise<{ ok: boolean; error?: string }>;
  /** 删除序列 */
  dropSequence?(name: string, db: string, seq: string): Promise<{ ok: boolean; error?: string }>;

  /** 列出表/schema 下的触发器 */
  listTriggers?(name: string, db: string, table?: string): Promise<TriggerMeta[]>;
  /** 启用/禁用触发器 */
  setTriggerEnabled?(name: string, db: string, trigger: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>;
  /** 删除触发器 */
  dropTrigger?(name: string, db: string, trigger: string): Promise<{ ok: boolean; error?: string }>;

  /** 列出物化视图 */
  listMaterializedViews?(name: string, db: string): Promise<MaterializedViewMeta[]>;
  /** 刷新物化视图 */
  refreshMaterializedView?(name: string, db: string, mv: string, method?: 'COMPLETE' | 'FAST'): Promise<{ ok: boolean; error?: string }>;
  /** 删除物化视图 */
  dropMaterializedView?(name: string, db: string, mv: string): Promise<{ ok: boolean; error?: string }>;

  /** 列出同义词 */
  listSynonyms?(name: string, db: string): Promise<SynonymMeta[]>;

  /** 列出表的分区 */
  listPartitions?(name: string, db: string, table: string): Promise<PartitionMeta[]>;

  /** 列出当前实例的活跃会话 / 进程 */
  listSessions?(name: string): Promise<DbSessionInfo[]>;
  /** 杀掉某个会话 / 进程 */
  killSession?(name: string, sessionId: string | number): Promise<{ ok: boolean; error?: string }>;

  /** 服务端变量 + 状态指标（跨方言）。不支持的驱动返回空。 */
  serverStats?(name: string): Promise<ServerStats>;

  // ===== 用户 / 账号管理（跨方言） =====

  /** 列出实例 / 数据库下的所有账号 / 角色。 */
  listUsers?(name: string, db?: string): Promise<DbUserInfo[]>;

  /** 创建账号 / 角色 */
  createUser?(name: string, opts: CreateUserOptions): Promise<{ ok: boolean; error?: string }>;

  /** 删除账号 / 角色 */
  dropUser?(name: string, user: string, host?: string): Promise<{ ok: boolean; error?: string }>;

  /** 设置（重置）密码 */
  setUserPassword?(name: string, user: string, password: string, host?: string): Promise<{ ok: boolean; error?: string }>;

  /** 锁定 / 解锁 */
  setUserLocked?(name: string, user: string, locked: boolean, host?: string): Promise<{ ok: boolean; error?: string }>;

  /** 查看用户当前授权（每个驱动按方言返回一组 GRANT 文本行） */
  listUserGrants?(name: string, user: string, host?: string): Promise<string[]>;

  /** 授权 */
  grantPrivileges?(name: string, change: PrivilegeChange): Promise<{ ok: boolean; error?: string }>;

  /** 撤权 */
  revokePrivileges?(name: string, change: PrivilegeChange): Promise<{ ok: boolean; error?: string }>;

  /** 取对象的 DDL（视图 / 触发器 / 序列 / 函数 / 物化视图 / 包等） */
  getObjectDDL?(name: string, db: string, kind: 'TABLE' | 'VIEW' | 'TRIGGER' | 'SEQUENCE' | 'FUNCTION' | 'PROCEDURE' | 'PACKAGE' | 'PACKAGE_BODY' | 'MATERIALIZED_VIEW' | 'SYNONYM', objName: string): Promise<string>;
}

/** 工具函数：把任意值转成可序列化（IPC 传输安全） */
export function serializeValue(v: unknown): unknown {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return `0x${v.toString('hex').toUpperCase()}`;
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace('Z', '').slice(0, 19);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v;
}

/** 序列化整行 */
export function serializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = serializeValue(v);
  return out;
}

/** 拆分多语句 SQL（处理引号、注释） */
export function splitSQLStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = '';
  let inSingle = false, inDouble = false, inBacktick = false;
  let inLineComment = false, inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (inLineComment) { buf += ch; if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { buf += ch; if (ch === '*' && next === '/') { buf += next; i++; inBlockComment = false; } continue; }
    if (inSingle) { buf += ch; if (ch === '\\' && next) { buf += next; i++; continue; } if (ch === "'") inSingle = false; continue; }
    if (inDouble) { buf += ch; if (ch === '\\' && next) { buf += next; i++; continue; } if (ch === '"') inDouble = false; continue; }
    if (inBacktick) { buf += ch; if (ch === '`') inBacktick = false; continue; }
    if (ch === '-' && next === '-') { inLineComment = true; buf += ch; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; buf += ch + next; i++; continue; }
    if (ch === "'") { inSingle = true; buf += ch; continue; }
    if (ch === '"') { inDouble = true; buf += ch; continue; }
    if (ch === '`') { inBacktick = true; buf += ch; continue; }
    if (ch === ';') { const stmt = buf.trim(); if (stmt) out.push(stmt); buf = ''; continue; }
    buf += ch;
  }
  const last = buf.trim();
  if (last) out.push(last);
  return out;
}

/** SQL 字面量 escape（CSV/dump 用） */
export function escapeSqlValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\r?\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/\0/g, '\\0')}'`;
}
