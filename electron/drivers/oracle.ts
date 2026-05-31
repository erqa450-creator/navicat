/**
 * Oracle 驱动 - 使用 oracledb 包接入。
 *
 * 注意:
 * - oracledb 6.x+ 默认使用 Thin 模式（无需 Instant Client）连接 Oracle 12c+。
 * - "数据库" 概念在 Oracle 中等价于 schema/user。
 * - DDL 反查用 DBMS_METADATA.GET_DDL。
 *
 * 本驱动覆盖：
 *   表 / 视图 / 函数 / 过程 / 索引 / 外键 / 序列 / 触发器 / 物化视图 /
 *   同义词 / 分区 / 会话(V$SESSION) / DDL 反查 / CRUD / dump / 维护 / 全库搜索
 */

import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta, ScriptResult,
  SequenceMeta, TriggerMeta, MaterializedViewMeta, SynonymMeta, PartitionMeta, DbSessionInfo, DbUserInfo,
  DbDriver, OracleConnectionRole, serializeRow, splitSQLStatements, escapeSqlValue
} from './types';

// 用 require 延迟加载，避免 oracledb 在某些环境下的本地依赖问题阻塞整个应用启动
let oracledb: any = null;
function getOracledb(): any {
  if (!oracledb) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    oracledb = require('oracledb');
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    // 大字段（CLOB/BLOB）默认作为字符串/Buffer返回，便于 IPC 序列化
    oracledb.fetchAsString = [oracledb.CLOB];
    oracledb.fetchAsBuffer = [oracledb.BLOB];
  }
  return oracledb;
}

interface PoolEntry {
  pool: any;
  /** 默认 schema（连接时的用户名，大写） */
  defaultSchema: string;
}

const pools = new Map<string, PoolEntry>();

/** 正在执行的可取消查询：queryId → connection（可调用 .break() 中断） */
const runningQueries = new Map<string, any>();

function getPool(name: string): PoolEntry {
  const e = pools.get(name);
  if (!e) throw new Error(`连接 "${name}" 未打开`);
  return e;
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** 把用户填的 database 字段解析成 oracledb 可用的 connectString。 */
function oraclePrivilege(role: OracleConnectionRole | undefined, o: any): number | undefined {
  switch (role) {
    case 'SYSDBA': return o.SYSDBA;
    case 'SYSOPER': return o.SYSOPER;
    case 'SYSASM': return o.SYSASM;
    case 'SYSBACKUP': return o.SYSBACKUP;
    case 'SYSDG': return o.SYSDG;
    case 'SYSKM': return o.SYSKM;
    case 'SYSRAC': return o.SYSRAC;
    default: return undefined;
  }
}

export function validateOracleAdvancedOptions(cfg: ConnectionConfig, o: any) {
  const advanced = cfg.advanced;
  const charset = advanced?.clientCharset?.trim();

  if (advanced?.osAuthentication && o?.thin) {
    throw new Error('Oracle 操作系统验证需要 Oracle Thick 模式和本地 Oracle Client');
  }

  if (charset && charset !== 'auto' && charset.toUpperCase() !== 'AL32UTF8') {
    throw new Error(`Oracle 客户端字符集暂仅支持自动/AL32UTF8，当前值为 ${charset}`);
  }
}

export function resolveOracleConnectionOptions(cfg: ConnectionConfig, o: any) {
  validateOracleAdvancedOptions(cfg, o);
  const dbField = (cfg.database || '').trim();
  let connectString: string;
  if (!dbField) {
    connectString = `${cfg.host}:${cfg.port}/XEPDB1`;
  } else if (/[=()]/.test(dbField)) {
    // 完整 TNS / EZCONNECT 描述符
    connectString = dbField;
  } else if (dbField.startsWith(':')) {
    // ":SID" 形式
    connectString = `${cfg.host}:${cfg.port}${dbField}`;
  } else {
    // 默认按 service name 解释
    connectString = `${cfg.host}:${cfg.port}/${dbField}`;
  }
  const advanced = cfg.advanced;
  return {
    ...(advanced?.osAuthentication ? {} : { user: cfg.user, password: cfg.password }),
    connectString,
    ...(advanced?.osAuthentication ? { externalAuth: true } : {}),
    ...(oraclePrivilege(advanced?.role, o) ? { privilege: oraclePrivilege(advanced?.role, o) } : {})
  };
}

export function resolveOraclePoolOptions(cfg: ConnectionConfig, o: any) {
  const advanced = cfg.advanced;
  return {
    ...resolveOracleConnectionOptions(cfg, o),
    poolMin: 1,
    poolMax: advanced?.sessionLimitEnabled ? positiveInt(advanced.sessionLimit, 10) : 4,
    poolIncrement: 1,
    poolTimeout: 60,
    ...(advanced?.keepAliveEnabled ? { poolPingInterval: positiveInt(advanced.keepAliveSeconds, 240) } : { poolPingInterval: 0 })
  };
}

/** 把 ORA-NNNNN 错误压缩成第一行，便于 UI 显示 */
function fmtErr(e: any): string {
  const m = e?.message ?? String(e);
  const first = String(m).split('\n')[0].trim();
  return first || 'Oracle error';
}

function quote(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function withConn<T>(name: string, fn: (c: any) => Promise<T>): Promise<T> {
  const { pool } = getPool(name);
  const conn = await pool.getConnection();
  try {
    return await fn(conn);
  } finally {
    try { await conn.close(); } catch { /* ignore */ }
  }
}

/** 把 oracledb 的行对象做 IPC 安全序列化（处理 BigInt / Date / Buffer / Lob） */
function serializeOracleRow(row: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(row)) {
    const v = row[k];
    if (v == null) { out[k] = null; continue; }
    // Lob 已经被 fetchAsString/Buffer 转换；保险起见再判断一次
    if (typeof v === 'object' && typeof (v as any).getData === 'function') {
      // 不能在 await 之外取值，留给 caller 处理；这里给个占位
      out[k] = '[LOB]';
      continue;
    }
    out[k] = serializeRow({ [k]: v })[k];
  }
  return out;
}

export const OracleDriver: DbDriver = {
  type: 'Oracle',

  async test(cfg) {
    try {
      const o = getOracledb();
      validateOracleAdvancedOptions(cfg, o);
      const conn = await o.getConnection(resolveOracleConnectionOptions(cfg, o));
      await conn.execute('SELECT 1 FROM DUAL');
      await conn.close();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: fmtErr(e) };
    }
  },

  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const o = getOracledb();
      validateOracleAdvancedOptions(cfg, o);
      const pool = await o.createPool(resolveOraclePoolOptions(cfg, o));
      const c = await pool.getConnection();
      await c.execute('SELECT 1 FROM DUAL');
      const schemaResult = await c.execute(`SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS CURRENT_SCHEMA FROM DUAL`);
      await c.close();
      const defaultSchema = String((schemaResult?.rows?.[0] as any)?.CURRENT_SCHEMA ?? cfg.user ?? '').toUpperCase();
      pools.set(cfg.name, { pool, defaultSchema });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: fmtErr(e) };
    }
  },

  async close(name) {
    const e = pools.get(name);
    if (e) {
      try { await e.pool.close(0); } catch { /* ignore */ }
      pools.delete(name);
    }
  },

  // ===================== 列出对象 =====================

  async listDatabases(name) {
    return withConn(name, async (c) => {
      // 排除 SYS / SYSTEM / SYSAUX 等 Oracle 内部 schema，让默认 schema 排在最前
      const r = await c.execute(
        `SELECT USERNAME FROM ALL_USERS
         WHERE USERNAME NOT IN ('ANONYMOUS','APPQOSSYS','AUDSYS','CTXSYS','DBSFWUSER','DBSNMP',
                                'DIP','DVSYS','GGSYS','GSMADMIN_INTERNAL','GSMCATUSER','GSMUSER',
                                'LBACSYS','MDSYS','OJVMSYS','OLAPSYS','ORACLE_OCM','ORDDATA',
                                'ORDPLUGINS','ORDSYS','OUTLN','REMOTE_SCHEDULER_AGENT','SI_INFORMTN_SCHEMA',
                                'SYS','SYS$UMF','SYSBACKUP','SYSDG','SYSKM','SYSRAC','SYSTEM',
                                'WMSYS','XDB','XS$NULL')
         ORDER BY DECODE(USERNAME, :me, 0, 1), USERNAME`,
        { me: getPool(name).defaultSchema }
      );
      return r.rows.map((row: any) => row.USERNAME as string);
    });
  },

  async listTables(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT t.TABLE_NAME, t.NUM_ROWS, t.LAST_ANALYZED, tc.COMMENTS
         FROM ALL_TABLES t
         LEFT JOIN ALL_TAB_COMMENTS tc ON tc.OWNER = t.OWNER AND tc.TABLE_NAME = t.TABLE_NAME
         WHERE t.OWNER = :owner
         ORDER BY t.TABLE_NAME`,
        { owner: db.toUpperCase() }
      );
      return r.rows.map((row: any): TableMeta => ({
        name: row.TABLE_NAME,
        rows: Number(row.NUM_ROWS ?? 0),
        engine: 'Oracle',
        comment: row.COMMENTS ?? '',
        createdAt: row.LAST_ANALYZED ? String(row.LAST_ANALYZED) : ''
      }));
    });
  },

  async listViews(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT VIEW_NAME FROM ALL_VIEWS WHERE OWNER = :owner ORDER BY VIEW_NAME`,
        { owner: db.toUpperCase() }
      );
      return r.rows.map((row: any) => row.VIEW_NAME as string);
    });
  },

  async listFunctions(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT OBJECT_NAME, OBJECT_TYPE FROM ALL_OBJECTS
         WHERE OWNER = :owner AND OBJECT_TYPE IN ('FUNCTION', 'PROCEDURE')
           AND STATUS = 'VALID'
         ORDER BY OBJECT_NAME`,
        { owner: db.toUpperCase() }
      );
      const functions: string[] = []; const procedures: string[] = [];
      r.rows.forEach((row: any) => {
        if (row.OBJECT_TYPE === 'FUNCTION') functions.push(row.OBJECT_NAME);
        else procedures.push(row.OBJECT_NAME);
      });
      return { functions, procedures };
    });
  },

  // ===================== 字段 / 索引 / 外键 =====================

  async getTableColumns(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_LENGTH, c.DATA_PRECISION, c.DATA_SCALE,
                c.NULLABLE, c.DATA_DEFAULT, com.COMMENTS,
                CASE WHEN c.VIRTUAL_COLUMN = 'YES' THEN 1 ELSE 0 END AS IS_VIRTUAL,
                CASE WHEN c.IDENTITY_COLUMN = 'YES' THEN 1 ELSE 0 END AS IS_IDENTITY,
                (SELECT 1 FROM ALL_CONSTRAINTS cc
                 JOIN ALL_CONS_COLUMNS ccc ON ccc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME AND ccc.OWNER = cc.OWNER
                 WHERE cc.OWNER = c.OWNER AND cc.TABLE_NAME = c.TABLE_NAME
                   AND cc.CONSTRAINT_TYPE = 'P' AND ccc.COLUMN_NAME = c.COLUMN_NAME
                 FETCH FIRST 1 ROWS ONLY) AS IS_PK
         FROM ALL_TAB_COLUMNS c
         LEFT JOIN ALL_COL_COMMENTS com
           ON com.OWNER = c.OWNER AND com.TABLE_NAME = c.TABLE_NAME AND com.COLUMN_NAME = c.COLUMN_NAME
         WHERE c.OWNER = :owner AND c.TABLE_NAME = :tname
         ORDER BY c.COLUMN_ID`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      return r.rows.map((row: any): ColumnMeta => {
        const t = String(row.DATA_TYPE);
        let typeStr = t;
        if (/CHAR|RAW/.test(t) && row.DATA_LENGTH) typeStr = `${t}(${row.DATA_LENGTH})`;
        else if (t === 'NUMBER' && row.DATA_PRECISION) {
          typeStr = row.DATA_SCALE
            ? `NUMBER(${row.DATA_PRECISION},${row.DATA_SCALE})`
            : `NUMBER(${row.DATA_PRECISION})`;
        }
        return {
          name: row.COLUMN_NAME,
          type: typeStr,
          nullable: row.NULLABLE === 'Y',
          pk: row.IS_PK === 1,
          comment: row.COMMENTS ?? '',
          defaultValue: row.DATA_DEFAULT == null ? null : String(row.DATA_DEFAULT).trim(),
          autoIncrement: row.IS_IDENTITY === 1,
          virtual: row.IS_VIRTUAL === 1
        };
      });
    });
  },

  async getTableIndexes(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT i.INDEX_NAME, i.INDEX_TYPE, i.UNIQUENESS, ic.COLUMN_NAME, ic.COLUMN_POSITION,
                cc.CONSTRAINT_TYPE
         FROM ALL_INDEXES i
         JOIN ALL_IND_COLUMNS ic
           ON ic.INDEX_NAME = i.INDEX_NAME AND ic.INDEX_OWNER = i.OWNER
         LEFT JOIN ALL_CONSTRAINTS cc
           ON cc.INDEX_NAME = i.INDEX_NAME AND cc.OWNER = i.OWNER AND cc.CONSTRAINT_TYPE = 'P'
         WHERE i.OWNER = :owner AND i.TABLE_NAME = :tname
         ORDER BY DECODE(cc.CONSTRAINT_TYPE,'P',0,1), i.INDEX_NAME, ic.COLUMN_POSITION`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      const grouped = new Map<string, IndexMeta>();
      for (const row of r.rows as any[]) {
        const key = row.INDEX_NAME as string;
        // Oracle 主键索引名通常类似 SYS_C00xxxxx；UI 上展示成 PRIMARY 更直观
        const display = row.CONSTRAINT_TYPE === 'P' ? 'PRIMARY' : key;
        let g = grouped.get(display);
        if (!g) {
          g = {
            name: display,
            type: row.INDEX_TYPE ?? 'NORMAL',
            method: row.INDEX_TYPE ?? 'NORMAL',
            unique: row.UNIQUENESS === 'UNIQUE',
            columns: [],
            comment: row.CONSTRAINT_TYPE === 'P' ? `主键（实际索引名: ${key}）` : ''
          };
          grouped.set(display, g);
        }
        g.columns.push(row.COLUMN_NAME);
      }
      return Array.from(grouped.values());
    });
  },

  async getTableForeignKeys(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT c.CONSTRAINT_NAME, cc.COLUMN_NAME, cc.POSITION,
                rc.OWNER AS R_OWNER, rc.TABLE_NAME AS R_TABLE, rcc.COLUMN_NAME AS R_COLUMN,
                c.DELETE_RULE
         FROM ALL_CONSTRAINTS c
         JOIN ALL_CONS_COLUMNS cc ON cc.CONSTRAINT_NAME = c.CONSTRAINT_NAME AND cc.OWNER = c.OWNER
         JOIN ALL_CONSTRAINTS rc ON rc.CONSTRAINT_NAME = c.R_CONSTRAINT_NAME AND rc.OWNER = c.R_OWNER
         JOIN ALL_CONS_COLUMNS rcc ON rcc.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
                                   AND rcc.OWNER = rc.OWNER AND rcc.POSITION = cc.POSITION
         WHERE c.OWNER = :owner AND c.TABLE_NAME = :tname AND c.CONSTRAINT_TYPE = 'R'
         ORDER BY c.CONSTRAINT_NAME, cc.POSITION`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      const grouped = new Map<string, ForeignKeyMeta>();
      for (const row of r.rows as any[]) {
        const key = row.CONSTRAINT_NAME as string;
        let g = grouped.get(key);
        if (!g) {
          g = {
            name: key,
            columns: [],
            referencedSchema: row.R_OWNER,
            referencedTable: row.R_TABLE,
            referencedColumns: [],
            onUpdate: undefined,           // Oracle 不支持 ON UPDATE
            onDelete: row.DELETE_RULE
          };
          grouped.set(key, g);
        }
        g.columns.push(row.COLUMN_NAME);
        g.referencedColumns.push(row.R_COLUMN);
      }
      return Array.from(grouped.values());
    });
  },

  // ===================== 数据 CRUD =====================

  async getTableData(name, db, table, page, pageSize) {
    return withConn(name, async (c) => {
      const offset = Math.max(0, (page - 1) * pageSize);
      const owner = db.toUpperCase();
      const tname = table.toUpperCase();
      const cnt = await c.execute(`SELECT COUNT(*) AS C FROM ${quote(owner)}.${quote(tname)}`);
      const total = Number(cnt.rows[0]?.C ?? 0);

      // 分页：12c+ 用 OFFSET ... FETCH NEXT；旧版需要回退到 ROWNUM
      let rows: any[] = [];
      try {
        const r = await c.execute(
          `SELECT * FROM ${quote(owner)}.${quote(tname)} OFFSET :off ROWS FETCH NEXT :ps ROWS ONLY`,
          { off: offset, ps: pageSize }
        );
        rows = r.rows as any[];
      } catch {
        // 回退到老式分页
        const r = await c.execute(
          `SELECT * FROM (
             SELECT t.*, ROWNUM AS RN__ FROM ${quote(owner)}.${quote(tname)} t WHERE ROWNUM <= :end
           ) WHERE RN__ > :start`,
          { end: offset + pageSize, start: offset }
        );
        rows = (r.rows as any[]).map((row) => {
          const { RN__, ...rest } = row;
          return rest;
        });
      }
      return { rows: rows.map(serializeOracleRow), total };
    });
  },

  async getAllTableData(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(`SELECT * FROM ${quote(db.toUpperCase())}.${quote(table.toUpperCase())}`);
      return (r.rows as any[]).map(serializeOracleRow);
    });
  },

  async execute(name, sql) {
    return withConn(name, async (c) => {
      try {
        const trimmed = sql.trim().replace(/;\s*$/, '');
        const r = await c.execute(trimmed, [], { autoCommit: true });
        if (r.rows && Array.isArray(r.rows)) {
          return {
            rows: (r.rows as any[]).map(serializeOracleRow),
            columns: (r.metaData ?? []).map((m: any) => m.name)
          };
        }
        return { affectedRows: r.rowsAffected ?? 0 };
      } catch (e: any) {
        return { error: fmtErr(e) };
      }
    });
  },

  async executeCancellable(name, sql, _db, queryId) {
    const { pool } = getPool(name);
    const conn = await pool.getConnection();
    try {
      runningQueries.set(queryId, conn);
      const trimmed = sql.trim().replace(/;\s*$/, '');
      const r = await conn.execute(trimmed, [], { autoCommit: true });
      if (r.rows && Array.isArray(r.rows)) {
        return {
          rows: (r.rows as any[]).map(serializeOracleRow),
          columns: (r.metaData ?? []).map((m: any) => m.name)
        };
      }
      return { affectedRows: r.rowsAffected ?? 0 };
    } catch (e: any) {
      return { error: fmtErr(e) };
    } finally {
      runningQueries.delete(queryId);
      try { await conn.close(); } catch { /* ignore */ }
    }
  },

  async cancelQuery(_name, queryId) {
    const conn = runningQueries.get(queryId);
    if (!conn) return { ok: false, error: '没有匹配的运行中查询' };
    try {
      // oracledb Connection.break() 触发 OCI break：会让正在执行的语句抛出 ORA-01013
      if (typeof conn.break === 'function') {
        await conn.break();
      } else {
        return { ok: false, error: '当前 oracledb 版本不支持 break()' };
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: fmtErr(e) };
    }
  },

  async executeScript(name, sql) {
    const stmts = splitSQLStatements(sql);
    return withConn(name, async (c) => {
      const results: any[] = [];
      let totalOk = 0, totalFail = 0;
      for (const stmt of stmts) {
        try {
          const r = await c.execute(stmt, [], { autoCommit: true });
          if (Array.isArray(r.rows)) {
            results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
          } else {
            results.push({ sql: stmt, ok: true, affectedRows: r.rowsAffected ?? 0 });
          }
          totalOk++;
        } catch (e: any) {
          results.push({ sql: stmt, ok: false, error: fmtErr(e) });
          totalFail++;
        }
      }
      return { results, totalOk, totalFail } as ScriptResult;
    });
  },

  async getCreateTableDDL(name, db, table) {
    return withConn(name, async (c) => {
      try {
        // 设置 DBMS_METADATA 输出友好格式
        await c.execute(`BEGIN
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'STORAGE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'TABLESPACE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SEGMENT_ATTRIBUTES',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SQLTERMINATOR',TRUE);
        END;`);
        const r = await c.execute(
          `SELECT DBMS_METADATA.GET_DDL('TABLE', :tname, :owner) AS DDL FROM DUAL`,
          { tname: table.toUpperCase(), owner: db.toUpperCase() }
        );
        const lob = r.rows[0]?.DDL;
        if (lob && typeof lob === 'object' && typeof lob.getData === 'function') {
          return String(await lob.getData());
        }
        return String(lob ?? '').trim();
      } catch {
        // 若无 DBMS_METADATA 权限，自己拼一个最简版本
        const cols = await this.getTableColumns(name, db, table);
        const lines = cols.map((co) => `  ${quote(co.name)} ${co.type}${co.nullable ? '' : ' NOT NULL'}`);
        return `CREATE TABLE ${quote(db.toUpperCase())}.${quote(table.toUpperCase())} (\n${lines.join(',\n')}\n)`;
      }
    });
  },

  async createDatabase(name, db, _charset, _collation) {
    return withConn(name, async (c) => {
      try {
        // 在 Oracle 里"创建数据库"约定为创建一个 schema/user
        // 默认密码 = schema 名（Navicat 的常见做法），用户登录后应改密码
        const u = quote(db.toUpperCase());
        const pwd = (db.toUpperCase()).replace(/[^A-Z0-9_]/g, '');
        await c.execute(
          `CREATE USER ${u} IDENTIFIED BY ${pwd || '"changeme"'}`
        );
        await c.execute(`GRANT CONNECT, RESOURCE, UNLIMITED TABLESPACE TO ${u}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropDatabase(name, db) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP USER ${quote(db.toUpperCase())} CASCADE`, [], { autoCommit: true });
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropTable(name, db, table) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP TABLE ${quote(db.toUpperCase())}.${quote(table.toUpperCase())} CASCADE CONSTRAINTS`, [], { autoCommit: true });
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async truncateTable(name, db, table) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`TRUNCATE TABLE ${quote(db.toUpperCase())}.${quote(table.toUpperCase())}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (Oracle)`);
    lines.push(`-- Generated: ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`);
    lines.push('');
    lines.push(`SET DEFINE OFF;`);
    lines.push('');

    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE ${quote(db.toUpperCase())}.${quote(t.name)} CASCADE CONSTRAINTS;`);
      if (opts.includeStructure) {
        try { lines.push(await this.getCreateTableDDL(name, db, t.name)); } catch { /* ignore */ }
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (const r of rows) {
            const values = cols.map((c) => escapeSqlValue(r[c])).join(',');
            lines.push(`INSERT INTO ${quote(db.toUpperCase())}.${quote(t.name)} (${cols.map(quote).join(',')}) VALUES (${values});`);
          }
        }
      }
      lines.push('');
    }
    lines.push(`COMMIT;`);
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    return withConn(name, async (c) => {
      try {
        const tn = `${quote(db.toUpperCase())}.${quote(table.toUpperCase())}`;
        const placeholders = '(' + columns.map((_, i) => `:${i + 1}`).join(',') + ')';
        const sql = `INSERT INTO ${tn} (${columns.map(quote).join(',')}) VALUES ${placeholders}`;
        // 使用 executeMany 批量插入（性能远好于一条条 execute）
        const binds = rows.map((r) => columns.map((col) => r[col] === undefined ? null : r[col]));
        const res = await c.executeMany(sql, binds, { autoCommit: true });
        return { ok: true, affectedRows: res.rowsAffected ?? rows.length };
      } catch (e: any) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },

  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键' };
    return withConn(name, async (c) => {
      try {
        const setCols = Object.keys(changes);
        const set = setCols.map((co, i) => `${quote(co)} = :v${i}`).join(', ');
        const where = pkCols.map((co, i) => `${quote(co)} = :w${i}`).join(' AND ');
        const params: any = {};
        setCols.forEach((co, i) => { params[`v${i}`] = changes[co]; });
        pkCols.forEach((co, i) => { params[`w${i}`] = pkVals[co]; });
        const r = await c.execute(
          `UPDATE ${quote(db.toUpperCase())}.${quote(table.toUpperCase())} SET ${set} WHERE ${where}`,
          params, { autoCommit: true }
        );
        return { ok: true, affectedRows: r.rowsAffected ?? 0 };
      } catch (e: any) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },

  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键' };
    return withConn(name, async (c) => {
      try {
        const where = pkCols.map((co, i) => `${quote(co)} = :w${i}`).join(' AND ');
        const sql = `DELETE FROM ${quote(db.toUpperCase())}.${quote(table.toUpperCase())} WHERE ${where}`;
        // 批量
        const binds = pkValsList.map((pkv) => {
          const o: any = {};
          pkCols.forEach((co, i) => { o[`w${i}`] = pkv[co]; });
          return o;
        });
        const r = await c.executeMany(sql, binds, { autoCommit: true });
        return { ok: true, affectedRows: r.rowsAffected ?? pkValsList.length };
      } catch (e: any) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },

  async insertRow(name, db, table, row) {
    return withConn(name, async (c) => {
      try {
        const cols = Object.keys(row).filter((k) => row[k] !== undefined);
        if (cols.length === 0) return { ok: false, affectedRows: 0, error: '没有要插入的字段' };
        const placeholders = cols.map((_, i) => `:${i + 1}`).join(',');
        const sql = `INSERT INTO ${quote(db.toUpperCase())}.${quote(table.toUpperCase())} (${cols.map(quote).join(',')}) VALUES (${placeholders})`;
        const r = await c.execute(sql, cols.map((co) => row[co]), { autoCommit: true });
        return { ok: true, affectedRows: r.rowsAffected ?? 0 };
      } catch (e: any) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },

  async alterDatabase() {
    return { ok: false, error: 'Oracle 不支持以这种方式修改 schema 字符集' };
  },

  async duplicateTable(name, db, src, dst, includeData) {
    return withConn(name, async (c) => {
      try {
        const o = quote(db.toUpperCase());
        await c.execute(`CREATE TABLE ${o}.${quote(dst)} AS SELECT * FROM ${o}.${quote(src)} WHERE 1=0`);
        if (includeData) {
          await c.execute(`INSERT INTO ${o}.${quote(dst)} SELECT * FROM ${o}.${quote(src)}`, [], { autoCommit: true });
        }
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async renameTable(name, db, oldName, newName) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`ALTER TABLE ${quote(db.toUpperCase())}.${quote(oldName)} RENAME TO ${quote(newName)}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async maintainTable(name, db, table, op) {
    return withConn(name, async (c) => {
      try {
        const fqn = `${quote(db.toUpperCase())}.${quote(table.toUpperCase())}`;
        const stmt = op === 'analyze'  ? `ANALYZE TABLE ${fqn} COMPUTE STATISTICS`
                   : op === 'optimize' ? `ALTER TABLE ${fqn} SHRINK SPACE`
                   : op === 'check'    ? `ANALYZE TABLE ${fqn} VALIDATE STRUCTURE`
                   :                     `ANALYZE TABLE ${fqn} VALIDATE STRUCTURE CASCADE`;
        await c.execute(stmt);
        return { ok: true, output: `${op} 完成` };
      } catch (e: any) { return { ok: false, output: '', error: fmtErr(e) }; }
    });
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = []; const rows: any[] = [];

    return withConn(name, async (c) => {
      const owner = db.toUpperCase();
      if (opts.searchObjectNames) {
        const t = await c.execute(
          `SELECT TABLE_NAME FROM ALL_TABLES WHERE OWNER = :o AND TABLE_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        (t.rows as any[]).forEach((r) => objects.push({ type: 'table', name: r.TABLE_NAME, table: r.TABLE_NAME }));
        const cols = await c.execute(
          `SELECT TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE OWNER = :o AND COLUMN_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        (cols.rows as any[]).forEach((r) => objects.push({ type: 'column', name: r.COLUMN_NAME, table: r.TABLE_NAME, column: r.COLUMN_NAME }));
        const v = await c.execute(
          `SELECT VIEW_NAME FROM ALL_VIEWS WHERE OWNER = :o AND VIEW_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        (v.rows as any[]).forEach((r) => objects.push({ type: 'view', name: r.VIEW_NAME }));
        const fn = await c.execute(
          `SELECT OBJECT_NAME FROM ALL_OBJECTS WHERE OWNER = :o AND OBJECT_TYPE IN ('FUNCTION','PROCEDURE') AND OBJECT_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        (fn.rows as any[]).forEach((r) => objects.push({ type: 'function', name: r.OBJECT_NAME }));
      }
      if (opts.searchData) {
        const colsR = await c.execute(
          `SELECT TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS
           WHERE OWNER = :o AND DATA_TYPE IN ('VARCHAR2','CHAR','NVARCHAR2','NCHAR','CLOB')`,
          { o: owner }
        );
        for (const co of colsR.rows as any[]) {
          try {
            const r = await c.execute(
              `SELECT ${quote(co.COLUMN_NAME)} AS V FROM ${quote(owner)}.${quote(co.TABLE_NAME)}
               WHERE ${opts.caseSensitive ? `${quote(co.COLUMN_NAME)} LIKE :p` : `UPPER(${quote(co.COLUMN_NAME)}) LIKE :p`}
               FETCH FIRST 50 ROWS ONLY`,
              { p: `%${opts.caseSensitive ? keyword : keyword.toUpperCase()}%` }
            );
            (r.rows as any[]).forEach((row) => rows.push({ table: co.TABLE_NAME, column: co.COLUMN_NAME, value: String(row.V ?? '').slice(0, 200) }));
          } catch { /* skip table on error */ }
        }
      }
      return { objects, rows };
    });
  },

  // =========================================================================
  // 扩展能力：序列 / 触发器 / 物化视图 / 同义词 / 分区 / 会话 / 通用 DDL
  // =========================================================================

  async listSequences(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT SEQUENCE_NAME, MIN_VALUE, MAX_VALUE, INCREMENT_BY, CYCLE_FLAG,
                CACHE_SIZE, LAST_NUMBER
         FROM ALL_SEQUENCES WHERE SEQUENCE_OWNER = :o ORDER BY SEQUENCE_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row: any): SequenceMeta => ({
        name: row.SEQUENCE_NAME,
        lastValue: row.LAST_NUMBER == null ? null : Number(row.LAST_NUMBER),
        minValue: row.MIN_VALUE == null ? null : Number(row.MIN_VALUE),
        maxValue: row.MAX_VALUE == null ? null : Number(row.MAX_VALUE),
        incrementBy: Number(row.INCREMENT_BY ?? 1),
        cycleFlag: row.CYCLE_FLAG === 'Y',
        cacheSize: Number(row.CACHE_SIZE ?? 0)
      }));
    });
  },

  async createSequence(name, db, seq, opts = {}) {
    return withConn(name, async (c) => {
      try {
        const parts = [`CREATE SEQUENCE ${quote(db.toUpperCase())}.${quote(seq)}`];
        if (opts.startWith != null) parts.push(`START WITH ${opts.startWith}`);
        if (opts.incrementBy != null) parts.push(`INCREMENT BY ${opts.incrementBy}`);
        if (opts.minValue != null) parts.push(`MINVALUE ${opts.minValue}`);
        if (opts.maxValue != null) parts.push(`MAXVALUE ${opts.maxValue}`);
        if (opts.cache != null) parts.push(`CACHE ${opts.cache}`);
        if (opts.cycle) parts.push('CYCLE');
        await c.execute(parts.join(' '));
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropSequence(name, db, seq) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP SEQUENCE ${quote(db.toUpperCase())}.${quote(seq)}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async listTriggers(name, db, table) {
    return withConn(name, async (c) => {
      const params: any = { o: db.toUpperCase() };
      let where = `OWNER = :o`;
      if (table) {
        where += ` AND TABLE_NAME = :t`;
        params.t = table.toUpperCase();
      }
      const r = await c.execute(
        `SELECT TRIGGER_NAME, TRIGGER_TYPE, TRIGGERING_EVENT, TABLE_OWNER, TABLE_NAME,
                STATUS, TRIGGER_BODY
         FROM ALL_TRIGGERS WHERE ${where} ORDER BY TRIGGER_NAME`,
        params
      );
      return r.rows.map((row: any): TriggerMeta => ({
        name: row.TRIGGER_NAME,
        table: row.TABLE_OWNER ? `${row.TABLE_OWNER}.${row.TABLE_NAME}` : row.TABLE_NAME,
        timing: String(row.TRIGGER_TYPE ?? '').split(' ')[0],
        event: String(row.TRIGGERING_EVENT ?? ''),
        body: typeof row.TRIGGER_BODY === 'string' ? row.TRIGGER_BODY : undefined,
        enabled: row.STATUS === 'ENABLED'
      }));
    });
  },

  async setTriggerEnabled(name, db, trigger, enabled) {
    return withConn(name, async (c) => {
      try {
        await c.execute(
          `ALTER TRIGGER ${quote(db.toUpperCase())}.${quote(trigger)} ${enabled ? 'ENABLE' : 'DISABLE'}`
        );
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropTrigger(name, db, trigger) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP TRIGGER ${quote(db.toUpperCase())}.${quote(trigger)}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async listMaterializedViews(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT MVIEW_NAME, REFRESH_MODE, REFRESH_METHOD, LAST_REFRESH_DATE, QUERY
         FROM ALL_MVIEWS WHERE OWNER = :o ORDER BY MVIEW_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row: any): MaterializedViewMeta => ({
        name: row.MVIEW_NAME,
        refreshMode: row.REFRESH_MODE,
        refreshMethod: row.REFRESH_METHOD,
        lastRefresh: row.LAST_REFRESH_DATE ? String(row.LAST_REFRESH_DATE) : '',
        query: typeof row.QUERY === 'string' ? row.QUERY : ''
      }));
    });
  },

  async refreshMaterializedView(name, db, mv, method) {
    return withConn(name, async (c) => {
      try {
        // 用 DBMS_MVIEW.REFRESH(name, method)，method: C=COMPLETE, F=FAST, '?'=FORCE
        const m = method === 'COMPLETE' ? 'C' : method === 'FAST' ? 'F' : '?';
        await c.execute(`BEGIN DBMS_MVIEW.REFRESH(:n, :m); END;`,
          { n: `${db.toUpperCase()}.${mv.toUpperCase()}`, m });
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropMaterializedView(name, db, mv) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP MATERIALIZED VIEW ${quote(db.toUpperCase())}.${quote(mv)}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async listSynonyms(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT SYNONYM_NAME, TABLE_OWNER, TABLE_NAME, OWNER
         FROM ALL_SYNONYMS WHERE OWNER IN (:o,'PUBLIC') ORDER BY SYNONYM_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row: any): SynonymMeta => ({
        name: row.SYNONYM_NAME,
        targetSchema: row.TABLE_OWNER,
        targetObject: row.TABLE_NAME,
        isPublic: row.OWNER === 'PUBLIC'
      }));
    });
  },

  async listPartitions(name, db, table) {
    return withConn(name, async (c) => {
      // 先看表是否分区
      const meta = await c.execute(
        `SELECT PARTITIONING_TYPE FROM ALL_PART_TABLES
         WHERE OWNER = :o AND TABLE_NAME = :t`,
        { o: db.toUpperCase(), t: table.toUpperCase() }
      );
      const ptype = meta.rows[0]?.PARTITIONING_TYPE;
      if (!ptype) return [];
      const r = await c.execute(
        `SELECT PARTITION_NAME, HIGH_VALUE, NUM_ROWS, TABLESPACE_NAME
         FROM ALL_TAB_PARTITIONS WHERE TABLE_OWNER = :o AND TABLE_NAME = :t
         ORDER BY PARTITION_POSITION`,
        { o: db.toUpperCase(), t: table.toUpperCase() }
      );
      return r.rows.map((row: any): PartitionMeta => ({
        name: row.PARTITION_NAME,
        partitionType: ptype,
        highValue: row.HIGH_VALUE == null ? '' : String(row.HIGH_VALUE),
        rows: Number(row.NUM_ROWS ?? 0),
        tablespace: row.TABLESPACE_NAME
      }));
    });
  },

  async listSessions(name) {
    return withConn(name, async (c) => {
      // 需要 V$SESSION 权限，普通用户可能看不到所有会话
      try {
        const r = await c.execute(
          `SELECT SID, SERIAL#, USERNAME, MACHINE, PROGRAM, STATUS,
                  ROUND((SYSDATE - LOGON_TIME) * 86400) AS DURATION_SEC,
                  SQL_ID
           FROM V$SESSION
           WHERE TYPE != 'BACKGROUND'
           ORDER BY SID`
        );
        return r.rows.map((row: any): DbSessionInfo => ({
          id: `${row.SID},${row['SERIAL#']}`,
          user: row.USERNAME,
          host: row.MACHINE,
          command: row.PROGRAM,
          state: row.STATUS,
          durationSec: Number(row.DURATION_SEC ?? 0),
          sql: row.SQL_ID
        }));
      } catch (e: any) {
        // 没有 SELECT_CATALOG_ROLE 时这里会失败
        throw new Error(`无法读取 V$SESSION（需要 SELECT_CATALOG_ROLE 等权限）: ${fmtErr(e)}`);
      }
    });
  },

  async killSession(name, sessionId) {
    return withConn(name, async (c) => {
      try {
        // sessionId 形如 "SID,SERIAL#"，直接拼到 ALTER SYSTEM KILL SESSION 里
        await c.execute(`ALTER SYSTEM KILL SESSION '${String(sessionId).replace(/'/g, "''")}' IMMEDIATE`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async getObjectDDL(name, db, kind, objName) {
    const map: Record<string, string> = {
      TABLE: 'TABLE',
      VIEW: 'VIEW',
      TRIGGER: 'TRIGGER',
      SEQUENCE: 'SEQUENCE',
      FUNCTION: 'FUNCTION',
      PROCEDURE: 'PROCEDURE',
      PACKAGE: 'PACKAGE',
      PACKAGE_BODY: 'PACKAGE_BODY',
      MATERIALIZED_VIEW: 'MATERIALIZED_VIEW',
      SYNONYM: 'SYNONYM'
    };
    const oraKind = map[kind];
    if (!oraKind) throw new Error(`不支持的对象类型: ${kind}`);
    return withConn(name, async (c) => {
      try {
        await c.execute(`BEGIN
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'STORAGE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'TABLESPACE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SEGMENT_ATTRIBUTES',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SQLTERMINATOR',TRUE);
        END;`);
        const r = await c.execute(
          `SELECT DBMS_METADATA.GET_DDL(:k, :n, :o) AS DDL FROM DUAL`,
          { k: oraKind, n: objName.toUpperCase(), o: db.toUpperCase() }
        );
        const lob = r.rows[0]?.DDL;
        if (lob && typeof lob === 'object' && typeof lob.getData === 'function') {
          return String(await lob.getData());
        }
        return String(lob ?? '').trim();
      } catch (e: any) {
        throw new Error(`获取 DDL 失败: ${fmtErr(e)}`);
      }
    });
  },

  // ===== 监控：参数 + 状态 =====
  async serverStats(name) {
    return withConn(name, async (c) => {
      const variables: { name: string; value: string; group?: string }[] = [];
      const status: { name: string; value: string; group?: string }[] = [];
      try {
        const r = await c.execute(
          `SELECT NAME, VALUE FROM V$PARAMETER ORDER BY NAME`
        );
        for (const row of r.rows ?? []) {
          variables.push({
            name: String((row as any).NAME ?? ''),
            value: String((row as any).VALUE ?? ''),
            group: 'Parameter'
          });
        }
      } catch { /* ignore */ }
      try {
        const r = await c.execute(
          `SELECT NAME, VALUE FROM V$SYSSTAT ORDER BY NAME`
        );
        for (const row of r.rows ?? []) {
          status.push({
            name: String((row as any).NAME ?? ''),
            value: String((row as any).VALUE ?? ''),
            group: 'SysStat'
          });
        }
      } catch { /* ignore */ }
      return { variables, status };
    });
  },

  // ===== 用户管理 =====
  async listUsers(name) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT USERNAME, ACCOUNT_STATUS, EXPIRY_DATE, AUTHENTICATION_TYPE
         FROM DBA_USERS ORDER BY USERNAME`
      );
      return (r.rows ?? []).map((row: any): DbUserInfo => ({
        user: String(row.USERNAME ?? ''),
        plugin: String(row.AUTHENTICATION_TYPE ?? ''),
        expires: row.EXPIRY_DATE ? new Date(row.EXPIRY_DATE).toISOString() : '',
        locked: String(row.ACCOUNT_STATUS ?? '').includes('LOCKED'),
        superuser: false
      }));
    });
  },

  async createUser(name, opts) {
    return withConn(name, async (c) => {
      try {
        const u = quote(opts.user.toUpperCase());
        const pwd = opts.password ?? opts.user;
        // 默认密码 = 用户名（首次登录后必须改密）
        await c.execute(`CREATE USER ${u} IDENTIFIED BY "${String(pwd).replace(/"/g, '')}"`);
        await c.execute(`GRANT CONNECT, RESOURCE${opts.superuser ? ', DBA' : ''} TO ${u}`);
        await c.execute(`GRANT UNLIMITED TABLESPACE TO ${u}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async dropUser(name, user) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP USER ${quote(user.toUpperCase())} CASCADE`, [], { autoCommit: true });
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async setUserPassword(name, user, password) {
    return withConn(name, async (c) => {
      try {
        await c.execute(
          `ALTER USER ${quote(user.toUpperCase())} IDENTIFIED BY "${String(password).replace(/"/g, '')}"`
        );
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async setUserLocked(name, user, locked) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`ALTER USER ${quote(user.toUpperCase())} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`);
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async listUserGrants(name, user) {
    return withConn(name, async (c) => {
      const out: string[] = [];
      try {
        const r1 = await c.execute(
          `SELECT GRANTED_ROLE, ADMIN_OPTION FROM DBA_ROLE_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r1.rows ?? []) {
          const x = row as any;
          out.push(`ROLE ${x.GRANTED_ROLE}${x.ADMIN_OPTION === 'YES' ? ' WITH ADMIN OPTION' : ''}`);
        }
        const r2 = await c.execute(
          `SELECT PRIVILEGE, ADMIN_OPTION FROM DBA_SYS_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r2.rows ?? []) {
          const x = row as any;
          out.push(`${x.PRIVILEGE}${x.ADMIN_OPTION === 'YES' ? ' WITH ADMIN OPTION' : ''}`);
        }
        const r3 = await c.execute(
          `SELECT PRIVILEGE, OWNER, TABLE_NAME FROM DBA_TAB_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r3.rows ?? []) {
          const x = row as any;
          out.push(`${x.PRIVILEGE} ON ${x.OWNER}.${x.TABLE_NAME}`);
        }
      } catch (e: any) {
        out.push(`-- 无法读取授权（需要 SELECT_CATALOG_ROLE）: ${fmtErr(e)}`);
      }
      return out;
    });
  },

  async grantPrivileges(name, change) {
    return withConn(name, async (c) => {
      try {
        const privs = change.privileges === 'ALL'
          ? 'ALL PRIVILEGES'
          : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
        if (!privs) throw new Error('权限列表为空');
        const u = quote(change.user.toUpperCase());
        const target = change.table
          ? `${change.db ? quote(change.db.toUpperCase()) + '.' : ''}${quote(change.table.toUpperCase())}`
          : '';
        await c.execute(
          target
            ? `GRANT ${privs} ON ${target} TO ${u}${change.withGrantOption ? ' WITH GRANT OPTION' : ''}`
            : `GRANT ${privs} TO ${u}${change.withGrantOption ? ' WITH ADMIN OPTION' : ''}`
        );
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  },

  async revokePrivileges(name, change) {
    return withConn(name, async (c) => {
      try {
        const privs = change.privileges === 'ALL'
          ? 'ALL PRIVILEGES'
          : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
        if (!privs) throw new Error('权限列表为空');
        const u = quote(change.user.toUpperCase());
        const target = change.table
          ? `${change.db ? quote(change.db.toUpperCase()) + '.' : ''}${quote(change.table.toUpperCase())}`
          : '';
        await c.execute(
          target
            ? `REVOKE ${privs} ON ${target} FROM ${u}`
            : `REVOKE ${privs} FROM ${u}`
        );
        return { ok: true };
      } catch (e: any) { return { ok: false, error: fmtErr(e) }; }
    });
  }
};

export async function closeAllOracle(): Promise<void> {
  for (const [n, e] of pools.entries()) {
    try { await e.pool.close(0); } catch { /* ignore */ }
    pools.delete(n);
  }
}
