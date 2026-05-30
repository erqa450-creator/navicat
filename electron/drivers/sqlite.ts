import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta,
  TriggerMeta, ExecuteResult, ScriptResult, ServerKV, DbDriver,
  DbUserInfo,
  serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildSearchInDatabase } from './common-stubs';

/**
 * SQLite 驱动 - 用 sql.js（WebAssembly 实现，无需 native 编译）
 *
 * 概念映射：
 *   "数据库"  = ATTACH 链表中的 schema（`main` / `temp` / 用户 ATTACH 的别名）
 *   "表"      = sqlite_master.type='table'，含虚拟表（FTS / RTree）
 *   "视图"    = sqlite_master.type='view'
 *   "索引"    = sqlite_master.type='index'，含隐式（PK / UNIQUE）
 *   "触发器"  = sqlite_master.type='trigger'
 *   "外键"    = PRAGMA foreign_key_list
 *
 * 文件持久化：
 *   - cfg.host = 数据库文件绝对路径
 *   - 任何修改性操作（INSERT/UPDATE/DELETE/CREATE/DROP/ALTER/TRUNCATE/VACUUM/...）
 *     完成后立刻 export() → fs.writeFileSync 回写，保证下一次打开数据一致
 *   - sql.js 不支持事务持久化中断恢复，因此我们用 "BEGIN ... COMMIT" 的事务边界
 *     在内存里做原子性，再用 flush 一次性落盘
 *
 * 安全性：
 *   - 所有传给 SQL 的对象名（库 / 表 / 列 / 索引 / 触发器）都通过 quoteIdent
 *     校验后再用双引号包裹，避免拼接漏洞
 *   - 用户输入的 keyword / 字面量走 prepared statement 或 escapeSqlValue
 */

interface SqliteConn {
  db: Database;
  filePath: string;
  /** 是否有未保存改动；flush 完会清掉 */
  dirty: boolean;
  /** ATTACH 的 schema 别名 → 文件路径，便于 listDatabases */
  attached: Map<string, string>;
}

const conns = new Map<string, SqliteConn>();
const configs = new Map<string, ConnectionConfig>();
/** queryId → 取消标记。sql.js 是同步 API，不能"中途打断"，但我们至少能在批量执行前
 *  检查标记，按句拒绝；同时把"取消"信号暴露给 UI，让长查询可以放弃后续。 */
const runningQueries = new Map<string, { connName: string; aborted: boolean }>();

let SQL: SqlJsStatic | null = null;

async function getSqlJs(): Promise<SqlJsStatic> {
  if (SQL) return SQL;
  // sql.js 默认会去 fetch wasm；在 Electron / 测试环境里我们直接探测多处可能的位置并指 locateFile
  SQL = await initSqlJs({
    locateFile: (file: string) => {
      const candidates: string[] = [];
      try {
        // node_modules/sql.js/dist/<file>（开发态）
        const distDir = path.dirname(require.resolve('sql.js/package.json'));
        candidates.push(path.join(distDir, 'dist', file));
      } catch { /* ignore */ }
      // 当前工作目录下的 node_modules（vitest 运行 + 部分打包工具会用）
      candidates.push(path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file));
      // 顺着 __dirname 向上找 node_modules
      let dir = __dirname;
      for (let i = 0; i < 6; i++) {
        const p = path.join(dir, 'node_modules', 'sql.js', 'dist', file);
        candidates.push(p);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      // electron-builder 打包后会被 asarUnpack 到 resources/app.asar.unpacked/node_modules/sql.js
      try {
        const resourcesPath = (process as any).resourcesPath as string | undefined;
        if (resourcesPath) {
          candidates.push(path.join(resourcesPath, 'app.asar.unpacked', 'node_modules', 'sql.js', 'dist', file));
        }
      } catch { /* ignore */ }
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
      return file;
    }
  });
  return SQL;
}

function getConn(name: string): SqliteConn {
  const c = conns.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}

/** 把内存里的最新状态写回磁盘 */
function flush(c: SqliteConn): void {
  if (!c.dirty) return;
  const data = c.db.export();
  // 原子写：先写到临时文件，再 rename，避免半写
  const tmp = c.filePath + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(data));
  try { fs.renameSync(tmp, c.filePath); }
  catch {
    // Windows 下目标文件被锁定时可能 rename 失败；退化到直接覆盖
    fs.writeFileSync(c.filePath, Buffer.from(data));
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
  c.dirty = false;
}

// =============================================================================
// 标识符 / 字面量 quote
// =============================================================================

function isSafeIdent(s: string): boolean {
  if (typeof s !== 'string' || s.length === 0 || s.length > 256) return false;
  if (/[\x00-\x1F]/.test(s)) return false;
  // 允许字母/数字/下划线/点/中划线/中文等；不允许双引号、反斜杠、分号、注释片段
  if (/["\\;]/.test(s)) return false;
  if (s.includes('--') || s.includes('/*') || s.includes('*/')) return false;
  return true;
}

function quoteIdent(name: string): string {
  if (!isSafeIdent(name)) {
    throw new Error(`非法 SQLite 标识符: ${String(name).slice(0, 60)}`);
  }
  return '"' + name.replace(/"/g, '""') + '"';
}

/** "[schema.]table" → 完整双引号形式 */
function quoteFqn(db: string | undefined, table: string): string {
  if (table.includes('.')) {
    const [schema, t] = table.split('.', 2);
    return `${quoteIdent(schema)}.${quoteIdent(t)}`;
  }
  if (db && db !== 'main' && db !== '' && db !== '_main') {
    return `${quoteIdent(db)}.${quoteIdent(table)}`;
  }
  return quoteIdent(table);
}

function strLit(s: string): string {
  return "'" + String(s ?? '').replace(/'/g, "''") + "'";
}

/** 是否是只读语句（不会改变数据库内容） */
function isReadOnlyStmt(sql: string): boolean {
  const u = sql.trim().replace(/^\s*--[^\n]*\n/g, '').toUpperCase();
  return u.startsWith('SELECT') || u.startsWith('PRAGMA') || u.startsWith('WITH')
      || u.startsWith('EXPLAIN') || u.startsWith('VALUES');
}

// =============================================================================
// PRAGMA 元数据查询小工具
// =============================================================================

/** 单结果集执行：返回 { columns, values } 或 null */
function execOne(c: SqliteConn, sql: string): { columns: string[]; values: any[][] } | null {
  const r = c.db.exec(sql);
  if (r.length === 0) return null;
  return { columns: r[0].columns, values: r[0].values };
}

/** 把 PRAGMA / SELECT 的多行结果转为对象数组 */
function rowsAsObjects(c: SqliteConn, sql: string): Record<string, unknown>[] {
  const r = execOne(c, sql);
  if (!r) return [];
  return r.values.map((row) => {
    const o: Record<string, unknown> = {};
    r.columns.forEach((cn, i) => { o[cn] = row[i]; });
    return o;
  });
}

/** 主键列（按 pk 列序排序） */
function pkColumnsOf(c: SqliteConn, schema: string, table: string): string[] {
  const sql = `PRAGMA "${schema}".table_info(${strLit(table)})`;
  const rows = rowsAsObjects(c, sql);
  return rows
    .filter((r) => Number(r.pk ?? 0) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((r) => String(r.name));
}

// =============================================================================
// 驱动主体
// =============================================================================

export const SqliteDriver: DbDriver = {
  type: 'SQLite',

  async test(cfg) {
    try {
      if (!cfg.host) return { ok: false, error: 'SQLite 连接需要在主机字段填写数据库文件路径' };
      const sql = await getSqlJs();
      let db: Database;
      if (fs.existsSync(cfg.host)) {
        const buf = fs.readFileSync(cfg.host);
        db = new sql.Database(new Uint8Array(buf));
      } else {
        // 文件不存在也允许通过：测试视为"可创建"
        db = new sql.Database();
      }
      try { db.exec('SELECT 1'); }
      finally { db.close(); }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (conns.has(cfg.name)) return { ok: true };
    try {
      if (!cfg.host) return { ok: false, error: '需要 SQLite 文件路径（写在主机字段）' };

      // 父目录不存在时尝试创建（用户体验更好）
      const dir = path.dirname(cfg.host);
      if (dir && !fs.existsSync(dir)) {
        try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
      }

      const sql = await getSqlJs();
      const newlyCreated = !fs.existsSync(cfg.host);
      const db = newlyCreated
        ? new sql.Database()
        : new sql.Database(new Uint8Array(fs.readFileSync(cfg.host)));
      // 校验文件可读
      db.exec('SELECT 1');
      // 默认开启外键（与 PRAGMA 默认相反），跟 Navicat 一致
      try { db.exec('PRAGMA foreign_keys = ON'); } catch { /* ignore */ }

      const conn: SqliteConn = {
        db, filePath: cfg.host,
        dirty: newlyCreated,
        attached: new Map<string, string>([['main', cfg.host]])
      };
      conns.set(cfg.name, conn);
      configs.set(cfg.name, cfg);
      if (newlyCreated) flush(conn);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const c = conns.get(name);
    if (c) {
      try { flush(c); c.db.close(); } catch { /* ignore */ }
      conns.delete(name);
    }
    configs.delete(name);
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) runningQueries.delete(qid);
    }
  },

  // ===== 库 / 对象列举 =====

  async listDatabases(name) {
    const c = getConn(name);
    const r = execOne(c, 'PRAGMA database_list');
    if (!r) return ['main'];
    const idxName = r.columns.indexOf('name');
    const idxFile = r.columns.indexOf('file');
    const out: string[] = [];
    for (const row of r.values) {
      const dbName = String(row[idxName] ?? '');
      if (dbName) out.push(dbName);
      // 顺便维护 attached 表
      if (idxFile >= 0) {
        c.attached.set(dbName, String(row[idxFile] ?? ''));
      }
    }
    return out.length > 0 ? out : ['main'];
  },

  async listTables(name, db) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    const r = execOne(c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`);
    if (!r) return [];
    const result: TableMeta[] = [];
    for (const row of r.values) {
      const tname = String(row[0]);
      const ddl = String(row[1] ?? '');
      let count = 0;
      try {
        const cr = c.db.exec(`SELECT COUNT(*) FROM ${quoteFqn(schema, tname)}`);
        count = Number(cr[0]?.values[0]?.[0] ?? 0);
      } catch { /* ignore */ }
      // 识别虚拟表 / WITHOUT ROWID
      let engine = 'SQLite · table';
      if (/\bVIRTUAL TABLE\b/i.test(ddl)) engine = 'SQLite · virtual';
      else if (/WITHOUT\s+ROWID/i.test(ddl)) engine = 'SQLite · without rowid';
      else if (/\bSTRICT\b/i.test(ddl)) engine = 'SQLite · strict';
      result.push({
        name: tname,
        rows: count,
        engine,
        comment: '',
        createdAt: ''
      });
    }
    return result;
  },

  async listViews(name, db) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    const r = execOne(c, `SELECT name FROM "${schema}".sqlite_master WHERE type='view' ORDER BY name`);
    if (!r) return [];
    return r.values.map((row) => String(row[0]));
  },

  async listFunctions() {
    // SQLite 内建函数在 sqlite_master 里没有条目；用户级 UDF 都是 C/JS 注入的，
    // 不在 schema 里持久化。因此返回空。
    return { functions: [], procedures: [] };
  },

  async getTableColumns(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    if (!isSafeIdent(table)) throw new Error(`非法表名: ${table}`);
    // PRAGMA table_xinfo 比 table_info 多一列 hidden（虚拟列 / FTS shadow）
    let useXinfo = true;
    let r = execOne(c, `PRAGMA "${schema}".table_xinfo(${strLit(table)})`);
    if (!r) {
      useXinfo = false;
      r = execOne(c, `PRAGMA "${schema}".table_info(${strLit(table)})`);
    }
    if (!r) return [];
    const ix = (k: string) => r!.columns.indexOf(k);
    const cols: ColumnMeta[] = [];
    for (const row of r.values) {
      const hidden = useXinfo ? Number(row[ix('hidden')] ?? 0) : 0;
      // hidden 1/2/3 都是隐藏字段；不作为业务列（FTS shadow / generated）
      const virtual = hidden === 2 || hidden === 3;
      cols.push({
        name: String(row[ix('name')]),
        type: String(row[ix('type')] ?? ''),
        nullable: Number(row[ix('notnull')] ?? 0) === 0,
        pk: Number(row[ix('pk')] ?? 0) > 0,
        comment: hidden === 1 ? '隐藏列' : (virtual ? '虚拟列' : ''),
        defaultValue: row[ix('dflt_value')] === null ? null : String(row[ix('dflt_value')]),
        virtual
      });
    }
    return cols;
  },

  async getTableIndexes(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return [];
    const list = execOne(c, `PRAGMA "${schema}".index_list(${strLit(table)})`);
    if (!list) return [];
    const ix = (k: string) => list.columns.indexOf(k);
    const out: IndexMeta[] = [];
    for (const row of list.values) {
      const idxName = String(row[ix('name')]);
      const unique = Number(row[ix('unique')] ?? 0) === 1;
      const origin = ix('origin') >= 0 ? String(row[ix('origin')] ?? '') : 'c';
      // origin: c=user-created, u=UNIQUE 约束, pk=PRIMARY KEY
      const colsR = execOne(c, `PRAGMA "${schema}".index_info(${strLit(idxName)})`);
      const cols: string[] = [];
      if (colsR) {
        const ic = (k: string) => colsR.columns.indexOf(k);
        for (const r2 of colsR.values) {
          const cName = r2[ic('name')];
          if (cName != null) cols.push(String(cName));
        }
      }
      let comment = '';
      if (origin === 'pk') comment = 'PRIMARY KEY';
      else if (origin === 'u') comment = 'UNIQUE constraint';
      else if (origin === 'c') comment = 'CREATE INDEX';
      out.push({
        name: idxName,
        type: 'BTREE',
        method: 'BTREE',
        columns: cols,
        unique,
        comment
      });
    }
    return out;
  },

  async getTableForeignKeys(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return [];
    const r = execOne(c, `PRAGMA "${schema}".foreign_key_list(${strLit(table)})`);
    if (!r) return [];
    const ix = (k: string) => r.columns.indexOf(k);
    // 同一外键可能跨多列：按 id 聚合
    const grouped = new Map<number, ForeignKeyMeta>();
    for (const row of r.values) {
      const id = Number(row[ix('id')] ?? 0);
      const seq = Number(row[ix('seq')] ?? 0);
      void seq;
      const cur = grouped.get(id) ?? {
        name: `fk_${table}_${id}`,
        columns: [],
        referencedTable: String(row[ix('table')] ?? ''),
        referencedColumns: [],
        onUpdate: String(row[ix('on_update')] ?? ''),
        onDelete: String(row[ix('on_delete')] ?? '')
      };
      cur.columns.push(String(row[ix('from')] ?? ''));
      cur.referencedColumns.push(String(row[ix('to')] ?? ''));
      grouped.set(id, cur);
    }
    return Array.from(grouped.values());
  },

  // ===== 数据查阅 =====

  async getTableData(name, db, table, page, pageSize) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      throw new Error('非法标识符');
    }
    const offset = Math.max(0, (page - 1) * pageSize);
    const fqn = quoteFqn(schema, table);
    const cnt = c.db.exec(`SELECT COUNT(*) FROM ${fqn}`);
    const total = Number(cnt[0]?.values[0]?.[0] ?? 0);
    const r = c.db.exec(`SELECT * FROM ${fqn} LIMIT ${Math.max(1, pageSize | 0)} OFFSET ${offset | 0}`);
    if (r.length === 0) return { rows: [], total };
    const cols = r[0].columns;
    const rows = r[0].values.map((row) => {
      const o: Record<string, unknown> = {};
      cols.forEach((cn, i) => { o[cn] = row[i]; });
      return serializeRow(o);
    });
    return { rows, total };
  },

  async getAllTableData(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      throw new Error('非法标识符');
    }
    const r = c.db.exec(`SELECT * FROM ${quoteFqn(schema, table)}`);
    if (r.length === 0) return [];
    const cols = r[0].columns;
    return r[0].values.map((row) => {
      const o: Record<string, unknown> = {};
      cols.forEach((cn, i) => { o[cn] = row[i]; });
      return serializeRow(o);
    });
  },

  // ===== 执行 / 脚本 =====

  async execute(name, sql, _db) {
    return runOne(getConn(name), sql);
  },

  async executeScript(name, sql, _db) {
    const c = getConn(name);
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    let needFlush = false;
    for (const stmt of stmts) {
      const r = runOne(c, stmt, false);
      if (r.error) {
        results.push({ sql: stmt, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({
          sql: stmt, ok: true,
          rowCount: r.rows?.length,
          affectedRows: r.affectedRows
        });
        totalOk++;
        if (!isReadOnlyStmt(stmt)) needFlush = true;
      }
    }
    if (needFlush) { c.dirty = true; flush(c); }
    return { results, totalOk, totalFail } as ScriptResult;
  },

  async executeCancellable(name, sql, db, queryId) {
    const slot = { connName: name, aborted: false };
    runningQueries.set(queryId, slot);
    try {
      // sql.js 是同步引擎，无法真正中途打断单条 SQL；
      // 但我们可以在多语句脚本中按句检查 aborted。
      const c = getConn(name);
      const stmts = splitSQLStatements(sql);
      if (stmts.length <= 1) {
        return runOne(c, sql);
      }
      // 多语句：开事务，逐句检查
      const results: any[] = [];
      let needFlush = false;
      try {
        c.db.run('BEGIN');
        for (const stmt of stmts) {
          if (slot.aborted) {
            c.db.run('ROLLBACK');
            return { error: '查询已被取消', rows: [] };
          }
          const r = runOne(c, stmt, false);
          if (r.error) {
            c.db.run('ROLLBACK');
            return r;
          }
          results.push(r);
          if (!isReadOnlyStmt(stmt)) needFlush = true;
        }
        c.db.run('COMMIT');
        if (needFlush) { c.dirty = true; flush(c); }
      } catch (e: any) {
        try { c.db.run('ROLLBACK'); } catch { /* ignore */ }
        return { error: e?.message ?? String(e) };
      }
      // 最后一条语句的结果作为返回（与 SQL 客户端行为一致）
      return results[results.length - 1] ?? { rows: [], affectedRows: 0 };
    } finally {
      runningQueries.delete(queryId);
    }
    // 兼容引用：避免 db 参数未使用的告警
    void db;
  },

  async cancelQuery(_name, queryId) {
    const slot = runningQueries.get(queryId);
    if (!slot) return { ok: false, error: '查询已结束或不存在' };
    slot.aborted = true;
    return { ok: true };
  },

  // ===== DDL =====

  async getCreateTableDDL(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return '';
    const lines: string[] = [];
    // 1) 表 / 视图本身的 sql
    const r = execOne(c,
      `SELECT type, sql FROM "${schema}".sqlite_master
       WHERE name = ${strLit(table)}
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END
       LIMIT 1`);
    if (r && r.values.length > 0) {
      const ddl = String(r.values[0][1] ?? '');
      if (ddl) lines.push(ddl + ';');
    }
    // 2) 表上的索引（排除自动生成的 sqlite_autoindex_*）
    const idx = execOne(c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='index' AND tbl_name = ${strLit(table)} AND name NOT LIKE 'sqlite_autoindex_%'
       ORDER BY name`);
    if (idx && idx.values.length > 0) {
      lines.push('');
      lines.push(`-- ----- Indexes on ${table} -----`);
      for (const row of idx.values) {
        const sqlText = row[1];
        if (sqlText) lines.push(String(sqlText) + ';');
      }
    }
    // 3) 表上的触发器
    const trg = execOne(c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='trigger' AND tbl_name = ${strLit(table)}
       ORDER BY name`);
    if (trg && trg.values.length > 0) {
      lines.push('');
      lines.push(`-- ----- Triggers on ${table} -----`);
      for (const row of trg.values) {
        const sqlText = row[1];
        if (sqlText) lines.push(String(sqlText) + ';');
      }
    }
    return lines.join('\n');
  },

  async getObjectDDL(name, db, kind, objName) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(objName)) return '';
    const k = (kind || '').toUpperCase();
    if (k === 'TABLE' || k === 'VIEW' || k === 'MATERIALIZED_VIEW') {
      return await SqliteDriver.getCreateTableDDL(name, schema, objName);
    }
    if (k === 'TRIGGER') {
      const r = execOne(c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='trigger' AND name = ${strLit(objName)} LIMIT 1`);
      return r && r.values.length > 0 ? String(r.values[0][0] ?? '') + ';' : '';
    }
    if (k === 'FUNCTION' || k === 'PROCEDURE' || k === 'PACKAGE' || k === 'PACKAGE_BODY') {
      return `-- SQLite 不支持 ${kind} 对象`;
    }
    if (k === 'SEQUENCE') {
      // 只可能是 sqlite_sequence 表
      const r = execOne(c,
        `SELECT name, seq FROM "${schema}".sqlite_sequence WHERE name = ${strLit(objName)}`);
      if (!r) return `-- 未找到序列 ${objName}`;
      return r.values.length > 0
        ? `-- AUTOINCREMENT 序列 ${objName} 当前值: ${r.values[0][1]}`
        : `-- 未找到序列 ${objName}`;
    }
    if (k === 'SYNONYM') return `-- SQLite 不支持同义词`;
    // INDEX
    const r = execOne(c,
      `SELECT sql FROM "${schema}".sqlite_master
       WHERE type='index' AND name = ${strLit(objName)} LIMIT 1`);
    return r && r.values.length > 0 ? String(r.values[0][0] ?? '') + ';' : '';
  },

  async createDatabase(name, db, _charset, _collation) {
    // SQLite 没有 server-level "database"。我们把 createDatabase 解释为
    // ATTACH DATABASE：在当前连接里挂一个新文件并把别名暴露给 listDatabases。
    if (!db || !isSafeIdent(db)) {
      return { ok: false, error: 'ATTACH 别名非法' };
    }
    if (db === 'main' || db === 'temp') {
      return { ok: false, error: 'main / temp 是保留 schema，请换一个别名' };
    }
    try {
      const c = getConn(name);
      // 文件路径：放到原数据库同目录下，文件名 = 别名 + .sqlite
      const baseDir = path.dirname(c.filePath);
      const newFile = path.join(baseDir, `${db}.sqlite`);
      // 不存在则先建一个空文件
      if (!fs.existsSync(newFile)) {
        const sql = await getSqlJs();
        const tmpDb = new sql.Database();
        const data = tmpDb.export();
        fs.writeFileSync(newFile, Buffer.from(data));
        tmpDb.close();
      }
      c.db.run(`ATTACH DATABASE ${strLit(newFile)} AS "${db}"`);
      c.attached.set(db, newFile);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropDatabase(name, db) {
    if (!db || !isSafeIdent(db)) return { ok: false, error: 'schema 别名非法' };
    if (db === 'main' || db === 'temp') {
      return { ok: false, error: 'main / temp 不允许 detach' };
    }
    try {
      const c = getConn(name);
      c.db.run(`DETACH DATABASE "${db}"`);
      c.attached.delete(db);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropTable(name, db, table) {
    try {
      const c = getConn(name);
      c.db.run(`DROP TABLE IF EXISTS ${quoteFqn(db || 'main', table)}`);
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try {
      const c = getConn(name);
      const fqn = quoteFqn(db || 'main', table);
      c.db.run('BEGIN');
      try {
        c.db.run(`DELETE FROM ${fqn}`);
        // 重置 AUTOINCREMENT 计数器
        try {
          c.db.run(`DELETE FROM "${db || 'main'}".sqlite_sequence WHERE name = ${strLit(table)}`);
        } catch { /* ignore */ }
        c.db.run('COMMIT');
      } catch (e) {
        c.db.run('ROLLBACK');
        throw e;
      }
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...(options ?? {}) };
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);

    const lines: string[] = [];
    lines.push(`-- Navicat SQLite 导出`);
    lines.push(`-- Source: ${configs.get(name)?.host ?? '(unknown)'}`);
    lines.push(`-- Schema: ${schema}`);
    lines.push(`-- Generated: ${new Date().toISOString()}`);
    lines.push(``);
    lines.push(`PRAGMA foreign_keys = OFF;`);
    lines.push(`BEGIN TRANSACTION;`);
    lines.push(``);

    // 1) 表
    const tables = await SqliteDriver.listTables(name, schema);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) {
        lines.push(`DROP TABLE IF EXISTS ${quoteFqn(schema, t.name)};`);
      }
      if (opts.includeStructure) {
        const tblDdl = execOne(c,
          `SELECT sql FROM "${schema}".sqlite_master
           WHERE type='table' AND name = ${strLit(t.name)} LIMIT 1`);
        const ddl = tblDdl?.values?.[0]?.[0];
        if (ddl) lines.push(String(ddl) + ';');
        lines.push('');
      }
      if (opts.includeData) {
        const rows = await SqliteDriver.getAllTableData(name, schema, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map(quoteIdent).join(',');
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => '(' + cols.map((cl) => escapeSqlValue(r[cl])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO ${quoteFqn(schema, t.name)} (${colList}) VALUES\n${values};`);
          }
          lines.push('');
        }
      }
    }

    // 2) 索引（除自动索引）
    if (opts.includeStructure) {
      const idx = execOne(c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_autoindex_%'
         ORDER BY name`);
      if (idx && idx.values.length > 0) {
        lines.push(`-- ----- Indexes -----`);
        for (const row of idx.values) {
          const ddl = String(row[0] ?? '');
          if (ddl) lines.push(ddl + ';');
        }
        lines.push('');
      }

      // 3) 视图
      const views = execOne(c,
        `SELECT name, sql FROM "${schema}".sqlite_master
         WHERE type='view' ORDER BY name`);
      if (views && views.values.length > 0) {
        lines.push(`-- ----- Views -----`);
        for (const row of views.values) {
          if (opts.addDropTable) {
            lines.push(`DROP VIEW IF EXISTS ${quoteFqn(schema, String(row[0] ?? ''))};`);
          }
          const ddl = String(row[1] ?? '');
          if (ddl) lines.push(ddl + ';');
        }
        lines.push('');
      }

      // 4) 触发器
      const trg = execOne(c,
        `SELECT name, sql FROM "${schema}".sqlite_master
         WHERE type='trigger' ORDER BY name`);
      if (trg && trg.values.length > 0) {
        lines.push(`-- ----- Triggers -----`);
        for (const row of trg.values) {
          if (opts.addDropTable) {
            lines.push(`DROP TRIGGER IF EXISTS "${schema}"."${String(row[0] ?? '').replace(/"/g, '""')}";`);
          }
          const ddl = String(row[1] ?? '');
          if (ddl) lines.push(ddl + ';');
        }
        lines.push('');
      }
    }

    lines.push(`COMMIT;`);
    lines.push(`PRAGMA foreign_keys = ON;`);
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: '非法标识符' };
    }
    for (const col of columns) {
      if (!isSafeIdent(col)) return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
    }
    try {
      const fqn = quoteFqn(schema, table);
      if (mode === 'replace') {
        c.db.run('BEGIN');
        try {
          c.db.run(`DELETE FROM ${fqn}`);
          c.db.run('COMMIT');
        } catch (e) {
          c.db.run('ROLLBACK'); throw e;
        }
      }

      // copy = INSERT OR IGNORE（按 PK / UNIQUE 去重）
      // update = INSERT OR REPLACE（按 PK 替换）
      // append = 普通 INSERT
      const verb = mode === 'copy' ? 'INSERT OR IGNORE'
                 : mode === 'update' ? 'INSERT OR REPLACE'
                 : 'INSERT';

      const colList = columns.map(quoteIdent).join(',');
      const placeholders = columns.map(() => '?').join(',');
      const sqlText = `${verb} INTO ${fqn} (${colList}) VALUES (${placeholders})`;
      const stmt = c.db.prepare(sqlText);
      let total = 0;
      c.db.run('BEGIN');
      try {
        for (const r of rows) {
          stmt.run(columns.map((cn) => {
            const v = r[cn];
            return v === undefined ? null : (v as any);
          }) as any);
          total += c.db.getRowsModified();
        }
        c.db.run('COMMIT');
      } catch (e) {
        c.db.run('ROLLBACK');
        throw e;
      } finally {
        stmt.free();
      }
      c.dirty = true; flush(c);
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: '非法标识符' };
    }
    // 没有显式 PK 时，回退用 ROWID（SQLite 总有 ROWID，除非 WITHOUT ROWID 表）
    let pkCols = pkColumns;
    let pkVals = pkValues;
    if (pkCols.length === 0) {
      const auto = pkColumnsOf(c, schema, table);
      if (auto.length > 0) {
        pkCols = auto;
      } else {
        // 用 rowid 兜底
        const cr = pkValues.rowid ?? pkValues.ROWID ?? pkValues._rowid_;
        if (cr == null) {
          return { ok: false, affectedRows: 0, error: '表没有主键，且未提供 ROWID 定位行' };
        }
        pkCols = ['rowid'];
        pkVals = { rowid: cr };
      }
    }
    for (const col of [...pkCols, ...Object.keys(changes)]) {
      if (col !== 'rowid' && !isSafeIdent(col)) {
        return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
    }
    try {
      const setCols = Object.keys(changes);
      const setPart = setCols.map((col) => `${quoteIdent(col)} = ?`).join(', ');
      const wherePart = pkCols.map((col) => col === 'rowid' ? 'ROWID = ?' : `${quoteIdent(col)} = ?`).join(' AND ');
      const sql = `UPDATE ${quoteFqn(schema, table)} SET ${setPart} WHERE ${wherePart}`;
      const stmt = c.db.prepare(sql);
      const params = [
        ...setCols.map((col) => normVal(changes[col])),
        ...pkCols.map((col) => normVal(pkVals[col]))
      ];
      stmt.run(params as any);
      stmt.free();
      const affected = c.db.getRowsModified();
      if (affected > 0) { c.dirty = true; flush(c); }
      return { ok: true, affectedRows: affected };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: '非法标识符' };
    }
    let pkCols = pkColumns;
    if (pkCols.length === 0) {
      pkCols = pkColumnsOf(c, schema, table);
      if (pkCols.length === 0) {
        // 用 ROWID 兜底
        if (pkValuesList.every((v) => v.rowid != null || v.ROWID != null || v._rowid_ != null)) {
          pkCols = ['rowid'];
        } else {
          return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
        }
      }
    }
    for (const col of pkCols) {
      if (col !== 'rowid' && !isSafeIdent(col)) {
        return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
    }
    try {
      const wherePart = pkCols.map((col) => col === 'rowid' ? 'ROWID = ?' : `${quoteIdent(col)} = ?`).join(' AND ');
      const sql = `DELETE FROM ${quoteFqn(schema, table)} WHERE ${wherePart}`;
      const stmt = c.db.prepare(sql);
      let total = 0;
      c.db.run('BEGIN');
      try {
        for (const pkv of pkValuesList) {
          const params = pkCols.map((col) => {
            if (col === 'rowid') return normVal(pkv.rowid ?? pkv.ROWID ?? pkv._rowid_);
            return normVal(pkv[col]);
          });
          stmt.run(params as any);
          total += c.db.getRowsModified();
        }
        c.db.run('COMMIT');
      } catch (e) {
        c.db.run('ROLLBACK');
        throw e;
      } finally {
        stmt.free();
      }
      if (total > 0) { c.dirty = true; flush(c); }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async insertRow(name, db, table, row) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: '非法标识符' };
    }
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      if (cols.length === 0) {
        // 使用默认值（如有）
        const fqn = quoteFqn(schema, table);
        c.db.run(`INSERT INTO ${fqn} DEFAULT VALUES`);
        const affected = c.db.getRowsModified();
        const ridR = c.db.exec('SELECT last_insert_rowid()');
        const rid = ridR[0]?.values[0]?.[0];
        c.dirty = true; flush(c);
        return { ok: true, affectedRows: affected, insertedId: rid };
      }
      for (const col of cols) {
        if (!isSafeIdent(col)) return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
      const colList = cols.map(quoteIdent).join(',');
      const placeholders = cols.map(() => '?').join(',');
      const sql = `INSERT INTO ${quoteFqn(schema, table)} (${colList}) VALUES (${placeholders})`;
      const stmt = c.db.prepare(sql);
      stmt.run(cols.map((col) => normVal(row[col])) as any);
      stmt.free();
      const affected = c.db.getRowsModified();
      const ridR = c.db.exec('SELECT last_insert_rowid()');
      const rid = ridR[0]?.values[0]?.[0];
      c.dirty = true; flush(c);
      return { ok: true, affectedRows: affected, insertedId: rid };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase() {
    return { ok: false, error: 'SQLite 没有库级字符集' };
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(srcTable) || !isSafeIdent(newTable)) {
      return { ok: false, error: '非法标识符' };
    }
    try {
      // 获取原表的 CREATE TABLE 语句，拷贝结构（保留 PK / UNIQUE / 默认值 / 检查约束）
      const ddlR = execOne(c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='table' AND name = ${strLit(srcTable)} LIMIT 1`);
      let createSql = ddlR && ddlR.values.length > 0 ? String(ddlR.values[0][0] ?? '') : '';
      if (!createSql) {
        // 退化：CREATE TABLE AS SELECT
        const fqnSrc = quoteFqn(schema, srcTable);
        const fqnDst = quoteFqn(schema, newTable);
        c.db.run(includeData
          ? `CREATE TABLE ${fqnDst} AS SELECT * FROM ${fqnSrc}`
          : `CREATE TABLE ${fqnDst} AS SELECT * FROM ${fqnSrc} WHERE 0`);
      } else {
        // 把 CREATE TABLE "old" / `old` / [old] / old 替换成 newTable
        const re = new RegExp(
          `CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(\"[^\"]*\"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)`,
          'i'
        );
        createSql = createSql.replace(re, (_m, ifne, _orig) => {
          return `CREATE TABLE ${ifne ?? ''}${quoteIdent(newTable)}`;
        });
        c.db.run(createSql);

        if (includeData) {
          c.db.run(`INSERT INTO ${quoteIdent(newTable)} SELECT * FROM ${quoteFqn(schema, srcTable)}`);
        }
        // 复制非自动索引（PK / UNIQUE 已在 CREATE TABLE 里包含）
        const idxList = execOne(c,
          `SELECT name, sql FROM "${schema}".sqlite_master
           WHERE type='index' AND tbl_name = ${strLit(srcTable)}
             AND sql IS NOT NULL AND name NOT LIKE 'sqlite_autoindex_%'`);
        if (idxList && idxList.values.length > 0) {
          for (const row of idxList.values) {
            const oldName = String(row[0] ?? '');
            let idxDdl = String(row[1] ?? '');
            if (!idxDdl || !oldName) continue;
            // 替换索引名
            const newIdxName = `${newTable}_${oldName}_copy`;
            idxDdl = idxDdl.replace(
              new RegExp(`CREATE\\s+(UNIQUE\\s+)?INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(\"[^\"]*\"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)\\s+ON\\s+(\"[^\"]*\"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)`, 'i'),
              (_m, uniq, ifne, _idxName, _origTbl) => {
                return `CREATE ${uniq ?? ''}INDEX ${ifne ?? ''}${quoteIdent(newIdxName)} ON ${quoteIdent(newTable)}`;
              }
            );
            try { c.db.run(idxDdl); } catch { /* 名字冲突时忽略 */ }
          }
        }
      }
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message };
    }
  },

  async renameTable(name, db, oldName, newName) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(oldName) || !isSafeIdent(newName)) {
      return { ok: false, error: '非法标识符' };
    }
    try {
      c.db.run(`ALTER TABLE ${quoteFqn(schema, oldName)} RENAME TO ${quoteIdent(newName)}`);
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, output: '', error: '非法标识符' };
    }
    try {
      if (op === 'analyze') {
        c.db.run(`ANALYZE ${quoteFqn(schema, table)}`);
        c.dirty = true; flush(c);
        // 返回 sqlite_stat1 的相关内容供查阅
        let output = `ANALYZE ${schema}.${table} 完成`;
        try {
          const r = execOne(c,
            `SELECT idx, stat FROM "${schema}".sqlite_stat1 WHERE tbl = ${strLit(table)}`);
          if (r && r.values.length > 0) {
            output += '\n' + r.values.map((row) => `  ${row[0] ?? '<table>'}: ${row[1]}`).join('\n');
          }
        } catch { /* sqlite_stat1 未启用时忽略 */ }
        return { ok: true, output };
      }
      if (op === 'optimize') {
        // PRAGMA optimize：自动决定是否对个别索引重建统计
        c.db.run('PRAGMA optimize');
        c.db.run('VACUUM');
        c.dirty = true; flush(c);
        return { ok: true, output: 'PRAGMA optimize + VACUUM 完成' };
      }
      if (op === 'check') {
        const r = execOne(c, `PRAGMA "${schema}".integrity_check`);
        const lines = r ? r.values.map((row) => String(row[0] ?? '')) : [];
        const fk = execOne(c, `PRAGMA "${schema}".foreign_key_check`);
        if (fk && fk.values.length > 0) {
          lines.push('--- foreign_key_check ---');
          for (const row of fk.values) {
            lines.push(row.map((v) => String(v ?? '')).join(' | '));
          }
        }
        return { ok: true, output: lines.length > 0 ? lines.join('\n') : 'ok' };
      }
      if (op === 'repair') {
        // SQLite 没有真正的 REPAIR 命令；REINDEX 重建表上所有索引
        c.db.run(`REINDEX ${quoteFqn(schema, table)}`);
        c.dirty = true; flush(c);
        return { ok: true, output: `REINDEX ${schema}.${table} 完成（SQLite 用 REINDEX 替代 REPAIR）` };
      }
      return { ok: false, output: '', error: '未知操作' };
    } catch (e: any) {
      return { ok: false, output: '', error: e?.message };
    }
  },

  async searchInDatabase(name, db, keyword, options) {
    return buildSearchInDatabase(SqliteDriver)(name, db, keyword, options);
  },

  // ===== 触发器 =====

  async listTriggers(name, db, table) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) return [];
    let where = `type='trigger'`;
    if (table) {
      if (!isSafeIdent(table)) return [];
      where += ` AND tbl_name = ${strLit(table)}`;
    }
    const r = execOne(c,
      `SELECT name, tbl_name, sql FROM "${schema}".sqlite_master
       WHERE ${where} ORDER BY name`);
    if (!r) return [];
    const ix = (k: string) => r.columns.indexOf(k);
    return r.values.map((row): TriggerMeta => {
      const sqlText = String(row[ix('sql')] ?? '');
      const timing =
        /\bBEFORE\b/i.test(sqlText) ? 'BEFORE'
        : /\bAFTER\b/i.test(sqlText) ? 'AFTER'
        : /\bINSTEAD\s+OF\b/i.test(sqlText) ? 'INSTEAD OF'
        : '';
      const event =
        /\bINSERT\b/i.test(sqlText) ? 'INSERT'
        : /\bUPDATE\b/i.test(sqlText) ? 'UPDATE'
        : /\bDELETE\b/i.test(sqlText) ? 'DELETE'
        : '';
      return {
        name: String(row[ix('name')] ?? ''),
        table: String(row[ix('tbl_name')] ?? ''),
        timing,
        event,
        body: sqlText,
        enabled: true
      };
    });
  },

  async setTriggerEnabled() {
    // SQLite 不支持 DISABLE TRIGGER；返回明确错误，UI 会提示
    return { ok: false, error: 'SQLite 不支持禁用触发器，请改为 DROP / CREATE 重建' };
  },

  async dropTrigger(name, db, trigger) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema) || !isSafeIdent(trigger)) {
      return { ok: false, error: '非法标识符' };
    }
    try {
      c.db.run(`DROP TRIGGER IF EXISTS "${schema}"."${trigger.replace(/"/g, '""')}"`);
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message };
    }
  },

  // ===== 序列（SQLite 用 sqlite_sequence 表跟踪 AUTOINCREMENT） =====

  async listSequences(name, db) {
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) return [];
    try {
      const r = execOne(c, `SELECT name, seq FROM "${schema}".sqlite_sequence ORDER BY name`);
      if (!r) return [];
      return r.values.map((row) => ({
        name: String(row[0] ?? ''),
        lastValue: row[1] == null ? null : Number(row[1]),
        minValue: 1, maxValue: null,
        incrementBy: 1, cycleFlag: false, cacheSize: 0,
        comment: 'AUTOINCREMENT counter'
      }));
    } catch {
      // 没有 AUTOINCREMENT 表时 sqlite_sequence 不存在
      return [];
    }
  },

  async createSequence() {
    return { ok: false, error: 'SQLite 没有独立 SEQUENCE 对象。INTEGER PRIMARY KEY AUTOINCREMENT 列会自动维护 sqlite_sequence。' };
  },

  async dropSequence(name, db, seq) {
    // 删除 sqlite_sequence 中的某行 = 重置该表的 AUTOINCREMENT 计数
    const c = getConn(name);
    const schema = db || 'main';
    if (!isSafeIdent(schema)) return { ok: false, error: '非法 schema' };
    try {
      c.db.run(`DELETE FROM "${schema}".sqlite_sequence WHERE name = ${strLit(seq)}`);
      c.dirty = true; flush(c);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message };
    }
  },

  // ===== 物化视图 / 同义词：SQLite 不支持 =====

  async listMaterializedViews() { return []; },
  async refreshMaterializedView() { return { ok: false, error: 'SQLite 不支持物化视图' }; },
  async dropMaterializedView() { return { ok: false, error: 'SQLite 不支持物化视图' }; },
  async listSynonyms() { return []; },

  // ===== 分区 =====

  async listPartitions() {
    // SQLite 没有原生分区；可以用 ATTACH 多文件 + UNION ALL 视图模拟，但不强制返回。
    return [];
  },

  // ===== 监控：SQLite 没有真正的"服务器"，但有 PRAGMA 元数据 =====

  async serverStats(name) {
    const c = getConn(name);
    const variables: ServerKV[] = [];
    const status: ServerKV[] = [];
    const pragmas = [
      'application_id', 'auto_vacuum', 'cache_size', 'cell_size_check',
      'checkpoint_fullfsync', 'collation_list', 'compile_options',
      'foreign_keys', 'fullfsync', 'ignore_check_constraints',
      'journal_mode', 'journal_size_limit', 'legacy_alter_table',
      'locking_mode', 'max_page_count', 'mmap_size',
      'page_count', 'page_size', 'query_only',
      'read_uncommitted', 'recursive_triggers',
      'reverse_unordered_selects', 'secure_delete', 'synchronous',
      'temp_store', 'threads', 'user_version', 'wal_autocheckpoint'
    ];
    for (const k of pragmas) {
      try {
        const r = execOne(c, `PRAGMA ${k}`);
        if (!r || r.values.length === 0) continue;
        if (r.values.length === 1) {
          variables.push({ name: k, value: String(r.values[0][0] ?? ''), group: 'Pragma' });
        } else {
          // 多行（compile_options / collation_list）
          variables.push({
            name: k,
            value: r.values.map((row) => row.join(' | ')).join('\n'),
            group: 'Pragma (multi-row)'
          });
        }
      } catch { /* ignore */ }
    }
    // 服务端版本 & 文件信息
    try {
      const v = execOne(c, 'SELECT sqlite_version() AS v, sqlite_source_id() AS s');
      if (v && v.values.length > 0) {
        variables.unshift({ name: 'sqlite_version', value: String(v.values[0][0] ?? ''), group: 'Engine' });
        variables.unshift({ name: 'source_id', value: String(v.values[0][1] ?? ''), group: 'Engine' });
      }
    } catch { /* ignore */ }
    try {
      const file = configs.get(name)?.host;
      if (file) {
        const stat = fs.statSync(file);
        status.push({ name: 'file.path', value: file, group: 'File' });
        status.push({ name: 'file.size', value: String(stat.size), group: 'File' });
        status.push({ name: 'file.mtime', value: stat.mtime.toISOString(), group: 'File' });
      }
    } catch { /* ignore */ }
    // 对象数量
    try {
      const r = execOne(c,
        `SELECT type, COUNT(*) FROM sqlite_master GROUP BY type ORDER BY type`);
      if (r) {
        for (const row of r.values) {
          status.push({ name: `objects.${row[0]}`, value: String(row[1] ?? 0), group: 'Objects' });
        }
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // SQLite 没有连接级"会话"概念；为了与 UI 一致，返回当前活跃的可取消查询。
  async listSessions(name) {
    const arr: any[] = [];
    for (const [qid, info] of runningQueries.entries()) {
      if (info.connName === name) {
        arr.push({
          id: qid,
          user: '',
          host: '',
          db: configs.get(name)?.host ?? '',
          command: 'query',
          state: info.aborted ? 'aborted' : 'running',
          durationSec: 0,
          sql: ''
        });
      }
    }
    return arr;
  },

  async killSession(_name, sessionId) {
    const slot = runningQueries.get(String(sessionId));
    if (!slot) return { ok: false, error: '查询不存在或已结束' };
    slot.aborted = true;
    return { ok: true };
  },

  // ===== 用户管理：SQLite 没有内建用户系统 =====

  async listUsers(): Promise<DbUserInfo[]> {
    return [];
  },
  async createUser() {
    return { ok: false, error: 'SQLite 没有用户系统，请使用文件系统权限或 SQLCipher 等加密扩展' };
  },
  async dropUser() {
    return { ok: false, error: 'SQLite 没有用户系统' };
  },
  async setUserPassword() {
    return { ok: false, error: 'SQLite 没有用户系统' };
  },
  async setUserLocked() {
    return { ok: false, error: 'SQLite 没有用户系统' };
  },
  async listUserGrants() {
    return [];
  },
  async grantPrivileges() {
    return { ok: false, error: 'SQLite 没有用户系统' };
  },
  async revokePrivileges() {
    return { ok: false, error: 'SQLite 没有用户系统' };
  }
};

// =============================================================================
// 内部辅助
// =============================================================================

/** 单条 SQL 执行；flushAfter=true 时若是写操作就立即 flush 到磁盘 */
function runOne(c: SqliteConn, sql: string, flushAfter = true): ExecuteResult {
  try {
    if (isReadOnlyStmt(sql)) {
      const r = c.db.exec(sql);
      if (r.length === 0) return { rows: [], columns: [] };
      const cols = r[0].columns;
      const rows = r[0].values.map((row) => {
        const o: Record<string, unknown> = {};
        cols.forEach((cn, i) => { o[cn] = row[i]; });
        return serializeRow(o);
      });
      return { rows, columns: cols };
    }
    c.db.run(sql);
    c.dirty = true;
    if (flushAfter) flush(c);
    const changes = c.db.getRowsModified();
    return { affectedRows: changes };
  } catch (e: any) {
    return { error: e?.message ?? String(e) };
  }
}

/** 把 row 中的值规范化为 sql.js prepare statement 可接受的形式 */
function normVal(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString().replace('T', ' ').slice(0, 19);
  if (typeof v === 'object') {
    // 对象 / 数组：JSON 化（SQLite 1 的 TEXT 列 + json 函数都能用）
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v;
}

export async function closeAllSqlite(): Promise<void> {
  for (const [n, c] of conns.entries()) {
    try { flush(c); c.db.close(); } catch { /* ignore */ }
    conns.delete(n);
  }
  configs.clear();
  runningQueries.clear();
}

// Re-export for tests
export { isSafeIdent, quoteIdent, quoteFqn, isReadOnlyStmt };
