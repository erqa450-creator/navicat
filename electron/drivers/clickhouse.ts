/**
 * ClickHouse 驱动 - 通过官方 @clickhouse/client（HTTP 协议）接入。
 *
 * 概念映射：
 *   "数据库" = CH 的 database
 *   "表" = MergeTree 等引擎的物理表
 *   "字段" = 列定义（注意：CH 列允许 Nullable(...) / LowCardinality(...) 套娃）
 */

import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta, ExecuteResult, ScriptResult,
  DbDriver, serializeRow, splitSQLStatements, escapeSqlValue
} from './types';

let chClient: any = null;
function getCh(): any {
  if (!chClient) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    chClient = require('@clickhouse/client');
  }
  return chClient;
}

const clients = new Map<string, any>(); // ClickHouseClient

function getClient(name: string): any {
  const c = clients.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}

function buildClient(cfg: ConnectionConfig): any {
  const { createClient } = getCh();
  // ClickHouse 默认 HTTP 端口 8123；启用 SSL 时切到 HTTPS（默认 8443）
  const useHttps = !!(cfg.ssl?.enabled || cfg.http?.https);
  const port = cfg.port || (useHttps ? 8443 : 8123);
  const protocol = useHttps ? 'https' : 'http';
  const prefix = cfg.http?.pathPrefix ?? '';
  const url = `${protocol}://${cfg.host}:${port}${prefix}`;

  // 把 SSL 选项映射给 @clickhouse/client（v1 暴露了 tls 字段）
  const tls = useHttps && cfg.ssl?.enabled ? {
    ca_cert: typeof cfg.ssl.ca === 'string' && /-----BEGIN/.test(cfg.ssl.ca) ? cfg.ssl.ca : undefined,
    cert: typeof cfg.ssl.cert === 'string' && /-----BEGIN/.test(cfg.ssl.cert) ? cfg.ssl.cert : undefined,
    key: typeof cfg.ssl.key === 'string' && /-----BEGIN/.test(cfg.ssl.key) ? cfg.ssl.key : undefined,
    rejectUnauthorized: cfg.ssl.rejectUnauthorized !== false
  } : undefined;

  return createClient({
    url,
    username: cfg.user || 'default',
    password: cfg.password || '',
    database: cfg.database || 'default',
    request_timeout: 10000,
    tls,
    http_headers: cfg.http?.headers
  });
}

/** 把 ClickHouse 类型转为可读类型字符串（保留 Nullable/Array） */
function chType(t: string): string {
  return t;
}

async function queryRows(client: any, sql: string): Promise<any[]> {
  const rs = await client.query({ query: sql, format: 'JSONEachRow' });
  const arr = await (rs.json as any)();
  return Array.isArray(arr) ? arr : [];
}

function bt(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`';
}

export const ClickHouseDriver: DbDriver = {
  // 复用 SQL Server 字段位以避开 ConnectionConfig 字面量限制？— 不行。
  // 我们直接用 'ClickHouse' 类型，但要在 types.ts 的联合类型里加它。
  type: 'ClickHouse' as any,

  async test(cfg) {
    const c = buildClient(cfg);
    try {
      await c.ping();
      await c.close();
      return { ok: true };
    } catch (e: any) {
      try { await c.close(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (clients.has(cfg.name)) return { ok: true };
    try {
      const c = buildClient(cfg);
      const r = await c.ping();
      if (!r.success) {
        return { ok: false, error: r.error?.message ?? 'ping failed' };
      }
      clients.set(cfg.name, c);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const c = clients.get(name);
    if (c) { try { await c.close(); } catch { /* ignore */ } clients.delete(name); }
  },

  async listDatabases(name) {
    const rows = await queryRows(getClient(name), `SHOW DATABASES`);
    return rows.map((r) => r.name as string);
  },

  async listTables(name, db) {
    const rows = await queryRows(getClient(name),
      `SELECT name, total_rows, engine, comment FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' ORDER BY name`);
    return rows.map((r): TableMeta => ({
      name: r.name,
      rows: Number(r.total_rows ?? 0),
      engine: r.engine ?? '',
      comment: r.comment ?? ''
    }));
  },

  async listViews(name, db) {
    const rows = await queryRows(getClient(name),
      `SELECT name FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND engine LIKE '%View%' ORDER BY name`);
    return rows.map((r) => r.name as string);
  },

  async listFunctions(_name, _db) {
    // ClickHouse 函数都是内建的，没有"用户自定义存储过程"概念
    return { functions: [], procedures: [] };
  },

  async getTableColumns(name, db, table) {
    const rows = await queryRows(getClient(name),
      `SELECT name, type, comment, default_expression, is_in_primary_key
       FROM system.columns
       WHERE database = '${db.replace(/'/g, "''")}' AND table = '${table.replace(/'/g, "''")}'
       ORDER BY position`);
    return rows.map((r): ColumnMeta => ({
      name: r.name,
      type: chType(r.type),
      nullable: /^Nullable\(/.test(r.type),
      pk: !!r.is_in_primary_key,
      comment: r.comment ?? '',
      defaultValue: r.default_expression || null
    }));
  },

  async getTableIndexes(name, db, table) {
    // ClickHouse 的"索引"是 skip indexes，存在于 system.data_skipping_indices
    const rows = await queryRows(getClient(name),
      `SELECT name, type_full, expr FROM system.data_skipping_indices
       WHERE database = '${db.replace(/'/g, "''")}' AND table = '${table.replace(/'/g, "''")}'`);
    const out: IndexMeta[] = rows.map((r) => ({
      name: r.name,
      type: r.type_full ?? '',
      method: r.type_full ?? '',
      columns: [r.expr ?? ''],
      unique: false,
      comment: ''
    }));
    // 加上主键作为隐式索引
    const pkRows = await queryRows(getClient(name),
      `SELECT primary_key FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND name = '${table.replace(/'/g, "''")}'`);
    const pk = pkRows[0]?.primary_key;
    if (pk) {
      out.unshift({
        name: 'PRIMARY',
        type: 'MergeTree PK',
        method: 'BTREE',
        columns: String(pk).split(',').map((c) => c.trim()),
        unique: false,
        comment: '主键（排序键）'
      });
    }
    return out;
  },

  async getTableForeignKeys() {
    // ClickHouse 没有外键概念
    return [];
  },

  async getTableData(name, db, table, page, pageSize) {
    const c = getClient(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await queryRows(c, `SELECT count(*) AS c FROM ${bt(db)}.${bt(table)}`);
    const total = Number(cnt[0]?.c ?? 0);
    const data = await queryRows(c, `SELECT * FROM ${bt(db)}.${bt(table)} LIMIT ${pageSize} OFFSET ${offset}`);
    return { rows: data.map(serializeRow), total };
  },

  async getAllTableData(name, db, table) {
    const data = await queryRows(getClient(name), `SELECT * FROM ${bt(db)}.${bt(table)}`);
    return data.map(serializeRow);
  },

  async execute(name, sql, db) {
    const c = getClient(name);
    try {
      const trimmed = sql.trim().replace(/;$/, '');
      const isSelect = /^\s*(SELECT|SHOW|DESC|DESCRIBE|EXPLAIN|WITH)/i.test(trimmed);
      if (isSelect) {
        const rs = await c.query({ query: trimmed, format: 'JSON' });
        const j = await (rs.json as any)();
        const cols = (j.meta ?? []).map((m: any) => m.name);
        return { rows: (j.data ?? []).map(serializeRow), columns: cols };
      } else {
        await c.command({ query: trimmed });
        return { affectedRows: 0 };
      }
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql) {
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      const r = await this.execute(name, stmt);
      if (r.error) { results.push({ sql: stmt, ok: false, error: r.error }); totalFail++; }
      else { results.push({ sql: stmt, ok: true, rowCount: r.rows?.length, affectedRows: r.affectedRows }); totalOk++; }
    }
    return { results, totalOk, totalFail } as ScriptResult;
  },

  async getCreateTableDDL(name, db, table) {
    const r = await queryRows(getClient(name), `SHOW CREATE TABLE ${bt(db)}.${bt(table)}`);
    return String(r[0]?.statement ?? '');
  },

  async createDatabase(name, db) {
    try {
      await getClient(name).command({ query: `CREATE DATABASE IF NOT EXISTS ${bt(db)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try {
      await getClient(name).command({ query: `DROP DATABASE ${bt(db)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try {
      await getClient(name).command({ query: `DROP TABLE ${bt(db)}.${bt(table)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try {
      await getClient(name).command({ query: `TRUNCATE TABLE ${bt(db)}.${bt(table)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (ClickHouse)`);
    lines.push(`-- Generated: ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`);
    lines.push('');
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${bt(db)}.${bt(t.name)};`);
      if (opts.includeStructure) lines.push(await this.getCreateTableDDL(name, db, t.name) + ';');
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => '(' + cols.map((c) => escapeSqlValue(r[c])).join(',') + ')').join(',\n');
            lines.push(`INSERT INTO ${bt(db)}.${bt(t.name)} (${cols.map(bt).join(',')}) VALUES\n${values};`);
          }
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      await getClient(name).insert({
        table: `${db}.${table}`,
        values: rows,
        format: 'JSONEachRow'
      });
      return { ok: true, affectedRows: rows.length };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键' };
    try {
      const setCols = Object.keys(changes);
      const set = setCols.map((c) => `${bt(c)} = ${escapeSqlValue(changes[c])}`).join(', ');
      const where = pkCols.map((c) => `${bt(c)} = ${escapeSqlValue(pkVals[c])}`).join(' AND ');
      // ClickHouse 用 ALTER TABLE ... UPDATE
      await getClient(name).command({
        query: `ALTER TABLE ${bt(db)}.${bt(table)} UPDATE ${set} WHERE ${where}`
      });
      return { ok: true, affectedRows: 1 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键' };
    try {
      let total = 0;
      for (const pkv of pkValsList) {
        const where = pkCols.map((c) => `${bt(c)} = ${escapeSqlValue(pkv[c])}`).join(' AND ');
        await getClient(name).command({
          query: `ALTER TABLE ${bt(db)}.${bt(table)} DELETE WHERE ${where}`
        });
        total += 1;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async insertRow(name, db, table, row) {
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      await getClient(name).insert({
        table: `${db}.${table}`,
        values: [Object.fromEntries(cols.map((c) => [c, row[c]]))],
        format: 'JSONEachRow'
      });
      return { ok: true, affectedRows: 1 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase() {
    return { ok: false, error: 'ClickHouse 不支持 ALTER DATABASE 修改字符集' };
  },

  async duplicateTable(name, db, src, dst, includeData) {
    try {
      const c = getClient(name);
      await c.command({ query: `CREATE TABLE ${bt(db)}.${bt(dst)} AS ${bt(db)}.${bt(src)}` });
      if (includeData) {
        await c.command({ query: `INSERT INTO ${bt(db)}.${bt(dst)} SELECT * FROM ${bt(db)}.${bt(src)}` });
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      await getClient(name).command({ query: `RENAME TABLE ${bt(db)}.${bt(oldName)} TO ${bt(db)}.${bt(newName)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const fqn = `${bt(db)}.${bt(table)}`;
      const stmt = op === 'optimize' ? `OPTIMIZE TABLE ${fqn} FINAL`
                 : op === 'analyze'  ? `OPTIMIZE TABLE ${fqn} DEDUPLICATE`
                 : `CHECK TABLE ${fqn}`;
      await getClient(name).command({ query: stmt });
      return { ok: true, output: `${op} 完成` };
    } catch (e: any) { return { ok: false, output: '', error: e?.message }; }
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = []; const rows: any[] = [];
    const c = getClient(name);

    if (opts.searchObjectNames) {
      const t = await queryRows(c,
        `SELECT name FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND name LIKE '%${keyword.replace(/'/g, "''")}%'`);
      t.forEach((r) => objects.push({ type: 'table', name: r.name, table: r.name }));
      const cols = await queryRows(c,
        `SELECT table, name FROM system.columns WHERE database = '${db.replace(/'/g, "''")}' AND name LIKE '%${keyword.replace(/'/g, "''")}%'`);
      cols.forEach((r) => objects.push({ type: 'column', name: r.name, table: r.table, column: r.name }));
    }
    if (opts.searchData) {
      const cols = await queryRows(c,
        `SELECT table, name FROM system.columns WHERE database = '${db.replace(/'/g, "''")}' AND type LIKE '%String%'`);
      const op = opts.caseSensitive ? 'LIKE' : 'ILIKE';
      for (const co of cols) {
        try {
          const r = await queryRows(c,
            `SELECT ${bt(co.name)} AS v FROM ${bt(db)}.${bt(co.table)} WHERE ${bt(co.name)} ${op} '%${keyword.replace(/'/g, "''")}%' LIMIT 50`);
          r.forEach((row) => rows.push({ table: co.table, column: co.name, value: String(row.v ?? '').slice(0, 200) }));
        } catch { /* skip */ }
      }
    }
    return { objects, rows };
  },

  // ===== 监控：会话 =====
  async listSessions(name) {
    try {
      const rows = await queryRows(getClient(name),
        `SELECT query_id AS id, user, address AS host, current_database AS db,
                'query' AS command, query_kind AS state,
                elapsed AS durationSec, query AS sql
         FROM system.processes
         ORDER BY elapsed DESC`);
      return rows.map((r: any): import('./types').DbSessionInfo => ({
        id: String(r.id ?? ''),
        user: String(r.user ?? ''),
        host: String(r.host ?? ''),
        db: String(r.db ?? ''),
        command: String(r.command ?? ''),
        state: String(r.state ?? ''),
        durationSec: Number(r.durationSec ?? 0),
        sql: String(r.sql ?? '')
      }));
    } catch { return []; }
  },

  async killSession(name, sessionId) {
    try {
      const id = String(sessionId).replace(/'/g, "\\'");
      await getClient(name).command({ query: `KILL QUERY WHERE query_id = '${id}' SYNC` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async serverStats(name) {
    const variables: { name: string; value: string; group?: string }[] = [];
    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const rows = await queryRows(getClient(name),
        `SELECT name, value FROM system.settings ORDER BY name`);
      for (const r of rows) {
        variables.push({ name: String(r.name ?? ''), value: String(r.value ?? ''), group: 'Settings' });
      }
    } catch { /* ignore */ }
    try {
      const rows = await queryRows(getClient(name),
        `SELECT metric AS name, value FROM system.metrics ORDER BY metric`);
      for (const r of rows) {
        status.push({ name: String(r.name ?? ''), value: String(r.value ?? ''), group: 'Metrics' });
      }
      const rows2 = await queryRows(getClient(name),
        `SELECT event AS name, value FROM system.events ORDER BY event`);
      for (const r of rows2) {
        status.push({ name: String(r.name ?? ''), value: String(r.value ?? ''), group: 'Events' });
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户管理 =====
  async listUsers(name) {
    try {
      const rows = await queryRows(getClient(name),
        `SELECT name, auth_type FROM system.users ORDER BY name`);
      return rows.map((r: any): import('./types').DbUserInfo => ({
        user: String(r.name ?? ''),
        plugin: String(r.auth_type ?? ''),
        locked: false,
        superuser: false
      }));
    } catch { return []; }
  },

  async createUser(name, opts) {
    try {
      const c = getClient(name);
      const u = bt(opts.user);
      const pwd = opts.password ? ` IDENTIFIED WITH plaintext_password BY '${opts.password.replace(/'/g, "\\'")}'` : '';
      await c.command({ query: `CREATE USER ${u}${pwd}` });
      if (opts.superuser) {
        await c.command({ query: `GRANT ALL ON *.* TO ${u} WITH GRANT OPTION` });
      } else if (opts.defaultDb) {
        await c.command({ query: `GRANT SELECT, INSERT, ALTER ON ${bt(opts.defaultDb)}.* TO ${u}` });
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      await getClient(name).command({ query: `DROP USER ${bt(user)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      const u = bt(user);
      await getClient(name).command({
        query: `ALTER USER ${u} IDENTIFIED WITH plaintext_password BY '${password.replace(/'/g, "\\'")}'`
      });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked() {
    return { ok: false, error: 'ClickHouse 不支持账号锁定，请改密或撤权' };
  },

  async listUserGrants(name, user) {
    try {
      const rows = await queryRows(getClient(name),
        `SELECT access_type, database, table FROM system.grants WHERE user_name = '${user.replace(/'/g, "''")}'`);
      return rows.map((r: any) => {
        const tgt = r.table ? `${r.database}.${r.table}` : (r.database ? `${r.database}.*` : '*.*');
        return `${r.access_type ?? ''} ON ${tgt}`;
      });
    } catch { return []; }
  },

  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'ALL'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const target = change.table
        ? `${bt(change.db || 'default')}.${bt(change.table)}`
        : change.db ? `${bt(change.db)}.*` : '*.*';
      const wgo = change.withGrantOption ? ' WITH GRANT OPTION' : '';
      await getClient(name).command({ query: `GRANT ${privs} ON ${target} TO ${bt(change.user)}${wgo}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'ALL'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const target = change.table
        ? `${bt(change.db || 'default')}.${bt(change.table)}`
        : change.db ? `${bt(change.db)}.*` : '*.*';
      await getClient(name).command({ query: `REVOKE ${privs} ON ${target} FROM ${bt(change.user)}` });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

export async function closeAllClickHouse(): Promise<void> {
  for (const [n, c] of clients.entries()) {
    try { await c.close(); } catch { /* ignore */ }
    clients.delete(n);
  }
}
