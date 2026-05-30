/**
 * Elasticsearch 驱动 - 通过官方 @elastic/elasticsearch（HTTP/HTTPS REST 协议）接入。
 *
 * 概念映射：
 *   "数据库"   = 一组索引；本驱动用两个虚拟库:
 *                  default → 用户索引（不以 "." 开头）
 *                  system  → 系统/隐藏索引（以 "." 开头）
 *   "表"       = 索引（index），含数据流（data stream）背后的 backing index
 *   "视图"     = 别名（alias）
 *   "列"       = 索引 mapping 中的顶层字段（嵌套字段会以 "a.b" 这种点分形式列出）
 *   "DDL"      = PUT /index { settings, mappings } 的 REST 等价脚本
 *
 * SQL 入口（execute / executeScript）支持 4 种语法：
 *   1. JSON DSL:           { "query": { "match_all": {} } }   → 走 _search（需要在 db 隐式上下文里有索引或在 sql 里写 from）
 *   2. REST 风格:          GET /idx/_search\n{...}            → 透传到底层 transport.request
 *   3. ES SQL:             SELECT * FROM idx WHERE ...        → 走 _sql/translate + _sql
 *   4. 单行命令:           PING / CLUSTER HEALTH / ALIASES …  → 内部映射到 client 对应方法
 *
 * 行编辑约定：
 *   每行 row 暴露三个虚拟列：_id / _index / _score（_score 只读），
 *   其余列是 mapping 中识别出的字段。更新时按 _id 调用 update API，
 *   不带 _id 的 insertRow 让 ES 自动生成 doc id。
 */

import {
  ConnectionConfig, ColumnMeta, IndexMeta, TableMeta,
  ExecuteResult, ScriptResult, DbDriver, ServerKV
} from './types';

// 懒加载，避免 vite 在主进程之外 bundle
let esLib: any = null;
function getEs(): any {
  if (!esLib) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    esLib = require('@elastic/elasticsearch');
  }
  return esLib;
}

// =============================================================================
// 客户端 / 配置 / 取消槽位
// =============================================================================

interface ClientHandle {
  client: any;
  cfg: ConnectionConfig;
}

const clients = new Map<string, ClientHandle>();
/** queryId -> AbortController（用于 cancelQuery） */
const runningQueries = new Map<string, { connName: string; abort: AbortController; taskId?: string }>();

const VIRTUAL_DBS = ['default', 'system'] as const;
type VirtualDb = typeof VIRTUAL_DBS[number];
const isSystemBucket = (db: string) => db === 'system' || db === '_system';

function getHandle(name: string): ClientHandle {
  const h = clients.get(name);
  if (!h) throw new Error(`连接 "${name}" 未打开`);
  return h;
}
function getClient(name: string): any { return getHandle(name).client; }

function buildClientOptions(cfg: ConnectionConfig): any {
  const useHttps = !!(cfg.ssl?.enabled || cfg.http?.https);
  const port = cfg.port || 9200;
  const protocol = useHttps ? 'https' : 'http';
  const prefix = cfg.http?.pathPrefix ?? '';
  const node = `${protocol}://${cfg.host}:${port}${prefix}`;

  const opts: any = {
    node,
    requestTimeout: 30000,
    sniffOnStart: false,
    headers: { ...(cfg.http?.headers ?? {}) }
  };

  if (cfg.user) {
    opts.auth = { username: cfg.user, password: cfg.password ?? '' };
  } else if (cfg.password) {
    // 兜底：把 password 当作 apiKey
    opts.auth = { apiKey: cfg.password };
  }

  if (useHttps) {
    const tls: any = {};
    if (cfg.ssl) {
      if (typeof cfg.ssl.ca === 'string' && cfg.ssl.ca.trim()) {
        tls.ca = /-----BEGIN/.test(cfg.ssl.ca) ? cfg.ssl.ca : undefined;
      }
      if (typeof cfg.ssl.cert === 'string' && cfg.ssl.cert.trim()) {
        tls.cert = /-----BEGIN/.test(cfg.ssl.cert) ? cfg.ssl.cert : undefined;
      }
      if (typeof cfg.ssl.key === 'string' && cfg.ssl.key.trim()) {
        tls.key = /-----BEGIN/.test(cfg.ssl.key) ? cfg.ssl.key : undefined;
      }
      tls.rejectUnauthorized = cfg.ssl.rejectUnauthorized !== false;
      if (cfg.ssl.servername) tls.servername = cfg.ssl.servername;
    } else {
      tls.rejectUnauthorized = true;
    }
    opts.tls = tls;
  }
  return opts;
}

function buildClient(cfg: ConnectionConfig): any {
  const { Client } = getEs();
  return new Client(buildClientOptions(cfg));
}

// =============================================================================
// JSON / REST 解析
// =============================================================================

/**
 * 简单的 REST 命令解析器：
 *   GET /idx/_search { "query": ... }
 *   POST /_aliases { ... }
 *
 * 第一行是 "VERB PATH"，紧跟着可选的 JSON body（多行）。
 */
export function parseRestCommand(cmd: string): { method: string; path: string; body?: any } | null {
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length === 0) return null;
  const m = /^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+(\/[^\s]*)\s*$/i.exec(lines[0]);
  if (!m) return null;
  const method = m[1].toUpperCase();
  const path = m[2];
  const rest = lines.slice(1).join('\n').trim();
  let body: any = undefined;
  if (rest) {
    try { body = JSON.parse(rest); }
    catch (e: any) { throw new Error(`REST body 不是合法 JSON: ${e?.message ?? e}`); }
  }
  return { method, path, body };
}

/** 是否疑似 ES SQL（以 SELECT/SHOW/DESC 开头） */
export function looksLikeSql(cmd: string): boolean {
  return /^\s*(SELECT|SHOW\s+TABLES|SHOW\s+COLUMNS|SHOW\s+FUNCTIONS|DESCRIBE|DESC)\b/i.test(cmd);
}

/** 是否疑似纯 JSON DSL */
export function looksLikeJsonDsl(cmd: string): boolean {
  const t = cmd.trim();
  return t.startsWith('{') || t.startsWith('[');
}

/** 拆分多个命令：用空行 + REST 头 / SQL 关键字作为分隔点 */
export function splitEsScript(text: string): string[] {
  const out: string[] = [];
  const lines = text.split(/\r?\n/);
  let buf: string[] = [];
  const flush = () => {
    const piece = buf.join('\n').trim();
    if (piece) out.push(piece);
    buf = [];
  };
  for (const line of lines) {
    if (/^\s*$/.test(line) && buf.length > 0) {
      flush();
      continue;
    }
    if (/^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i.test(line) && buf.length > 0) {
      flush();
    }
    buf.push(line);
  }
  flush();
  return out;
}

// =============================================================================
// 序列化 / 字段推断
// =============================================================================

/** 把 _source 文档摊平成 row：保留 _id / _index / _score 元字段 */
function hitToRow(hit: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  out._id = hit?._id ?? null;
  out._index = hit?._index ?? null;
  out._score = hit?._score ?? null;
  const src = hit?._source ?? {};
  if (src && typeof src === 'object') {
    for (const [k, v] of Object.entries(src)) {
      if (k === '_id' || k === '_index' || k === '_score') continue; // 防冲突
      out[k] = serializeEsValue(v);
    }
  }
  return out;
}

function serializeEsValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return `0x${v.toString('hex').toUpperCase()}`;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v) || (typeof v === 'object' && v !== null)) {
    try { return JSON.stringify(v); } catch { return String(v); }
  }
  return v;
}

/** 把 mapping 摊平成 columns: { "user.name": "keyword" } */
export function flattenMapping(properties: Record<string, any>, prefix = ''): { name: string; type: string; nullable: boolean }[] {
  const out: { name: string; type: string; nullable: boolean }[] = [];
  if (!properties || typeof properties !== 'object') return out;
  for (const [name, def] of Object.entries(properties)) {
    const full = prefix ? `${prefix}.${name}` : name;
    const d: any = def;
    if (d?.properties) {
      out.push(...flattenMapping(d.properties, full));
    } else if (d?.fields) {
      // multi-field：父字段类型 + 子字段
      out.push({ name: full, type: d.type || 'object', nullable: true });
      out.push(...flattenMapping(d.fields, full));
    } else {
      out.push({ name: full, type: d?.type || 'object', nullable: true });
    }
  }
  return out;
}

/** 把行编辑里收到的字符串值还原为 ES 可接受的类型（最大努力） */
function reviveValue(v: unknown, fieldType?: string): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (s === '') return null;
  // 字段类型已知时优先按类型解析
  if (fieldType) {
    const ft = fieldType.toLowerCase();
    if (['integer', 'long', 'short', 'byte', 'unsigned_long'].includes(ft)) {
      const n = Number(s); return Number.isFinite(n) ? n : v;
    }
    if (['float', 'double', 'half_float', 'scaled_float'].includes(ft)) {
      const n = Number(s); return Number.isFinite(n) ? n : v;
    }
    if (ft === 'boolean') {
      if (/^(true|1|yes)$/i.test(s)) return true;
      if (/^(false|0|no)$/i.test(s)) return false;
      return v;
    }
    if (ft === 'date') {
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? s : d.toISOString();
    }
  }
  // 通用启发：JSON / 数字 / 布尔
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  if (/^-?\d+$/.test(s)) { const n = Number(s); if (Number.isFinite(n)) return n; }
  if (/^-?\d+\.\d+$/.test(s)) { const n = Number(s); if (Number.isFinite(n)) return n; }
  if (s.startsWith('{') || s.startsWith('[')) {
    try { return JSON.parse(s); } catch { /* fall through */ }
  }
  return v;
}

/** 把整行（去掉 _id/_index/_score）revive；如果给了 mapping fieldTypes 会按字段还原 */
function reviveRow(row: Record<string, unknown>, fieldTypes?: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || k === '_index' || k === '_score') continue;
    out[k] = reviveValue(v, fieldTypes?.[k]);
  }
  return out;
}

// =============================================================================
// 索引名称 / 桶过滤
// =============================================================================

function inBucket(indexName: string, db: string): boolean {
  const isSys = indexName.startsWith('.');
  return isSystemBucket(db) ? isSys : !isSys;
}

function getCfg(name: string): ConnectionConfig {
  return getHandle(name).cfg;
}

// =============================================================================
// 驱动实现
// =============================================================================

export const ElasticsearchDriver: DbDriver = {
  type: 'Elasticsearch',

  async test(cfg) {
    let c: any = null;
    try {
      c = buildClient(cfg);
      await c.ping();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    } finally {
      if (c) { try { await c.close(); } catch { /* ignore */ } }
    }
  },

  async open(cfg) {
    if (clients.has(cfg.name)) return { ok: true };
    try {
      const client = buildClient(cfg);
      await client.ping();
      clients.set(cfg.name, { client, cfg });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const h = clients.get(name);
    if (h) {
      try { await h.client.close(); } catch { /* ignore */ }
      clients.delete(name);
    }
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) {
        try { info.abort.abort(); } catch { /* ignore */ }
        runningQueries.delete(qid);
      }
    }
  },

  async listDatabases(_name) {
    // 两个虚拟库：default（用户索引）、system（隐藏索引）
    return [...VIRTUAL_DBS];
  },

  async listTables(name, db) {
    const c = getClient(name);
    try {
      const r: any = await c.cat.indices({ format: 'json', expand_wildcards: 'all', bytes: 'b', h: 'index,docs.count,store.size,health,status,pri,rep,creation.date.string' });
      const arr: any[] = Array.isArray(r) ? r : (r?.body ?? []);
      const out: TableMeta[] = [];
      for (const it of arr) {
        const indexName = String(it.index ?? '');
        if (!indexName) continue;
        if (!inBucket(indexName, db)) continue;
        out.push({
          name: indexName,
          rows: Number(it['docs.count'] ?? 0),
          engine: `Elasticsearch · ${it.health ?? '?'}/${it.status ?? '?'}`,
          comment: `pri=${it.pri ?? '?'} rep=${it.rep ?? '?'} size=${formatBytes(Number(it['store.size'] ?? 0))}`,
          createdAt: it['creation.date.string'] ?? undefined
        });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    } catch (e: any) {
      throw new Error(`列出索引失败: ${e?.message ?? e}`);
    }
  },

  async listViews(name, db) {
    const c = getClient(name);
    try {
      const r: any = await c.cat.aliases({ format: 'json', expand_wildcards: 'all', h: 'alias,index' });
      const arr: any[] = Array.isArray(r) ? r : (r?.body ?? []);
      const aliases = new Set<string>();
      for (const it of arr) {
        const alias = String(it.alias ?? '');
        const target = String(it.index ?? '');
        if (!alias) continue;
        if (!target) continue;
        if (!inBucket(target, db)) continue;
        aliases.add(alias);
      }
      return Array.from(aliases).sort();
    } catch { return []; }
  },

  async listFunctions() { return { functions: [], procedures: [] }; },
  async listSequences() { return []; },
  async listMaterializedViews() { return []; },
  async listSynonyms() { return []; },
  async listPartitions(name, _db, table) {
    // 用 shards 信息当"分区"
    const c = getClient(name);
    try {
      const r: any = await c.cat.shards({ index: table, format: 'json', bytes: 'b', h: 'shard,prirep,state,docs,store,node' });
      const arr: any[] = Array.isArray(r) ? r : (r?.body ?? []);
      return arr.map((s: any) => ({
        name: `shard-${s.shard}-${s.prirep}`,
        partitionType: 'SHARD',
        highValue: `${s.prirep === 'p' ? '主' : '副'} @ ${s.node ?? ''}`,
        rows: Number(s.docs ?? 0),
        tablespace: s.state
      }));
    } catch { return []; }
  },

  async listTriggers() { return []; },
  async setTriggerEnabled() { return { ok: false, error: 'Elasticsearch 不支持触发器' }; },
  async dropTrigger() { return { ok: false, error: 'Elasticsearch 不支持触发器' }; },
  async refreshMaterializedView() { return { ok: false, error: 'Elasticsearch 不支持物化视图' }; },
  async dropMaterializedView() { return { ok: false, error: 'Elasticsearch 不支持物化视图' }; },
  async createSequence() { return { ok: false, error: 'Elasticsearch 不支持序列' }; },
  async dropSequence() { return { ok: false, error: 'Elasticsearch 不支持序列' }; },

  async getTableColumns(name, _db, table) {
    const c = getClient(name);
    try {
      const r: any = await c.indices.getMapping({ index: table });
      const body: any = r?.body ?? r;
      const idxKey = Object.keys(body)[0];
      const props = body?.[idxKey]?.mappings?.properties ?? {};
      const flat = flattenMapping(props);

      // 顶层元字段：_id 是主键
      const cols: ColumnMeta[] = [
        { name: '_id', type: 'keyword', nullable: false, pk: true, comment: '文档主键（_id 元字段）' },
        { name: '_index', type: 'keyword', nullable: false, pk: false, comment: '索引名（元字段，只读）' },
        { name: '_score', type: 'float', nullable: true, pk: false, comment: '检索得分（只读）' }
      ];
      for (const f of flat) {
        cols.push({
          name: f.name, type: f.type, nullable: true, pk: false,
          comment: f.name.includes('.') ? '嵌套字段' : ''
        });
      }
      return cols;
    } catch (e: any) {
      throw new Error(`读取 mapping 失败: ${e?.message ?? e}`);
    }
  },

  async getTableIndexes(name, _db, table) {
    const c = getClient(name);
    try {
      const out: IndexMeta[] = [];
      // 默认有一个隐式 PK 索引（_id）
      out.push({ name: '_id', type: 'BTREE', method: 'BTREE', columns: ['_id'], unique: true, comment: 'Elasticsearch 主键（_id）' });

      // 把启用了 doc_values / index 的字段视作"二级索引"
      const r: any = await c.indices.getMapping({ index: table });
      const body: any = r?.body ?? r;
      const idxKey = Object.keys(body)[0];
      const props = body?.[idxKey]?.mappings?.properties ?? {};
      const flat = flattenMapping(props);
      for (const f of flat) {
        const t = f.type.toLowerCase();
        let kind = 'INVERTED';
        if (t === 'keyword' || t === 'numeric' || t === 'long' || t === 'integer' || t === 'date') kind = 'BTREE';
        if (t === 'text') kind = 'INVERTED';
        if (t === 'geo_point' || t === 'geo_shape') kind = 'GEO';
        if (t === 'dense_vector' || t === 'sparse_vector') kind = 'VECTOR';
        out.push({
          name: `idx_${f.name.replace(/\./g, '_')}`,
          type: kind,
          method: kind,
          columns: [f.name],
          unique: false,
          comment: `field type=${f.type}`
        });
      }
      return out;
    } catch { return []; }
  },

  async getTableForeignKeys() { return []; },

  async getTableData(name, _db, table, page, pageSize) {
    const c = getClient(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    // ES 的 from+size 上限默认 10000，超出建议用 search_after
    const safeFrom = Math.min(offset, 10000 - pageSize);
    if (offset > 10000 - pageSize) {
      // 退化策略：用 PIT + search_after 取窗口外数据
      return await pagedWithSearchAfter(c, table, offset, pageSize);
    }
    try {
      const r: any = await c.search({
        index: table,
        from: safeFrom,
        size: pageSize,
        track_total_hits: true,
        sort: [{ _doc: 'asc' as any }]
      });
      const body: any = r?.body ?? r;
      const total = typeof body.hits?.total === 'number' ? body.hits.total : (body.hits?.total?.value ?? 0);
      const rows = (body.hits?.hits ?? []).map(hitToRow);
      return { rows, total };
    } catch (e: any) {
      throw new Error(`检索失败: ${e?.message ?? e}`);
    }
  },

  async getAllTableData(name, _db, table) {
    const c = getClient(name);
    return await scanAllDocs(c, table, 5000);
  },

  // ===== 命令 / 脚本 =====

  async execute(name, command, db) {
    return await runEsCommand(name, command, db);
  },

  async executeScript(name, sql, db) {
    const stmts = splitEsScript(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await runEsCommand(name, stmt, db);
        if (r.error) {
          results.push({ sql: stmt, ok: false, error: r.error });
          totalFail++;
        } else {
          results.push({ sql: stmt, ok: true, rowCount: r.rows?.length ?? 0, affectedRows: r.affectedRows });
          totalOk++;
        }
      } catch (e: any) {
        results.push({ sql: stmt, ok: false, error: e?.message ?? String(e) });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail } as ScriptResult;
  },

  async executeCancellable(name, sql, db, queryId) {
    const abort = new AbortController();
    runningQueries.set(queryId, { connName: name, abort });
    try {
      return await runEsCommand(name, sql, db, abort.signal);
    } finally {
      runningQueries.delete(queryId);
    }
  },

  async cancelQuery(name, queryId) {
    const info = runningQueries.get(queryId);
    if (!info) return { ok: false, error: '查询已结束或不存在' };
    try {
      info.abort.abort();
      // 同时尝试取消远端 task
      if (info.taskId) {
        try { await getClient(name).tasks.cancel({ task_id: info.taskId } as any); } catch { /* ignore */ }
      }
      runningQueries.delete(queryId);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async getCreateTableDDL(name, _db, table) {
    return await buildIndexDDL(name, table);
  },

  async getObjectDDL(name, _db, kind, objName) {
    if (kind === 'TABLE' || kind === 'VIEW' || kind === 'MATERIALIZED_VIEW') {
      return await buildIndexDDL(name, objName);
    }
    return `// Elasticsearch 不支持对象类型: ${kind}`;
  },

  async createDatabase(_name, _db) {
    return { ok: false, error: 'Elasticsearch 没有"数据库"概念。请通过 PUT /<index> 或 CREATE TABLE 来创建索引。' };
  },

  async dropDatabase(_name, _db) {
    return { ok: false, error: 'Elasticsearch 没有"数据库"概念，无法删除虚拟分组。请逐个删除索引。' };
  },

  async dropTable(name, _db, table) {
    try {
      await getClient(name).indices.delete({ index: table });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async truncateTable(name, _db, table) {
    try {
      await getClient(name).deleteByQuery({
        index: table,
        refresh: true,
        wait_for_completion: true,
        body: { query: { match_all: {} } }
      } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...(options ?? {}) };
    const c = getClient(name);
    const tables = await ElasticsearchDriver.listTables(name, db);
    const lines: string[] = [];
    lines.push(`// Navicat Elasticsearch 导出 (REST/NDJSON 风格脚本)`);
    lines.push(`// Bucket: ${db}`);
    lines.push(`// Generated: ${new Date().toISOString()}`);
    lines.push(`// 用法: 把 GET/PUT/POST 行直接粘进 Kibana DevTools，或用 curl/_bulk 重放`);
    lines.push('');

    for (const t of tables) {
      lines.push(`// ===== Index: ${t.name} =====`);
      if (opts.addDropTable) {
        lines.push(`DELETE /${t.name}`);
        lines.push('');
      }
      if (opts.includeStructure) {
        const ddl = await buildIndexDDL(name, t.name);
        lines.push(ddl);
        lines.push('');
      }
      if (opts.includeData) {
        try {
          const docs = await scanAllDocs(c, t.name, 5000);
          if (docs.length > 0) {
            lines.push(`// ----- Bulk insert (${docs.length} docs) -----`);
            lines.push(`POST /${t.name}/_bulk`);
            for (const d of docs) {
              const id = (d as any)._id;
              const body = { ...(d as any) };
              delete body._id; delete body._index; delete body._score;
              const meta = id ? { index: { _id: id } } : { index: {} };
              lines.push(JSON.stringify(meta));
              lines.push(JSON.stringify(body));
            }
            lines.push('');
          } else {
            lines.push(`// (空索引 ${t.name})`);
            lines.push('');
          }
        } catch (e: any) {
          lines.push(`// 导出数据失败: ${e?.message ?? e}`);
          lines.push('');
        }
      }
    }
    return lines.join('\n');
  },

  async bulkInsert(name, _db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      if (mode === 'replace') {
        await c.deleteByQuery({ index: table, refresh: true, body: { query: { match_all: {} } } } as any);
      }

      // 先获取 mapping 用于字段类型还原
      let fieldTypes: Record<string, string> = {};
      try {
        const m: any = await c.indices.getMapping({ index: table });
        const body: any = m?.body ?? m;
        const props = body?.[Object.keys(body)[0]]?.mappings?.properties ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch { /* ignore */ }

      const operations: any[] = [];
      for (const r of rows) {
        const id = (r as any)._id;
        const doc: Record<string, unknown> = {};
        for (const col of columns) {
          if (col === '_id' || col === '_index' || col === '_score') continue;
          if (r[col] === undefined) continue;
          doc[col] = reviveValue(r[col], fieldTypes[col]);
        }
        if (mode === 'update' && id != null && id !== '') {
          operations.push({ update: { _index: table, _id: String(id) } });
          operations.push({ doc, doc_as_upsert: true });
        } else if (id != null && id !== '') {
          operations.push({ index: { _index: table, _id: String(id) } });
          operations.push(doc);
        } else {
          operations.push({ index: { _index: table } });
          operations.push(doc);
        }
      }
      const r: any = await c.bulk({ refresh: 'wait_for', operations } as any);
      const body: any = r?.body ?? r;
      const items: any[] = body?.items ?? [];
      let affected = 0;
      let firstError: string | undefined;
      for (const it of items) {
        const op = it.index || it.update || it.create || it.delete;
        if (op?.error) {
          firstError ||= `${op.error?.type ?? 'error'}: ${op.error?.reason ?? ''}`;
        } else if (op?.result) {
          affected++;
        }
      }
      if (firstError && affected === 0) {
        return { ok: false, affectedRows: 0, error: firstError };
      }
      return { ok: true, affectedRows: affected };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async updateRow(name, _db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      const id = resolveId(pkColumns, pkValues);
      if (id == null || id === '') {
        return { ok: false, affectedRows: 0, error: '缺少 _id（主键），无法定位文档' };
      }

      // 取 mapping 用于字段类型还原
      let fieldTypes: Record<string, string> = {};
      try {
        const m: any = await c.indices.getMapping({ index: table });
        const body: any = m?.body ?? m;
        const props = body?.[Object.keys(body)[0]]?.mappings?.properties ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch { /* ignore */ }

      const safeChanges = { ...changes };
      delete (safeChanges as any)._id;
      delete (safeChanges as any)._index;
      delete (safeChanges as any)._score;
      const revived = reviveRow(safeChanges, fieldTypes);

      const r: any = await c.update({
        index: table,
        id: String(id),
        refresh: 'wait_for',
        body: { doc: revived }
      } as any);
      const body: any = r?.body ?? r;
      if (body?.result === 'updated' || body?.result === 'noop') {
        return { ok: true, affectedRows: body.result === 'updated' ? 1 : 0 };
      }
      return { ok: true, affectedRows: 1 };
    } catch (e: any) {
      const msg = e?.meta?.body?.error?.reason || e?.message || String(e);
      if (/document_missing/i.test(msg)) {
        return { ok: false, affectedRows: 0, error: '没有匹配的文档（_id 可能已被删除）' };
      }
      return { ok: false, affectedRows: 0, error: msg };
    }
  },

  async deleteRows(name, _db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      const operations: any[] = [];
      for (const pkv of pkValuesList) {
        const id = resolveId(pkColumns, pkv);
        if (id == null || id === '') continue;
        operations.push({ delete: { _index: table, _id: String(id) } });
      }
      if (operations.length === 0) return { ok: false, affectedRows: 0, error: '所有行都缺少 _id' };
      const r: any = await c.bulk({ refresh: 'wait_for', operations } as any);
      const body: any = r?.body ?? r;
      const items: any[] = body?.items ?? [];
      let affected = 0;
      for (const it of items) {
        const op = it.delete;
        if (op?.result === 'deleted') affected++;
      }
      return { ok: true, affectedRows: affected };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async insertRow(name, _db, table, row) {
    try {
      const c = getClient(name);

      // 取 mapping 用于字段类型还原
      let fieldTypes: Record<string, string> = {};
      try {
        const m: any = await c.indices.getMapping({ index: table });
        const body: any = m?.body ?? m;
        const props = body?.[Object.keys(body)[0]]?.mappings?.properties ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch { /* ignore */ }

      const id = (row as any)._id;
      const doc: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k === '_id' || k === '_index' || k === '_score') continue;
        if (v === undefined) continue;
        doc[k] = reviveValue(v, fieldTypes[k]);
      }
      const params: any = {
        index: table,
        refresh: 'wait_for',
        body: doc
      };
      if (id != null && id !== '') params.id = String(id);
      const r: any = await c.index(params);
      const body: any = r?.body ?? r;
      return {
        ok: true,
        affectedRows: 1,
        insertedId: body?._id ?? null
      };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async alterDatabase() { return { ok: false, error: 'Elasticsearch 没有数据库级字符集/排序规则' }; },

  async duplicateTable(name, _db, srcTable, newTable, includeData) {
    try {
      const c = getClient(name);
      // 1) 复制 settings + mappings
      const m: any = await c.indices.get({ index: srcTable });
      const body: any = m?.body ?? m;
      const meta: any = body?.[srcTable] ?? body?.[Object.keys(body)[0]] ?? {};
      const settings = sanitizeSettings(meta.settings?.index ?? meta.settings ?? {});
      const mappings = meta.mappings ?? {};
      const aliases = {}; // 不复制别名，避免冲突
      await c.indices.create({
        index: newTable,
        body: { settings, mappings, aliases }
      } as any);

      // 2) reindex 数据
      if (includeData) {
        await c.reindex({
          refresh: true,
          wait_for_completion: true,
          body: { source: { index: srcTable }, dest: { index: newTable } }
        } as any);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async renameTable(name, _db, oldName, newName) {
    // ES 不支持原地 rename，必须 reindex 到新索引并删除旧索引。
    try {
      const c = getClient(name);
      // 1) 复制结构 + 数据
      const dup = await ElasticsearchDriver.duplicateTable(name, '', oldName, newName, true);
      if (!dup.ok) return dup;
      // 2) 删除旧索引
      await c.indices.delete({ index: oldName });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async maintainTable(name, _db, table, op) {
    const c = getClient(name);
    try {
      if (op === 'analyze') {
        // 统计 + 字段分布
        const r: any = await c.indices.stats({ index: table, metric: 'docs,store,indexing,search,merges,refresh,flush' } as any);
        return { ok: true, output: JSON.stringify(r?.body ?? r, null, 2) };
      }
      if (op === 'optimize') {
        // forcemerge：合并段、清理已删除文档
        const r: any = await c.indices.forcemerge({ index: table, only_expunge_deletes: false, wait_for_completion: true } as any);
        return { ok: true, output: `forcemerge ok\n${JSON.stringify(r?.body ?? r, null, 2)}` };
      }
      if (op === 'check') {
        const r: any = await c.cat.shards({ index: table, format: 'json' });
        return { ok: true, output: JSON.stringify(r?.body ?? r, null, 2) };
      }
      if (op === 'repair') {
        // 触发一次 refresh + 释放只读锁
        await c.indices.refresh({ index: table });
        try {
          await c.indices.putSettings({
            index: table,
            body: { 'index.blocks.read_only_allow_delete': null }
          } as any);
        } catch { /* ignore */ }
        return { ok: true, output: 'refresh + 释放只读锁完成' };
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
    try {
      const c = getClient(name);
      const tables = await ElasticsearchDriver.listTables(name, db);

      // 索引名匹配
      if (opts.searchObjectNames) {
        for (const t of tables) {
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: 'table', name: t.name, table: t.name });
          }
        }
      }

      if (opts.searchData) {
        for (const t of tables) {
          try {
            const r: any = await c.search({
              index: t.name,
              size: 50,
              body: { query: { query_string: { query: keyword, default_operator: 'AND' } } }
            } as any);
            const body: any = r?.body ?? r;
            const hits: any[] = body?.hits?.hits ?? [];
            for (const h of hits) {
              const src = h?._source ?? {};
              for (const [field, val] of Object.entries(src)) {
                const v = String(val ?? '');
                const hayV = opts.caseSensitive ? v : v.toLowerCase();
                const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
                if (hayV.includes(needle)) {
                  rows.push({
                    table: t.name,
                    column: field,
                    value: v.slice(0, 200),
                    pk: { _id: h._id }
                  });
                  if (rows.length >= 500) break;
                }
              }
              if (rows.length >= 500) break;
            }
            if (rows.length >= 500) break;
          } catch { /* per-index error: skip */ }
        }
      }
    } catch { /* ignore */ }
    return { objects, rows };
  },

  // ===== 监控：会话 / 进程 =====

  async listSessions(name) {
    const c = getClient(name);
    try {
      const r: any = await c.tasks.list({ detailed: true } as any);
      const body: any = r?.body ?? r;
      const out: any[] = [];
      for (const node of Object.values(body?.nodes ?? {}) as any[]) {
        for (const [taskId, task] of Object.entries(node?.tasks ?? {}) as [string, any][]) {
          out.push({
            id: taskId,
            user: node?.name ?? '',
            host: node?.host ?? '',
            db: '',
            command: task?.action ?? '',
            state: task?.cancellable ? 'cancellable' : 'running',
            durationSec: Math.round(((task?.running_time_in_nanos ?? 0) as number) / 1e9),
            sql: task?.description ?? ''
          });
        }
      }
      return out;
    } catch { return []; }
  },

  async killSession(name, sessionId) {
    const c = getClient(name);
    try {
      await c.tasks.cancel({ task_id: String(sessionId) } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  // ===== 服务端统计 =====

  async serverStats(name) {
    const c = getClient(name);
    const variables: ServerKV[] = [];
    const status: ServerKV[] = [];
    try {
      const info: any = (await c.info())?.body ?? await c.info();
      variables.push({ name: 'cluster_name', value: String(info?.cluster_name ?? ''), group: 'Cluster' });
      variables.push({ name: 'cluster_uuid', value: String(info?.cluster_uuid ?? ''), group: 'Cluster' });
      variables.push({ name: 'name', value: String(info?.name ?? ''), group: 'Cluster' });
      if (info?.version) {
        for (const [k, v] of Object.entries(info.version)) {
          variables.push({ name: `version.${k}`, value: String(v ?? ''), group: 'Version' });
        }
      }
    } catch { /* ignore */ }
    try {
      const health: any = (await c.cluster.health())?.body ?? await c.cluster.health();
      flattenInto(health, '', 'Health', status);
    } catch { /* ignore */ }
    try {
      const stats: any = (await c.cluster.stats())?.body ?? await c.cluster.stats();
      flattenInto(stats?.indices ?? {}, '', 'ClusterStats.indices', status);
      flattenInto(stats?.nodes ?? {}, '', 'ClusterStats.nodes', status);
    } catch { /* ignore */ }
    try {
      const settings: any = (await c.cluster.getSettings({ include_defaults: true } as any))?.body ?? await c.cluster.getSettings({ include_defaults: true } as any);
      flattenInto(settings?.persistent ?? {}, '', 'Settings.persistent', variables);
      flattenInto(settings?.transient ?? {}, '', 'Settings.transient', variables);
      flattenInto(settings?.defaults ?? {}, '', 'Settings.defaults', variables);
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户 / 角色管理（依赖 X-Pack security 插件，未启用时给出降级提示） =====

  async listUsers(name) {
    const c = getClient(name);
    try {
      const r: any = (await c.security.getUser())?.body ?? await c.security.getUser();
      return Object.values(r ?? {}).map((u: any) => ({
        user: String(u.username ?? ''),
        host: '',
        plugin: 'native',
        locked: !u.enabled,
        superuser: Array.isArray(u.roles) && u.roles.includes('superuser'),
        comment: Array.isArray(u.roles) ? u.roles.join(', ') : ''
      }));
    } catch (e: any) {
      // 没启用安全插件 → 返回空，不抛错（与 ClickHouse 风格一致）
      if (/security_exception|disabled/i.test(e?.message ?? '')) return [];
      return [];
    }
  },

  async createUser(name, opts) {
    const c = getClient(name);
    try {
      const roles = opts.superuser ? ['superuser'] : (opts.defaultDb ? ['kibana_user'] : []);
      await c.security.putUser({
        username: opts.user,
        body: {
          password: opts.password ?? opts.user,
          roles,
          full_name: opts.user,
          email: '',
          enabled: true
        } as any
      } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      await getClient(name).security.deleteUser({ username: user } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      await getClient(name).security.changePassword({
        username: user,
        body: { password } as any
      } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    const c = getClient(name);
    try {
      if (locked) {
        await c.security.disableUser({ username: user } as any);
      } else {
        await c.security.enableUser({ username: user } as any);
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    const c = getClient(name);
    try {
      const r: any = (await c.security.getUser({ username: user } as any))?.body ?? await c.security.getUser({ username: user } as any);
      const u: any = r?.[user];
      if (!u) return [];
      const grants: string[] = [];
      for (const role of u.roles ?? []) grants.push(`ROLE ${role}`);
      // 取每个角色的 privilege 详情
      for (const role of u.roles ?? []) {
        try {
          const rr: any = (await c.security.getRole({ name: role } as any))?.body ?? await c.security.getRole({ name: role } as any);
          const def: any = rr?.[role];
          if (!def) continue;
          for (const cluster of def.cluster ?? []) grants.push(`CLUSTER ${cluster} (via ${role})`);
          for (const idx of def.indices ?? []) {
            const targets = (idx.names ?? []).join(',');
            const privs = (idx.privileges ?? []).join(',');
            grants.push(`INDEX ${privs} ON ${targets} (via ${role})`);
          }
        } catch { /* ignore */ }
      }
      return grants;
    } catch { return []; }
  },

  async grantPrivileges(name, change) {
    const c = getClient(name);
    try {
      // ES 用 Role 来表示授权。我们采用约定：为每个 user 创建/更新一个同名 role: nv_<user>
      const roleName = `nv_${change.user}`;
      const indexNames = change.table ? [change.table] : (change.db ? [`${normalizeWildcard(change.db)}*`] : ['*']);
      const indexPrivs: string[] = [];
      if (change.privileges === 'ALL') {
        indexPrivs.push('all');
      } else {
        for (const p of change.privileges as string[]) {
          const lower = p.toLowerCase();
          if (lower === 'select' || lower === 'read') indexPrivs.push('read');
          else if (lower === 'insert' || lower === 'write' || lower === 'create') indexPrivs.push('write', 'create_index');
          else if (lower === 'delete' || lower === 'drop') indexPrivs.push('delete', 'delete_index');
          else if (lower === 'view_index_metadata') indexPrivs.push('view_index_metadata');
          else if (lower === 'monitor') indexPrivs.push('monitor');
          else if (lower === 'manage') indexPrivs.push('manage');
          else if (lower === 'all') indexPrivs.push('all');
        }
      }
      const uniqPrivs = Array.from(new Set(indexPrivs));
      if (uniqPrivs.length === 0) return { ok: false, error: '没有可识别的权限' };

      const cluster: string[] = change.withGrantOption ? ['manage_security'] : [];
      await c.security.putRole({
        name: roleName,
        body: {
          cluster,
          indices: [{ names: indexNames, privileges: uniqPrivs }]
        } as any
      } as any);
      // 把 role 加到 user
      const ru: any = (await c.security.getUser({ username: change.user } as any))?.body ?? await c.security.getUser({ username: change.user } as any);
      const u: any = ru?.[change.user];
      const existingRoles: string[] = u?.roles ?? [];
      const allRoles = Array.from(new Set([...existingRoles, roleName]));
      await c.security.putUser({
        username: change.user,
        body: { roles: allRoles } as any
      } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    const c = getClient(name);
    try {
      const roleName = `nv_${change.user}`;
      // 简化：直接删除该约定 role，并从 user 上摘掉
      try { await c.security.deleteRole({ name: roleName } as any); } catch { /* ignore */ }
      const ru: any = (await c.security.getUser({ username: change.user } as any))?.body ?? await c.security.getUser({ username: change.user } as any);
      const u: any = ru?.[change.user];
      const existingRoles: string[] = u?.roles ?? [];
      const remain = existingRoles.filter((r) => r !== roleName);
      await c.security.putUser({
        username: change.user,
        body: { roles: remain } as any
      } as any);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

// =============================================================================
// 辅助实现
// =============================================================================

function resolveId(pkColumns: string[], pkValues: Record<string, unknown>): string | null {
  if (pkColumns.includes('_id') && pkValues._id != null) return String(pkValues._id);
  if (pkValues._id != null) return String(pkValues._id);
  // 兜底：取第一个 PK 列值
  if (pkColumns.length > 0) {
    const v = pkValues[pkColumns[0]];
    return v == null ? null : String(v);
  }
  return null;
}

/** 把 mapping 中递归 merge 把所有字段类型记下来（仅顶层 / 嵌套点分） */

async function buildIndexDDL(name: string, table: string): Promise<string> {
  try {
    const c = getClient(name);
    const r: any = (await c.indices.get({ index: table }))?.body ?? await c.indices.get({ index: table });
    const body: any = r;
    const meta: any = body?.[table] ?? body?.[Object.keys(body)[0]] ?? {};
    const settings = sanitizeSettings(meta?.settings?.index ?? meta?.settings ?? {});
    const mappings = meta?.mappings ?? {};
    const aliases = meta?.aliases ?? {};
    const lines: string[] = [];
    lines.push(`// Navicat Elasticsearch DDL`);
    lines.push(`// Index: ${table}`);
    lines.push(`// Generated: ${new Date().toISOString()}`);
    lines.push('');
    lines.push(`PUT /${table}`);
    lines.push(JSON.stringify({
      settings: { index: settings },
      mappings,
      aliases
    }, null, 2));
    return lines.join('\n');
  } catch (e: any) {
    return `// 获取索引 DDL 失败: ${e?.message ?? e}`;
  }
}

/** 剔除创建索引时 ES 不允许设置的 settings 字段 */
function sanitizeSettings(s: any): any {
  if (!s || typeof s !== 'object') return {};
  const banned = new Set([
    'creation_date', 'uuid', 'provided_name', 'version',
    'history', 'routing', 'verified_before_close',
    'mapping.single_type'
  ]);
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (banned.has(k)) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = sanitizeSettings(v);
      if (Object.keys(nested).length > 0) out[k] = nested;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** 取所有文档（最多 hardLimit 条），用 PIT + search_after 分页避免 from+size 限制 */
async function scanAllDocs(c: any, table: string, hardLimit = 5000): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let pitId: string | null = null;
  try {
    const pit: any = await c.openPointInTime({ index: table, keep_alive: '1m' } as any);
    pitId = (pit?.body ?? pit)?.id ?? null;
    let searchAfter: any[] | undefined;
    while (out.length < hardLimit) {
      const params: any = {
        body: {
          size: Math.min(1000, hardLimit - out.length),
          pit: pitId ? { id: pitId, keep_alive: '1m' } : undefined,
          sort: [{ _shard_doc: 'asc' }],
          search_after: searchAfter
        }
      };
      // 没有 PIT（旧版本 / 权限不足）时退化为 from/size
      if (!pitId) {
        delete params.body.pit;
        params.index = table;
        params.body.from = out.length;
        delete params.body.search_after;
      }
      const r: any = await c.search(params);
      const body: any = r?.body ?? r;
      const hits: any[] = body?.hits?.hits ?? [];
      if (hits.length === 0) break;
      for (const h of hits) out.push(hitToRow(h));
      if (!pitId) break; // 旧版本只能取一页
      searchAfter = hits[hits.length - 1].sort;
      if (hits.length < (params.body.size ?? 0)) break;
    }
  } finally {
    if (pitId) {
      try { await c.closePointInTime({ body: { id: pitId } } as any); } catch { /* ignore */ }
    }
  }
  return out;
}

/** 大 offset 分页：用 PIT + search_after 跳到指定窗口 */
async function pagedWithSearchAfter(c: any, table: string, offset: number, pageSize: number): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  let pitId: string | null = null;
  try {
    const pit: any = await c.openPointInTime({ index: table, keep_alive: '1m' } as any);
    pitId = (pit?.body ?? pit)?.id ?? null;

    // 先读 total
    const head: any = await c.search({ body: {
      size: 0, track_total_hits: true,
      pit: pitId ? { id: pitId, keep_alive: '1m' } : undefined
    } } as any);
    const headBody: any = head?.body ?? head;
    const total = typeof headBody.hits?.total === 'number' ? headBody.hits.total : (headBody.hits?.total?.value ?? 0);

    // 跳到 offset：先用 1000/批 跳过 offset 条
    let scanned = 0;
    let searchAfter: any[] | undefined;
    while (scanned < offset) {
      const want = Math.min(1000, offset - scanned);
      const r: any = await c.search({ body: {
        size: want,
        pit: pitId ? { id: pitId, keep_alive: '1m' } : undefined,
        sort: [{ _shard_doc: 'asc' }],
        search_after: searchAfter,
        _source: false
      } } as any);
      const body: any = r?.body ?? r;
      const hits: any[] = body?.hits?.hits ?? [];
      if (hits.length === 0) {
        return { rows: [], total };
      }
      scanned += hits.length;
      searchAfter = hits[hits.length - 1].sort;
      if (hits.length < want) {
        return { rows: [], total };
      }
    }

    // 再取一页
    const r: any = await c.search({ body: {
      size: pageSize,
      pit: pitId ? { id: pitId, keep_alive: '1m' } : undefined,
      sort: [{ _shard_doc: 'asc' }],
      search_after: searchAfter
    } } as any);
    const body: any = r?.body ?? r;
    const rows = (body.hits?.hits ?? []).map(hitToRow);
    return { rows, total };
  } finally {
    if (pitId) {
      try { await c.closePointInTime({ body: { id: pitId } } as any); } catch { /* ignore */ }
    }
  }
}

/** 解释一条命令 */
async function runEsCommand(name: string, command: string, db: string | undefined, signal?: AbortSignal): Promise<ExecuteResult> {
  const c = getClient(name);
  const text = (command ?? '').trim();
  if (!text) return { rows: [] };

  // 1) REST 风格：第一行是 VERB /path
  if (/^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i.test(text)) {
    try {
      const parsed = parseRestCommand(text);
      if (!parsed) return { error: 'REST 命令解析失败' };
      const r: any = await c.transport.request({
        method: parsed.method,
        path: parsed.path,
        body: parsed.body,
        querystring: undefined as any
      }, { signal } as any);
      const body: any = r?.body ?? r;
      return formatResult(body, parsed.path);
    } catch (e: any) {
      return { error: extractError(e) };
    }
  }

  // 2) JSON DSL：把它当成 _search body 发给指定库
  if (looksLikeJsonDsl(text)) {
    try {
      const parsed = JSON.parse(text);
      const idx = pickIndexFromBody(parsed) || (db && !VIRTUAL_DBS.includes(db as VirtualDb) ? db : '_all');
      const r: any = await c.search({ index: idx, body: parsed } as any, { signal } as any);
      const body: any = r?.body ?? r;
      const hits = body?.hits?.hits ?? [];
      const total = typeof body?.hits?.total === 'number' ? body.hits.total : (body?.hits?.total?.value ?? 0);
      const rows = hits.map(hitToRow);
      return { rows, columns: rows.length > 0 ? Object.keys(rows[0]) : ['_id', '_index', '_score'], affectedRows: undefined };
    } catch (e: any) {
      return { error: extractError(e) };
    }
  }

  // 3) ES SQL
  if (looksLikeSql(text)) {
    try {
      const r: any = await c.sql.query({
        body: { query: text.replace(/;$/, ''), fetch_size: 1000 } as any
      } as any, { signal } as any);
      const body: any = r?.body ?? r;
      const cols: string[] = (body?.columns ?? []).map((c: any) => String(c.name));
      const rows: Record<string, unknown>[] = (body?.rows ?? []).map((arr: any[]) => {
        const o: Record<string, unknown> = {};
        for (let i = 0; i < cols.length; i++) o[cols[i]] = arr[i];
        return o;
      });
      // 自动翻页
      let cursor: string | undefined = body?.cursor;
      while (cursor && rows.length < 5000) {
        const r2: any = await c.sql.query({ body: { cursor } as any } as any, { signal } as any);
        const body2: any = r2?.body ?? r2;
        for (const arr of (body2?.rows ?? [])) {
          const o: Record<string, unknown> = {};
          for (let i = 0; i < cols.length; i++) o[cols[i]] = arr[i];
          rows.push(o);
        }
        cursor = body2?.cursor;
      }
      // 关闭 cursor（避免泄漏）
      if (cursor) {
        try { await c.sql.clearCursor({ body: { cursor } } as any); } catch { /* ignore */ }
      }
      return { rows, columns: cols };
    } catch (e: any) {
      return { error: extractError(e) };
    }
  }

  // 4) 单行命令（PING / CLUSTER HEALTH / NODES / ALIASES / INDICES）
  const single = text.replace(/;$/, '').trim().toUpperCase();
  try {
    if (single === 'PING') {
      const r = await c.ping();
      return { rows: [{ pong: !!r }] };
    }
    if (single === 'CLUSTER HEALTH' || single === 'HEALTH') {
      const r: any = (await c.cluster.health())?.body ?? await c.cluster.health();
      return { rows: [r] };
    }
    if (single === 'NODES' || single === 'CAT NODES') {
      const r: any = (await c.cat.nodes({ format: 'json' } as any))?.body ?? await c.cat.nodes({ format: 'json' } as any);
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === 'INDICES' || single === 'CAT INDICES') {
      const r: any = (await c.cat.indices({ format: 'json' } as any))?.body ?? await c.cat.indices({ format: 'json' } as any);
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === 'ALIASES' || single === 'CAT ALIASES') {
      const r: any = (await c.cat.aliases({ format: 'json' } as any))?.body ?? await c.cat.aliases({ format: 'json' } as any);
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === 'INFO' || single === 'VERSION') {
      const r: any = (await c.info())?.body ?? await c.info();
      return { rows: [r] };
    }
    return { error: `Elasticsearch 命令解析失败：请使用 REST（如 GET /_cat/indices?format=json）、JSON DSL（如 {"query":{"match_all":{}}}）、ES SQL 或单行命令（PING / CLUSTER HEALTH / INDICES / NODES / ALIASES / INFO）` };
  } catch (e: any) {
    return { error: extractError(e) };
  }
}

/** 从 hits 推断索引名 */
function pickIndexFromBody(body: any): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  if (typeof body.index === 'string') return body.index;
  if (Array.isArray(body.indices)) return body.indices.join(',');
  return undefined;
}

/** 把 ES 响应规范成表格行 */
function formatResult(body: any, path: string): ExecuteResult {
  // _search / _msearch 等带 hits 的响应
  if (body?.hits?.hits) {
    const hits = body.hits.hits;
    const rows = hits.map(hitToRow);
    return {
      rows,
      columns: rows.length > 0 ? Object.keys(rows[0]) : ['_id', '_index', '_score']
    };
  }
  // _bulk
  if (body?.items && Array.isArray(body.items)) {
    return {
      rows: body.items.map((it: any, i: number) => ({
        '#': i + 1,
        op: Object.keys(it)[0],
        result: JSON.stringify(it[Object.keys(it)[0]])
      })),
      affectedRows: body.items.length
    };
  }
  // _cat/* 返回数组
  if (Array.isArray(body)) {
    return { rows: body, columns: body.length > 0 ? Object.keys(body[0]) : [] };
  }
  // 其他：把对象当作单行
  if (body && typeof body === 'object') {
    return { rows: [serializeRowFlat(body)] };
  }
  return { rows: [{ result: String(body ?? '') }] };
}

/** 把对象的所有顶层字段序列化为一行 */
function serializeRowFlat(obj: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = serializeEsValue(v);
  }
  return out;
}

/** 提取 ES 客户端错误的人类可读消息 */
function extractError(e: any): string {
  if (!e) return '未知错误';
  if (e.meta?.body?.error) {
    const err = e.meta.body.error;
    if (typeof err === 'string') return err;
    return `${err.type ?? 'error'}: ${err.reason ?? ''}${err.caused_by ? ` (${err.caused_by.type}: ${err.caused_by.reason})` : ''}`;
  }
  return e.message ?? String(e);
}

/** 把"a.b.*"通配规则规范化（如 db 是 default → 不限制；db 是具体 → 加 *） */
function normalizeWildcard(db: string): string {
  if (db === 'default' || db === 'system' || db === '*') return '';
  if (db.endsWith('*')) return db;
  return db;
}

/** 字节数转换为人类可读 */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}

/** 把对象拍平塞进 KV 列表 */
function flattenInto(obj: any, prefix: string, group: string, arr: ServerKV[]): void {
  if (!obj || typeof obj !== 'object') return;
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      flattenInto(v, full, group, arr);
    } else {
      arr.push({ name: full, value: v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v)), group });
    }
  }
}

export async function closeAllElasticsearch(): Promise<void> {
  for (const [n, h] of Array.from(clients.entries())) {
    try { await h.client.close(); } catch { /* ignore */ }
    clients.delete(n);
  }
  for (const [qid, info] of Array.from(runningQueries.entries())) {
    try { info.abort.abort(); } catch { /* ignore */ }
    runningQueries.delete(qid);
  }
  void runningQueries;
}
