import * as sql from 'mssql';
import {
  ConnectionConfig, ColumnMeta, TableMeta, ExecuteResult, ScriptResult,
  DbDriver, DbUserInfo, serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildSearchInDatabase } from './common-stubs';
import { buildTlsOptions } from '../netHelpers';

const pools = new Map<string, sql.ConnectionPool>();
const dbPools = new Map<string, sql.ConnectionPool>(); // key = `${name}::${db}`
const configs = new Map<string, ConnectionConfig>();
const runningRequests = new Map<string, sql.Request>(); // queryId → request

function buildConfig(cfg: ConnectionConfig, dbName?: string): sql.config {
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  // mssql 的 SSL 通过 options.encrypt + options.cryptoCredentialsDetails 控制
  const tlsOpts: any = {
    trustServerCertificate: tls ? !tls.rejectUnauthorized : true,
    encrypt: !!tls
  };
  if (tls) {
    tlsOpts.cryptoCredentialsDetails = {
      key: tls.key,
      cert: tls.cert,
      ca: tls.ca,
      servername: tls.servername
    };
  }
  return {
    server: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: dbName ?? cfg.database ?? 'master',
    options: tlsOpts,
    connectionTimeout: 5000,
    pool: { max: 5, min: 0, idleTimeoutMillis: 30000 }
  };
}

async function getDbPool(name: string, dbName: string): Promise<sql.ConnectionPool> {
  const key = `${name}::${dbName}`;
  let p = dbPools.get(key);
  if (p) return p;
  const cfg = configs.get(name);
  if (!cfg) throw new Error(`连接 "${name}" 未打开`);
  p = await new sql.ConnectionPool(buildConfig(cfg, dbName)).connect();
  dbPools.set(key, p);
  return p;
}

function getPool(name: string): sql.ConnectionPool {
  const p = pools.get(name);
  if (!p) throw new Error(`连接 "${name}" 未打开`);
  return p;
}

export const MssqlDriver: DbDriver = {
  type: 'SQL Server',

  async test(cfg) {
    const pool = new sql.ConnectionPool(buildConfig(cfg));
    try {
      await pool.connect();
      await pool.request().query('SELECT 1');
      await pool.close();
      return { ok: true };
    } catch (e: any) {
      try { await pool.close(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const p = await new sql.ConnectionPool(buildConfig(cfg)).connect();
      await p.request().query('SELECT 1');
      pools.set(cfg.name, p);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const p = pools.get(name);
    if (p) { try { await p.close(); } catch { /* ignore */ } pools.delete(name); }
    for (const [k, dp] of dbPools.entries()) {
      if (k.startsWith(`${name}::`)) {
        try { await dp.close(); } catch { /* ignore */ }
        dbPools.delete(k);
      }
    }
    configs.delete(name);
  },

  async listDatabases(name) {
    const r = await getPool(name).request().query<{ name: string }>(`SELECT name FROM sys.databases WHERE database_id > 4 ORDER BY name`);
    return r.recordset.map((row) => row.name);
  },

  async listTables(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`
      SELECT t.name AS table_name, p.rows AS row_count
      FROM sys.tables t
      LEFT JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
      ORDER BY t.name
    `);
    return r.recordset.map((row): TableMeta => ({
      name: row.table_name,
      rows: Number(row.row_count ?? 0),
      engine: 'MSSQL', comment: '', createdAt: ''
    }));
  },

  async listViews(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query<{ name: string }>(`SELECT name FROM sys.views ORDER BY name`);
    return r.recordset.map((row) => row.name);
  },

  async listFunctions(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query<{ name: string; type: string }>(`
      SELECT name, type FROM sys.objects WHERE type IN ('FN', 'IF', 'TF', 'P') ORDER BY name
    `);
    const functions: string[] = []; const procedures: string[] = [];
    r.recordset.forEach((row) => {
      if (row.type === 'P') procedures.push(row.name);
      else functions.push(row.name);
    });
    return { functions, procedures };
  },

  async getTableColumns(name, db, table) {
    const p = await getDbPool(name, db);
    const r = await p.request().input('t', sql.NVarChar, table).query(`
      SELECT
        c.COLUMN_NAME, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH, c.IS_NULLABLE,
        c.COLUMN_DEFAULT,
        CASE WHEN tc.CONSTRAINT_TYPE = 'PRIMARY KEY' THEN 1 ELSE 0 END AS is_pk
      FROM INFORMATION_SCHEMA.COLUMNS c
      LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
        ON kcu.COLUMN_NAME = c.COLUMN_NAME AND kcu.TABLE_NAME = c.TABLE_NAME
      LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
        ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
      WHERE c.TABLE_NAME = @t
      ORDER BY c.ORDINAL_POSITION
    `);
    return r.recordset.map((row): ColumnMeta => ({
      name: row.COLUMN_NAME,
      type: row.CHARACTER_MAXIMUM_LENGTH
        ? `${row.DATA_TYPE}(${row.CHARACTER_MAXIMUM_LENGTH})`
        : row.DATA_TYPE,
      nullable: row.IS_NULLABLE === 'YES',
      pk: row.is_pk === 1,
      comment: '',
      defaultValue: row.COLUMN_DEFAULT
    }));
  },

  async getTableData(name, db, table, page, pageSize) {
    const p = await getDbPool(name, db);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await p.request().query<{ c: number }>(`SELECT COUNT(*) AS c FROM [${table}]`);
    const total = Number(cnt.recordset[0]?.c ?? 0);
    // SQL Server 用 OFFSET FETCH（需要 ORDER BY；这里加 (SELECT NULL) 兜底）
    const r = await p.request().query(
      `SELECT * FROM [${table}] ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${pageSize} ROWS ONLY`
    );
    return { rows: r.recordset.map(serializeRow), total };
  },

  async getAllTableData(name, db, table) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`SELECT * FROM [${table}]`);
    return r.recordset.map(serializeRow);
  },

  async execute(name, sqlText, db) {
    try {
      const p = db ? await getDbPool(name, db) : getPool(name);
      const r = await p.request().query(sqlText);
      if (r.recordset && r.recordset.length > 0) {
        const cols = r.recordset.columns ? Object.keys(r.recordset.columns) : Object.keys(r.recordset[0] ?? {});
        return { rows: r.recordset.map(serializeRow), columns: cols };
      }
      return { affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeCancellable(name, sqlText, db, queryId) {
    try {
      const p = db ? await getDbPool(name, db) : getPool(name);
      const req = p.request();
      runningRequests.set(queryId, req);
      try {
        const r = await req.query(sqlText);
        if (r.recordset && r.recordset.length > 0) {
          const cols = r.recordset.columns ? Object.keys(r.recordset.columns) : Object.keys(r.recordset[0] ?? {});
          return { rows: r.recordset.map(serializeRow), columns: cols };
        }
        return { affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 };
      } finally {
        runningRequests.delete(queryId);
      }
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async cancelQuery(_name, queryId) {
    const req = runningRequests.get(queryId);
    if (!req) return { ok: false, error: '没有匹配的运行中查询' };
    try {
      req.cancel(); // mssql 的 Request.cancel() 会通过 attention packet 取消查询
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sqlText, db) {
    const p = db ? await getDbPool(name, db) : getPool(name);
    const stmts = splitSQLStatements(sqlText);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await p.request().query(stmt);
        if (r.recordset && r.recordset.length > 0) {
          results.push({ sql: stmt, ok: true, rowCount: r.recordset.length });
        } else {
          results.push({ sql: stmt, ok: true, affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 });
        }
        totalOk++;
      } catch (e: any) {
        results.push({ sql: stmt, ok: false, error: e?.message });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },

  async getCreateTableDDL(name, db, table) {
    // mssql 没内建 SHOW CREATE TABLE，自己拼
    const cols = await this.getTableColumns(name, db, table);
    const colDefs = cols.map((c) => {
      let line = `  [${c.name}] ${c.type}`;
      if (!c.nullable) line += ' NOT NULL';
      if (c.defaultValue) line += ` DEFAULT ${c.defaultValue}`;
      return line;
    });
    const pks = cols.filter((c) => c.pk).map((c) => `[${c.name}]`);
    if (pks.length > 0) colDefs.push(`  PRIMARY KEY (${pks.join(', ')})`);
    return `CREATE TABLE [${table}] (\n${colDefs.join(',\n')}\n)`;
  },

  async createDatabase(name, db) {
    try { await getPool(name).request().query(`CREATE DATABASE [${db}]`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try { await getPool(name).request().query(`DROP DATABASE [${db}]`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try { const p = await getDbPool(name, db); await p.request().query(`DROP TABLE [${table}]`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try { const p = await getDbPool(name, db); await p.request().query(`TRUNCATE TABLE [${table}]`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    lines.push(`-- Navicat SQL Server 导出`);
    lines.push(`-- Source: ${db}`);
    lines.push(`-- Generated: ${new Date().toISOString()}`);
    lines.push(``);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`IF OBJECT_ID('[${t.name}]') IS NOT NULL DROP TABLE [${t.name}];`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ';');
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => `[${c}]`).join(',');
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => '(' + cols.map((c) => escapeSqlValue(r[c])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO [${t.name}] (${colList}) VALUES\n${values};`);
          }
          lines.push(``);
        }
      }
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const p = await getDbPool(name, db);
    try {
      if (mode === 'replace') await p.request().query(`TRUNCATE TABLE [${table}]`);
      // mssql 没有 INSERT IGNORE / REPLACE INTO；这两个模式按 append 执行
      const colList = columns.map((c) => `[${c}]`).join(',');
      let total = 0;
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const tx = p.transaction();
        await tx.begin();
        try {
          for (const row of chunk) {
            const req = tx.request();
            const placeholders: string[] = [];
            columns.forEach((c, idx) => {
              req.input(`p${idx}`, row[c] === undefined ? null : row[c]);
              placeholders.push(`@p${idx}`);
            });
            const r = await req.query(`INSERT INTO [${table}] (${colList}) VALUES (${placeholders.join(',')})`);
            total += Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a: number, b: number) => a + b, 0) : 0;
          }
          await tx.commit();
        } catch (e) {
          await tx.rollback();
          throw e;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const p = await getDbPool(name, db);
      const setCols = Object.keys(changes);
      const req = p.request();
      const setPart = setCols.map((c, i) => {
        req.input(`s${i}`, changes[c] === undefined ? null : changes[c]);
        return `[${c}] = @s${i}`;
      }).join(', ');
      const wherePart = pkColumns.map((c, i) => {
        req.input(`w${i}`, pkValues[c] === undefined ? null : pkValues[c]);
        return `[${c}] = @w${i}`;
      }).join(' AND ');
      const r = await req.query(`UPDATE [${table}] SET ${setPart} WHERE ${wherePart}`);
      const total = Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a: number, b: number) => a + b, 0) : 0;
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const p = await getDbPool(name, db);
      let total = 0;
      for (const pkv of pkValuesList) {
        const req = p.request();
        const wherePart = pkColumns.map((c, i) => {
          req.input(`w${i}`, pkv[c] === undefined ? null : pkv[c]);
          return `[${c}] = @w${i}`;
        }).join(' AND ');
        const r = await req.query(`DELETE FROM [${table}] WHERE ${wherePart}`);
        total += Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a: number, b: number) => a + b, 0) : 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async insertRow(name, db, table, row) {
    try {
      const p = await getDbPool(name, db);
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: '没有要插入的字段' };
      const req = p.request();
      const colList = cols.map((c) => `[${c}]`).join(',');
      const placeholders: string[] = [];
      cols.forEach((c, i) => {
        req.input(`v${i}`, row[c] === undefined ? null : row[c]);
        placeholders.push(`@v${i}`);
      });
      const r = await req.query(`INSERT INTO [${table}] (${colList}) VALUES (${placeholders.join(',')}); SELECT SCOPE_IDENTITY() AS id;`);
      const total = Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a: number, b: number) => a + b, 0) : 0;
      const insertedId = r.recordset?.[0]?.id;
      return { ok: true, affectedRows: total, insertedId };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase(name, db, _charset, collation) {
    try {
      if (collation) await getPool(name).request().query(`ALTER DATABASE [${db}] COLLATE ${collation}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const p = await getDbPool(name, db);
      if (includeData) {
        await p.request().query(`SELECT * INTO [${newTable}] FROM [${srcTable}]`);
      } else {
        await p.request().query(`SELECT TOP 0 * INTO [${newTable}] FROM [${srcTable}]`);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      const p = await getDbPool(name, db);
      await p.request().query(`EXEC sp_rename '${oldName}', '${newName}'`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const p = await getDbPool(name, db);
      if (op === 'analyze' || op === 'optimize') {
        await p.request().query(`UPDATE STATISTICS [${table}]`);
        return { ok: true, output: 'UPDATE STATISTICS 完成' };
      } else if (op === 'check') {
        const r = await p.request().query(`DBCC CHECKTABLE('${table}')`);
        return { ok: true, output: JSON.stringify(r.recordset ?? []) };
      } else {
        return { ok: false, output: '', error: 'SQL Server 不支持 REPAIR' };
      }
    } catch (e: any) { return { ok: false, output: '', error: e?.message }; }
  },

  searchInDatabase: async function(name, db, keyword, options = {}) {
    return buildSearchInDatabase(MssqlDriver)(name, db, keyword, options);
  },

  // ===== 通用会话/进程接口 =====
  async listSessions(name) {
    const p = getPool(name);
    const r = await p.request().query(`
      SELECT s.session_id AS id, s.login_name AS [user], s.host_name AS host,
             DB_NAME(s.database_id) AS db, r.command AS command, s.status AS state,
             DATEDIFF(SECOND, s.login_time, GETDATE()) AS duration,
             CAST(t.text AS NVARCHAR(MAX)) AS sql_text
      FROM sys.dm_exec_sessions s
      LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
      OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
      WHERE s.is_user_process = 1
      ORDER BY s.session_id`);
    return (r.recordset ?? []).map((row: any) => ({
      id: row.id,
      user: row.user ?? '',
      host: row.host ?? '',
      db: row.db ?? '',
      command: row.command ?? '',
      state: row.state ?? '',
      durationSec: Number(row.duration ?? 0),
      sql: row.sql_text ?? ''
    }));
  },

  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: '无效的会话 SPID' };
      await getPool(name).request().query(`KILL ${id}`);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // ===== 监控：变量 + 状态 =====
  async serverStats(name) {
    const p = getPool(name);
    const variables: { name: string; value: string; group?: string }[] = [];
    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const cfg = await p.request().query(
        `SELECT name, value_in_use AS value, description FROM sys.configurations ORDER BY name`
      );
      for (const r of cfg.recordset ?? []) {
        variables.push({ name: String((r as any).name), value: String((r as any).value ?? ''), group: 'Configuration' });
      }
    } catch { /* ignore */ }
    try {
      const perf = await p.request().query(
        `SELECT object_name, counter_name, instance_name, cntr_value
         FROM sys.dm_os_performance_counters
         WHERE object_name LIKE '%:Buffer Manager%'
            OR object_name LIKE '%:SQL Statistics%'
            OR object_name LIKE '%:General Statistics%'
            OR object_name LIKE '%:Locks%'`
      );
      for (const r of perf.recordset ?? []) {
        const row = r as any;
        const obj = String(row.object_name ?? '').replace(/^.*?:\s*/, '').trim();
        const cn = String(row.counter_name ?? '').trim();
        const inst = row.instance_name ? String(row.instance_name).trim() : '';
        status.push({
          name: inst ? `${cn} [${inst}]` : cn,
          value: String(row.cntr_value ?? ''),
          group: obj
        });
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户管理 =====
  async listUsers(name) {
    const p = getPool(name);
    const r = await p.request().query(
      `SELECT name AS user, type_desc AS plugin, is_disabled AS locked
       FROM sys.server_principals
       WHERE type IN ('S', 'U', 'G')
       ORDER BY name`
    );
    return (r.recordset ?? []).map((row: any): DbUserInfo => ({
      user: String(row.user ?? ''),
      plugin: String(row.plugin ?? ''),
      locked: !!row.locked,
      // is_srvrolemember 拿不到时退化为 false；UI 不强依赖
      superuser: false
    }));
  },

  async createUser(name, opts) {
    try {
      const p = getPool(name);
      const u = msIdent(opts.user);
      if (opts.password) {
        await p.request().query(
          `CREATE LOGIN ${u} WITH PASSWORD = ${msQuote(opts.password)}, CHECK_POLICY = OFF`
        );
      } else {
        // Windows 集成账号
        await p.request().query(`CREATE LOGIN ${u} FROM WINDOWS`);
      }
      if (opts.superuser) {
        await p.request().query(`ALTER SERVER ROLE sysadmin ADD MEMBER ${u}`);
      }
      if (opts.defaultDb) {
        // 在目标库创建对应 USER 并加入 db_owner
        const dbU = msIdent(opts.defaultDb);
        await p.request().query(`USE ${dbU}; CREATE USER ${u} FOR LOGIN ${u}; ALTER ROLE db_owner ADD MEMBER ${u};`);
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async dropUser(name, user) {
    try {
      // 先尝试删除任意库下的 USER 映射，再删除 LOGIN
      const p = getPool(name);
      try { await p.request().query(`DROP LOGIN ${msIdent(user)}`); }
      catch (e: any) {
        // 如果还有 USER 映射，提示用户先 DROP USER
        return { ok: false, error: e?.message ?? String(e) };
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      await getPool(name).request().query(
        `ALTER LOGIN ${msIdent(user)} WITH PASSWORD = ${msQuote(password)}`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    try {
      await getPool(name).request().query(
        `ALTER LOGIN ${msIdent(user)} ${locked ? 'DISABLE' : 'ENABLE'}`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    try {
      const r = await getPool(name).request().query(
        `SELECT name FROM sys.server_principals WHERE name = ${msQuote(user)}`
      );
      if ((r.recordset ?? []).length === 0) return [];
      const grants: string[] = [];
      const r2 = await getPool(name).request().query(
        `SELECT permission_name, state_desc
         FROM sys.server_permissions
         WHERE grantee_principal_id = SUSER_ID(${msQuote(user)})`
      );
      for (const row of r2.recordset ?? []) {
        const x = row as any;
        grants.push(`${x.state_desc} ${x.permission_name}`);
      }
      const r3 = await getPool(name).request().query(
        `SELECT r.name AS role
         FROM sys.server_role_members m
         JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
         JOIN sys.server_principals u ON u.principal_id = m.member_principal_id
         WHERE u.name = ${msQuote(user)}`
      );
      for (const row of r3.recordset ?? []) {
        grants.push(`MEMBER OF ${(row as any).role}`);
      }
      return grants;
    } catch (e: any) {
      // 元数据查询失败时返回空
      return [`-- 无法读取授权: ${e?.message ?? e}`];
    }
  },

  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'CONTROL'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const u = msIdent(change.user);
      const target = change.table
        ? `OBJECT::${change.db ? msIdent(change.db) + '.dbo.' : ''}${msIdent(change.table)}`
        : change.db
          ? `DATABASE::${msIdent(change.db)}`
          : 'SERVER';
      await getPool(name).request().query(
        `GRANT ${privs} ON ${target} TO ${u}${change.withGrantOption ? ' WITH GRANT OPTION' : ''}`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'CONTROL'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const u = msIdent(change.user);
      const target = change.table
        ? `OBJECT::${change.db ? msIdent(change.db) + '.dbo.' : ''}${msIdent(change.table)}`
        : change.db
          ? `DATABASE::${msIdent(change.db)}`
          : 'SERVER';
      await getPool(name).request().query(`REVOKE ${privs} ON ${target} FROM ${u}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

function msIdent(s: string): string {
  return '[' + String(s).replace(/]/g, ']]') + ']';
}

function msQuote(s: string): string {
  return `'${String(s).replace(/'/g, "''")}'`;
}

export async function closeAllMssql(): Promise<void> {
  for (const [n, p] of pools.entries()) {
    try { await p.close(); } catch { /* ignore */ }
    pools.delete(n);
  }
  for (const [k, p] of dbPools.entries()) {
    try { await p.close(); } catch { /* ignore */ }
    dbPools.delete(k);
  }
  configs.clear();
}
