/**
 * Snowflake 驱动 - 通过官方 snowflake-sdk（HTTPS REST 协议）接入。
 *
 * 概念映射（Snowflake 三层结构 → Navicat 两层）：
 *   "数据库"   = Snowflake DATABASE
 *   "表"       = SCHEMA.TABLE 形式的全限定名（PUBLIC schema 简写为 TABLE）
 *   "视图"     = SCHEMA.VIEW
 *   "函数/过程" = SCHEMA.FUNCTION / SCHEMA.PROCEDURE
 *   "序列"     = SCHEMA.SEQUENCE
 *   "物化视图"  = SCHEMA.MV（Snowflake Enterprise 才支持）
 *
 * SQL 入口：复用标准 SQL 拆分器；多语句脚本逐句执行（snowflake-sdk 不直接支持
 * 多语句，必须 split + 顺序执行）。
 *
 * 取消：
 *   snowflake-sdk 1.x/2.x 没有公开"中止单条 statement"的接口；我们用并行的
 *   `SYSTEM$CANCEL_QUERY('<query_id>')` 命令实现：执行时先记录 statement.getStatementId()
 *   到 runningQueries map，cancelQuery 拿这个 id 调系统函数。
 *
 * 用户管理：
 *   Snowflake 用 USER + ROLE 模型；listUsers 走 SHOW USERS，授权用 GRANT/REVOKE。
 *   锁 / 解锁通过 ALTER USER ... SET DISABLED = TRUE/FALSE。
 *
 * 网络：
 *   Snowflake 走 HTTPS 到 <account>.snowflakecomputing.com，不走 SSH 隧道；
 *   ConnectionConfig.host 用作 account identifier（如 myorg-myacc 或带域名）。
 */

import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta,
  SequenceMeta, TriggerMeta, MaterializedViewMeta, PartitionMeta,
  DbDriver, ServerKV, DbUserInfo, CreateUserOptions, PrivilegeChange,
  serializeRow, splitSQLStatements, escapeSqlValue
} from './types';

// 懒加载 snowflake-sdk（避免 vite 在渲染端打包它）
let snowflake: any = null;
function getSnowflake(): any {
  if (!snowflake) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    snowflake = require('snowflake-sdk');
    try { snowflake.configure?.({ logLevel: 'OFF', additionalLogToConsole: false }); }
    catch { /* ignore */ }
  }
  return snowflake;
}

// =============================================================================
// 连接 / 取消槽位
// =============================================================================

interface ConnHandle {
  /** snowflake-sdk Connection 对象 */
  client: any;
  cfg: ConnectionConfig;
}

const conns = new Map<string, ConnHandle>();
/** queryId → { connName, statementId } */
const runningQueries = new Map<string, { connName: string; statementId: string | null; aborted: boolean }>();

function getHandle(name: string): ConnHandle {
  const h = conns.get(name);
  if (!h) throw new Error(`连接 "${name}" 未打开`);
  return h;
}
function getClient(name: string): any { return getHandle(name).client; }
function getCfg(name: string): ConnectionConfig { return getHandle(name).cfg; }

/**
 * 把 ConnectionConfig 拼成 snowflake-sdk 的 ConnectionOptions。
 *
 * host 字段语义：
 *   - 优先解释为 account identifier（如 "myorg-myacct" 或 "abc12345.us-east-1"）
 *   - 若用户填了完整 URL（含 https:// 或 .snowflakecomputing.com），自动剥离前缀
 *
 * cfg.database 形如 "MYDB" 或 "MYDB.PUBLIC"：
 *   - 单段：作为默认 database
 *   - 双段：拆出 database + schema
 *
 * 额外通过 cfg.http?.headers 传递的字段会被识别：
 *   warehouse / role / schema / authenticator / token
 */
export function buildSnowflakeOptions(cfg: ConnectionConfig): any {
  if (!cfg.host) throw new Error('Snowflake 需要在主机字段填 account 标识 (例如 myorg-myacct)');
  let account = String(cfg.host).trim();
  account = account.replace(/^https?:\/\//, '').replace(/\.snowflakecomputing\.com\/?$/i, '').replace(/\/$/, '');
  if (!account) throw new Error('Snowflake account 解析为空');

  const opts: any = {
    account,
    application: 'NavicatClone',
    clientSessionKeepAlive: true,
    rowMode: 'object'
  };
  if (cfg.user) opts.username = cfg.user;
  if (cfg.password) opts.password = cfg.password;

  // database / schema 解析
  if (cfg.database) {
    const parts = String(cfg.database).split('.');
    if (parts.length >= 1 && parts[0]) opts.database = parts[0];
    if (parts.length >= 2 && parts[1]) opts.schema = parts[1];
  }

  // 通过 http.headers 传递的 Snowflake 专属字段
  const extra = cfg.http?.headers ?? {};
  for (const [k, v] of Object.entries(extra)) {
    const lower = String(k).toLowerCase();
    if (lower === 'warehouse' && v) opts.warehouse = String(v);
    else if (lower === 'role' && v) opts.role = String(v);
    else if (lower === 'schema' && v) opts.schema = String(v);
    else if (lower === 'authenticator' && v) opts.authenticator = String(v);
    else if (lower === 'token' && v) opts.token = String(v);
  }

  // 自定义 endpoint（私有部署 / VPCE）
  if (cfg.http?.pathPrefix && /^https?:\/\//i.test(cfg.http.pathPrefix)) {
    opts.accessUrl = cfg.http.pathPrefix;
  }

  // SSL 选项：Snowflake 强制 TLS；我们尊重 rejectUnauthorized=false 用于本地代理
  if (cfg.ssl?.enabled && cfg.ssl.rejectUnauthorized === false) {
    opts.disableOCSPChecks = true;
  }

  if (cfg.port && cfg.port !== 443) opts.port = cfg.port;

  return opts;
}

/** 用 promise 包装 snowflake-sdk 的 connect */
function connectAsync(client: any): Promise<void> {
  return new Promise((resolve, reject) => {
    client.connect((err: any) => err ? reject(err) : resolve());
  });
}

/** 销毁连接 */
function destroyAsync(client: any): Promise<void> {
  return new Promise((resolve) => {
    try {
      client.destroy((err: any) => {
        if (err) {
          // 不阻塞清理流程
          // eslint-disable-next-line no-console
          console.warn('[snowflake] destroy:', err.message ?? err);
        }
        resolve();
      });
    } catch { resolve(); }
  });
}

// =============================================================================
// SQL 执行
// =============================================================================

interface ExecResult {
  rows: Record<string, unknown>[];
  columns: string[];
  affectedRows?: number;
  statementId?: string;
}

/**
 * 异步执行一条 SQL，返回结果集 + statement id（用于 cancel）。
 *
 * 通过 binds 传参时调用方需自行确保数据类型与 SQL 占位符匹配。
 */
function execSql(client: any, sql: string, binds?: any[]): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const stmt = client.execute({
      sqlText: sql,
      binds: binds && binds.length > 0 ? binds : undefined,
      complete: (err: any, _stmt: any, rows: any[] | undefined) => {
        if (err) { reject(err); return; }
        const cols: string[] = [];
        try {
          for (const c of (_stmt.getColumns?.() ?? [])) cols.push(String(c.getName?.() ?? c.name ?? ''));
        } catch { /* ignore */ }
        resolve({
          rows: Array.isArray(rows) ? rows.map((r) => serializeRow(r as Record<string, unknown>)) : [],
          columns: cols,
          affectedRows: typeof _stmt.getNumUpdatedRows === 'function' ? Number(_stmt.getNumUpdatedRows() ?? 0) : undefined,
          statementId: _stmt.getStatementId?.() ?? _stmt.getQueryId?.() ?? undefined
        });
      }
    });
    // 取消槽里立刻塞一个临时记录（complete 之前能取消）
    void stmt;
  });
}

/** 跑一个 SHOW / SELECT，把所有行拿回来；不在乎 statement id。 */
async function show(client: any, sql: string): Promise<Record<string, unknown>[]> {
  const r = await execSql(client, sql);
  return r.rows;
}

// =============================================================================
// 标识符 / 表名工具
// =============================================================================

/** Snowflake 标识符：双引号 + 内部双引号转义。
 *  调用方传入的应该是"未引号"的纯名称（如 `users`），输出是 `"users"`。 */
export function sfIdent(name: string): string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Snowflake 标识符不能为空');
  }
  if (/[\x00-\x1F]/.test(name)) {
    throw new Error('Snowflake 标识符含控制字符');
  }
  if (name.length > 255) {
    throw new Error(`Snowflake 标识符过长: ${name.slice(0, 60)}...`);
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

/** 字符串字面量 */
export function sfLit(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

/**
 * 把一个标识符规范化为 INFORMATION_SCHEMA 里实际存储的形式。
 *
 * Snowflake 规则：
 *   - 未引号标识符（user 输入 `users`）→ 内部存储为大写 `USERS`
 *   - 引号标识符（user 输入 `"users"`）→ 大小写保留
 *
 * 我们的 displayName 输出永远不带引号，所以默认按"未引号"处理：把它转为大写
 * 后再去 INFORMATION_SCHEMA 里匹配。如果用户的标识符里夹杂了双引号，说明是
 * 引号形式，我们剥掉引号但保留大小写。
 */
export function sfMetaName(name: string): string {
  if (typeof name !== 'string' || name.length === 0) return name;
  // 引号形式 → 剥掉引号，保留大小写
  if (name.startsWith('"') && name.endsWith('"')) {
    return name.slice(1, -1).replace(/""/g, '"');
  }
  // 普通形式 → 转大写
  return name.toUpperCase();
}

/** 把 "schema.table" 拆开；缺省 schema = PUBLIC */
export function splitFqn(table: string): { schema: string; tname: string } {
  // 支持引号形式 "schema"."table"，但优先按未引号拆
  const m = /^"((?:[^"]|"")+)"\."((?:[^"]|"")+)"$/.exec(table);
  if (m) return { schema: m[1].replace(/""/g, '"'), tname: m[2].replace(/""/g, '"') };
  const idx = table.indexOf('.');
  if (idx > 0) return { schema: table.slice(0, idx), tname: table.slice(idx + 1) };
  return { schema: 'PUBLIC', tname: table };
}

/** 把 db + (schema.table) 拼成完整三段式 "DB"."SCHEMA"."TABLE" */
export function sfFqn(db: string, table: string): string {
  const { schema, tname } = splitFqn(table);
  return `${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`;
}

/** schema=PUBLIC 时简写为 table，否则 schema.table */
export function displayName(schema: string, name: string): string {
  return schema.toUpperCase() === 'PUBLIC' ? name : `${schema}.${name}`;
}

// =============================================================================
// 驱动主体
// =============================================================================

export const SnowflakeDriver: DbDriver = {
  type: 'Snowflake' as any,

  async test(cfg) {
    let client: any = null;
    try {
      const sf = getSnowflake();
      client = sf.createConnection(buildSnowflakeOptions(cfg));
      await connectAsync(client);
      await execSql(client, 'SELECT 1');
      await destroyAsync(client);
      return { ok: true };
    } catch (e: any) {
      if (client) await destroyAsync(client).catch(() => {});
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (conns.has(cfg.name)) return { ok: true };
    try {
      const sf = getSnowflake();
      const client = sf.createConnection(buildSnowflakeOptions(cfg));
      await connectAsync(client);
      conns.set(cfg.name, { client, cfg });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const h = conns.get(name);
    if (h) {
      try { await destroyAsync(h.client); } catch { /* ignore */ }
      conns.delete(name);
    }
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) runningQueries.delete(qid);
    }
  },

  // ===== 库 / 对象列举 =====

  async listDatabases(name) {
    const c = getClient(name);
    const rows = await show(c,
      `SELECT DATABASE_NAME FROM SNOWFLAKE.INFORMATION_SCHEMA.DATABASES
       WHERE DATABASE_NAME NOT IN ('SNOWFLAKE','SNOWFLAKE_SAMPLE_DATA','UTIL_DB')
          OR (DATABASE_NAME = 'SNOWFLAKE_SAMPLE_DATA' AND IS_CURRENT = 'YES')
       ORDER BY DATABASE_NAME`);
    if (rows.length > 0) return rows.map((r) => String(r.DATABASE_NAME ?? r.database_name ?? ''));
    // 退化：SHOW DATABASES（不需要 SNOWFLAKE.INFORMATION_SCHEMA 权限时）
    const showRows = await show(c, 'SHOW DATABASES');
    return showRows.map((r) => String(r.name ?? r.NAME ?? '')).filter(Boolean);
  },

  async listTables(name, db) {
    const c = getClient(name);
    if (!db) return [];
    const rows = await show(c,
      `SELECT TABLE_SCHEMA, TABLE_NAME, ROW_COUNT, COMMENT
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
         AND TABLE_TYPE IN ('BASE TABLE','EXTERNAL TABLE','TEMPORARY TABLE','TRANSIENT')
       ORDER BY TABLE_SCHEMA, TABLE_NAME`);
    return rows.map((r): TableMeta => ({
      name: displayName(String(r.TABLE_SCHEMA ?? ''), String(r.TABLE_NAME ?? '')),
      rows: Number(r.ROW_COUNT ?? 0),
      engine: 'Snowflake',
      comment: r.COMMENT ? String(r.COMMENT) : '',
      createdAt: ''
    }));
  },

  async listViews(name, db) {
    const c = getClient(name);
    if (!db) return [];
    const rows = await show(c,
      `SELECT TABLE_SCHEMA, TABLE_NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.VIEWS
       WHERE TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY TABLE_SCHEMA, TABLE_NAME`);
    return rows.map((r) => displayName(String(r.TABLE_SCHEMA ?? ''), String(r.TABLE_NAME ?? '')));
  },

  async listFunctions(name, db) {
    const c = getClient(name);
    if (!db) return { functions: [], procedures: [] };
    const fns = await show(c,
      `SELECT FUNCTION_SCHEMA AS SCHEMA, FUNCTION_NAME AS NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.FUNCTIONS
       WHERE FUNCTION_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY SCHEMA, NAME`);
    const procs = await show(c,
      `SELECT PROCEDURE_SCHEMA AS SCHEMA, PROCEDURE_NAME AS NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.PROCEDURES
       WHERE PROCEDURE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY SCHEMA, NAME`);
    return {
      functions: fns.map((r) => displayName(String(r.SCHEMA ?? ''), String(r.NAME ?? ''))),
      procedures: procs.map((r) => displayName(String(r.SCHEMA ?? ''), String(r.NAME ?? '')))
    };
  },

  async getTableColumns(name, db, table) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    const rows = await show(c,
      `SELECT C.COLUMN_NAME, C.DATA_TYPE, C.CHARACTER_MAXIMUM_LENGTH,
              C.NUMERIC_PRECISION, C.NUMERIC_SCALE,
              C.IS_NULLABLE, C.COLUMN_DEFAULT, C.COMMENT,
              C.IS_IDENTITY,
              C.COLLATION_NAME,
              CASE WHEN PK.COLUMN_NAME IS NOT NULL THEN 'YES' ELSE 'NO' END AS IS_PK
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS C
       LEFT JOIN (
         SELECT KCU.COLUMN_NAME, KCU.TABLE_NAME, KCU.TABLE_SCHEMA
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON TC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND TC.TABLE_SCHEMA = KCU.TABLE_SCHEMA
          AND TC.TABLE_NAME = KCU.TABLE_NAME
         WHERE TC.CONSTRAINT_TYPE = 'PRIMARY KEY'
           AND TC.TABLE_NAME = ${sfLit(metaTable)}
           AND TC.TABLE_SCHEMA = ${sfLit(metaSchema)}
       ) PK ON PK.COLUMN_NAME = C.COLUMN_NAME
       WHERE C.TABLE_SCHEMA = ${sfLit(metaSchema)} AND C.TABLE_NAME = ${sfLit(metaTable)}
       ORDER BY C.ORDINAL_POSITION`);
    return rows.map((row): ColumnMeta => {
      const dt = String(row.DATA_TYPE ?? '');
      let typeStr = dt;
      const cmlen = row.CHARACTER_MAXIMUM_LENGTH;
      const np = row.NUMERIC_PRECISION;
      const ns = row.NUMERIC_SCALE;
      if (/^TEXT|VARCHAR|CHAR|STRING/i.test(dt) && cmlen) {
        typeStr = `${dt}(${cmlen})`;
      } else if (/^NUMBER|DECIMAL|NUMERIC/i.test(dt) && np != null) {
        typeStr = ns != null ? `${dt}(${np},${ns})` : `${dt}(${np})`;
      }
      return {
        name: String(row.COLUMN_NAME ?? ''),
        type: typeStr,
        nullable: String(row.IS_NULLABLE ?? '').toUpperCase() === 'YES',
        pk: String(row.IS_PK ?? '').toUpperCase() === 'YES',
        comment: row.COMMENT ? String(row.COMMENT) : '',
        defaultValue: row.COLUMN_DEFAULT == null ? null : String(row.COLUMN_DEFAULT),
        autoIncrement: String(row.IS_IDENTITY ?? '').toUpperCase() === 'YES',
        collation: row.COLLATION_NAME ? String(row.COLLATION_NAME) : null
      };
    });
  },

  async getTableIndexes(name, db, table) {
    // Snowflake 没有 B-Tree 索引概念；只有 PRIMARY KEY / UNIQUE 约束 + 聚簇键
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    const out: IndexMeta[] = [];

    // 1) 主键 / 唯一约束
    try {
      const rows = await show(c,
        `SELECT TC.CONSTRAINT_NAME, TC.CONSTRAINT_TYPE,
                LISTAGG(KCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS COLS
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON TC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND TC.TABLE_SCHEMA = KCU.TABLE_SCHEMA
          AND TC.TABLE_NAME = KCU.TABLE_NAME
         WHERE TC.TABLE_SCHEMA = ${sfLit(metaSchema)} AND TC.TABLE_NAME = ${sfLit(metaTable)}
           AND TC.CONSTRAINT_TYPE IN ('PRIMARY KEY','UNIQUE')
         GROUP BY TC.CONSTRAINT_NAME, TC.CONSTRAINT_TYPE`);
      for (const r of rows) {
        const cols = String(r.COLS ?? '').split(',').filter(Boolean);
        out.push({
          name: String(r.CONSTRAINT_NAME ?? ''),
          type: String(r.CONSTRAINT_TYPE ?? '') === 'PRIMARY KEY' ? 'PRIMARY' : 'UNIQUE',
          method: 'CONSTRAINT',
          columns: cols,
          unique: true,
          comment: '约束（Snowflake 不强制实现）'
        });
      }
    } catch { /* ignore */ }

    // 2) 聚簇键（CLUSTERING）
    try {
      const rows = await show(c,
        `SELECT CLUSTERING_KEY
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = ${sfLit(metaSchema)} AND TABLE_NAME = ${sfLit(metaTable)}
           AND CLUSTERING_KEY IS NOT NULL`);
      const ck = rows[0]?.CLUSTERING_KEY ?? rows[0]?.clustering_key;
      if (ck) {
        // 形如 "LINEAR(col1, col2)"
        const m = /\(([^)]+)\)/.exec(String(ck));
        const cols = m ? m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')) : [];
        out.push({
          name: 'CLUSTERING_KEY',
          type: 'CLUSTERING',
          method: 'LINEAR',
          columns: cols,
          unique: false,
          comment: String(ck)
        });
      }
    } catch { /* ignore */ }

    return out;
  },

  async getTableForeignKeys(name, db, table) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    try {
      const rows = await show(c,
        `SELECT RC.CONSTRAINT_NAME AS NAME,
                LISTAGG(KCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS LOCAL_COLS,
                RKCU.TABLE_SCHEMA AS REF_SCHEMA,
                RKCU.TABLE_NAME AS REF_TABLE,
                LISTAGG(RKCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS REF_COLS,
                RC.UPDATE_RULE,
                RC.DELETE_RULE
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS RC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON RC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND RC.CONSTRAINT_SCHEMA = KCU.CONSTRAINT_SCHEMA
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE RKCU
           ON RC.UNIQUE_CONSTRAINT_NAME = RKCU.CONSTRAINT_NAME
          AND RC.UNIQUE_CONSTRAINT_SCHEMA = RKCU.CONSTRAINT_SCHEMA
          AND KCU.ORDINAL_POSITION = RKCU.ORDINAL_POSITION
         WHERE KCU.TABLE_SCHEMA = ${sfLit(metaSchema)} AND KCU.TABLE_NAME = ${sfLit(metaTable)}
         GROUP BY RC.CONSTRAINT_NAME, RKCU.TABLE_SCHEMA, RKCU.TABLE_NAME, RC.UPDATE_RULE, RC.DELETE_RULE`);
      return rows.map((r): ForeignKeyMeta => ({
        name: String(r.NAME ?? ''),
        columns: String(r.LOCAL_COLS ?? '').split(',').filter(Boolean),
        referencedSchema: r.REF_SCHEMA ? String(r.REF_SCHEMA) : undefined,
        referencedTable: String(r.REF_TABLE ?? ''),
        referencedColumns: String(r.REF_COLS ?? '').split(',').filter(Boolean),
        onUpdate: r.UPDATE_RULE ? String(r.UPDATE_RULE) : undefined,
        onDelete: r.DELETE_RULE ? String(r.DELETE_RULE) : undefined
      }));
    } catch { return []; }
  },

  // ===== 数据查阅 =====

  async getTableData(name, db, table, page, pageSize) {
    const c = getClient(name);
    const safe = Math.min(Math.max(1, pageSize | 0), 1_000_000);
    const offset = Math.max(0, (page - 1) * safe);
    const cnt = await execSql(c, `SELECT COUNT(*) AS C FROM ${sfFqn(db, table)}`);
    const total = Number(cnt.rows[0]?.C ?? cnt.rows[0]?.c ?? 0);
    const data = await execSql(c, `SELECT * FROM ${sfFqn(db, table)} LIMIT ${safe} OFFSET ${offset}`);
    return { rows: data.rows, total };
  },

  async getAllTableData(name, db, table) {
    const c = getClient(name);
    const r = await execSql(c, `SELECT * FROM ${sfFqn(db, table)}`);
    return r.rows;
  },

  // ===== 执行 / 脚本 / 取消 =====

  async execute(name, sql, db) {
    const c = getClient(name);
    try {
      // 优先走 db.schema 上下文（如果指定了 db）
      if (db) {
        try { await execSql(c, `USE DATABASE ${sfIdent(db)}`); } catch { /* ignore */ }
      }
      const r = await execSql(c, sql);
      if (r.columns.length > 0 || r.rows.length > 0) {
        return { rows: r.rows, columns: r.columns };
      }
      return { affectedRows: r.affectedRows ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql, db) {
    const c = getClient(name);
    if (db) {
      try { await execSql(c, `USE DATABASE ${sfIdent(db)}`); } catch { /* ignore */ }
    }
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await execSql(c, stmt);
        if (r.columns.length > 0 || r.rows.length > 0) {
          results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
        } else {
          results.push({ sql: stmt, ok: true, affectedRows: r.affectedRows ?? 0 });
        }
        totalOk++;
      } catch (e: any) {
        results.push({ sql: stmt, ok: false, error: e?.message });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },

  async executeCancellable(name, sql, db, queryId) {
    const c = getClient(name);
    const slot = { connName: name, statementId: null as string | null, aborted: false };
    runningQueries.set(queryId, slot);
    try {
      if (db) {
        try { await execSql(c, `USE DATABASE ${sfIdent(db)}`); } catch { /* ignore */ }
      }
      // 用一个手动 wrapper 让我们在 statement 一创建就拿到 id
      const r = await new Promise<ExecResult>((resolve, reject) => {
        const stmt = c.execute({
          sqlText: sql,
          complete: (err: any, _stmt: any, rows: any[] | undefined) => {
            if (err) { reject(err); return; }
            const cols: string[] = [];
            try {
              for (const cc of (_stmt.getColumns?.() ?? [])) cols.push(String(cc.getName?.() ?? cc.name ?? ''));
            } catch { /* ignore */ }
            resolve({
              rows: Array.isArray(rows) ? rows.map((r) => serializeRow(r as Record<string, unknown>)) : [],
              columns: cols,
              affectedRows: typeof _stmt.getNumUpdatedRows === 'function' ? Number(_stmt.getNumUpdatedRows() ?? 0) : undefined,
              statementId: _stmt.getStatementId?.() ?? _stmt.getQueryId?.() ?? undefined
            });
          }
        });
        // 立刻记下 statement id（部分版本 stmt.getStatementId 在 connect 后即可用）
        try { slot.statementId = stmt.getStatementId?.() ?? stmt.getQueryId?.() ?? null; } catch { /* ignore */ }
      });
      slot.statementId = slot.statementId ?? r.statementId ?? null;
      if (slot.aborted) {
        return { error: '查询已被取消' };
      }
      if (r.columns.length > 0 || r.rows.length > 0) {
        return { rows: r.rows, columns: r.columns };
      }
      return { affectedRows: r.affectedRows ?? 0 };
    } catch (e: any) {
      if (slot.aborted) return { error: '查询已被取消' };
      return { error: e?.message ?? String(e) };
    } finally {
      runningQueries.delete(queryId);
    }
  },

  async cancelQuery(name, queryId) {
    const slot = runningQueries.get(queryId);
    if (!slot) return { ok: false, error: '查询已结束或不存在' };
    slot.aborted = true;
    if (!slot.statementId) {
      // 没拿到 id 也算"标记已取消"，让 executeCancellable 识别后返回
      return { ok: true };
    }
    try {
      const c = getClient(name);
      await execSql(c, `SELECT SYSTEM$CANCEL_QUERY(${sfLit(slot.statementId)})`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== DDL =====

  async getCreateTableDDL(name, db, table) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    try {
      const r = await execSql(c,
        `SELECT GET_DDL('TABLE', ${sfLit(`${db}.${schema}.${tname}`)}, TRUE) AS DDL`);
      return String(r.rows[0]?.DDL ?? r.rows[0]?.ddl ?? '');
    } catch (e: any) {
      throw new Error(`GET_DDL 失败: ${e?.message ?? e}`);
    }
  },

  async getObjectDDL(name, db, kind, objName) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(objName);
    const k = (kind || '').toUpperCase();
    const sfKind: string =
      k === 'TABLE' ? 'TABLE'
      : k === 'VIEW' ? 'VIEW'
      : k === 'MATERIALIZED_VIEW' ? 'MATERIALIZED VIEW'
      : k === 'TRIGGER' ? 'STREAM' // Snowflake "trigger" 最接近的是 STREAM / TASK；这里给 STREAM
      : k === 'SEQUENCE' ? 'SEQUENCE'
      : k === 'FUNCTION' ? 'FUNCTION'
      : k === 'PROCEDURE' ? 'PROCEDURE'
      : k === 'SYNONYM' ? 'SYNONYM'
      : '';
    if (!sfKind) return `-- Snowflake 不支持对象类型: ${kind}`;
    try {
      const r = await execSql(c,
        `SELECT GET_DDL('${sfKind}', ${sfLit(`${db}.${schema}.${tname}`)}) AS DDL`);
      return String(r.rows[0]?.DDL ?? r.rows[0]?.ddl ?? '');
    } catch (e: any) {
      return `-- 获取 DDL 失败: ${e?.message ?? e}`;
    }
  },

  // ===== 库 / 表 / 数据 修改 =====

  async createDatabase(name, db, _charset, _collation) {
    try {
      await execSql(getClient(name), `CREATE DATABASE ${sfIdent(db)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropDatabase(name, db) {
    try {
      await execSql(getClient(name), `DROP DATABASE ${sfIdent(db)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropTable(name, db, table) {
    try {
      await execSql(getClient(name), `DROP TABLE ${sfFqn(db, table)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async truncateTable(name, db, table) {
    try {
      await execSql(getClient(name), `TRUNCATE TABLE ${sfFqn(db, table)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...(options ?? {}) };
    const c = getClient(name);
    const lines: string[] = [];
    lines.push(`-- Navicat Snowflake 导出`);
    lines.push(`-- Database: ${db}`);
    lines.push(`-- Generated: ${new Date().toISOString()}`);
    lines.push('');
    lines.push(`USE DATABASE ${sfIdent(db)};`);
    lines.push('');

    // 一次性整库 DDL：Snowflake 提供 GET_DDL('DATABASE', '<db>', TRUE) 直接返回完整脚本
    if (opts.includeStructure) {
      try {
        const r = await execSql(c, `SELECT GET_DDL('DATABASE', ${sfLit(db)}, TRUE) AS DDL`);
        const ddl = String(r.rows[0]?.DDL ?? r.rows[0]?.ddl ?? '');
        if (ddl) {
          lines.push(`-- ===== 整库 DDL（GET_DDL） =====`);
          lines.push(ddl);
          lines.push('');
        }
      } catch {
        // 退化：逐表
        const tables = await SnowflakeDriver.listTables(name, db);
        for (const t of tables) {
          try {
            const ddl = await SnowflakeDriver.getCreateTableDDL(name, db, t.name);
            if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${sfFqn(db, t.name)};`);
            lines.push(ddl + (ddl.trim().endsWith(';') ? '' : ';'));
            lines.push('');
          } catch (e: any) {
            lines.push(`-- ! 获取 ${t.name} DDL 失败: ${e?.message ?? e}`);
          }
        }
      }
    }

    if (opts.includeData) {
      const tables = await SnowflakeDriver.listTables(name, db);
      for (const t of tables) {
        try {
          const rows = await SnowflakeDriver.getAllTableData(name, db, t.name);
          if (rows.length === 0) {
            lines.push(`-- (空表 ${t.name})`);
            lines.push('');
            continue;
          }
          const cols = Object.keys(rows[0]);
          const fqn = sfFqn(db, t.name);
          const colList = cols.map(sfIdent).join(',');
          for (let i = 0; i < rows.length; i += 200) {
            const chunk = rows.slice(i, i + 200);
            const values = chunk.map((r) => '(' + cols.map((cl) => escapeSqlValue(r[cl])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO ${fqn} (${colList}) VALUES\n${values};`);
          }
          lines.push('');
        } catch (e: any) {
          lines.push(`-- ! 导出 ${t.name} 数据失败: ${e?.message ?? e}`);
        }
      }
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    if (columns.length === 0) return { ok: false, affectedRows: 0, error: '列名为空' };
    try {
      const c = getClient(name);
      const fqn = sfFqn(db, table);
      if (mode === 'replace') {
        try { await execSql(c, `TRUNCATE TABLE ${fqn}`); }
        catch (e: any) { return { ok: false, affectedRows: 0, error: `TRUNCATE 失败: ${e?.message ?? e}` }; }
      }
      const colList = columns.map(sfIdent).join(',');

      // ===== mode === 'update' → MERGE INTO ... =====
      if (mode === 'update') {
        // 取 PK 列；没 PK 则报错（与其它驱动一致）
        const cols = await SnowflakeDriver.getTableColumns(name, db, table);
        const pkCols = cols.filter((cm) => cm.pk).map((cm) => cm.name);
        if (pkCols.length === 0) {
          return { ok: false, affectedRows: 0, error: 'update 模式需要表有 PRIMARY KEY；请在表上声明主键或改用 append / replace' };
        }
        // 用 MERGE 一次合并多行：
        //   MERGE INTO tgt USING (SELECT ?,?,?,...) AS src(c1,c2,...)
        //   ON tgt.pk = src.pk
        //   WHEN MATCHED THEN UPDATE SET ...
        //   WHEN NOT MATCHED THEN INSERT (...)
        const updateSets = columns
          .filter((cn) => !pkCols.includes(cn))
          .map((cn) => `${sfIdent(cn)} = src.${sfIdent(cn)}`)
          .join(', ');
        const onClause = pkCols.map((cn) => `tgt.${sfIdent(cn)} = src.${sfIdent(cn)}`).join(' AND ');
        const insertCols = colList;
        const insertValues = columns.map((cn) => `src.${sfIdent(cn)}`).join(', ');
        let total = 0;
        const chunkSize = 200;
        for (let i = 0; i < rows.length; i += chunkSize) {
          const chunk = rows.slice(i, i + chunkSize);
          // 用 UNION ALL SELECT 拼源表
          const srcSelects = chunk.map(() =>
            `SELECT ${columns.map(() => '?').join(', ')}`
          ).join(' UNION ALL ');
          const flatBinds = chunk.flatMap((r) => columns.map((cn) => normVal(r[cn])));
          const sql =
            `MERGE INTO ${fqn} tgt
             USING (${srcSelects}) AS src(${columns.map(sfIdent).join(', ')})
             ON ${onClause}
             ${updateSets ? `WHEN MATCHED THEN UPDATE SET ${updateSets}` : ''}
             WHEN NOT MATCHED THEN INSERT (${insertCols}) VALUES (${insertValues})`;
          const r = await execSql(c, sql, flatBinds);
          total += r.affectedRows ?? chunk.length;
        }
        return { ok: true, affectedRows: total };
      }

      // ===== mode === 'copy' → 通过 MERGE 主键去重（INSERT IGNORE 风格）=====
      // Snowflake 没有 INSERT IGNORE；如果表有主键，用 MERGE WHEN NOT MATCHED 实现"主键存在就跳过"。
      if (mode === 'copy') {
        const cols = await SnowflakeDriver.getTableColumns(name, db, table);
        const pkCols = cols.filter((cm) => cm.pk).map((cm) => cm.name);
        if (pkCols.length > 0) {
          const onClause = pkCols.map((cn) => `tgt.${sfIdent(cn)} = src.${sfIdent(cn)}`).join(' AND ');
          let total = 0;
          const chunkSize = 200;
          for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize);
            const srcSelects = chunk.map(() =>
              `SELECT ${columns.map(() => '?').join(', ')}`
            ).join(' UNION ALL ');
            const flatBinds = chunk.flatMap((r) => columns.map((cn) => normVal(r[cn])));
            const sql =
              `MERGE INTO ${fqn} tgt
               USING (${srcSelects}) AS src(${columns.map(sfIdent).join(', ')})
               ON ${onClause}
               WHEN NOT MATCHED THEN INSERT (${colList}) VALUES (${columns.map((cn) => `src.${sfIdent(cn)}`).join(', ')})`;
            const r = await execSql(c, sql, flatBinds);
            total += r.affectedRows ?? chunk.length;
          }
          return { ok: true, affectedRows: total };
        }
        // 没 PK：copy 退化为 append（带提示）
      }

      // append / copy(no-pk) / replace（已 TRUNCATE）→ 多行 VALUES INSERT
      let total = 0;
      const chunkSize = 200;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const placeholderRow = '(' + columns.map(() => '?').join(',') + ')';
        const placeholders = chunk.map(() => placeholderRow).join(',');
        const sql = `INSERT INTO ${fqn} (${colList}) VALUES ${placeholders}`;
        const flatBinds = chunk.flatMap((r) => columns.map((cn) => normVal(r[cn])));
        const r = await execSql(c, sql, flatBinds);
        total += r.affectedRows ?? chunk.length;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const c = getClient(name);
      const setCols = Object.keys(changes);
      const setPart = setCols.map((col) => `${sfIdent(col)} = ?`).join(', ');
      const wherePart = pkColumns.map((col) => `${sfIdent(col)} = ?`).join(' AND ');
      const sql = `UPDATE ${sfFqn(db, table)} SET ${setPart} WHERE ${wherePart}`;
      const binds = [
        ...setCols.map((col) => normVal(changes[col])),
        ...pkColumns.map((col) => normVal(pkValues[col]))
      ];
      const r = await execSql(c, sql, binds);
      return { ok: true, affectedRows: r.affectedRows ?? 0 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const c = getClient(name);
      const wherePart = pkColumns.map((col) => `${sfIdent(col)} = ?`).join(' AND ');
      const sql = `DELETE FROM ${sfFqn(db, table)} WHERE ${wherePart}`;
      let total = 0;
      // Snowflake 没有显式事务批，所以单行循环
      for (const pkv of pkValuesList) {
        const binds = pkColumns.map((col) => normVal(pkv[col]));
        const r = await execSql(c, sql, binds);
        total += r.affectedRows ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async insertRow(name, db, table, row) {
    try {
      const c = getClient(name);
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: '没有要插入的字段' };
      const colList = cols.map(sfIdent).join(',');
      const placeholders = cols.map(() => '?').join(',');
      const sql = `INSERT INTO ${sfFqn(db, table)} (${colList}) VALUES (${placeholders})`;
      const binds = cols.map((col) => normVal(row[col]));
      const r = await execSql(c, sql, binds);
      return { ok: true, affectedRows: r.affectedRows ?? 1 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async alterDatabase() {
    return { ok: false, error: 'Snowflake 没有库级字符集 / 排序规则修改' };
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const c = getClient(name);
    try {
      const fqnSrc = sfFqn(db, srcTable);
      const fqnDst = sfFqn(db, newTable);
      // Snowflake 推荐 CREATE TABLE ... CLONE（零拷贝克隆，秒级完成）
      if (includeData) {
        await execSql(c, `CREATE TABLE ${fqnDst} CLONE ${fqnSrc}`);
      } else {
        // 仅结构：CREATE TABLE LIKE
        await execSql(c, `CREATE TABLE ${fqnDst} LIKE ${fqnSrc}`);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      // newName 可以是 schema.table 或 table；不带 schema 时用旧的
      const oldP = splitFqn(oldName);
      const newP = newName.includes('.') ? splitFqn(newName) : { schema: oldP.schema, tname: newName };
      await execSql(getClient(name),
        `ALTER TABLE ${sfFqn(db, oldName)} RENAME TO ${sfIdent(db)}.${sfIdent(newP.schema)}.${sfIdent(newP.tname)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async maintainTable(name, db, table, op) {
    const c = getClient(name);
    const fqn = sfFqn(db, table);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    try {
      if (op === 'analyze') {
        // Snowflake 没有 ANALYZE；返回表统计信息
        const stats = await execSql(c, `SELECT * FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
                                          WHERE TABLE_SCHEMA = ${sfLit(metaSchema)}
                                            AND TABLE_NAME = ${sfLit(metaTable)}`);
        return { ok: true, output: JSON.stringify(stats.rows, null, 2) };
      }
      if (op === 'optimize') {
        // Snowflake 自动管理存储优化；如果表上有聚簇键可触发 RECLUSTER
        try {
          await execSql(c, `ALTER TABLE ${fqn} RECLUSTER`);
          return { ok: true, output: `RECLUSTER 已发起（异步执行）` };
        } catch {
          // 没聚簇键也算成功（什么也不做）
          return { ok: true, output: 'Snowflake 自动优化存储；该表无聚簇键，跳过' };
        }
      }
      if (op === 'check') {
        // SYSTEM$CLUSTERING_INFORMATION 返回 JSON
        try {
          const r = await execSql(c, `SELECT SYSTEM$CLUSTERING_INFORMATION(${sfLit(`${db}.${schema}.${tname}`)}) AS INFO`);
          return { ok: true, output: String(r.rows[0]?.INFO ?? r.rows[0]?.info ?? '{}') };
        } catch (e: any) {
          return { ok: true, output: `无聚簇信息: ${e?.message ?? e}` };
        }
      }
      if (op === 'repair') {
        return { ok: false, output: '', error: 'Snowflake 是托管服务，不需要 REPAIR' };
      }
      return { ok: false, output: '', error: '未知操作' };
    } catch (e: any) {
      return { ok: false, output: '', error: e?.message ?? String(e) };
    }
  },

  async searchInDatabase(name, db, keyword, options) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...(options ?? {}) };
    const objects: any[] = [];
    const rows: any[] = [];
    if (!keyword) return { objects, rows };

    const c = getClient(name);
    const op = opts.caseSensitive ? 'LIKE' : 'ILIKE';
    const literal = `'%${keyword.replace(/'/g, "''")}%'`;

    // 1) 对象名匹配
    if (opts.searchObjectNames) {
      try {
        const t = await show(c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
           WHERE TABLE_NAME ${op} ${literal}`);
        for (const r of t) {
          const nm = displayName(String(r.TABLE_SCHEMA ?? ''), String(r.TABLE_NAME ?? ''));
          const type = String(r.TABLE_TYPE ?? '').toUpperCase().includes('VIEW') ? 'view' : 'table';
          objects.push({ type, name: nm, table: nm });
        }
        const cols = await show(c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS
           WHERE COLUMN_NAME ${op} ${literal}`);
        for (const r of cols) {
          const nm = displayName(String(r.TABLE_SCHEMA ?? ''), String(r.TABLE_NAME ?? ''));
          objects.push({ type: 'column', name: String(r.COLUMN_NAME ?? ''), table: nm, column: String(r.COLUMN_NAME ?? '') });
        }
      } catch { /* ignore */ }
    }

    // 2) 数据匹配（按字符列扫描，每张表至多 50 条）
    if (opts.searchData) {
      try {
        const colInfo = await show(c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS
           WHERE DATA_TYPE IN ('TEXT','VARCHAR','CHAR','STRING')
             AND TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
           ORDER BY TABLE_SCHEMA, TABLE_NAME`);
        // 按表聚合
        const byTable = new Map<string, string[]>();
        for (const r of colInfo) {
          const key = `${r.TABLE_SCHEMA}.${r.TABLE_NAME}`;
          const arr = byTable.get(key) ?? [];
          arr.push(String(r.COLUMN_NAME ?? ''));
          byTable.set(key, arr);
        }
        for (const [key, cols] of byTable) {
          if (rows.length >= 500) break;
          const [schema, tname] = key.split('.');
          const fqn = `${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`;
          // 用 OR 拼一次性查询
          const orCols = cols.map((cn) => `${sfIdent(cn)} ${op} ${literal}`).join(' OR ');
          try {
            const r = await execSql(c, `SELECT * FROM ${fqn} WHERE ${orCols} LIMIT 50`);
            for (const data of r.rows) {
              for (const cn of cols) {
                const v = (data as any)[cn] ?? (data as any)[cn.toUpperCase()];
                if (typeof v === 'string') {
                  const hay = opts.caseSensitive ? v : v.toLowerCase();
                  const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
                  if (hay.includes(needle)) {
                    rows.push({
                      table: displayName(schema, tname),
                      column: cn,
                      value: v.slice(0, 200)
                    });
                    if (rows.length >= 500) break;
                  }
                }
              }
              if (rows.length >= 500) break;
            }
          } catch { /* skip per table */ }
        }
      } catch { /* ignore */ }
    }
    return { objects, rows };
  },

  // ===== 序列 =====

  async listSequences(name, db) {
    const c = getClient(name);
    if (!db) return [];
    try {
      const rows = await show(c,
        `SELECT SEQUENCE_SCHEMA, SEQUENCE_NAME, MINIMUM_VALUE, MAXIMUM_VALUE, INCREMENT, CYCLE_OPTION, NEXT_VALUE, COMMENT
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.SEQUENCES
         WHERE SEQUENCE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
         ORDER BY SEQUENCE_SCHEMA, SEQUENCE_NAME`);
      return rows.map((r): SequenceMeta => ({
        name: displayName(String(r.SEQUENCE_SCHEMA ?? ''), String(r.SEQUENCE_NAME ?? '')),
        lastValue: r.NEXT_VALUE != null ? Number(r.NEXT_VALUE) : null,
        minValue: r.MINIMUM_VALUE != null ? Number(r.MINIMUM_VALUE) : null,
        maxValue: r.MAXIMUM_VALUE != null ? Number(r.MAXIMUM_VALUE) : null,
        incrementBy: r.INCREMENT != null ? Number(r.INCREMENT) : 1,
        cycleFlag: String(r.CYCLE_OPTION ?? '').toUpperCase() === 'YES',
        cacheSize: 0,
        comment: r.COMMENT ? String(r.COMMENT) : ''
      }));
    } catch { return []; }
  },

  async createSequence(name, db, seq, opts) {
    try {
      const parts: string[] = [`CREATE SEQUENCE ${sfIdent(db)}.${sfIdent(splitFqn(seq).schema)}.${sfIdent(splitFqn(seq).tname)}`];
      if (opts?.startWith != null) parts.push(`START = ${Number(opts.startWith)}`);
      if (opts?.incrementBy != null) parts.push(`INCREMENT = ${Number(opts.incrementBy)}`);
      await execSql(getClient(name), parts.join(' '));
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropSequence(name, db, seq) {
    try {
      await execSql(getClient(name),
        `DROP SEQUENCE ${sfIdent(db)}.${sfIdent(splitFqn(seq).schema)}.${sfIdent(splitFqn(seq).tname)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  // ===== 触发器（Snowflake 没有传统触发器；Stream + Task 是替代品） =====

  async listTriggers(name, db, _table) {
    if (!db) return [];
    try {
      // SHOW STREAMS 列出所有变更流
      const rows = await show(getClient(name), `SHOW STREAMS IN DATABASE ${sfIdent(db)}`);
      return rows.map((r): TriggerMeta => ({
        name: String(r.name ?? r.NAME ?? ''),
        table: String(r.table_name ?? r.TABLE_NAME ?? ''),
        timing: 'AFTER',
        event: String(r.mode ?? r.MODE ?? 'CHANGES'),
        body: String(r.comment ?? r.COMMENT ?? ''),
        enabled: true
      }));
    } catch { return []; }
  },

  async setTriggerEnabled() {
    return { ok: false, error: 'Snowflake STREAM 不支持启用 / 禁用；DROP 后重建即可' };
  },

  async dropTrigger(name, db, trigger) {
    try {
      const { schema, tname } = splitFqn(trigger);
      await execSql(getClient(name),
        `DROP STREAM ${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  // ===== 物化视图 =====

  async listMaterializedViews(name, db) {
    if (!db) return [];
    const c = getClient(name);
    try {
      const rows = await show(c, `SHOW MATERIALIZED VIEWS IN DATABASE ${sfIdent(db)}`);
      return rows.map((r): MaterializedViewMeta => ({
        name: displayName(String(r.schema_name ?? r.SCHEMA_NAME ?? ''), String(r.name ?? r.NAME ?? '')),
        refreshMode: String(r.refresh_mode ?? r.REFRESH_MODE ?? 'AUTO'),
        refreshMethod: 'AUTO',
        lastRefresh: String(r.refreshed_on ?? r.REFRESHED_ON ?? ''),
        query: String(r.text ?? r.TEXT ?? ''),
        comment: String(r.comment ?? r.COMMENT ?? '')
      }));
    } catch { return []; }
  },

  async refreshMaterializedView() {
    // Snowflake 物化视图自动刷新；不允许手动 REFRESH
    return { ok: false, error: 'Snowflake 物化视图为后台自动刷新，不支持手动 REFRESH' };
  },

  async dropMaterializedView(name, db, mv) {
    try {
      const { schema, tname } = splitFqn(mv);
      await execSql(getClient(name),
        `DROP MATERIALIZED VIEW ${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listSynonyms() { return []; },

  async listPartitions(_name, _db, _table): Promise<PartitionMeta[]> {
    // Snowflake 用微分区，自动管理；不暴露给用户
    return [];
  },

  // ===== 监控：会话 / 查询 =====

  async listSessions(name) {
    const c = getClient(name);
    try {
      const rows = await show(c,
        `SELECT QUERY_ID, USER_NAME, SESSION_ID, WAREHOUSE_NAME, EXECUTION_STATUS,
                START_TIME, TOTAL_ELAPSED_TIME, QUERY_TEXT
         FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY(RESULT_LIMIT => 200))
         WHERE EXECUTION_STATUS IN ('RUNNING','QUEUED','RESUMING_WAREHOUSE','BLOCKED')
         ORDER BY START_TIME DESC`);
      return rows.map((r) => ({
        id: String(r.QUERY_ID ?? r.query_id ?? ''),
        user: String(r.USER_NAME ?? r.user_name ?? ''),
        host: String(r.WAREHOUSE_NAME ?? r.warehouse_name ?? ''),
        db: '',
        command: 'query',
        state: String(r.EXECUTION_STATUS ?? r.execution_status ?? ''),
        durationSec: Math.round(Number(r.TOTAL_ELAPSED_TIME ?? r.total_elapsed_time ?? 0) / 1000),
        sql: String(r.QUERY_TEXT ?? r.query_text ?? '').slice(0, 500)
      }));
    } catch { return []; }
  },

  async killSession(name, sessionId) {
    try {
      await execSql(getClient(name), `SELECT SYSTEM$CANCEL_QUERY(${sfLit(sessionId)})`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  // ===== 服务端统计 =====

  async serverStats(name) {
    const c = getClient(name);
    const variables: ServerKV[] = [];
    const status: ServerKV[] = [];
    try {
      // 当前账户 / 用户 / 角色 / 仓库
      const ctx = await execSql(c,
        `SELECT CURRENT_ACCOUNT() AS ACCOUNT,
                CURRENT_USER() AS USER,
                CURRENT_ROLE() AS ROLE,
                CURRENT_WAREHOUSE() AS WAREHOUSE,
                CURRENT_DATABASE() AS DATABASE,
                CURRENT_SCHEMA() AS SCHEMA,
                CURRENT_REGION() AS REGION,
                CURRENT_VERSION() AS VERSION`);
      const row: any = ctx.rows[0] ?? {};
      for (const k of ['ACCOUNT','USER','ROLE','WAREHOUSE','DATABASE','SCHEMA','REGION','VERSION']) {
        variables.push({ name: k, value: String(row[k] ?? row[k.toLowerCase()] ?? ''), group: 'Context' });
      }
    } catch { /* ignore */ }
    try {
      const params = await show(c, `SHOW PARAMETERS IN ACCOUNT`);
      for (const r of params) {
        const k = String((r as any).key ?? (r as any).KEY ?? '');
        const v = String((r as any).value ?? (r as any).VALUE ?? '');
        if (k) variables.push({ name: k, value: v, group: 'Parameter' });
      }
    } catch { /* 没有权限就跳过 */ }
    try {
      // 仓库状态
      const wh = await show(c, `SHOW WAREHOUSES`);
      for (const r of wh) {
        const n = String((r as any).name ?? (r as any).NAME ?? '');
        const st = String((r as any).state ?? (r as any).STATE ?? '');
        const sz = String((r as any).size ?? (r as any).SIZE ?? '');
        const running = String((r as any).running ?? (r as any).RUNNING ?? '0');
        const queued = String((r as any).queued ?? (r as any).QUEUED ?? '0');
        status.push({ name: `warehouse.${n}.state`, value: st, group: 'Warehouse' });
        status.push({ name: `warehouse.${n}.size`, value: sz, group: 'Warehouse' });
        status.push({ name: `warehouse.${n}.running`, value: running, group: 'Warehouse' });
        status.push({ name: `warehouse.${n}.queued`, value: queued, group: 'Warehouse' });
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户 / 角色管理 =====

  async listUsers(name) {
    const c = getClient(name);
    try {
      const rows = await show(c, `SHOW USERS`);
      return rows.map((r): DbUserInfo => ({
        user: String((r as any).name ?? (r as any).NAME ?? ''),
        host: '',
        plugin: String((r as any).default_role ?? (r as any).DEFAULT_ROLE ?? ''),
        expires: String((r as any).expires_at_time ?? (r as any).EXPIRES_AT_TIME ?? ''),
        locked: String((r as any).disabled ?? (r as any).DISABLED ?? 'false').toLowerCase() === 'true',
        superuser: String((r as any).default_role ?? (r as any).DEFAULT_ROLE ?? '').toUpperCase() === 'ACCOUNTADMIN',
        comment: String((r as any).comment ?? (r as any).COMMENT ?? '')
      }));
    } catch { return []; }
  },

  async createUser(name, opts: CreateUserOptions) {
    try {
      const parts: string[] = [`CREATE USER ${sfIdent(opts.user)}`];
      if (opts.password) parts.push(`PASSWORD = ${sfLit(opts.password)}`);
      if (opts.defaultDb) parts.push(`DEFAULT_NAMESPACE = ${sfLit(opts.defaultDb)}`);
      if (opts.superuser) parts.push(`DEFAULT_ROLE = ACCOUNTADMIN`);
      else if (opts.plugin) parts.push(`DEFAULT_ROLE = ${sfIdent(opts.plugin)}`);
      await execSql(getClient(name), parts.join(' '));
      if (opts.superuser) {
        try { await execSql(getClient(name), `GRANT ROLE ACCOUNTADMIN TO USER ${sfIdent(opts.user)}`); } catch { /* ignore */ }
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      await execSql(getClient(name), `DROP USER ${sfIdent(user)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      await execSql(getClient(name), `ALTER USER ${sfIdent(user)} SET PASSWORD = ${sfLit(password)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    try {
      await execSql(getClient(name), `ALTER USER ${sfIdent(user)} SET DISABLED = ${locked ? 'TRUE' : 'FALSE'}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    const c = getClient(name);
    try {
      const grants: string[] = [];
      // 1) 用户被授予的 ROLE
      const userRoles = await show(c, `SHOW GRANTS TO USER ${sfIdent(user)}`);
      for (const r of userRoles) {
        const role = String((r as any).role ?? (r as any).ROLE ?? '');
        if (role) grants.push(`ROLE ${role}`);
      }
      // 2) 该用户拥有的对象权限（通过角色聚合）
      for (const role of userRoles.map((r) => String((r as any).role ?? (r as any).ROLE ?? '')).filter(Boolean)) {
        try {
          const roleGrants = await show(c, `SHOW GRANTS TO ROLE ${sfIdent(role)}`);
          for (const g of roleGrants) {
            const priv = String((g as any).privilege ?? (g as any).PRIVILEGE ?? '');
            const objType = String((g as any).granted_on ?? (g as any).GRANTED_ON ?? '');
            const objName = String((g as any).name ?? (g as any).NAME ?? '');
            if (priv) grants.push(`${priv} ON ${objType} ${objName} (via ${role})`);
          }
        } catch { /* ignore per role */ }
      }
      return grants;
    } catch { return []; }
  },

  async grantPrivileges(name, change: PrivilegeChange) {
    try {
      const c = getClient(name);
      // 给 USER 授权时需要先确认是否已经有匹配的 ROLE，约定：以 nv_<user> 命名
      const roleName = `nv_${change.user}`;
      try { await execSql(c, `CREATE ROLE IF NOT EXISTS ${sfIdent(roleName)}`); } catch { /* ignore */ }
      const privs = change.privileges === 'ALL' ? 'ALL PRIVILEGES'
        : (change.privileges as string[]).map((p) => p.toUpperCase()).join(', ');
      let target: string;
      if (change.table) {
        const { schema, tname } = splitFqn(change.table);
        target = `TABLE ${sfIdent(change.db || 'PUBLIC')}.${sfIdent(schema)}.${sfIdent(tname)}`;
      } else if (change.db) {
        target = `DATABASE ${sfIdent(change.db)}`;
      } else {
        target = 'ACCOUNT';
      }
      const wgo = change.withGrantOption ? ' WITH GRANT OPTION' : '';
      await execSql(c, `GRANT ${privs} ON ${target} TO ROLE ${sfIdent(roleName)}${wgo}`);
      try { await execSql(c, `GRANT ROLE ${sfIdent(roleName)} TO USER ${sfIdent(change.user)}`); } catch { /* ignore */ }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change: PrivilegeChange) {
    try {
      const c = getClient(name);
      const roleName = `nv_${change.user}`;
      const privs = change.privileges === 'ALL' ? 'ALL PRIVILEGES'
        : (change.privileges as string[]).map((p) => p.toUpperCase()).join(', ');
      let target: string;
      if (change.table) {
        const { schema, tname } = splitFqn(change.table);
        target = `TABLE ${sfIdent(change.db || 'PUBLIC')}.${sfIdent(schema)}.${sfIdent(tname)}`;
      } else if (change.db) {
        target = `DATABASE ${sfIdent(change.db)}`;
      } else {
        target = 'ACCOUNT';
      }
      await execSql(c, `REVOKE ${privs} ON ${target} FROM ROLE ${sfIdent(roleName)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

// =============================================================================
// 内部辅助
// =============================================================================

/** 把 row 中的值规范化为 Snowflake binds 可接受的形式 */
function normVal(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null) return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'bigint') {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v.toString();
  }
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v;
}

export async function closeAllSnowflake(): Promise<void> {
  for (const [n, h] of Array.from(conns.entries())) {
    try { await destroyAsync(h.client); } catch { /* ignore */ }
    conns.delete(n);
  }
  runningQueries.clear();
}
