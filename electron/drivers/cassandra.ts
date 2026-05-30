/**
 * Apache Cassandra 驱动 - 通过 cassandra-driver 接入。
 *
 * 概念映射：
 *   "数据库" = Keyspace
 *   "表" = Table
 *   "字段" = Column（带 partition key / clustering key）
 *   "索引" = SECONDARY INDEX（system_schema.indexes）
 */

import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta, ExecuteResult, ScriptResult,
  DbDriver, serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildTlsOptions } from '../netHelpers';

let cas: any = null;
function getCas(): any {
  if (!cas) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    cas = require('cassandra-driver');
  }
  return cas;
}

const clients = new Map<string, any>();

function getClient(name: string): any {
  const c = clients.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}

function buildClient(cfg: ConnectionConfig): any {
  const { Client, auth } = getCas();
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  return new Client({
    contactPoints: [cfg.host],
    protocolOptions: { port: cfg.port || 9042 },
    localDataCenter: 'datacenter1',
    credentials: cfg.user ? { username: cfg.user, password: cfg.password } : undefined,
    authProvider: cfg.user ? new auth.PlainTextAuthProvider(cfg.user, cfg.password) : undefined,
    keyspace: cfg.database || undefined,
    socketOptions: { connectTimeout: 5000, readTimeout: 12000 },
    sslOptions: tls
      ? {
          ca: tls.ca,
          cert: tls.cert,
          key: tls.key,
          rejectUnauthorized: tls.rejectUnauthorized,
          servername: tls.servername
        }
      : undefined
  });
}

function quote(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

async function rowsOf(client: any, cql: string, params: any[] = []): Promise<any[]> {
  const r = await client.execute(cql, params, { prepare: false });
  return r.rows ?? [];
}

export const CassandraDriver: DbDriver = {
  type: 'Cassandra' as any,

  async test(cfg) {
    const c = buildClient(cfg);
    try {
      await c.connect();
      await c.execute('SELECT release_version FROM system.local');
      await c.shutdown();
      return { ok: true };
    } catch (e: any) {
      try { await c.shutdown(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (clients.has(cfg.name)) return { ok: true };
    try {
      const c = buildClient({ ...cfg, database: undefined }); // 别在 open 时绑定 keyspace，这样用户能切库
      await c.connect();
      clients.set(cfg.name, c);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const c = clients.get(name);
    if (c) { try { await c.shutdown(); } catch { /* ignore */ } clients.delete(name); }
  },

  async listDatabases(name) {
    const rows = await rowsOf(getClient(name), `SELECT keyspace_name FROM system_schema.keyspaces`);
    return rows.map((r) => r.keyspace_name).filter((k) => !k.startsWith('system'));
  },

  async listTables(name, db) {
    const rows = await rowsOf(getClient(name),
      `SELECT table_name, comment FROM system_schema.tables WHERE keyspace_name = ?`, [db]);
    return rows.map((r): TableMeta => ({
      name: r.table_name,
      rows: 0, // Cassandra 没有 row count 元数据
      engine: 'Cassandra',
      comment: r.comment ?? ''
    }));
  },

  async listViews(name, db) {
    try {
      const rows = await rowsOf(getClient(name),
        `SELECT view_name FROM system_schema.views WHERE keyspace_name = ?`, [db]);
      return rows.map((r) => r.view_name);
    } catch { return []; }
  },

  async listFunctions(name, db) {
    const fnRows = await rowsOf(getClient(name),
      `SELECT function_name FROM system_schema.functions WHERE keyspace_name = ?`, [db]).catch(() => []);
    return { functions: fnRows.map((r) => r.function_name), procedures: [] };
  },

  async getTableColumns(name, db, table) {
    const rows = await rowsOf(getClient(name),
      `SELECT column_name, type, kind, position FROM system_schema.columns
       WHERE keyspace_name = ? AND table_name = ?`, [db, table]);
    rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return rows.map((r): ColumnMeta => ({
      name: r.column_name,
      type: r.type,
      nullable: r.kind !== 'partition_key', // partition_key 不允许 null
      pk: r.kind === 'partition_key' || r.kind === 'clustering',
      comment: r.kind === 'partition_key' ? '分区键'
            : r.kind === 'clustering' ? '聚簇键'
            : '',
      defaultValue: null
    }));
  },

  async getTableIndexes(name, db, table) {
    // PRIMARY 由 partition_key + clustering 自动构成
    const cols = await this.getTableColumns(name, db, table);
    const pkCols = cols.filter((c) => c.pk).map((c) => c.name);
    const out: IndexMeta[] = [];
    if (pkCols.length > 0) {
      out.push({ name: 'PRIMARY', type: 'BTREE', method: 'BTREE', columns: pkCols, unique: true, comment: '主键（partition+clustering）' });
    }
    try {
      const rows = await rowsOf(getClient(name),
        `SELECT index_name, kind, options FROM system_schema.indexes
         WHERE keyspace_name = ? AND table_name = ?`, [db, table]);
      for (const r of rows) {
        const target = r.options?.target ?? '';
        out.push({
          name: r.index_name,
          type: r.kind ?? 'COMPOSITES',
          method: r.kind ?? 'COMPOSITES',
          columns: target ? [target] : [],
          unique: false,
          comment: ''
        });
      }
    } catch { /* ignore */ }
    return out;
  },

  async getTableForeignKeys() {
    return []; // Cassandra 没有外键
  },

  async getTableData(name, db, table, page, pageSize) {
    const c = getClient(name);
    // Cassandra 不支持精确 OFFSET，采用 LIMIT N + 客户端 skip 的简化实现
    const offset = Math.max(0, (page - 1) * pageSize);
    // 只在第一页或小数据时走 COUNT，避免大表全扫
    let total = 0;
    try {
      const cnt = await rowsOf(c, `SELECT count(*) AS c FROM ${quote(db)}.${quote(table)}`);
      total = Number(cnt[0]?.c ?? 0);
    } catch { /* count 失败时填 -1 */ total = -1; }

    const all = await rowsOf(c, `SELECT * FROM ${quote(db)}.${quote(table)} LIMIT ${offset + pageSize}`);
    const rows = all.slice(offset, offset + pageSize);
    return { rows: rows.map(serializeRow), total: total < 0 ? rows.length + offset : total };
  },

  async getAllTableData(name, db, table) {
    const r = await rowsOf(getClient(name), `SELECT * FROM ${quote(db)}.${quote(table)}`);
    return r.map(serializeRow);
  },

  async execute(name, sql, db) {
    const c = getClient(name);
    try {
      // Cassandra 切 keyspace：USE
      if (db) try { await c.execute(`USE ${quote(db)}`); } catch { /* ignore */ }
      const trimmed = sql.trim().replace(/;$/, '');
      const r = await c.execute(trimmed);
      if (r.rows && Array.isArray(r.rows) && r.rows.length >= 0) {
        const cols = (r.columns ?? []).map((co: any) => co.name);
        return { rows: r.rows.map(serializeRow), columns: cols };
      }
      return { affectedRows: 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql, db) {
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      const r = await this.execute(name, stmt, db);
      if (r.error) { results.push({ sql: stmt, ok: false, error: r.error }); totalFail++; }
      else { results.push({ sql: stmt, ok: true, rowCount: r.rows?.length, affectedRows: r.affectedRows }); totalOk++; }
    }
    return { results, totalOk, totalFail } as ScriptResult;
  },

  async getCreateTableDDL(name, db, table) {
    // Cassandra 不直接提供 SHOW CREATE TABLE，自己拼
    const cols = await this.getTableColumns(name, db, table);
    const partitionKeys = cols.filter((c) => c.comment === '分区键').map((c) => c.name);
    const clustering = cols.filter((c) => c.comment === '聚簇键').map((c) => c.name);
    const colDefs = cols.map((c) => `  ${quote(c.name)} ${c.type}`);
    const pk = partitionKeys.length > 0
      ? `\n  PRIMARY KEY ((${partitionKeys.map(quote).join(', ')})${clustering.length ? ', ' + clustering.map(quote).join(', ') : ''})`
      : '';
    return `CREATE TABLE ${quote(db)}.${quote(table)} (\n${colDefs.join(',\n')}${pk ? ',' + pk : ''}\n)`;
  },

  async createDatabase(name, db) {
    try {
      await getClient(name).execute(
        `CREATE KEYSPACE IF NOT EXISTS ${quote(db)} WITH replication = {'class':'SimpleStrategy','replication_factor':1}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try { await getClient(name).execute(`DROP KEYSPACE ${quote(db)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try { await getClient(name).execute(`DROP TABLE ${quote(db)}.${quote(table)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try { await getClient(name).execute(`TRUNCATE ${quote(db)}.${quote(table)}`); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    lines.push(`-- Cassandra Keyspace: ${db}`);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${quote(db)}.${quote(t.name)};`);
      if (opts.includeStructure) lines.push(await this.getCreateTableDDL(name, db, t.name) + ';');
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (const r of rows) {
            const values = cols.map((c) => escapeSqlValue(r[c])).join(',');
            lines.push(`INSERT INTO ${quote(db)}.${quote(t.name)} (${cols.map(quote).join(',')}) VALUES (${values});`);
          }
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const c = getClient(name);
    try {
      let total = 0;
      const placeholders = '(' + columns.map(() => '?').join(',') + ')';
      const sql = `INSERT INTO ${quote(db)}.${quote(table)} (${columns.map(quote).join(',')}) VALUES ${placeholders}`;
      for (const r of rows) {
        await c.execute(sql, columns.map((co) => r[co] ?? null), { prepare: true });
        total++;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键' };
    try {
      const setCols = Object.keys(changes);
      const set = setCols.map((c) => `${quote(c)} = ?`).join(', ');
      const where = pkCols.map((c) => `${quote(c)} = ?`).join(' AND ');
      await getClient(name).execute(
        `UPDATE ${quote(db)}.${quote(table)} SET ${set} WHERE ${where}`,
        [...setCols.map((c) => changes[c]), ...pkCols.map((c) => pkVals[c])],
        { prepare: true }
      );
      return { ok: true, affectedRows: 1 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      let total = 0;
      const where = pkCols.map((c) => `${quote(c)} = ?`).join(' AND ');
      const sql = `DELETE FROM ${quote(db)}.${quote(table)} WHERE ${where}`;
      for (const pkv of pkValsList) {
        await getClient(name).execute(sql, pkCols.map((c) => pkv[c]), { prepare: true });
        total++;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async insertRow(name, db, table, row) {
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== undefined);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: '没有要插入的字段' };
      const placeholders = cols.map(() => '?').join(',');
      await getClient(name).execute(
        `INSERT INTO ${quote(db)}.${quote(table)} (${cols.map(quote).join(',')}) VALUES (${placeholders})`,
        cols.map((c) => row[c]),
        { prepare: true }
      );
      return { ok: true, affectedRows: 1 };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase() {
    return { ok: false, error: 'Cassandra 不支持以这种方式修改 keyspace' };
  },

  async duplicateTable(name, db, src, dst, includeData) {
    try {
      const ddl = (await this.getCreateTableDDL(name, db, src)).replace(
        new RegExp(`CREATE TABLE ${quote(db)}\\.${quote(src)}`),
        `CREATE TABLE ${quote(db)}.${quote(dst)}`
      );
      await getClient(name).execute(ddl);
      if (includeData) {
        const rows = await this.getAllTableData(name, db, src);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          await this.bulkInsert(name, db, dst, cols, rows, 'append');
        }
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async renameTable() {
    return { ok: false, error: 'Cassandra 不支持表重命名（需要重建）' };
  },

  async maintainTable() {
    return { ok: true, output: 'Cassandra 维护操作 (compact / repair) 需要 nodetool，控制台未集成' };
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: false, caseSensitive: false, ...options };
    const objects: any[] = []; const rows: any[] = [];
    if (opts.searchObjectNames) {
      const t = await rowsOf(getClient(name),
        `SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?`, [db]);
      const kw = opts.caseSensitive ? keyword : keyword.toLowerCase();
      t.filter((r) => (opts.caseSensitive ? r.table_name : r.table_name.toLowerCase()).includes(kw))
        .forEach((r) => objects.push({ type: 'table', name: r.table_name, table: r.table_name }));
      const cols = await rowsOf(getClient(name),
        `SELECT table_name, column_name FROM system_schema.columns WHERE keyspace_name = ?`, [db]);
      cols.filter((r) => (opts.caseSensitive ? r.column_name : r.column_name.toLowerCase()).includes(kw))
        .forEach((r) => objects.push({ type: 'column', name: r.column_name, table: r.table_name, column: r.column_name }));
    }
    // Cassandra 不支持 LIKE，跨表数据搜索代价高，这里默认不开启
    return { objects, rows };
  },

  // ===== 监控：会话（system_views.sessions / clients） =====
  async listSessions(name) {
    try {
      // Cassandra 4.0+ system_views.clients
      const rows = await rowsOf(getClient(name),
        `SELECT address, port, hostname, username, connection_stage FROM system_views.clients`);
      return rows.map((r: any, i: number): import('./types').DbSessionInfo => ({
        id: `${r.address}:${r.port ?? i}`,
        user: r.username ?? '',
        host: r.hostname ?? r.address ?? '',
        state: r.connection_stage ?? '',
        durationSec: 0,
        sql: ''
      }));
    } catch {
      // 旧版本没有 system_views，返回空
      return [];
    }
  },

  async killSession() {
    return { ok: false, error: 'Cassandra 不支持运行时杀会话；客户端断连或服务端 disconnect 处理' };
  },

  async serverStats(name) {
    const variables: { name: string; value: string; group?: string }[] = [];
    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const rows = await rowsOf(getClient(name), `SELECT * FROM system_views.settings`);
      for (const r of rows) {
        const o = r as any;
        variables.push({ name: String(o.name ?? ''), value: String(o.value ?? ''), group: 'Settings' });
      }
    } catch { /* ignore */ }
    try {
      const r = await rowsOf(getClient(name),
        `SELECT cluster_name, listen_address, broadcast_address, native_transport_port, release_version FROM system.local`);
      const o = (r[0] ?? {}) as any;
      for (const k of Object.keys(o)) {
        status.push({ name: k, value: String(o[k] ?? ''), group: 'Local' });
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户管理（CQL ROLES） =====
  async listUsers(name) {
    try {
      const rows = await rowsOf(getClient(name),
        `SELECT role, can_login, is_superuser FROM system_auth.roles`);
      return rows.map((r: any): import('./types').DbUserInfo => ({
        user: String(r.role ?? ''),
        plugin: r.can_login ? 'LOGIN' : 'NOLOGIN',
        locked: !r.can_login,
        superuser: !!r.is_superuser
      }));
    } catch { return []; }
  },

  async createUser(name, opts) {
    try {
      const u = quote(opts.user);
      const pwd = opts.password ?? opts.user;
      const su = opts.superuser ? ' SUPERUSER' : '';
      await getClient(name).execute(
        `CREATE ROLE IF NOT EXISTS ${u} WITH PASSWORD = '${pwd.replace(/'/g, "''")}' AND LOGIN = true${su}`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      await getClient(name).execute(`DROP ROLE IF EXISTS ${quote(user)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      await getClient(name).execute(
        `ALTER ROLE ${quote(user)} WITH PASSWORD = '${password.replace(/'/g, "''")}'`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    try {
      await getClient(name).execute(
        `ALTER ROLE ${quote(user)} WITH LOGIN = ${locked ? 'false' : 'true'}`
      );
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    try {
      const rows = await rowsOf(getClient(name),
        `LIST ALL PERMISSIONS OF ${quote(user)}`);
      return rows.map((r: any) => `${r.permission ?? ''} ON ${r.resource ?? ''}`);
    } catch { return []; }
  },

  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'ALL PERMISSIONS'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const target = change.table
        ? `TABLE ${quote(change.db || 'system')}.${quote(change.table)}`
        : change.db ? `KEYSPACE ${quote(change.db)}` : 'ALL KEYSPACES';
      await getClient(name).execute(`GRANT ${privs} ON ${target} TO ${quote(change.user)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === 'ALL'
        ? 'ALL PERMISSIONS'
        : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
      if (!privs) throw new Error('权限列表为空');
      const target = change.table
        ? `TABLE ${quote(change.db || 'system')}.${quote(change.table)}`
        : change.db ? `KEYSPACE ${quote(change.db)}` : 'ALL KEYSPACES';
      await getClient(name).execute(`REVOKE ${privs} ON ${target} FROM ${quote(change.user)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

export async function closeAllCassandra(): Promise<void> {
  for (const [n, c] of clients.entries()) {
    try { await c.shutdown(); } catch { /* ignore */ }
    clients.delete(n);
  }
}
