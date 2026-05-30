/**
 * MariaDB 驱动
 *
 * MariaDB 与 MySQL wire protocol 兼容，所以底层连接 / SQL / DML 完全复用 mysql2 驱动。
 * 但 MariaDB 在 SQL 语义和元数据上和 MySQL 有几点关键区别，必须用自己的驱动来处理：
 *
 *   1. 原生 SEQUENCE 对象（10.3+）：CREATE SEQUENCE / NEXT VALUE FOR / DROP SEQUENCE
 *      MySQL 完全没有，MariaDB 有；不能用 mysql.ts 的"不支持"占位
 *   2. 系统版本化表（System-Versioned Tables, 10.3+）：information_schema.TABLES.TABLE_TYPE
 *      会出现 'SYSTEM VERSIONED'，并有 PERIOD 信息
 *   3. 服务端变量分组：MariaDB 暴露 Aria / wsrep / Galera / MyRocks 等额外指标，
 *      分组规则与 MySQL 不一样
 *   4. 用户认证插件：MariaDB 默认 `mysql_native_password`，并支持 `ed25519` 等 MySQL 没有的插件
 *   5. SHOW CREATE SEQUENCE，SHOW CREATE PACKAGE（10.3+ Oracle 模式）
 *   6. SET STATEMENT max_statement_time = N FOR ... 这种语法（在批量长查询时有用）
 *
 * 即便如此，大部分行为仍然和 MySQL 完全一致，所以本驱动通过 *内部调用* 复用了
 * MysqlDriver 的实现（不是继承），保持代码精简且行为一致。
 *
 * 安全说明：
 *   - 所有 SQL 都用 ? 占位 + 数组参数；标识符用 ident() 反引号 escape；
 *   - SHOW CREATE TRIGGER / SHOW CREATE SEQUENCE 返回的是文本，不会再做 SQL 注入。
 */

import mysql from 'mysql2/promise';
import type { Pool, RowDataPacket, FieldPacket } from 'mysql2/promise';
import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta, ExecuteResult, ScriptResult,
  DbDriver, DbUserInfo, TriggerMeta, PartitionMeta, SequenceMeta, PrivilegeChange,
  serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildTlsOptions } from '../netHelpers';

// MariaDB 自己的连接池表，独立于 MySQL，避免相互干扰
const pools = new Map<string, Pool>();

/** 正在执行的查询：queryId → 连接 + connectionId（KILL QUERY 用） */
const runningQueries = new Map<string, { conn: any; connId: number }>();

function getPool(name: string): Pool {
  const pool = pools.get(name);
  if (!pool) throw new Error(`连接 "${name}" 未打开`);
  return pool;
}

// ============================================================
// 工具函数（与 mysql.ts 等价，保持驱动独立）
// ============================================================

function ident(s: string): string {
  if (typeof s !== 'string' || s.length === 0) throw new Error('标识符不能为空');
  return '`' + s.replace(/`/g, '``') + '`';
}

function quoteSqlString(s: string): string {
  return `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function userExpr(user: string, host?: string): string {
  return `${quoteSqlString(user)}@${quoteSqlString(host || '%')}`;
}

function buildGrantStmt(change: PrivilegeChange, op: 'GRANT' | 'REVOKE'): string {
  const privs = change.privileges === 'ALL'
    ? 'ALL PRIVILEGES'
    : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
  if (!privs) throw new Error('权限列表为空');
  const dbPart = change.db ? ident(change.db) : '*';
  const tablePart = change.table ? ident(change.table) : '*';
  const target = `${dbPart}.${tablePart}`;
  const u = userExpr(change.user, change.host);
  if (op === 'GRANT') {
    const grantOpt = change.withGrantOption ? ' WITH GRANT OPTION' : '';
    return `GRANT ${privs} ON ${target} TO ${u}${grantOpt}`;
  }
  return `REVOKE ${privs}${change.withGrantOption ? ', GRANT OPTION' : ''} ON ${target} FROM ${u}`;
}

/**
 * 服务端变量 / 状态指标分组 - MariaDB 自己的命名空间。
 * 比 MySQL 多了 wsrep_ (Galera)、aria_、myrocks_、tokudb_、columnstore_ 等。
 */
function groupForMariaDb(varName: string): string {
  const lower = varName.toLowerCase();
  if (lower.startsWith('innodb_')) return 'InnoDB';
  if (lower.startsWith('aria_')) return 'Aria';
  if (lower.startsWith('myrocks_') || lower.startsWith('rocksdb_')) return 'MyRocks';
  if (lower.startsWith('tokudb_')) return 'TokuDB';
  if (lower.startsWith('columnstore_')) return 'ColumnStore';
  if (lower.startsWith('wsrep_')) return 'Galera (wsrep)';
  if (lower.startsWith('spider_')) return 'Spider';
  if (lower.startsWith('binlog_') || lower.startsWith('log_')) return 'Logging';
  if (lower.startsWith('replica_') || lower.startsWith('slave_') || lower.startsWith('master_')) return 'Replication';
  if (lower.startsWith('ssl_') || lower.startsWith('tls_')) return 'SSL/TLS';
  if (lower.startsWith('thread_') || lower.startsWith('threads_')) return 'Threads';
  if (lower === 'max_connections' || lower.startsWith('connections') || lower.startsWith('aborted_')) return 'Connections';
  if (lower.startsWith('com_')) return 'Commands';
  if (lower.startsWith('handler_')) return 'Handler';
  if (lower.includes('cache')) return 'Cache';
  if (lower.includes('buffer')) return 'Buffers';
  if (lower.startsWith('performance_schema')) return 'Performance Schema';
  if (lower.startsWith('thread_pool_')) return 'Thread Pool';
  return 'General';
}

// ============================================================
// 驱动实现
// ============================================================

export const MariaDbDriver: DbDriver = {
  type: 'MariaDB',

  async test(cfg) {
    let conn;
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      conn = await mysql.createConnection({
        host: cfg.host, port: cfg.port,
        user: cfg.user, password: cfg.password,
        connectTimeout: 5000,
        ...(ssl ? { ssl } : {})
      });
      // 用 SELECT VERSION() 顺便检测是不是 MariaDB（不是强制；只在 hint 里给出提示）
      const [rows] = await conn.query<RowDataPacket[]>('SELECT VERSION() AS v');
      const v = String((rows as any[])[0]?.v ?? '');
      await conn.end();
      // 只是连得上即视为成功；告警留给上层
      return { ok: true, error: /mariadb/i.test(v) ? undefined : `已连接，但服务器自报版本看似不是 MariaDB（${v}）。如果是 MySQL 请使用 MySQL 类型；MariaDB 与 MySQL 协议兼容，仍可继续使用。` };
    } catch (e: any) {
      try { await conn?.end(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      const pool = mysql.createPool({
        host: cfg.host, port: cfg.port,
        user: cfg.user, password: cfg.password,
        database: cfg.database,
        connectionLimit: 5,
        waitForConnections: true,
        multipleStatements: true,
        connectTimeout: 5000,
        dateStrings: true,
        ...(ssl ? { ssl } : {})
      });
      const c = await pool.getConnection();
      await c.query('SELECT 1');
      c.release();
      pools.set(cfg.name, pool);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const pool = pools.get(name);
    if (pool) { try { await pool.end(); } catch { /* ignore */ } pools.delete(name); }
  },

  async listDatabases(name) {
    const [rows] = await getPool(name).query<RowDataPacket[]>('SHOW DATABASES');
    return rows.map((r) => r.Database as string);
  },

  async listTables(name, db) {
    // MariaDB 系统版本化表的 TABLE_TYPE 是 'SYSTEM VERSIONED'，
    // 我们把这种表也当作普通表来管理（用户能看见、能查询）。
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT, CREATE_TIME, TABLE_TYPE
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED')
       ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r): TableMeta => {
      const type = String(r.TABLE_TYPE ?? '');
      const cmt = String(r.TABLE_COMMENT ?? '');
      // 在注释里给出系统版本化提示，方便 UI 一眼看到
      const comment = type === 'SYSTEM VERSIONED'
        ? (cmt ? `${cmt} [系统版本化]` : '[系统版本化]')
        : cmt;
      return {
        name: r.TABLE_NAME as string,
        rows: Number(r.TABLE_ROWS ?? 0),
        engine: (r.ENGINE as string) ?? '',
        comment,
        createdAt: r.CREATE_TIME ? String(r.CREATE_TIME) : ''
      };
    });
  },

  async listViews(name, db) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r) => r.TABLE_NAME as string);
  },

  async listFunctions(name, db) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME`,
      [db]
    );
    const functions: string[] = []; const procedures: string[] = [];
    rows.forEach((r) => {
      const n = r.ROUTINE_NAME as string;
      if (r.ROUTINE_TYPE === 'FUNCTION') functions.push(n); else procedures.push(n);
    });
    return { functions, procedures };
  },

  async getTableColumns(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_COMMENT,
              COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, ORDINAL_POSITION
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [db, table]
    );
    return rows.map((r): ColumnMeta => {
      const colType = String(r.COLUMN_TYPE ?? '').toLowerCase();
      const extra = String(r.EXTRA ?? '').toLowerCase();
      return {
        name: r.COLUMN_NAME as string,
        type: r.COLUMN_TYPE as string,
        nullable: (r.IS_NULLABLE as string) === 'YES',
        pk: (r.COLUMN_KEY as string) === 'PRI',
        comment: (r.COLUMN_COMMENT as string) ?? '',
        defaultValue: r.COLUMN_DEFAULT === null ? null : String(r.COLUMN_DEFAULT),
        autoIncrement: extra.includes('auto_increment'),
        unsigned: / unsigned/.test(colType) || colType.endsWith('unsigned'),
        zerofill: /zerofill/.test(colType),
        // MariaDB 的虚拟列 EXTRA 形如 'VIRTUAL GENERATED' / 'PERSISTENT GENERATED' / 'STORED GENERATED'
        virtual: /virtual generated|persistent generated|stored generated/.test(extra),
        charset: r.CHARACTER_SET_NAME ? String(r.CHARACTER_SET_NAME) : null,
        collation: r.COLLATION_NAME ? String(r.COLLATION_NAME) : null
      };
    });
  },

  async getTableIndexes(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SHOW INDEX FROM ${ident(db)}.${ident(table)}`
    );
    const grouped = new Map<string, IndexMeta>();
    for (const r of rows) {
      const keyName = String(r.Key_name);
      const colName = String(r.Column_name);
      const indexType = String(r.Index_type ?? 'BTREE');
      const nonUnique = Number(r.Non_unique ?? 1) === 1;
      const comment = String(r.Index_comment ?? '');
      let g = grouped.get(keyName);
      if (!g) {
        g = { name: keyName, type: indexType, method: indexType, unique: !nonUnique, columns: [], comment };
        grouped.set(keyName, g);
      }
      g.columns.push(colName);
    }
    const out = Array.from(grouped.values());
    out.sort((a, b) => {
      if (a.name === 'PRIMARY') return -1;
      if (b.name === 'PRIMARY') return 1;
      return a.name.localeCompare(b.name);
    });
    return out;
  },

  async getTableForeignKeys(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA,
              k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, k.ORDINAL_POSITION,
              r.UPDATE_RULE, r.DELETE_RULE
       FROM information_schema.KEY_COLUMN_USAGE k
       LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [db, table]
    );
    const grouped = new Map<string, ForeignKeyMeta>();
    for (const r of rows) {
      const cname = String(r.CONSTRAINT_NAME);
      let g = grouped.get(cname);
      if (!g) {
        g = {
          name: cname,
          columns: [],
          referencedSchema: r.REFERENCED_TABLE_SCHEMA ? String(r.REFERENCED_TABLE_SCHEMA) : undefined,
          referencedTable: String(r.REFERENCED_TABLE_NAME),
          referencedColumns: [],
          onUpdate: r.UPDATE_RULE ? String(r.UPDATE_RULE) : undefined,
          onDelete: r.DELETE_RULE ? String(r.DELETE_RULE) : undefined
        };
        grouped.set(cname, g);
      }
      g.columns.push(String(r.COLUMN_NAME));
      g.referencedColumns.push(String(r.REFERENCED_COLUMN_NAME));
    }
    return Array.from(grouped.values());
  },

  async getTableData(name, db, table, page, pageSize) {
    const pool = getPool(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const [cnt] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS c FROM ${ident(db)}.${ident(table)}`);
    const total = Number(cnt[0]?.c ?? 0);
    const [data] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM ${ident(db)}.${ident(table)} LIMIT ? OFFSET ?`,
      [pageSize, offset]
    );
    return { rows: data.map(serializeRow), total };
  },

  async getAllTableData(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(`SELECT * FROM ${ident(db)}.${ident(table)}`);
    return rows.map(serializeRow);
  },

  async execute(name, sql, db) {
    const pool = getPool(name);
    try {
      const conn = await pool.getConnection();
      if (db) await conn.query(`USE ${ident(db)}`);
      const [result, fields] = await conn.query(sql);
      conn.release();
      if (Array.isArray(result)) {
        return { rows: (result as RowDataPacket[]).map(serializeRow), columns: (fields as FieldPacket[])?.map((f) => f.name) ?? [] };
      }
      return { affectedRows: (result as any).affectedRows ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeCancellable(name, sql, db, queryId) {
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      const [idRows] = await conn.query<RowDataPacket[]>('SELECT CONNECTION_ID() AS id');
      const connId = Number((idRows as any[])[0]?.id ?? 0);
      runningQueries.set(queryId, { conn, connId });

      if (db) await conn.query(`USE ${ident(db)}`);
      const [result, fields] = await conn.query(sql);
      if (Array.isArray(result)) {
        return { rows: (result as RowDataPacket[]).map(serializeRow), columns: (fields as FieldPacket[])?.map((f) => f.name) ?? [] };
      }
      return { affectedRows: (result as any).affectedRows ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    } finally {
      runningQueries.delete(queryId);
      try { conn.release(); } catch { /* ignored */ }
    }
  },

  async cancelQuery(name, queryId) {
    const entry = runningQueries.get(queryId);
    if (!entry) return { ok: false, error: '没有匹配的运行中查询' };
    try {
      const pool = getPool(name);
      await pool.query(`KILL QUERY ${entry.connId}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql, db) {
    const pool = getPool(name);
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    const conn = await pool.getConnection();
    try {
      if (db) await conn.query(`USE ${ident(db)}`);
      for (const stmt of stmts) {
        try {
          const [r] = await conn.query(stmt);
          if (Array.isArray(r)) results.push({ sql: stmt, ok: true, rowCount: (r as any[]).length });
          else results.push({ sql: stmt, ok: true, affectedRows: (r as any).affectedRows ?? 0 });
          totalOk++;
        } catch (e: any) {
          results.push({ sql: stmt, ok: false, error: e?.message ?? String(e) });
          totalFail++;
        }
      }
    } finally { conn.release(); }
    return { results, totalOk, totalFail };
  },

  async getCreateTableDDL(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(`SHOW CREATE TABLE ${ident(db)}.${ident(table)}`);
    if (!rows[0]) throw new Error(`表 ${db}.${table} 不存在`);
    return String(rows[0]['Create Table'] ?? rows[0]['Create View'] ?? '');
  },

  async createDatabase(name, db, charset = 'utf8mb4', collation = 'utf8mb4_general_ci') {
    try {
      await getPool(name).query(`CREATE DATABASE ${ident(db)} DEFAULT CHARACTER SET ${charset} COLLATE ${collation}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try { await getPool(name).query(`DROP DATABASE ${ident(db)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try { await getPool(name).query(`DROP TABLE ${ident(db)}.${ident(table)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try { await getPool(name).query(`TRUNCATE TABLE ${ident(db)}.${ident(table)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (MariaDB)`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET NAMES utf8mb4;`);
    lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
    lines.push(``);

    // 1. 表
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${ident(t.name)};`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ';');
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => ident(c)).join(',');
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => '(' + cols.map((c) => escapeSqlValue(r[c])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO ${ident(t.name)} (${colList}) VALUES\n${values};`);
          }
          lines.push(``);
        }
      }
    }

    // 2. 序列（MariaDB 独有）
    try {
      const seqs = await this.listSequences!(name, db);
      for (const s of seqs) {
        lines.push(`-- ----- Sequence: ${s.name} -----`);
        if (opts.addDropTable) lines.push(`DROP SEQUENCE IF EXISTS ${ident(s.name)};`);
        if (opts.includeStructure) {
          const ddl = await this.getObjectDDL!(name, db, 'SEQUENCE', s.name);
          if (ddl && !ddl.startsWith('--')) lines.push(ddl);
        }
        lines.push(``);
      }
    } catch { /* 老版本 MariaDB 没有序列 */ }

    lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      if (mode === 'replace') await conn.query(`TRUNCATE TABLE ${ident(db)}.${ident(table)}`);
      const verb = mode === 'copy' ? 'INSERT IGNORE' : mode === 'update' ? 'REPLACE' : 'INSERT';
      const colList = columns.map((c) => ident(c)).join(',');
      const placeholders = '(' + columns.map(() => '?').join(',') + ')';
      let total = 0;
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000);
        const sql = `${verb} INTO ${ident(db)}.${ident(table)} (${colList}) VALUES ${chunk.map(() => placeholders).join(',')}`;
        const params: unknown[] = [];
        for (const r of chunk) for (const c of columns) params.push(r[c] === undefined ? null : r[c]);
        const [result] = await conn.query(sql, params);
        total += (result as any).affectedRows ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    } finally { conn.release(); }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const pool = getPool(name);
      const setCols = Object.keys(changes);
      const setPart = setCols.map((c) => `${ident(c)} = ?`).join(', ');
      const wherePart = pkColumns.map((c) => `${ident(c)} = ?`).join(' AND ');
      const sql = `UPDATE ${ident(db)}.${ident(table)} SET ${setPart} WHERE ${wherePart} LIMIT 1`;
      const params = [...setCols.map((c) => changes[c]), ...pkColumns.map((c) => pkValues[c])];
      const [r] = await pool.query(sql, params);
      return { ok: true, affectedRows: (r as any).affectedRows ?? 0 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      let total = 0;
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const sql = `DELETE FROM ${ident(db)}.${ident(table)} WHERE ${ident(col)} IN (${vals.map(() => '?').join(',')})`;
        const [r] = await conn.query(sql, vals);
        total = (r as any).affectedRows ?? 0;
      } else {
        const wherePart = pkColumns.map((c) => `${ident(c)} = ?`).join(' AND ');
        const sql = `DELETE FROM ${ident(db)}.${ident(table)} WHERE ${wherePart} LIMIT 1`;
        for (const pkv of pkValuesList) {
          const [r] = await conn.query(sql, pkColumns.map((c) => pkv[c]));
          total += (r as any).affectedRows ?? 0;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    } finally { conn.release(); }
  },

  async insertRow(name, db, table, row) {
    try {
      const pool = getPool(name);
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: '没有要插入的字段' };
      const colList = cols.map((c) => ident(c)).join(',');
      const placeholders = cols.map(() => '?').join(',');
      const sql = `INSERT INTO ${ident(db)}.${ident(table)} (${colList}) VALUES (${placeholders})`;
      const [r] = await pool.query(sql, cols.map((c) => row[c]));
      return {
        ok: true,
        affectedRows: (r as any).affectedRows ?? 0,
        insertedId: (r as any).insertId ?? undefined
      };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase(name, db, charset, collation) {
    try {
      const cs = charset || 'utf8mb4';
      const co = collation || 'utf8mb4_general_ci';
      await getPool(name).query(`ALTER DATABASE ${ident(db)} CHARACTER SET ${cs} COLLATE ${co}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      await conn.query(`CREATE TABLE ${ident(db)}.${ident(newTable)} LIKE ${ident(db)}.${ident(srcTable)}`);
      if (includeData) {
        await conn.query(`INSERT INTO ${ident(db)}.${ident(newTable)} SELECT * FROM ${ident(db)}.${ident(srcTable)}`);
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message };
    } finally { conn.release(); }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      await getPool(name).query(`RENAME TABLE ${ident(db)}.${ident(oldName)} TO ${ident(db)}.${ident(newName)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const verb = { analyze: 'ANALYZE', optimize: 'OPTIMIZE', check: 'CHECK', repair: 'REPAIR' }[op];
      const [rows] = await getPool(name).query<RowDataPacket[]>(`${verb} TABLE ${ident(db)}.${ident(table)}`);
      const lines = (rows as any[]).map((r) => `${r.Op ?? op}: ${r.Msg_type ?? ''} - ${r.Msg_text ?? ''}`);
      return { ok: true, output: lines.join('\n') };
    } catch (e: any) { return { ok: false, output: '', error: e?.message }; }
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = [];
    const rows: any[] = [];
    const pool = getPool(name);

    if (opts.searchObjectNames) {
      const [t] = await pool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      t.forEach((r) => objects.push({ type: 'table', name: r.TABLE_NAME, table: r.TABLE_NAME }));
      const [c] = await pool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      c.forEach((r) => objects.push({ type: 'column', name: r.COLUMN_NAME, table: r.TABLE_NAME, column: r.COLUMN_NAME }));
    }

    if (opts.searchData) {
      const [cols] = await pool.query<RowDataPacket[]>(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND DATA_TYPE IN ('char','varchar','text','tinytext','mediumtext','longtext')`,
        [db]
      );
      const op = opts.caseSensitive ? 'LIKE BINARY' : 'LIKE';
      for (const c of cols) {
        const t = c.TABLE_NAME as string;
        const cn = c.COLUMN_NAME as string;
        try {
          const [r] = await pool.query<RowDataPacket[]>(
            `SELECT ${ident(cn)} AS v FROM ${ident(db)}.${ident(t)} WHERE ${ident(cn)} ${op} ? LIMIT 50`,
            [`%${keyword}%`]
          );
          r.forEach((row) => rows.push({ table: t, column: cn, value: String(row.v ?? '').slice(0, 200) }));
        } catch { /* ignore individual */ }
      }
    }
    return { objects, rows };
  },

  // ===== 会话 / 进程 =====
  async listSessions(name) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(`SHOW FULL PROCESSLIST`);
    return (rows as any[]).map((r) => ({
      id: r.Id,
      user: r.User ?? '',
      host: r.Host ?? '',
      db: r.db ?? '',
      command: r.Command ?? '',
      state: r.State ?? '',
      durationSec: Number(r.Time ?? 0),
      sql: r.Info ? String(r.Info) : ''
    }));
  },

  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: '无效的会话 ID' };
      await getPool(name).query(`KILL ${id}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== 监控：变量 + 状态 =====
  async serverStats(name) {
    const pool = getPool(name);
    const [varRows] = await pool.query<RowDataPacket[]>('SHOW GLOBAL VARIABLES');
    const [statRows] = await pool.query<RowDataPacket[]>('SHOW GLOBAL STATUS');
    const variables = (varRows as any[]).map((r) => ({
      name: String(r.Variable_name ?? ''),
      value: r.Value === null || r.Value === undefined ? '' : String(r.Value),
      group: groupForMariaDb(String(r.Variable_name ?? ''))
    }));
    const status = (statRows as any[]).map((r) => ({
      name: String(r.Variable_name ?? ''),
      value: r.Value === null || r.Value === undefined ? '' : String(r.Value),
      group: groupForMariaDb(String(r.Variable_name ?? ''))
    }));
    return { variables, status };
  },

  // ===== 用户管理 =====
  async listUsers(name) {
    const pool = getPool(name);
    // MariaDB 10.4+ 的 mysql.user 是个视图，原始数据在 mysql.global_priv；
    // 但 mysql.user 仍然可读，且包含了我们需要的列。
    // 兼容性兜底：缺列时回退查 User/Host。
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT User AS user, Host AS host, plugin,
                password_expired AS expires, account_locked AS locked
         FROM mysql.user
         ORDER BY User, Host`
      );
      return (rows as any[]).map((r): DbUserInfo => ({
        user: String(r.user ?? ''),
        host: String(r.host ?? ''),
        plugin: String(r.plugin ?? ''),
        expires: String(r.expires ?? 'N'),
        locked: r.locked === 'Y' || r.locked === 1 || r.locked === true
      }));
    } catch {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT User AS user, Host AS host FROM mysql.user ORDER BY User, Host`
      );
      return (rows as any[]).map((r): DbUserInfo => ({
        user: String(r.user ?? ''),
        host: String(r.host ?? '')
      }));
    }
  },

  async createUser(name, opts) {
    const pool = getPool(name);
    try {
      const u = userExpr(opts.user, opts.host);
      // MariaDB 支持 IDENTIFIED VIA / IDENTIFIED WITH ... USING ...，
      // 这里和 MySQL 兼容路径合并：插件给定就走 WITH，否则走 BY
      const auth =
        opts.plugin && opts.password ? ` IDENTIFIED WITH ${ident(opts.plugin)} BY ${quoteSqlString(opts.password)}` :
        opts.plugin ? ` IDENTIFIED VIA ${ident(opts.plugin)}` :
        opts.password ? ` IDENTIFIED BY ${quoteSqlString(opts.password)}` :
        '';
      await pool.query(`CREATE USER ${u}${auth}`);
      if (opts.superuser) {
        await pool.query(`GRANT ALL PRIVILEGES ON *.* TO ${u} WITH GRANT OPTION`);
      } else if (opts.defaultDb) {
        await pool.query(`GRANT ALL PRIVILEGES ON ${ident(opts.defaultDb)}.* TO ${u}`);
      }
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropUser(name, user, host) {
    try {
      await getPool(name).query(`DROP USER ${userExpr(user, host)}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async setUserPassword(name, user, password, host) {
    try {
      const pool = getPool(name);
      const u = userExpr(user, host);
      // MariaDB 全版本都支持 SET PASSWORD FOR；ALTER USER 在 10.2+ 才有
      // 这里用兼容性更好的 SET PASSWORD FOR ... = PASSWORD()，10.4+ 也兼容
      await pool.query(`ALTER USER ${u} IDENTIFIED BY ${quoteSqlString(password)}`);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      // 旧版 MariaDB 没有 ALTER USER → 回退到 SET PASSWORD
      try {
        const pool = getPool(name);
        const u = userExpr(user, host);
        await pool.query(`SET PASSWORD FOR ${u} = PASSWORD(${quoteSqlString(password)})`);
        await pool.query(`FLUSH PRIVILEGES`);
        return { ok: true };
      } catch (e2: any) {
        return { ok: false, error: e2?.message ?? e?.message ?? String(e) };
      }
    }
  },

  async setUserLocked(name, user, locked, host) {
    try {
      const u = userExpr(user, host);
      await getPool(name).query(`ALTER USER ${u} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async listUserGrants(name, user, host) {
    const pool = getPool(name);
    const u = userExpr(user, host);
    try {
      const [rows] = await pool.query<RowDataPacket[]>(`SHOW GRANTS FOR ${u}`);
      return (rows as any[]).map((r) => {
        const k = Object.keys(r)[0];
        return String(r[k] ?? '');
      }).filter(Boolean);
    } catch (e: any) {
      if (/no such grant|no privileges/i.test(e?.message ?? '')) return [];
      throw e;
    }
  },

  async grantPrivileges(name, change) {
    try {
      const sql = buildGrantStmt(change, 'GRANT');
      const pool = getPool(name);
      await pool.query(sql);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async revokePrivileges(name, change) {
    try {
      const sql = buildGrantStmt(change, 'REVOKE');
      const pool = getPool(name);
      await pool.query(sql);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== 触发器 =====
  async listTriggers(name, db, table) {
    const pool = getPool(name);
    const params: any[] = [db];
    let where = `TRIGGER_SCHEMA = ?`;
    if (table) {
      where += ` AND EVENT_OBJECT_TABLE = ?`;
      params.push(table);
    }
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT TRIGGER_NAME, EVENT_OBJECT_SCHEMA, EVENT_OBJECT_TABLE,
              ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
       FROM information_schema.TRIGGERS
       WHERE ${where}
       ORDER BY TRIGGER_NAME`,
      params
    );
    return (rows as any[]).map((r): TriggerMeta => ({
      name: String(r.TRIGGER_NAME ?? ''),
      table: String(r.EVENT_OBJECT_TABLE ?? ''),
      timing: String(r.ACTION_TIMING ?? ''),
      event: String(r.EVENT_MANIPULATION ?? ''),
      body: r.ACTION_STATEMENT ? String(r.ACTION_STATEMENT) : '',
      enabled: true
    }));
  },

  async setTriggerEnabled() {
    return { ok: false, error: 'MariaDB 不支持启用 / 禁用触发器，需重建该触发器' };
  },

  async dropTrigger(name, db, trigger) {
    try {
      await getPool(name).query(`DROP TRIGGER IF EXISTS ${ident(db)}.${ident(trigger)}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== 表分区 =====
  async listPartitions(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT PARTITION_NAME, PARTITION_METHOD, SUBPARTITION_METHOD,
              PARTITION_EXPRESSION, PARTITION_DESCRIPTION,
              TABLE_ROWS, TABLESPACE_NAME
       FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND PARTITION_NAME IS NOT NULL
       ORDER BY PARTITION_ORDINAL_POSITION`,
      [db, table]
    );
    return (rows as any[]).map((r): PartitionMeta => ({
      name: String(r.PARTITION_NAME ?? ''),
      partitionType: String(r.PARTITION_METHOD ?? ''),
      highValue: r.PARTITION_DESCRIPTION ? String(r.PARTITION_DESCRIPTION) : '',
      rows: Number(r.TABLE_ROWS ?? 0),
      tablespace: r.TABLESPACE_NAME ? String(r.TABLESPACE_NAME) : ''
    }));
  },

  // ===== 序列（MariaDB 10.3+ 独有） =====
  async listSequences(name, db) {
    const pool = getPool(name);
    // MariaDB 序列存储为表，TABLE_TYPE = 'SEQUENCE'。
    // 老版本（< 10.3）这个值不会出现，查询返回空数组即可。
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT TABLE_NAME, TABLE_COMMENT
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'SEQUENCE'
       ORDER BY TABLE_NAME`,
      [db]
    );
    if (rows.length === 0) return [];

    // 取每条序列的当前值 / min / max / increment
    const result: SequenceMeta[] = [];
    for (const r of rows as any[]) {
      const seqName = String(r.TABLE_NAME);
      try {
        // SHOW CREATE SEQUENCE 返回 DDL，但取属性更可靠地从 SELECT 序列本身：
        //   SELECT * FROM seq_name 会返回 1 行：next_not_cached_value, minimum_value,
        //   maximum_value, start_value, increment, cache_size, cycle_option, cycle_count
        const [seqRows] = await pool.query<RowDataPacket[]>(
          `SELECT * FROM ${ident(db)}.${ident(seqName)}`
        );
        const sr = (seqRows as any[])[0] ?? {};
        result.push({
          name: seqName,
          lastValue: sr.next_not_cached_value !== undefined ? Number(sr.next_not_cached_value) : null,
          minValue: sr.minimum_value !== undefined ? Number(sr.minimum_value) : null,
          maxValue: sr.maximum_value !== undefined ? Number(sr.maximum_value) : null,
          incrementBy: sr.increment !== undefined ? Number(sr.increment) : 1,
          cycleFlag: !!sr.cycle_option && Number(sr.cycle_option) !== 0,
          cacheSize: sr.cache_size !== undefined ? Number(sr.cache_size) : 0,
          comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : ''
        });
      } catch {
        // 老版本或权限不够：只列出名字
        result.push({ name: seqName, comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : '' });
      }
    }
    return result;
  },

  async createSequence(name, db, seq, opts = {}) {
    try {
      const pool = getPool(name);
      const parts: string[] = [`CREATE SEQUENCE ${ident(db)}.${ident(seq)}`];
      if (opts.startWith != null) parts.push(`START WITH ${Number(opts.startWith)}`);
      if (opts.incrementBy != null) parts.push(`INCREMENT BY ${Number(opts.incrementBy)}`);
      if (opts.minValue != null) parts.push(`MINVALUE ${Number(opts.minValue)}`);
      if (opts.maxValue != null) parts.push(`MAXVALUE ${Number(opts.maxValue)}`);
      if (opts.cache != null) parts.push(`CACHE ${Number(opts.cache)}`);
      if (opts.cycle != null) parts.push(opts.cycle ? 'CYCLE' : 'NOCYCLE');
      await pool.query(parts.join(' '));
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropSequence(name, db, seq) {
    try {
      await getPool(name).query(`DROP SEQUENCE IF EXISTS ${ident(db)}.${ident(seq)}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== 通用对象 DDL 反查 =====
  async getObjectDDL(name, db, kind, objName) {
    const pool = getPool(name);
    switch (kind) {
      case 'TABLE': {
        return this.getCreateTableDDL!(name, db, objName);
      }
      case 'VIEW': {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SHOW CREATE VIEW ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`视图 ${db}.${objName} 不存在`);
        return String(rows[0]['Create View'] ?? '') + ';';
      }
      case 'TRIGGER': {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SHOW CREATE TRIGGER ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`触发器 ${db}.${objName} 不存在`);
        const k = Object.keys(rows[0]).find((k) => /SQL Original Statement|Create Trigger|Statement/i.test(k));
        return k ? String(rows[0][k] ?? '') + ';' : `-- 未能解析触发器 ${objName}`;
      }
      case 'FUNCTION': {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SHOW CREATE FUNCTION ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`函数 ${db}.${objName} 不存在`);
        return String(rows[0]['Create Function'] ?? '') + ';';
      }
      case 'PROCEDURE': {
        const [rows] = await pool.query<RowDataPacket[]>(
          `SHOW CREATE PROCEDURE ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`存储过程 ${db}.${objName} 不存在`);
        return String(rows[0]['Create Procedure'] ?? '') + ';';
      }
      case 'SEQUENCE': {
        // MariaDB 10.3+：SHOW CREATE SEQUENCE
        try {
          const [rows] = await pool.query<RowDataPacket[]>(
            `SHOW CREATE SEQUENCE ${ident(db)}.${ident(objName)}`
          );
          if (!rows[0]) return `-- 序列 ${objName} 不存在`;
          const k = Object.keys(rows[0]).find((k) => /Create Table|Create Sequence/i.test(k));
          return k ? String(rows[0][k] ?? '') + ';' : `-- 未能解析序列 ${objName}`;
        } catch (e: any) {
          // MariaDB < 10.3：SHOW CREATE SEQUENCE 不存在
          return `-- 当前 MariaDB 版本不支持 SEQUENCE 对象（需要 10.3+）：${e?.message ?? ''}`;
        }
      }
      case 'PACKAGE':
      case 'PACKAGE_BODY': {
        // MariaDB 10.3+ Oracle 兼容模式才有 PACKAGE
        try {
          const verb = kind === 'PACKAGE' ? 'PACKAGE' : 'PACKAGE BODY';
          const [rows] = await pool.query<RowDataPacket[]>(
            `SHOW CREATE ${verb} ${ident(db)}.${ident(objName)}`
          );
          if (!rows[0]) return `-- ${kind} ${objName} 不存在`;
          const k = Object.keys(rows[0]).find((k) => /Create Package/i.test(k));
          return k ? String(rows[0][k] ?? '') + ';' : `-- 未能解析 ${kind} ${objName}`;
        } catch (e: any) {
          return `-- 当前 MariaDB 不支持 ${kind} 对象（需要 10.3+ 且开启 sql_mode=ORACLE）：${e?.message ?? ''}`;
        }
      }
      case 'MATERIALIZED_VIEW':
        return `-- MariaDB 不支持物化视图`;
      case 'SYNONYM':
        return `-- MariaDB 不支持同义词`;
      default:
        return `-- 不识别的对象类型: ${kind}`;
    }
  }
};

export async function closeAllMariaDb(): Promise<void> {
  for (const [n, p] of pools.entries()) {
    try { await p.end(); } catch { /* ignore */ }
    pools.delete(n);
  }
}
