import mysql from 'mysql2/promise';
import type { Pool, RowDataPacket, FieldPacket } from 'mysql2/promise';
import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta, ExecuteResult, ScriptResult,
  DbDriver, DbUserInfo, TriggerMeta, PartitionMeta,
  serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildTlsOptions } from '../netHelpers';

const pools = new Map<string, Pool>();
const configs = new Map<string, ConnectionConfig>();

/** 正在执行的查询记录：queryId → 连接 + 它的 connectionId（用于 KILL QUERY） */
const runningQueries = new Map<string, { conn: any; connId: number }>();

function getPool(name: string): Pool {
  const pool = pools.get(name);
  if (!pool) throw new Error(`连接 "${name}" 未打开`);
  return pool;
}

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function resolveMysqlRuntimeOptions(cfg: ConnectionConfig) {
  const advanced = cfg.advanced;
  const connectTimeoutMs = advanced
    ? (advanced.connectTimeoutEnabled === false ? undefined : positiveInt(advanced.connectTimeoutSeconds, 30) * 1000)
    : 5000;
  const readTimeoutMs = advanced?.readTimeoutEnabled ? positiveInt(advanced.readTimeoutSeconds, 30) * 1000 : undefined;
  const writeTimeoutMs = advanced
    ? (advanced.writeTimeoutEnabled === false ? undefined : positiveInt(advanced.writeTimeoutSeconds, 30) * 1000)
    : undefined;
  const ioTimeoutMs = readTimeoutMs && writeTimeoutMs
    ? Math.min(readTimeoutMs, writeTimeoutMs)
    : (readTimeoutMs ?? writeTimeoutMs);
  const keepAliveEnabled = advanced?.keepAliveEnabled === true;
  const keepAliveInitialDelay = keepAliveEnabled ? positiveInt(advanced.keepAliveSeconds, 240) * 1000 : 0;
  const sessionLimit = advanced?.sessionLimitEnabled ? positiveInt(advanced.sessionLimit, 10) : 5;
  const socketPath = advanced?.socketEnabled && advanced.socketPath?.trim() ? advanced.socketPath.trim() : undefined;
  return {
    charset: advanced?.clientCharset && advanced.clientCharset !== 'auto' ? advanced.clientCharset : undefined,
    compress: advanced?.compress === true,
    connectTimeoutMs,
    ioTimeoutMs,
    keepAliveEnabled,
    keepAliveInitialDelay,
    sessionLimit,
    socketPath
  };
}

function applyMysqlSocketTimeout(target: any, timeoutMs?: number) {
  const stream = target?.stream;
  if (!stream || typeof stream.setTimeout !== 'function') return;
  stream.setTimeout(timeoutMs ?? 0);
  if ((stream as any).__navicatMysqlTimeoutHookInstalled) return;
  stream.on('timeout', () => {
    const err = new Error('MySQL 连接读写超时');
    try { stream.destroy(err); } catch { /* ignore */ }
  });
  (stream as any).__navicatMysqlTimeoutHookInstalled = true;
}

export const MysqlDriver: DbDriver = {
  type: 'MySQL',

  async test(cfg) {
    let conn;
    try {
      const runtime = resolveMysqlRuntimeOptions(cfg);
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      conn = await mysql.createConnection({
        host: cfg.host, port: cfg.port,
        user: cfg.user, password: cfg.password,
        ...(runtime.socketPath ? { socketPath: runtime.socketPath } : {}),
        ...(runtime.charset ? { charset: runtime.charset } : {}),
        ...(typeof runtime.connectTimeoutMs === 'number' ? { connectTimeout: runtime.connectTimeoutMs } : {}),
        enableKeepAlive: runtime.keepAliveEnabled,
        keepAliveInitialDelay: runtime.keepAliveInitialDelay,
        compress: runtime.compress,
        ...(ssl ? { ssl } : {})
      });
      applyMysqlSocketTimeout(conn, runtime.ioTimeoutMs);
      await conn.query('SELECT 1');
      await conn.end();
      return { ok: true };
    } catch (e: any) {
      try { await conn?.end(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const runtime = resolveMysqlRuntimeOptions(cfg);
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      const pool = mysql.createPool({
        host: cfg.host, port: cfg.port,
        user: cfg.user, password: cfg.password,
        database: cfg.database,
        ...(runtime.socketPath ? { socketPath: runtime.socketPath } : {}),
        ...(runtime.charset ? { charset: runtime.charset } : {}),
        connectionLimit: runtime.sessionLimit,
        waitForConnections: true,
        multipleStatements: true,
        ...(typeof runtime.connectTimeoutMs === 'number' ? { connectTimeout: runtime.connectTimeoutMs } : {}),
        dateStrings: true,
        enableKeepAlive: runtime.keepAliveEnabled,
        keepAliveInitialDelay: runtime.keepAliveInitialDelay,
        compress: runtime.compress,
        ...(ssl ? { ssl } : {})
      });
      pool.on('connection', (connection: any) => applyMysqlSocketTimeout(connection, runtime.ioTimeoutMs));
      const c = await pool.getConnection();
      applyMysqlSocketTimeout(c, runtime.ioTimeoutMs);
      await c.query('SELECT 1');
      c.release();
      pools.set(cfg.name, pool);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const pool = pools.get(name);
    if (pool) { try { await pool.end(); } catch { /* ignore */ } pools.delete(name); }
    configs.delete(name);
  },

  async listDatabases(name) {
    const [rows] = await getPool(name).query<RowDataPacket[]>('SHOW DATABASES');
    return rows.map((r) => r.Database as string);
  },

  async listTables(name, db) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT, CREATE_TIME
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r): TableMeta => ({
      name: r.TABLE_NAME as string,
      rows: Number(r.TABLE_ROWS ?? 0),
      engine: (r.ENGINE as string) ?? '',
      comment: (r.TABLE_COMMENT as string) ?? '',
      createdAt: r.CREATE_TIME ? String(r.CREATE_TIME) : ''
    }));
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
        virtual: /virtual generated|stored generated/.test(extra),
        charset: r.CHARACTER_SET_NAME ? String(r.CHARACTER_SET_NAME) : null,
        collation: r.COLLATION_NAME ? String(r.COLLATION_NAME) : null
      };
    });
  },

  async getTableIndexes(name, db, table) {
    // SHOW INDEX 是最准确、贴合 MySQL 语义的索引信息源
    const [rows] = await getPool(name).query<RowDataPacket[]>(
      `SHOW INDEX FROM \`${db}\`.\`${table}\``
    );
    // 同一索引可能有多列：按 Key_name + Seq_in_index 聚合
    const grouped = new Map<string, IndexMeta>();
    for (const r of rows) {
      const keyName = String(r.Key_name);
      const colName = String(r.Column_name);
      const indexType = String(r.Index_type ?? 'BTREE');
      const nonUnique = Number(r.Non_unique ?? 1) === 1;
      const comment = String(r.Index_comment ?? '');
      let g = grouped.get(keyName);
      if (!g) {
        g = {
          name: keyName,
          type: indexType,
          method: indexType,
          unique: !nonUnique,
          columns: [],
          comment
        };
        grouped.set(keyName, g);
      }
      g.columns.push(colName);
    }
    // PRIMARY 排在最前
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
    const [cnt] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS c FROM \`${db}\`.\`${table}\``);
    const total = Number(cnt[0]?.c ?? 0);
    const [data] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM \`${db}\`.\`${table}\` LIMIT ? OFFSET ?`,
      [pageSize, offset]
    );
    return { rows: data.map(serializeRow), total };
  },

  async getAllTableData(name, db, table) {
    const [rows] = await getPool(name).query<RowDataPacket[]>(`SELECT * FROM \`${db}\`.\`${table}\``);
    return rows.map(serializeRow);
  },

  async execute(name, sql, db) {
    const pool = getPool(name);
    try {
      const conn = await pool.getConnection();
      if (db) await conn.query(`USE \`${db}\``);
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
      // MySQL 的 connection ID 用 SELECT CONNECTION_ID() 取
      const [idRows] = await conn.query<RowDataPacket[]>('SELECT CONNECTION_ID() AS id');
      const connId = Number((idRows as any[])[0]?.id ?? 0);
      runningQueries.set(queryId, { conn, connId });

      if (db) await conn.query(`USE \`${db}\``);
      const [result, fields] = await conn.query(sql);
      if (Array.isArray(result)) {
        return { rows: (result as RowDataPacket[]).map(serializeRow), columns: (fields as FieldPacket[])?.map((f) => f.name) ?? [] };
      }
      return { affectedRows: (result as any).affectedRows ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    } finally {
      runningQueries.delete(queryId);
      try { conn.release(); } catch { /* 连接已被 destroy */ }
    }
  },

  async cancelQuery(name, queryId) {
    const entry = runningQueries.get(queryId);
    if (!entry) return { ok: false, error: '没有匹配的运行中查询' };
    try {
      // 用一个新连接发 KILL QUERY，避免占用被 kill 的连接自身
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
      if (db) await conn.query(`USE \`${db}\``);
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
    const [rows] = await getPool(name).query<RowDataPacket[]>(`SHOW CREATE TABLE \`${db}\`.\`${table}\``);
    if (!rows[0]) throw new Error(`表 ${db}.${table} 不存在`);
    return String(rows[0]['Create Table'] ?? rows[0]['Create View'] ?? '');
  },

  async createDatabase(name, db, charset = 'utf8mb4', collation = 'utf8mb4_general_ci') {
    try {
      await getPool(name).query(`CREATE DATABASE \`${db}\` DEFAULT CHARACTER SET ${charset} COLLATE ${collation}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try { await getPool(name).query(`DROP DATABASE \`${db}\``); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try { await getPool(name).query(`DROP TABLE \`${db}\`.\`${table}\``); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try { await getPool(name).query(`TRUNCATE TABLE \`${db}\`.\`${table}\``); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (MySQL)`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET NAMES utf8mb4;`);
    lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
    lines.push(``);

    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS \`${t.name}\`;`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ';');
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => `\`${c}\``).join(',');
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => '(' + cols.map((c) => escapeSqlValue(r[c])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO \`${t.name}\` (${colList}) VALUES\n${values};`);
          }
          lines.push(``);
        }
      }
    }
    lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      if (mode === 'replace') await conn.query(`TRUNCATE TABLE \`${db}\`.\`${table}\``);
      const verb = mode === 'copy' ? 'INSERT IGNORE' : mode === 'update' ? 'REPLACE' : 'INSERT';
      const colList = columns.map((c) => `\`${c}\``).join(',');
      const placeholders = '(' + columns.map(() => '?').join(',') + ')';
      let total = 0;
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000);
        const sql = `${verb} INTO \`${db}\`.\`${table}\` (${colList}) VALUES ${chunk.map(() => placeholders).join(',')}`;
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
      const setPart = setCols.map((c) => `\`${c}\` = ?`).join(', ');
      const wherePart = pkColumns.map((c) => `\`${c}\` = ?`).join(' AND ');
      const sql = `UPDATE \`${db}\`.\`${table}\` SET ${setPart} WHERE ${wherePart} LIMIT 1`;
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
      // 单主键 → 用 IN，多主键 → 一行一条 DELETE
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const sql = `DELETE FROM \`${db}\`.\`${table}\` WHERE \`${col}\` IN (${vals.map(() => '?').join(',')})`;
        const [r] = await conn.query(sql, vals);
        total = (r as any).affectedRows ?? 0;
      } else {
        const wherePart = pkColumns.map((c) => `\`${c}\` = ?`).join(' AND ');
        const sql = `DELETE FROM \`${db}\`.\`${table}\` WHERE ${wherePart} LIMIT 1`;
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
      const colList = cols.map((c) => `\`${c}\``).join(',');
      const placeholders = cols.map(() => '?').join(',');
      const sql = `INSERT INTO \`${db}\`.\`${table}\` (${colList}) VALUES (${placeholders})`;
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
      await getPool(name).query(`ALTER DATABASE \`${db}\` CHARACTER SET ${cs} COLLATE ${co}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const pool = getPool(name);
    const conn = await pool.getConnection();
    try {
      // CREATE TABLE LIKE 复制结构
      await conn.query(`CREATE TABLE \`${db}\`.\`${newTable}\` LIKE \`${db}\`.\`${srcTable}\``);
      if (includeData) {
        await conn.query(`INSERT INTO \`${db}\`.\`${newTable}\` SELECT * FROM \`${db}\`.\`${srcTable}\``);
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message };
    } finally { conn.release(); }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      await getPool(name).query(`RENAME TABLE \`${db}\`.\`${oldName}\` TO \`${db}\`.\`${newName}\``);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const verb = { analyze: 'ANALYZE', optimize: 'OPTIMIZE', check: 'CHECK', repair: 'REPAIR' }[op];
      const [rows] = await getPool(name).query<RowDataPacket[]>(`${verb} TABLE \`${db}\`.\`${table}\``);
      const lines = (rows as any[]).map((r) => `${r.Op ?? op}: ${r.Msg_type ?? ''} - ${r.Msg_text ?? r['Msg_text'] ?? ''}`);
      return { ok: true, output: lines.join('\n') };
    } catch (e: any) { return { ok: false, output: '', error: e?.message }; }
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = [];
    const rows: any[] = [];
    const pool = getPool(name);

    if (opts.searchObjectNames) {
      // 搜表/列/视图/函数名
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
      // 找所有 char/varchar/text 字段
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
            `SELECT \`${cn}\` AS v FROM \`${db}\`.\`${t}\` WHERE \`${cn}\` ${op} ? LIMIT 50`,
            [`%${keyword}%`]
          );
          r.forEach((row) => rows.push({ table: t, column: cn, value: String(row.v ?? '').slice(0, 200) }));
        } catch { /* ignore individual table errors */ }
      }
    }
    return { objects, rows };
  },

  // ===== 通用会话/进程接口 =====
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
      group: groupForMysql(String(r.Variable_name ?? ''))
    }));
    const status = (statRows as any[]).map((r) => ({
      name: String(r.Variable_name ?? ''),
      value: r.Value === null || r.Value === undefined ? '' : String(r.Value),
      group: groupForMysql(String(r.Variable_name ?? ''))
    }));
    return { variables, status };
  },

  // ===== 用户管理 =====
  async listUsers(name) {
    const pool = getPool(name);
    // 5.7 / 8.x 兼容：缺列时回退查 User/Host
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
      const userExpr = mysqlUserExpr(opts.user, opts.host);
      const auth =
        opts.plugin && opts.password ? ` IDENTIFIED WITH ${ident(opts.plugin)} BY ${quoteSqlString(opts.password)}` :
        opts.password ? ` IDENTIFIED BY ${quoteSqlString(opts.password)}` :
        '';
      await pool.query(`CREATE USER ${userExpr}${auth}`);
      if (opts.superuser) {
        await pool.query(`GRANT ALL PRIVILEGES ON *.* TO ${userExpr} WITH GRANT OPTION`);
      } else if (opts.defaultDb) {
        // 给新用户默认库的全部权限，方便上手
        await pool.query(`GRANT ALL PRIVILEGES ON \`${opts.defaultDb.replace(/`/g, '``')}\`.* TO ${userExpr}`);
      }
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropUser(name, user, host) {
    try {
      await getPool(name).query(`DROP USER ${mysqlUserExpr(user, host)}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async setUserPassword(name, user, password, host) {
    try {
      const pool = getPool(name);
      const expr = mysqlUserExpr(user, host);
      // ALTER USER ... IDENTIFIED BY 是 MySQL 5.7.6+ / 8.x 推荐写法
      await pool.query(`ALTER USER ${expr} IDENTIFIED BY ${quoteSqlString(password)}`);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async setUserLocked(name, user, locked, host) {
    try {
      const expr = mysqlUserExpr(user, host);
      await getPool(name).query(`ALTER USER ${expr} ACCOUNT ${locked ? 'LOCK' : 'UNLOCK'}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async listUserGrants(name, user, host) {
    const pool = getPool(name);
    const expr = mysqlUserExpr(user, host);
    try {
      const [rows] = await pool.query<RowDataPacket[]>(`SHOW GRANTS FOR ${expr}`);
      return (rows as any[]).map((r) => {
        // 每行是单列，列名形如 "Grants for xx@yy"
        const k = Object.keys(r)[0];
        return String(r[k] ?? '');
      }).filter(Boolean);
    } catch (e: any) {
      // 用户存在但没授权时 MySQL 也会报错，把错误文字吃掉返回空数组
      if (/no such grant|no privileges/i.test(e?.message ?? '')) return [];
      throw e;
    }
  },

  async grantPrivileges(name, change) {
    try {
      const sql = buildMysqlGrantStmt(change, 'GRANT');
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
      const sql = buildMysqlGrantStmt(change, 'REVOKE');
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
      // MySQL/MariaDB 没有触发器开关；信息表里能看到的就是启用的
      enabled: true
    }));
  },

  async setTriggerEnabled() {
    // MySQL 和 MariaDB 都不直接支持 ALTER TRIGGER ENABLE/DISABLE；
    // 等效做法是 DROP / CREATE，由用户在编辑器里完成。
    return { ok: false, error: 'MySQL / MariaDB 不支持单独启用 / 禁用触发器，需重建该触发器' };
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
        // SHOW CREATE TRIGGER 返回多列；'SQL Original Statement' 是定义文本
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
        // MySQL 没有 SEQUENCE 对象；MariaDB 10.3+ 才有，但 mysql.ts 是 MySQL 专用
        // 兼容写法：MariaDB 驱动会覆盖此方法。
        return `-- MySQL 不支持 SEQUENCE 对象（MariaDB 10.3+ 才有）`;
      }
      case 'MATERIALIZED_VIEW':
      case 'PACKAGE':
      case 'PACKAGE_BODY':
      case 'SYNONYM':
        return `-- MySQL 不支持 ${kind}`;
      default:
        return `-- 不识别的对象类型: ${kind}`;
    }
  }
};

// ===== MySQL 工具函数 =====

function ident(s: string): string {
  return '`' + String(s).replace(/`/g, '``') + '`';
}

function quoteSqlString(s: string): string {
  return `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function mysqlUserExpr(user: string, host?: string): string {
  // CREATE USER 'user'@'host' 形式；缺省 host = '%'
  return `${quoteSqlString(user)}@${quoteSqlString(host || '%')}`;
}

function buildMysqlGrantStmt(change: import('./types').PrivilegeChange, op: 'GRANT' | 'REVOKE'): string {
  const privs = change.privileges === 'ALL'
    ? 'ALL PRIVILEGES'
    : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
  if (!privs) throw new Error('权限列表为空');
  const dbPart = change.db ? ident(change.db) : '*';
  const tablePart = change.table ? ident(change.table) : '*';
  const target = `${dbPart}.${tablePart}`;
  const userExpr = mysqlUserExpr(change.user, change.host);
  if (op === 'GRANT') {
    const grantOpt = change.withGrantOption ? ' WITH GRANT OPTION' : '';
    return `GRANT ${privs} ON ${target} TO ${userExpr}${grantOpt}`;
  }
  // REVOKE 语法不带 WITH GRANT OPTION 的等价拆解：用 GRANT OPTION 单独撤
  return `REVOKE ${privs}${change.withGrantOption ? ', GRANT OPTION' : ''} ON ${target} FROM ${userExpr}`;
}

/** 简单分组：用变量名前缀做归类，让 UI 折叠更清晰。 */
function groupForMysql(name: string): string {
  const lower = name.toLowerCase();
  if (lower.startsWith('innodb_')) return 'InnoDB';
  if (lower.startsWith('binlog_') || lower.startsWith('log_')) return 'Logging';
  if (lower.startsWith('replica_') || lower.startsWith('slave_') || lower.startsWith('master_')) return 'Replication';
  if (lower.startsWith('ssl_') || lower.startsWith('tls_')) return 'SSL/TLS';
  if (lower.startsWith('thread_') || lower.startsWith('threads_')) return 'Threads';
  if (lower.startsWith('connections') || lower === 'max_connections' || lower.startsWith('aborted_')) return 'Connections';
  if (lower.startsWith('com_')) return 'Commands';
  if (lower.startsWith('handler_')) return 'Handler';
  if (lower.startsWith('com_select') || lower.startsWith('select_')) return 'Query';
  if (lower.includes('cache')) return 'Cache';
  if (lower.includes('buffer')) return 'Buffers';
  return 'General';
}

export async function closeAllMysql(): Promise<void> {
  for (const [n, p] of pools.entries()) {
    try { await p.end(); } catch { /* ignore */ }
    pools.delete(n);
  }
}
