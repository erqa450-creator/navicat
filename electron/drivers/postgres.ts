import { Pool } from 'pg';
import type { PoolConfig } from 'pg';
import {
  ConnectionConfig, ColumnMeta, IndexMeta, ForeignKeyMeta, TableMeta,
  SequenceMeta, TriggerMeta, MaterializedViewMeta, PartitionMeta,
  DbDriver, DbUserInfo,
  serializeRow, splitSQLStatements, escapeSqlValue
} from './types';
import { buildTlsOptions } from '../netHelpers';

/**
 * PostgreSQL 驱动 - 完整集成
 *
 * 概念映射：
 *   "数据库"  = PG 数据库（pg_database 中 datistemplate=false 的库）
 *   "表"      = pg_tables 中的普通表，名称形式 [schema.]table（public schema 简写）
 *   "视图"    = pg_views
 *   "函数/过程" = pg_proc（按 prokind 区分 'p'=过程 / 其它=函数）
 *   "序列"    = pg_class.relkind='S'
 *   "触发器"  = pg_trigger（排除内部 RI 约束）
 *   "物化视图" = pg_matviews
 *   "分区"    = pg_inherits / pg_partitioned_table
 *
 * 元数据查询用顶层 pool（连默认库）；业务读写用按库的 dbPool（按需建池）。
 *
 * 标识符引用全部走双引号 + escape；任何用户可见的 schema/table/column 都
 * 经过 quoteIdent 处理，避免拼接漏洞。
 */

const pools = new Map<string, Pool>();

/** 正在执行的可取消查询：queryId → { client, pid }
 *  我们 checkout 一个 client，把 pg_backend_pid() 拿到，运行 SQL 时如被 cancel，
 *  主线程通过另一连接发 pg_cancel_backend(pid) / pg_terminate_backend(pid)。 */
const runningQueries = new Map<string, { client: any; pid: number }>();

function getPool(name: string): Pool {
  const p = pools.get(name);
  if (!p) throw new Error(`连接 "${name}" 未打开`);
  return p;
}

const dbPools = new Map<string, Pool>(); // key = `${connName}::${dbName}`

function positiveInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function resolvePostgresPoolConfig(cfg: ConnectionConfig, dbName?: string): PoolConfig {
  const ssl = buildTlsOptions(cfg.ssl, cfg.host);
  const advanced = cfg.advanced;
  return {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: dbName ?? cfg.database ?? 'postgres',
    max: advanced?.sessionLimitEnabled ? positiveInt(advanced.sessionLimit, 10) : 5,
    connectionTimeoutMillis: 5000,
    keepAlive: advanced?.keepAliveEnabled === true,
    keepAliveInitialDelayMillis: advanced?.keepAliveEnabled ? positiveInt(advanced.keepAliveSeconds, 240) * 1000 : 0,
    ...(advanced?.clientCharset && advanced.clientCharset !== 'auto' ? { client_encoding: advanced.clientCharset } : {}),
    ssl: ssl ?? undefined
  };
}

function makePool(cfg: ConnectionConfig, dbName?: string): Pool {
  return new Pool(resolvePostgresPoolConfig(cfg, dbName));
}

const configs = new Map<string, ConnectionConfig>();

async function getDbPool(connName: string, dbName: string): Promise<Pool> {
  const key = `${connName}::${dbName}`;
  let p = dbPools.get(key);
  if (p) return p;
  const cfg = configs.get(connName);
  if (!cfg) throw new Error(`连接 "${connName}" 未打开`);
  p = makePool(cfg, dbName);
  // 验证一次
  const c = await p.connect();
  await c.query('SELECT 1');
  c.release();
  dbPools.set(key, p);
  return p;
}

/** 标识符引用：双引号 + 转义。同时校验合法字符避免历史 bug。 */
function pgIdent(s: string): string {
  if (typeof s !== 'string' || s.length === 0) {
    throw new Error('PG 标识符不能为空');
  }
  if (s.length > 63) {
    throw new Error(`PG 标识符过长 (>63): ${s.slice(0, 60)}...`);
  }
  if (/[\x00-\x1F]/.test(s)) {
    throw new Error('PG 标识符包含控制字符');
  }
  return '"' + s.replace(/"/g, '""') + '"';
}

/** 字符串字面量 escape */
function pgQuote(s: string | number | boolean | null): string {
  if (s === null || s === undefined) return 'NULL';
  if (typeof s === 'number' || typeof s === 'boolean') return String(s);
  return `'${String(s).replace(/'/g, "''")}'`;
}

/** 把 "schema.table" 拆开；缺省 schema = public */
function splitFqn(table: string): { schema: string; tname: string } {
  const idx = table.indexOf('.');
  if (idx > 0) return { schema: table.slice(0, idx), tname: table.slice(idx + 1) };
  return { schema: 'public', tname: table };
}

function fqn(table: string): string {
  const { schema, tname } = splitFqn(table);
  return `${pgIdent(schema)}.${pgIdent(tname)}`;
}

/** 友好显示名：public.xxx → xxx；其它 schema → schema.xxx */
function displayName(schema: string, name: string): string {
  return schema === 'public' ? name : `${schema}.${name}`;
}

export const PostgresDriver: DbDriver = {
  type: 'PostgreSQL',

  async test(cfg) {
    const p = makePool(cfg);
    try {
      const c = await p.connect();
      await c.query('SELECT 1');
      c.release();
      await p.end();
      return { ok: true };
    } catch (e: any) {
      try { await p.end(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const p = makePool(cfg);
      const c = await p.connect();
      await c.query('SELECT 1');
      c.release();
      pools.set(cfg.name, p);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const p = pools.get(name);
    if (p) { try { await p.end(); } catch { /* ignore */ } pools.delete(name); }
    // 清理所有 dbPool
    for (const [k, dp] of Array.from(dbPools.entries())) {
      if (k.startsWith(`${name}::`)) {
        try { await dp.end(); } catch { /* ignore */ }
        dbPools.delete(k);
      }
    }
    configs.delete(name);
    // 清理可能残留的 query 引用
    for (const [qid, _info] of Array.from(runningQueries.entries())) {
      runningQueries.delete(qid);
    }
  },

  async listDatabases(name) {
    const r = await getPool(name).query<{ datname: string }>(
      `SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`
    );
    return r.rows.map((row) => row.datname);
  },

  async listTables(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.query<any>(
      `SELECT t.tablename, t.schemaname,
              COALESCE(s.n_live_tup, 0)::bigint AS n_live_tup,
              obj_description((quote_ident(t.schemaname) || '.' || quote_ident(t.tablename))::regclass) AS comment,
              c.reltuples::bigint AS reltuples
       FROM pg_tables t
       LEFT JOIN pg_stat_user_tables s ON s.schemaname = t.schemaname AND s.relname = t.tablename
       LEFT JOIN pg_class c ON c.relname = t.tablename
                            AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = t.schemaname)
       WHERE t.schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY t.schemaname, t.tablename`
    );
    return r.rows.map((row: any): TableMeta => ({
      name: displayName(row.schemaname, row.tablename),
      // 优先 n_live_tup（实际行数），回退 reltuples（估算）
      rows: Number(row.n_live_tup ?? row.reltuples ?? 0),
      engine: '',
      comment: row.comment ?? '',
      createdAt: ''
    }));
  },

  async listViews(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.query<any>(
      `SELECT viewname, schemaname FROM pg_views
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY schemaname, viewname`
    );
    return r.rows.map((row: any) => displayName(row.schemaname, row.viewname));
  },

  async listFunctions(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.query<any>(
      `SELECT p.proname, p.prokind, n.nspname
       FROM pg_proc p
       JOIN pg_namespace n ON p.pronamespace = n.oid
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY n.nspname, p.proname`
    );
    const functions: string[] = []; const procedures: string[] = [];
    r.rows.forEach((row: any) => {
      const n = displayName(row.nspname, row.proname);
      if (row.prokind === 'p') procedures.push(n);
      else functions.push(n);
    });
    return { functions, procedures };
  },

  async getTableColumns(name, db, table) {
    const p = await getDbPool(name, db);
    const { schema, tname } = splitFqn(table);
    const r = await p.query<any>(
      `WITH pk AS (
         SELECT a.attname AS column_name
         FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
         WHERE i.indrelid = (quote_ident($1) || '.' || quote_ident($2))::regclass
           AND i.indisprimary
       )
       SELECT c.column_name, c.data_type, c.character_maximum_length,
              c.numeric_precision, c.numeric_scale,
              c.is_nullable, c.column_default,
              CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_pk,
              col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) AS column_comment,
              c.udt_name,
              CASE WHEN c.column_default LIKE 'nextval%' THEN true ELSE false END AS is_serial,
              c.is_generated,
              c.collation_name
       FROM information_schema.columns c
       LEFT JOIN pk ON pk.column_name = c.column_name
       WHERE c.table_schema = $1 AND c.table_name = $2
       ORDER BY c.ordinal_position`,
      [schema, tname]
    );
    return r.rows.map((row: any): ColumnMeta => {
      // 拼一个更准确的类型字符串
      let typeStr = String(row.data_type ?? '');
      if (typeStr === 'character varying' && row.character_maximum_length) {
        typeStr = `varchar(${row.character_maximum_length})`;
      } else if (typeStr === 'character' && row.character_maximum_length) {
        typeStr = `char(${row.character_maximum_length})`;
      } else if (typeStr === 'numeric' && row.numeric_precision) {
        typeStr = row.numeric_scale != null
          ? `numeric(${row.numeric_precision},${row.numeric_scale})`
          : `numeric(${row.numeric_precision})`;
      } else if (typeStr === 'USER-DEFINED' && row.udt_name) {
        typeStr = String(row.udt_name);
      } else if (typeStr === 'ARRAY' && row.udt_name) {
        // udt_name 形如 "_int4" → int4[]
        const base = String(row.udt_name).replace(/^_/, '');
        typeStr = `${base}[]`;
      }
      return {
        name: row.column_name,
        type: typeStr,
        nullable: row.is_nullable === 'YES',
        pk: !!row.is_pk,
        comment: row.column_comment ?? '',
        defaultValue: row.column_default,
        autoIncrement: !!row.is_serial,
        virtual: row.is_generated && row.is_generated !== 'NEVER',
        collation: row.collation_name ?? null
      };
    });
  },

  async getTableIndexes(name, db, table) {
    const p = await getDbPool(name, db);
    const { schema, tname } = splitFqn(table);
    const r = await p.query<any>(
      `SELECT i.relname AS index_name,
              am.amname AS method,
              ix.indisunique AS is_unique,
              ix.indisprimary AS is_primary,
              array_agg(a.attname ORDER BY array_position(ix.indkey::int[], a.attnum::int)) AS cols,
              obj_description(i.oid, 'pg_class') AS comment
       FROM pg_index ix
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_am am ON am.oid = i.relam
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
       WHERE n.nspname = $1 AND t.relname = $2
       GROUP BY i.relname, am.amname, ix.indisunique, ix.indisprimary, i.oid
       ORDER BY ix.indisprimary DESC, i.relname`,
      [schema, tname]
    );
    return r.rows.map((row: any): IndexMeta => ({
      name: row.index_name,
      type: row.is_primary ? 'PRIMARY' : (row.method ?? 'btree').toUpperCase(),
      method: row.method,
      unique: !!row.is_unique,
      columns: Array.isArray(row.cols) ? row.cols.map(String) : [],
      comment: row.comment ?? ''
    }));
  },

  async getTableForeignKeys(name, db, table) {
    const p = await getDbPool(name, db);
    const { schema, tname } = splitFqn(table);
    const r = await p.query<any>(
      `SELECT con.conname AS name,
              array_agg(att.attname ORDER BY u.attposition) AS local_cols,
              ref_n.nspname AS ref_schema,
              ref_c.relname AS ref_table,
              array_agg(ref_att.attname ORDER BY u.attposition) AS ref_cols,
              CASE con.confupdtype
                WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                WHEN 'd' THEN 'SET DEFAULT' END AS on_update,
              CASE con.confdeltype
                WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                WHEN 'd' THEN 'SET DEFAULT' END AS on_delete
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class ref_c ON ref_c.oid = con.confrelid
       JOIN pg_namespace ref_n ON ref_n.oid = ref_c.relnamespace
       JOIN unnest(con.conkey) WITH ORDINALITY AS u(attnum, attposition) ON true
       JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = u.attnum
       JOIN pg_attribute ref_att ON ref_att.attrelid = con.confrelid
                                AND ref_att.attnum = con.confkey[u.attposition]
       WHERE con.contype = 'f' AND n.nspname = $1 AND c.relname = $2
       GROUP BY con.conname, ref_n.nspname, ref_c.relname, con.confupdtype, con.confdeltype
       ORDER BY con.conname`,
      [schema, tname]
    );
    return r.rows.map((row: any): ForeignKeyMeta => ({
      name: row.name,
      columns: Array.isArray(row.local_cols) ? row.local_cols.map(String) : [],
      referencedSchema: row.ref_schema,
      referencedTable: row.ref_table,
      referencedColumns: Array.isArray(row.ref_cols) ? row.ref_cols.map(String) : [],
      onUpdate: row.on_update ?? undefined,
      onDelete: row.on_delete ?? undefined
    }));
  },

  async getTableData(name, db, table, page, pageSize) {
    const p = await getDbPool(name, db);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await p.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM ${fqn(table)}`);
    const total = Number(cnt.rows[0]?.c ?? 0);
    // pageSize 防止过大导致 OOM
    const safePageSize = Math.min(Math.max(1, pageSize), 1_000_000);
    const data = await p.query(`SELECT * FROM ${fqn(table)} LIMIT $1 OFFSET $2`, [safePageSize, offset]);
    return { rows: data.rows.map(serializeRow), total };
  },

  async getAllTableData(name, db, table) {
    const p = await getDbPool(name, db);
    const r = await p.query(`SELECT * FROM ${fqn(table)}`);
    return r.rows.map(serializeRow);
  },

  async execute(name, sql, db) {
    const p = db ? await getDbPool(name, db) : getPool(name);
    try {
      const r = await p.query(sql);
      // 多语句返回数组：取最后一段
      const last: any = Array.isArray(r) ? r[r.length - 1] : r;
      if (Array.isArray(last.rows) && last.rows.length > 0) {
        return {
          rows: last.rows.map(serializeRow),
          columns: last.fields?.map((f: any) => f.name) ?? []
        };
      }
      if (last.command === 'SELECT') {
        return { rows: [], columns: last.fields?.map((f: any) => f.name) ?? [] };
      }
      return { affectedRows: last.rowCount ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeCancellable(name, sql, db, queryId) {
    const p = db ? await getDbPool(name, db) : getPool(name);
    const client = await p.connect();
    try {
      const pidR = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = Number(pidR.rows[0]?.pid ?? 0);
      runningQueries.set(queryId, { client, pid });

      const r: any = await client.query(sql);
      if (Array.isArray(r.rows) && r.rows.length > 0) {
        return { rows: r.rows.map(serializeRow), columns: r.fields?.map((f: any) => f.name) ?? [] };
      }
      if (r.command === 'SELECT') {
        return { rows: [], columns: r.fields?.map((f: any) => f.name) ?? [] };
      }
      return { affectedRows: r.rowCount ?? 0 };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    } finally {
      runningQueries.delete(queryId);
      try { client.release(); } catch { /* released by error */ }
    }
  },

  async cancelQuery(name, queryId) {
    const entry = runningQueries.get(queryId);
    if (!entry) return { ok: false, error: '没有匹配的运行中查询' };
    try {
      const p = getPool(name);
      // pg_cancel_backend 优先（仅取消查询，不断连接）
      const r = await p.query<{ ok: boolean }>(`SELECT pg_cancel_backend($1) AS ok`, [entry.pid]);
      if (!r.rows[0]?.ok) {
        await p.query(`SELECT pg_terminate_backend($1)`, [entry.pid]);
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql, db) {
    const p = db ? await getDbPool(name, db) : getPool(name);
    const stmts = splitSQLStatements(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    const c = await p.connect();
    try {
      for (const stmt of stmts) {
        try {
          const r: any = await c.query(stmt);
          if (Array.isArray(r.rows) && r.rows.length > 0) {
            results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
          } else {
            results.push({ sql: stmt, ok: true, affectedRows: r.rowCount ?? 0 });
          }
          totalOk++;
        } catch (e: any) {
          results.push({ sql: stmt, ok: false, error: e?.message });
          totalFail++;
        }
      }
    } finally { c.release(); }
    return { results, totalOk, totalFail };
  },

  async getCreateTableDDL(name, db, table) {
    const cols = await this.getTableColumns(name, db, table);
    const indexes = (await this.getTableIndexes!(name, db, table)) ?? [];
    const fks = (await this.getTableForeignKeys!(name, db, table)) ?? [];
    const { schema, tname } = splitFqn(table);

    const colDefs = cols.map((c) => {
      let line = `  ${pgIdent(c.name)} ${c.type}`;
      if (c.collation) line += ` COLLATE "${c.collation}"`;
      if (!c.nullable) line += ' NOT NULL';
      if (c.defaultValue !== null && c.defaultValue !== undefined && String(c.defaultValue) !== '') {
        line += ` DEFAULT ${c.defaultValue}`;
      }
      return line;
    });

    // 主键约束（如果有 pk 列）
    const pks = cols.filter((c) => c.pk).map((c) => pgIdent(c.name));
    if (pks.length > 0) {
      colDefs.push(`  PRIMARY KEY (${pks.join(', ')})`);
    }

    // 外键约束
    for (const fk of fks) {
      const refSchema = fk.referencedSchema ? `${pgIdent(fk.referencedSchema)}.` : '';
      colDefs.push(
        `  CONSTRAINT ${pgIdent(fk.name)} FOREIGN KEY (${fk.columns.map(pgIdent).join(', ')}) ` +
        `REFERENCES ${refSchema}${pgIdent(fk.referencedTable)} (${fk.referencedColumns.map(pgIdent).join(', ')})` +
        (fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '') +
        (fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '')
      );
    }

    let ddl = `CREATE TABLE ${pgIdent(schema)}.${pgIdent(tname)} (\n${colDefs.join(',\n')}\n);`;

    // 列注释
    for (const c of cols) {
      if (c.comment) {
        ddl += `\nCOMMENT ON COLUMN ${pgIdent(schema)}.${pgIdent(tname)}.${pgIdent(c.name)} IS ${pgQuote(c.comment)};`;
      }
    }

    // 表注释
    try {
      const p = await getDbPool(name, db);
      const cmt = await p.query<{ comment: string | null }>(
        `SELECT obj_description((quote_ident($1) || '.' || quote_ident($2))::regclass) AS comment`,
        [schema, tname]
      );
      if (cmt.rows[0]?.comment) {
        ddl += `\nCOMMENT ON TABLE ${pgIdent(schema)}.${pgIdent(tname)} IS ${pgQuote(cmt.rows[0].comment)};`;
      }
    } catch { /* ignore */ }

    // 非主键索引（CREATE INDEX 单独发，PRIMARY 已在 CREATE TABLE 里）
    for (const idx of indexes) {
      if (idx.type === 'PRIMARY') continue;
      const unique = idx.unique ? 'UNIQUE ' : '';
      const using = idx.method && idx.method.toLowerCase() !== 'btree' ? ` USING ${idx.method}` : '';
      ddl += `\nCREATE ${unique}INDEX ${pgIdent(idx.name)} ON ${pgIdent(schema)}.${pgIdent(tname)}${using} (${idx.columns.map(pgIdent).join(', ')});`;
    }

    return ddl;
  },

  async getObjectDDL(name, db, kind, objName) {
    const p = await getDbPool(name, db);
    const { schema, tname } = splitFqn(objName);
    if (kind === 'TABLE') {
      return this.getCreateTableDDL(name, db, objName);
    }
    if (kind === 'VIEW') {
      const r = await p.query<{ definition: string }>(
        `SELECT pg_get_viewdef(($1 || '.' || $2)::regclass, true) AS definition`,
        [pgIdent(schema), pgIdent(tname)]
      );
      const def = r.rows[0]?.definition?.trim() ?? '';
      return `CREATE OR REPLACE VIEW ${pgIdent(schema)}.${pgIdent(tname)} AS\n${def};`;
    }
    if (kind === 'MATERIALIZED_VIEW') {
      const r = await p.query<{ definition: string }>(
        `SELECT pg_get_viewdef(($1 || '.' || $2)::regclass, true) AS definition`,
        [pgIdent(schema), pgIdent(tname)]
      );
      const def = r.rows[0]?.definition?.trim() ?? '';
      return `CREATE MATERIALIZED VIEW ${pgIdent(schema)}.${pgIdent(tname)} AS\n${def};`;
    }
    if (kind === 'FUNCTION' || kind === 'PROCEDURE') {
      const r = await p.query<{ definition: string }>(
        `SELECT pg_get_functiondef(p.oid) AS definition
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.proname = $2 LIMIT 1`,
        [schema, tname]
      );
      return r.rows[0]?.definition ?? `-- 找不到 ${kind} ${objName}`;
    }
    if (kind === 'SEQUENCE') {
      const r = await p.query<any>(
        `SELECT s.seqstart AS start_value, s.seqincrement AS increment_by,
                s.seqmin AS min_value, s.seqmax AS max_value,
                s.seqcache AS cache_size, s.seqcycle AS cycle
         FROM pg_sequence s
         JOIN pg_class c ON c.oid = s.seqrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, tname]
      );
      const seq = r.rows[0];
      if (!seq) return `-- 序列 ${objName} 不存在`;
      return [
        `CREATE SEQUENCE ${pgIdent(schema)}.${pgIdent(tname)}`,
        `  START WITH ${seq.start_value}`,
        `  INCREMENT BY ${seq.increment_by}`,
        `  MINVALUE ${seq.min_value}`,
        `  MAXVALUE ${seq.max_value}`,
        `  CACHE ${seq.cache_size}`,
        seq.cycle ? '  CYCLE' : '  NO CYCLE',
        ';'
      ].join('\n');
    }
    if (kind === 'TRIGGER') {
      const r = await p.query<{ definition: string }>(
        `SELECT pg_get_triggerdef(t.oid, true) AS definition
         FROM pg_trigger t
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [tname]
      );
      return r.rows[0]?.definition ? r.rows[0].definition + ';' : `-- 触发器 ${objName} 不存在`;
    }
    return `-- 暂不支持 ${kind} 的 DDL 反查`;
  },

  async createDatabase(name, db, charset, collation) {
    try {
      const parts: string[] = [`CREATE DATABASE ${pgIdent(db)}`];
      if (charset) parts.push(`ENCODING ${pgQuote(charset)}`);
      if (collation) {
        parts.push(`LC_COLLATE ${pgQuote(collation)}`);
        parts.push(`LC_CTYPE ${pgQuote(collation)}`);
        // 自定义 collation 不能继承 template1 的字符设置
        parts.push(`TEMPLATE template0`);
      }
      await getPool(name).query(parts.join(' '));
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropDatabase(name, db) {
    try {
      // 1) 先把这个库上的所有连接断掉，避免 "database is being accessed by other users"
      try {
        await getPool(name).query(
          `SELECT pg_terminate_backend(pid)
           FROM pg_stat_activity
           WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [db]
        );
      } catch { /* 不是所有用户都能 terminate，忽略 */ }
      // 2) 关闭我们自己持有的 dbPool
      const key = `${name}::${db}`;
      const p = dbPools.get(key);
      if (p) {
        try { await p.end(); } catch { /* ignore */ }
        dbPools.delete(key);
      }
      // 3) DROP
      await getPool(name).query(`DROP DATABASE IF EXISTS ${pgIdent(db)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTable(name, db, table) {
    try {
      const p = await getDbPool(name, db);
      await p.query(`DROP TABLE ${fqn(table)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async truncateTable(name, db, table) {
    try {
      const p = await getDbPool(name, db);
      // RESTART IDENTITY 重置序列；CASCADE 处理外键依赖
      await p.query(`TRUNCATE TABLE ${fqn(table)} RESTART IDENTITY CASCADE`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines: string[] = [];
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`-- Navicat PostgreSQL 导出`);
    lines.push(`-- Source: ${db}`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET statement_timeout = 0;`);
    lines.push(`SET client_encoding = 'UTF8';`);
    lines.push(`SET standard_conforming_strings = on;`);
    lines.push(``);

    // 1) 序列（可被表的 DEFAULT nextval 引用）
    if (opts.includeStructure) {
      try {
        const seqs = await this.listSequences!(name, db);
        for (const s of seqs) {
          if (opts.addDropTable) lines.push(`DROP SEQUENCE IF EXISTS ${pgIdent(s.name)} CASCADE;`);
          const ddl = await this.getObjectDDL!(name, db, 'SEQUENCE', s.name);
          lines.push(ddl);
          lines.push(``);
        }
      } catch { /* ignore */ }
    }

    // 2) 表
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${fqn(t.name)} CASCADE;`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl);
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map(pgIdent).join(', ');
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk
              .map((r) => '(' + cols.map((c) => escapeSqlValue(r[c])).join(', ') + ')')
              .join(',\n');
            lines.push(`INSERT INTO ${fqn(t.name)} (${colList}) VALUES\n${values};`);
          }
          lines.push(``);
        }
      }
    }

    // 3) 视图（最后建，避免依赖问题）
    if (opts.includeStructure) {
      try {
        const views = await this.listViews(name, db);
        for (const v of views) {
          if (opts.addDropTable) lines.push(`DROP VIEW IF EXISTS ${fqn(v)} CASCADE;`);
          const ddl = await this.getObjectDDL!(name, db, 'VIEW', v);
          lines.push(ddl);
          lines.push(``);
        }
      } catch { /* ignore */ }
    }

    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const p = await getDbPool(name, db);
    const c = await p.connect();
    try {
      if (mode === 'replace') await c.query(`TRUNCATE TABLE ${fqn(table)}`);
      const colList = columns.map(pgIdent).join(',');

      // ON CONFLICT 需要冲突列；这里我们用主键列，自动探测
      let conflictTarget = '';
      if (mode === 'copy' || mode === 'update') {
        const cols = await this.getTableColumns(name, db, table);
        const pkCols = cols.filter((c) => c.pk).map((c) => pgIdent(c.name));
        if (pkCols.length > 0) conflictTarget = `(${pkCols.join(',')})`;
      }
      const conflictClause =
        mode === 'copy' && conflictTarget ? ` ON CONFLICT ${conflictTarget} DO NOTHING` :
        mode === 'update' && conflictTarget ? ` ON CONFLICT ${conflictTarget} DO UPDATE SET ${columns.map((col) => `${pgIdent(col)} = EXCLUDED.${pgIdent(col)}`).join(',')}` :
        '';

      let total = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const placeholderRows: string[] = [];
        const params: unknown[] = [];
        let idx = 1;
        for (const row of chunk) {
          const phs: string[] = [];
          for (const col of columns) {
            phs.push(`$${idx++}`);
            params.push(row[col] === undefined ? null : row[col]);
          }
          placeholderRows.push(`(${phs.join(',')})`);
        }
        const sql = `INSERT INTO ${fqn(table)} (${colList}) VALUES ${placeholderRows.join(',')}${conflictClause}`;
        const r = await c.query(sql, params);
        total += r.rowCount ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    } finally { c.release(); }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: '表没有主键，无法精确定位行' };
    try {
      const p = await getDbPool(name, db);
      const setCols = Object.keys(changes);
      let idx = 1;
      const setPart = setCols.map((c) => `${pgIdent(c)} = $${idx++}`).join(', ');
      const wherePart = pkColumns.map((c) => `${pgIdent(c)} = $${idx++}`).join(' AND ');
      const sql = `UPDATE ${fqn(table)} SET ${setPart} WHERE ${wherePart}`;
      const params = [...setCols.map((c) => changes[c]), ...pkColumns.map((c) => pkValues[c])];
      const r = await p.query(sql, params);
      return { ok: true, affectedRows: r.rowCount ?? 0 };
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
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const placeholders = vals.map((_, i) => `$${i + 1}`).join(',');
        const r = await p.query(`DELETE FROM ${fqn(table)} WHERE ${pgIdent(col)} IN (${placeholders})`, vals);
        total = r.rowCount ?? 0;
      } else {
        for (const pkv of pkValuesList) {
          let idx = 1;
          const wherePart = pkColumns.map((c) => `${pgIdent(c)} = $${idx++}`).join(' AND ');
          const r = await p.query(
            `DELETE FROM ${fqn(table)} WHERE ${wherePart}`,
            pkColumns.map((c) => pkv[c])
          );
          total += r.rowCount ?? 0;
        }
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
      const colList = cols.map(pgIdent).join(',');
      const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
      const sql = `INSERT INTO ${fqn(table)} (${colList}) VALUES (${placeholders}) RETURNING *`;
      const r = await p.query(sql, cols.map((c) => row[c]));
      return {
        ok: true,
        affectedRows: r.rowCount ?? 0,
        // RETURNING * 拿到完整行，便于 UI 用主键回填
        insertedId: r.rows[0]
      };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message };
    }
  },

  async alterDatabase(_name, _db, _charset, _collation) {
    // ALTER DATABASE 不能改 ENCODING / LC_COLLATE，只能新建库时指定。
    return { ok: false, error: 'PostgreSQL 不支持修改库级字符集（需要重建库）' };
  },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const p = await getDbPool(name, db);
      const { schema } = splitFqn(srcTable);
      // 新表保留在源 schema 下
      const dstFqn = `${pgIdent(schema)}.${pgIdent(newTable)}`;
      // 1) 用 INCLUDING ALL 复制结构（含索引、约束、默认值、注释、统计目标）
      await p.query(`CREATE TABLE ${dstFqn} (LIKE ${fqn(srcTable)} INCLUDING ALL)`);
      // 2) 数据
      if (includeData) {
        await p.query(`INSERT INTO ${dstFqn} SELECT * FROM ${fqn(srcTable)}`);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      const p = await getDbPool(name, db);
      await p.query(`ALTER TABLE ${fqn(oldName)} RENAME TO ${pgIdent(newName)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const p = await getDbPool(name, db);
      const t = fqn(table);
      const lines: string[] = [];
      if (op === 'analyze') {
        await p.query(`ANALYZE ${t}`);
        lines.push(`ANALYZE ${t} 完成`);
        // 顺手统计一下行数 / 估算
        try {
          const r = await p.query<any>(
            `SELECT n_live_tup, n_dead_tup, last_analyze, last_autoanalyze, last_vacuum, last_autovacuum
             FROM pg_stat_user_tables
             WHERE schemaname = $1 AND relname = $2`,
            [splitFqn(table).schema, splitFqn(table).tname]
          );
          const row = r.rows[0];
          if (row) {
            lines.push(`live tuples: ${row.n_live_tup ?? 0}, dead tuples: ${row.n_dead_tup ?? 0}`);
            if (row.last_analyze) lines.push(`last_analyze: ${row.last_analyze}`);
            if (row.last_vacuum) lines.push(`last_vacuum: ${row.last_vacuum}`);
          }
        } catch { /* ignore */ }
      } else if (op === 'optimize') {
        // PG 推荐 VACUUM (ANALYZE)；不能在事务里跑
        const c = await p.connect();
        try {
          await c.query('COMMIT'); // 退出隐式事务
          await c.query(`VACUUM (ANALYZE) ${t}`);
          lines.push(`VACUUM (ANALYZE) ${t} 完成`);
        } finally { c.release(); }
      } else if (op === 'check') {
        // 用 amcheck.bt_index_check 校验所有 B-tree 索引；没有 amcheck 则做 sanity check
        try {
          const idx = await p.query<any>(
            `SELECT i.indexrelid::regclass AS idx
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = $2`,
            [splitFqn(table).schema, splitFqn(table).tname]
          );
          let checked = 0;
          for (const row of idx.rows) {
            try {
              await p.query(`SELECT bt_index_check($1::regclass)`, [String(row.idx)]);
              checked++;
            } catch (e: any) {
              if (/extension/i.test(e?.message ?? '')) {
                // amcheck 扩展未装；改用 SELECT COUNT(*) 做 sanity
                break;
              }
              lines.push(`index ${row.idx} 异常: ${e?.message ?? e}`);
            }
          }
          if (checked > 0) lines.push(`已校验 ${checked} 个索引（amcheck.bt_index_check）`);
          else {
            const r = await p.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM ${t}`);
            lines.push(`SELECT COUNT(*) = ${r.rows[0]?.c ?? 0}（amcheck 未安装，做 sanity 检查）`);
          }
        } catch (e: any) {
          lines.push(`check 失败: ${e?.message ?? e}`);
        }
      } else if (op === 'repair') {
        // PG 没有 REPAIR；REINDEX TABLE 是最接近的"修复"
        await p.query(`REINDEX TABLE ${t}`);
        lines.push(`REINDEX TABLE ${t} 完成`);
      }
      return { ok: true, output: lines.join('\n') };
    } catch (e: any) { return { ok: false, output: '', error: e?.message }; }
  },

  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = [];
    const rows: any[] = [];
    if (!keyword) return { objects, rows };

    const p = await getDbPool(name, db);
    const op = opts.caseSensitive ? 'LIKE' : 'ILIKE';
    const literal = `%${keyword}%`;

    // 1) 对象名搜索（表 / 列 / 视图 / 物化视图 / 函数 / 序列）
    if (opts.searchObjectNames) {
      try {
        const t = await p.query<any>(
          `SELECT schemaname, tablename FROM pg_tables
           WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
             AND tablename ${op} $1`,
          [literal]
        );
        for (const r of t.rows) {
          objects.push({ type: 'table', name: r.tablename, table: displayName(r.schemaname, r.tablename) });
        }
      } catch { /* ignore */ }
      try {
        const c = await p.query<any>(
          `SELECT c.table_schema, c.table_name, c.column_name
           FROM information_schema.columns c
           WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
             AND c.column_name ${op} $1`,
          [literal]
        );
        for (const r of c.rows) {
          objects.push({
            type: 'column',
            name: r.column_name,
            table: displayName(r.table_schema, r.table_name),
            column: r.column_name
          });
        }
      } catch { /* ignore */ }
      try {
        const v = await p.query<any>(
          `SELECT schemaname, viewname FROM pg_views
           WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
             AND viewname ${op} $1`,
          [literal]
        );
        for (const r of v.rows) {
          objects.push({ type: 'view', name: r.viewname, table: displayName(r.schemaname, r.viewname) });
        }
      } catch { /* ignore */ }
      try {
        const f = await p.query<any>(
          `SELECT n.nspname, p.proname FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
             AND p.proname ${op} $1`,
          [literal]
        );
        for (const r of f.rows) {
          objects.push({ type: 'function', name: r.proname });
        }
      } catch { /* ignore */ }
    }

    // 2) 数据搜索：所有 char/varchar/text/json 字段
    if (opts.searchData) {
      try {
        const cols = await p.query<any>(
          `SELECT table_schema, table_name, column_name
           FROM information_schema.columns
           WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
             AND data_type IN ('character varying', 'character', 'text', 'json', 'jsonb', 'uuid', 'name')`
        );
        for (const c of cols.rows) {
          const t = `${pgIdent(c.table_schema)}.${pgIdent(c.table_name)}`;
          const col = pgIdent(c.column_name);
          const isJson = c.data_type === 'json' || c.data_type === 'jsonb';
          try {
            const r = await p.query<any>(
              `SELECT ${col}::text AS v FROM ${t}
               WHERE ${isJson ? `${col}::text` : col} ${op} $1
               LIMIT 50`,
              [literal]
            );
            for (const row of r.rows) {
              rows.push({
                table: displayName(c.table_schema, c.table_name),
                column: c.column_name,
                value: String(row.v ?? '').slice(0, 200)
              });
            }
            if (rows.length >= 1000) break;
          } catch { /* ignore individual */ }
        }
      } catch { /* ignore */ }
    }

    return { objects, rows };
  },

  // =========================================================================
  // 序列
  // =========================================================================

  async listSequences(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.query<any>(
      `SELECT n.nspname AS schema, c.relname AS name,
              s.seqstart AS start_value,
              s.seqincrement AS increment_by,
              s.seqmin AS min_value,
              s.seqmax AS max_value,
              s.seqcache AS cache_size,
              s.seqcycle AS cycle,
              obj_description(c.oid, 'pg_class') AS comment
       FROM pg_sequence s
       JOIN pg_class c ON c.oid = s.seqrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY n.nspname, c.relname`
    );
    // last_value 走单序列查询：SELECT last_value FROM "schema"."seq"，
    // 避免依赖 pg_sequence_last_value 这种版本相关的内部函数
    const out: SequenceMeta[] = [];
    for (const row of r.rows) {
      let lastValue: number | null = null;
      try {
        const lv = await p.query<{ last_value: string }>(
          `SELECT last_value FROM ${pgIdent(row.schema)}.${pgIdent(row.name)}`
        );
        const v = lv.rows[0]?.last_value;
        if (v != null) lastValue = Number(v);
      } catch { /* 序列从未被 nextval 过会报错；忽略 */ }
      out.push({
        name: displayName(row.schema, row.name),
        lastValue,
        minValue: row.min_value == null ? null : Number(row.min_value),
        maxValue: row.max_value == null ? null : Number(row.max_value),
        incrementBy: Number(row.increment_by ?? 1),
        cycleFlag: !!row.cycle,
        cacheSize: Number(row.cache_size ?? 1),
        comment: row.comment ?? ''
      });
    }
    return out;
  },

  async createSequence(name, db, seq, opts = {}) {
    try {
      const p = await getDbPool(name, db);
      const { schema, tname } = splitFqn(seq);
      const parts = [`CREATE SEQUENCE ${pgIdent(schema)}.${pgIdent(tname)}`];
      if (opts.startWith != null) parts.push(`START WITH ${opts.startWith}`);
      if (opts.incrementBy != null) parts.push(`INCREMENT BY ${opts.incrementBy}`);
      if (opts.minValue != null) parts.push(`MINVALUE ${opts.minValue}`);
      if (opts.maxValue != null) parts.push(`MAXVALUE ${opts.maxValue}`);
      if (opts.cache != null) parts.push(`CACHE ${opts.cache}`);
      if (opts.cycle) parts.push('CYCLE');
      await p.query(parts.join(' '));
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropSequence(name, db, seq) {
    try {
      const p = await getDbPool(name, db);
      await p.query(`DROP SEQUENCE ${fqn(seq)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  // =========================================================================
  // 触发器
  // =========================================================================

  async listTriggers(name, db, table) {
    const p = await getDbPool(name, db);
    const params: any[] = [];
    let where = `NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog', 'information_schema')`;
    if (table) {
      const { schema, tname } = splitFqn(table);
      where += ` AND n.nspname = $1 AND c.relname = $2`;
      params.push(schema, tname);
    }
    const r = await p.query<any>(
      `SELECT t.tgname AS name,
              n.nspname AS schema,
              c.relname AS table_name,
              CASE
                WHEN (t.tgtype & 2) = 2 THEN 'BEFORE'
                WHEN (t.tgtype & 64) = 64 THEN 'INSTEAD OF'
                ELSE 'AFTER' END AS timing,
              CASE
                WHEN (t.tgtype & 4) = 4 THEN 'INSERT'
                WHEN (t.tgtype & 8) = 8 THEN 'DELETE'
                WHEN (t.tgtype & 16) = 16 THEN 'UPDATE'
                WHEN (t.tgtype & 32) = 32 THEN 'TRUNCATE'
                ELSE 'OTHER' END AS event,
              pg_get_triggerdef(t.oid, true) AS body,
              t.tgenabled AS enabled
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE ${where}
       ORDER BY n.nspname, c.relname, t.tgname`,
      params
    );
    return r.rows.map((row: any): TriggerMeta => ({
      name: row.name,
      table: displayName(row.schema, row.table_name),
      timing: row.timing,
      event: row.event,
      body: row.body,
      enabled: row.enabled === 'O' || row.enabled === 'A' || row.enabled === 'R'
    }));
  },

  async setTriggerEnabled(name, db, trigger, enabled) {
    try {
      const p = await getDbPool(name, db);
      // 找到触发器所在的表
      const r = await p.query<any>(
        `SELECT n.nspname AS schema, c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [trigger]
      );
      if (!r.rows[0]) return { ok: false, error: `找不到触发器 ${trigger}` };
      const tbl = `${pgIdent(r.rows[0].schema)}.${pgIdent(r.rows[0].table_name)}`;
      await p.query(`ALTER TABLE ${tbl} ${enabled ? 'ENABLE' : 'DISABLE'} TRIGGER ${pgIdent(trigger)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  async dropTrigger(name, db, trigger) {
    try {
      const p = await getDbPool(name, db);
      const r = await p.query<any>(
        `SELECT n.nspname AS schema, c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [trigger]
      );
      if (!r.rows[0]) return { ok: false, error: `找不到触发器 ${trigger}` };
      const tbl = `${pgIdent(r.rows[0].schema)}.${pgIdent(r.rows[0].table_name)}`;
      await p.query(`DROP TRIGGER ${pgIdent(trigger)} ON ${tbl}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  // =========================================================================
  // 物化视图
  // =========================================================================

  async listMaterializedViews(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.query<any>(
      `SELECT schemaname, matviewname AS name, definition,
              ispopulated,
              obj_description((quote_ident(schemaname) || '.' || quote_ident(matviewname))::regclass) AS comment
       FROM pg_matviews
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY schemaname, matviewname`
    );
    return r.rows.map((row: any): MaterializedViewMeta => ({
      name: displayName(row.schemaname, row.name),
      refreshMode: 'ON DEMAND',
      refreshMethod: row.ispopulated ? 'COMPLETE' : 'NOT POPULATED',
      query: row.definition ?? '',
      comment: row.comment ?? ''
    }));
  },

  async refreshMaterializedView(name, db, mv, method) {
    try {
      const p = await getDbPool(name, db);
      const concurrently = method === 'FAST' ? 'CONCURRENTLY ' : '';
      await p.query(`REFRESH MATERIALIZED VIEW ${concurrently}${fqn(mv)}`);
      return { ok: true };
    } catch (e: any) {
      // CONCURRENTLY 要求物化视图存在唯一索引；失败则降级
      if (method === 'FAST' && /unique index/i.test(e?.message ?? '')) {
        try {
          const p = await getDbPool(name, db);
          await p.query(`REFRESH MATERIALIZED VIEW ${fqn(mv)}`);
          return { ok: true };
        } catch (e2: any) { return { ok: false, error: e2?.message }; }
      }
      return { ok: false, error: e?.message };
    }
  },

  async dropMaterializedView(name, db, mv) {
    try {
      const p = await getDbPool(name, db);
      await p.query(`DROP MATERIALIZED VIEW ${fqn(mv)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message }; }
  },

  // =========================================================================
  // 分区表
  // =========================================================================

  async listPartitions(name, db, table) {
    const p = await getDbPool(name, db);
    const { schema, tname } = splitFqn(table);
    // 先看是不是分区父表
    const isPart = await p.query<any>(
      `SELECT pg_get_partkeydef((quote_ident($1) || '.' || quote_ident($2))::regclass) AS def`,
      [schema, tname]
    );
    const partDef = isPart.rows[0]?.def;
    if (!partDef) return [];

    // 取分区类型 (RANGE/LIST/HASH)
    const partType = String(partDef).split(' ')[0];

    const r = await p.query<any>(
      `SELECT child_n.nspname AS child_schema,
              child_c.relname AS child_name,
              pg_get_expr(child_c.relpartbound, child_c.oid) AS bound_expr,
              child_c.reltuples::bigint AS rows,
              ts.spcname AS tablespace
       FROM pg_inherits i
       JOIN pg_class child_c ON child_c.oid = i.inhrelid
       JOIN pg_namespace child_n ON child_n.oid = child_c.relnamespace
       JOIN pg_class parent_c ON parent_c.oid = i.inhparent
       JOIN pg_namespace parent_n ON parent_n.oid = parent_c.relnamespace
       LEFT JOIN pg_tablespace ts ON ts.oid = child_c.reltablespace
       WHERE parent_n.nspname = $1 AND parent_c.relname = $2
       ORDER BY child_c.relname`,
      [schema, tname]
    );
    return r.rows.map((row: any): PartitionMeta => ({
      name: displayName(row.child_schema, row.child_name),
      partitionType: partType,
      highValue: row.bound_expr ?? '',
      rows: Number(row.rows ?? 0),
      tablespace: row.tablespace ?? undefined
    }));
  },

  // =========================================================================
  // 会话
  // =========================================================================

  async listSessions(name) {
    const p = getPool(name);
    const r = await p.query(
      `SELECT pid, usename, client_addr, datname, state, query,
              EXTRACT(EPOCH FROM (now() - backend_start))::int AS duration
       FROM pg_stat_activity
       WHERE pid <> pg_backend_pid()
       ORDER BY pid`
    );
    return (r.rows as any[]).map((row) => ({
      id: row.pid,
      user: row.usename ?? '',
      host: row.client_addr ? String(row.client_addr) : '',
      db: row.datname ?? '',
      command: row.state ?? '',
      state: row.state ?? '',
      durationSec: Number(row.duration ?? 0),
      sql: row.query ?? ''
    }));
  },

  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: '无效的会话 PID' };
      const p = getPool(name);
      await p.query(`SELECT pg_terminate_backend($1)`, [id]);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  // =========================================================================
  // 监控：变量 + 状态
  // =========================================================================

  async serverStats(name) {
    const p = getPool(name);
    // pg_settings 当作"变量"，pg_stat_database / pg_stat_bgwriter 当作"状态"
    const settings = await p.query(
      `SELECT name, setting AS value, category FROM pg_settings ORDER BY category, name`
    );
    const variables = (settings.rows ?? []).map((r: any) => ({
      name: String(r.name ?? ''),
      value: r.value === null || r.value === undefined ? '' : String(r.value),
      group: r.category ? String(r.category) : 'General'
    }));

    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const dbStat = await p.query(
        `SELECT datname, numbackends, xact_commit, xact_rollback,
                blks_read, blks_hit, tup_returned, tup_fetched,
                tup_inserted, tup_updated, tup_deleted, conflicts, deadlocks
         FROM pg_stat_database WHERE datname IS NOT NULL
         ORDER BY datname`
      );
      for (const r of dbStat.rows ?? []) {
        const dbName = String((r as any).datname ?? '');
        for (const [k, v] of Object.entries(r as any)) {
          if (k === 'datname') continue;
          status.push({ name: `${dbName}.${k}`, value: v == null ? '' : String(v), group: `Database: ${dbName}` });
        }
      }
    } catch { /* ignore */ }
    try {
      const bg = await p.query(`SELECT * FROM pg_stat_bgwriter`);
      for (const r of bg.rows ?? []) {
        for (const [k, v] of Object.entries(r as any)) {
          status.push({ name: k, value: v == null ? '' : String(v), group: 'BgWriter' });
        }
      }
    } catch { /* ignore */ }
    try {
      const act = await p.query(
        `SELECT state, COUNT(*) AS c FROM pg_stat_activity GROUP BY state`
      );
      for (const r of act.rows ?? []) {
        status.push({ name: `activity.${(r as any).state ?? 'idle'}`, value: String((r as any).c ?? 0), group: 'Activity' });
      }
    } catch { /* ignore */ }
    try {
      const v = await p.query<{ ver: string }>(`SELECT version() AS ver`);
      if (v.rows[0]?.ver) status.push({ name: 'version', value: v.rows[0].ver, group: 'General' });
    } catch { /* ignore */ }
    try {
      const u = await p.query<{ ts: string }>(`SELECT to_char(now() - pg_postmaster_start_time(), 'DDDD" days "HH24:MI:SS') AS ts`);
      if (u.rows[0]?.ts) status.push({ name: 'uptime', value: String(u.rows[0].ts), group: 'General' });
    } catch { /* ignore */ }

    return { variables, status };
  },

  // =========================================================================
  // 用户 / 角色管理
  // =========================================================================

  async listUsers(name) {
    const p = getPool(name);
    const r = await p.query(
      `SELECT rolname AS user, rolcanlogin AS can_login, rolsuper AS superuser,
              rolvaliduntil AS expires, rolcreatedb AS createdb, rolcreaterole AS createrole
       FROM pg_roles ORDER BY rolname`
    );
    return (r.rows ?? []).map((row: any): DbUserInfo => ({
      user: String(row.user ?? ''),
      plugin: row.can_login ? 'LOGIN' : 'NOLOGIN',
      expires: row.expires ? new Date(row.expires).toISOString() : '',
      superuser: !!row.superuser,
      // PostgreSQL 没有 host / locked 概念
      locked: false,
      comment: [
        row.superuser ? 'SUPERUSER' : '',
        row.createdb ? 'CREATEDB' : '',
        row.createrole ? 'CREATEROLE' : ''
      ].filter(Boolean).join(', ')
    }));
  },

  async createUser(name, opts) {
    const p = getPool(name);
    try {
      const ident = pgIdent(opts.user);
      const parts: string[] = [];
      parts.push(`CREATE ROLE ${ident}`);
      const attrs: string[] = ['LOGIN'];
      if (opts.superuser) attrs.push('SUPERUSER', 'CREATEDB', 'CREATEROLE');
      else attrs.push('CREATEDB'); // 默认给 CREATEDB，更接近"普通用户"语义
      if (opts.password) attrs.push(`PASSWORD ${pgQuote(opts.password)}`);
      parts.push(attrs.join(' '));
      await p.query(parts.join(' '));
      if (opts.defaultDb) {
        await p.query(`GRANT ALL ON DATABASE ${pgIdent(opts.defaultDb)} TO ${ident}`);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      // 用户可能持有对象、被授权等；先尽量 reassign / drop owned，再 DROP ROLE。
      const p = getPool(name);
      try { await p.query(`REASSIGN OWNED BY ${pgIdent(user)} TO CURRENT_USER`); } catch { /* ignore */ }
      try { await p.query(`DROP OWNED BY ${pgIdent(user)} CASCADE`); } catch { /* ignore */ }
      await p.query(`DROP ROLE ${pgIdent(user)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      await getPool(name).query(`ALTER ROLE ${pgIdent(user)} PASSWORD ${pgQuote(password)}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    try {
      // PostgreSQL 没有 LOCK，但可以禁用登录
      await getPool(name).query(`ALTER ROLE ${pgIdent(user)} ${locked ? 'NOLOGIN' : 'LOGIN'}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    const p = getPool(name);
    const out: string[] = [];
    try {
      const r1 = await p.query(
        `SELECT datname FROM pg_database
         WHERE has_database_privilege($1, datname, 'CONNECT')
           AND NOT datistemplate
         ORDER BY datname`,
        [user]
      );
      for (const r of r1.rows ?? []) {
        out.push(`CONNECT ON DATABASE ${(r as any).datname}`);
      }
    } catch { /* ignore */ }
    try {
      const r2 = await p.query(
        `SELECT privilege_type, table_schema, table_name
         FROM information_schema.role_table_grants
         WHERE grantee = $1
           AND table_schema NOT IN ('pg_catalog', 'information_schema')
         ORDER BY table_schema, table_name, privilege_type`,
        [user]
      );
      for (const r of r2.rows ?? []) {
        const row = r as any;
        out.push(`${row.privilege_type} ON ${row.table_schema}.${row.table_name}`);
      }
    } catch { /* ignore */ }
    try {
      const r3 = await p.query(
        `SELECT rolname FROM pg_roles
         WHERE oid IN (
           SELECT roleid FROM pg_auth_members
           WHERE member = (SELECT oid FROM pg_roles WHERE rolname = $1)
         )`,
        [user]
      );
      for (const r of r3.rows ?? []) {
        out.push(`MEMBER OF ROLE ${(r as any).rolname}`);
      }
    } catch { /* ignore */ }
    try {
      const r4 = await p.query(`SELECT rolsuper FROM pg_roles WHERE rolname = $1`, [user]);
      if ((r4.rows[0] as any)?.rolsuper) out.push('SUPERUSER');
    } catch { /* ignore */ }
    return out;
  },

  async grantPrivileges(name, change) {
    try {
      const sql = pgGrantStmt(change, 'GRANT');
      await getPool(name).query(sql);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    try {
      const sql = pgGrantStmt(change, 'REVOKE');
      await getPool(name).query(sql);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

function pgGrantStmt(change: import('./types').PrivilegeChange, op: 'GRANT' | 'REVOKE'): string {
  const privs = change.privileges === 'ALL'
    ? 'ALL PRIVILEGES'
    : (change.privileges as string[]).map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, '')).join(', ');
  if (!privs) throw new Error('权限列表为空');
  let target: string;
  if (change.table) {
    const { schema, tname } = splitFqn(change.table);
    target = `TABLE ${pgIdent(schema)}.${pgIdent(tname)}`;
  } else if (change.db) {
    target = `DATABASE ${pgIdent(change.db)}`;
  } else {
    target = 'DATABASE postgres';
  }
  const userIdent = pgIdent(change.user);
  if (op === 'GRANT') {
    const grantOpt = change.withGrantOption ? ' WITH GRANT OPTION' : '';
    return `GRANT ${privs} ON ${target} TO ${userIdent}${grantOpt}`;
  }
  return `REVOKE ${change.withGrantOption ? 'GRANT OPTION FOR ' : ''}${privs} ON ${target} FROM ${userIdent}`;
}

export async function closeAllPostgres(): Promise<void> {
  for (const [n, p] of pools.entries()) {
    try { await p.end(); } catch { /* ignore */ }
    pools.delete(n);
  }
  for (const [k, p] of dbPools.entries()) {
    try { await p.end(); } catch { /* ignore */ }
    dbPools.delete(k);
  }
  configs.clear();
  runningQueries.clear();
}
