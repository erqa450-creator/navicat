import {
  MongoClient,
  ObjectId,
  Binary,
  Decimal128,
  Long,
  Double,
  Int32,
  Timestamp,
  BSON,
  MongoClientOptions,
  ClientSession,
  Document,
  IndexDescription
} from 'mongodb';

const EJSON = BSON.EJSON;
import {
  ConnectionConfig, ColumnMeta, TableMeta, IndexMeta, DbDriver
} from './types';
import { buildTlsOptions } from '../netHelpers';

/**
 * MongoDB 驱动
 *
 * 把 Mongo 的概念映射到 Navicat 的"库 / 表 / 列"模型：
 *   数据库   = MongoDB database
 *   表       = collection（含 view 与 timeseries / capped）
 *   列       = 通过抽样推断出的 BSON 字段，主键固定为 _id
 *
 * 与其他驱动相比的关键差异：
 *   - 没有真正意义上的 DDL；getCreateTableDDL 输出 mongosh 风格脚本
 *     (createCollection + 索引 + 一份样例文档)，跟 Navicat 的"逆向工程"一致。
 *   - SQL 入口 (execute / executeScript) 同时支持两种语法：
 *       1. JSON 命令：{ ping: 1 }  → 直接走 db.command
 *       2. mongosh 风格：db.coll.find({ a: 1 }).limit(10)
 *     第二种内部用一个迷你解析器解出 collection / method / args 并调用对应 API。
 *   - 单元格里看到的 ObjectId / Date / Decimal128 等 BSON 值会被序列化为
 *     字符串字面量（如 ObjectId("..."), ISODate("...")），这样既可读又能贴回去。
 *   - 编辑保存时，主键过滤 _id 会再尝试转回 ObjectId，避免被当成普通字符串而漏判。
 */

// =============================================================================
// 客户端 / 会话 / 取消槽位
// =============================================================================

const clients = new Map<string, MongoClient>();
const configs = new Map<string, ConnectionConfig>();
/** queryId -> Mongo session（用于 abort） */
const runningQueries = new Map<string, { connName: string; session: ClientSession }>();

function buildUri(cfg: ConnectionConfig): string {
  const auth = cfg.user
    ? `${encodeURIComponent(cfg.user)}:${encodeURIComponent(cfg.password)}@`
    : '';
  const authSrc = cfg.user ? '?authSource=admin' : '';
  return `mongodb://${auth}${cfg.host}:${cfg.port}/${authSrc}`;
}

function mongoTlsOptions(cfg: ConnectionConfig): MongoClientOptions {
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  if (!tls) return {};
  const out: MongoClientOptions = {
    tls: true,
    tlsAllowInvalidCertificates: !tls.rejectUnauthorized
  };
  if (typeof cfg.ssl?.ca === 'string' && cfg.ssl.ca.trim() && !/-----BEGIN/.test(cfg.ssl.ca)) {
    out.tlsCAFile = cfg.ssl.ca.trim();
  }
  if (typeof cfg.ssl?.cert === 'string' && cfg.ssl.cert.trim() && !/-----BEGIN/.test(cfg.ssl.cert)) {
    out.tlsCertificateKeyFile = cfg.ssl.cert.trim();
  }
  return out;
}

function getClient(name: string): MongoClient {
  const c = clients.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}

// =============================================================================
// BSON / EJSON 互转
// =============================================================================

/**
 * 把任意值序列化为 IPC 友好（且对 UI 可读）的形式：
 *   - ObjectId / Decimal128 / Long / Binary / Date / Timestamp / Int32 / Double
 *     都展开为带类型的字面量字符串，例如 ObjectId("..."), ISODate("...")。
 *   - 普通对象 / 数组 → 用 EJSON.stringify(canonical=false)，得到正常 JSON 文本。
 *
 * 这样行编辑时，原始字符串可以再被 parseEjsonValue 还原成对应的 BSON 类型。
 */
export function bsonToDisplay(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof ObjectId) return `ObjectId("${v.toHexString()}")`;
  if (v instanceof Date) return `ISODate("${v.toISOString()}")`;
  if (v instanceof Decimal128) return `NumberDecimal("${v.toString()}")`;
  if (v instanceof Long) return `NumberLong("${v.toString()}")`;
  if (v instanceof Int32) return Number(v.valueOf());
  if (v instanceof Double) return Number(v.valueOf());
  if (v instanceof Timestamp) return `Timestamp(${(v as any).t}, ${(v as any).i})`;
  if (v instanceof Binary) {
    const b = (v as any).buffer ?? (v as any).value?.() ?? Buffer.alloc(0);
    const hex = Buffer.isBuffer(b) ? b.toString('hex') : Buffer.from(b).toString('hex');
    return `BinData(${(v as any).sub_type ?? 0}, "${hex}")`;
  }
  if (Buffer.isBuffer(v)) return `BinData(0, "${v.toString('hex')}")`;
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v) || (typeof v === 'object' && v !== null)) {
    try {
      return EJSON.stringify(v as Document, { relaxed: true });
    } catch {
      return JSON.stringify(v);
    }
  }
  return v;
}

/** 序列化 Mongo 文档（保留 IPC 兼容性）。 */
export function mongoDocToRow(doc: Document): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) out[k] = bsonToDisplay(v);
  return out;
}

/**
 * 把"看起来像字面量"的字符串还原为 BSON 值。
 * 支持：
 *   ObjectId("..."), ObjectId('...')
 *   ISODate("...")
 *   NumberDecimal("...")
 *   NumberLong("...")
 *   BinData(<sub>, "<hex>")
 *   24 位十六进制（自动当作 ObjectId）
 *
 * 其余情况：尝试 EJSON.parse；失败就返回原值。
 */
export function parseEjsonValue(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (!s) return v;

  let m: RegExpExecArray | null;
  if ((m = /^ObjectId\(\s*['"]([0-9a-fA-F]{24})['"]\s*\)$/.exec(s))) {
    return new ObjectId(m[1]);
  }
  if ((m = /^ISODate\(\s*['"]([^'"]+)['"]\s*\)$/.exec(s))) {
    const d = new Date(m[1]);
    return Number.isNaN(d.getTime()) ? s : d;
  }
  if ((m = /^NumberDecimal\(\s*['"]([^'"]+)['"]\s*\)$/.exec(s))) {
    try { return Decimal128.fromString(m[1]); } catch { return s; }
  }
  if ((m = /^NumberLong\(\s*['"]?(-?\d+)['"]?\s*\)$/.exec(s))) {
    try { return Long.fromString(m[1]); } catch { return s; }
  }
  if ((m = /^BinData\(\s*(\d+)\s*,\s*['"]([0-9a-fA-F]*)['"]\s*\)$/.exec(s))) {
    return new Binary(Buffer.from(m[2], 'hex'), Number(m[1]));
  }
  // 24 位十六进制 → 极有可能是 _id
  if (/^[0-9a-fA-F]{24}$/.test(s)) return new ObjectId(s);

  // EJSON 文本：{ "$oid": "..." }, [...], { "a": 1 }
  if (/^[[{]/.test(s)) {
    try { return EJSON.parse(s, { relaxed: true }); } catch { /* fallthrough */ }
  }
  return v;
}

/**
 * 把一行更新负载里的字段值还原成合适的 BSON 类型。
 * 调用方一般会先剔除 _id（updateOne 不允许改 _id），再传进来。
 */
export function reviveDocument(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (v === null || v === undefined) { out[k] = v; continue; }
    if (typeof v === 'object') { out[k] = v; continue; }
    out[k] = parseEjsonValue(v);
  }
  return out;
}

// =============================================================================
// 字段类型推断
// =============================================================================

function bsonTypeName(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (v instanceof ObjectId) return 'objectId';
  if (v instanceof Date) return 'date';
  if (v instanceof Decimal128) return 'decimal';
  if (v instanceof Long) return 'long';
  if (v instanceof Int32) return 'int';
  if (v instanceof Double) return 'double';
  if (v instanceof Timestamp) return 'timestamp';
  if (v instanceof Binary || Buffer.isBuffer(v)) return 'binary';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'double';
  if (typeof v === 'bigint') return 'long';
  if (typeof v === 'object') return 'object';
  return typeof v;
}

// =============================================================================
// mongosh 风格命令解析（支持 db.coll.find / insertOne / updateOne / deleteOne /
// aggregate / countDocuments / distinct / createIndex / dropIndex 等）
// =============================================================================

interface ParsedShellCommand {
  collection: string;
  /** 链式调用的方法序列：method(arg1, arg2, ...) */
  chain: { method: string; argsText: string }[];
  /** 是否是 db.command(...) 形式 */
  isDbCommand?: boolean;
}

/** 极简的 db.<coll>.<method>(...).<method2>(...)... 解析器 */
export function parseShellCommand(input: string): ParsedShellCommand | null {
  const s = input.trim().replace(/;\s*$/, '');
  if (!s.startsWith('db')) return null;
  if (s === 'db' || s === 'db.') return null;

  // db.adminCommand(...) / db.runCommand(...) / db.getSiblingDB(...)... 也走 db.command
  if (/^db\.(adminCommand|runCommand|getCollectionNames|stats|version)\b/.test(s)) {
    const m = /^db\.(\w+)\((.*)\)\s*$/s.exec(s);
    if (m) {
      return {
        collection: '__db__',
        chain: [{ method: m[1], argsText: m[2] }],
        isDbCommand: true
      };
    }
  }

  // db.<coll>.<method>(args)[.<method>(args)...]
  // 我们用括号匹配从前往后扫，避免简单正则把 ).a( 切错
  let i = 3; // skip 'db.'
  if (s[2] !== '.') return null;
  // collection 名
  let collEnd = i;
  while (collEnd < s.length && s[collEnd] !== '.') collEnd++;
  if (collEnd >= s.length) return null;
  const collection = s.slice(i, collEnd);
  if (!collection) return null;
  i = collEnd; // 指向 '.'

  const chain: { method: string; argsText: string }[] = [];
  while (i < s.length) {
    if (s[i] !== '.') return null;
    i++;
    // method 名
    let me = i;
    while (me < s.length && /[A-Za-z0-9_$]/.test(s[me])) me++;
    if (me === i) return null;
    const method = s.slice(i, me);
    i = me;
    if (s[i] !== '(') return null;
    // 找匹配的右括号；要正确处理引号
    const start = i;
    let depth = 0;
    let inSingle = false, inDouble = false, inBack = false, escape = false;
    while (i < s.length) {
      const ch = s[i];
      if (escape) { escape = false; i++; continue; }
      if (ch === '\\') { escape = true; i++; continue; }
      if (inSingle) { if (ch === "'") inSingle = false; i++; continue; }
      if (inDouble) { if (ch === '"') inDouble = false; i++; continue; }
      if (inBack)   { if (ch === '`') inBack = false; i++; continue; }
      if (ch === "'") { inSingle = true; i++; continue; }
      if (ch === '"') { inDouble = true; i++; continue; }
      if (ch === '`') { inBack = true; i++; continue; }
      if (ch === '(') { depth++; i++; continue; }
      if (ch === ')') {
        depth--; i++;
        if (depth === 0) break;
        continue;
      }
      i++;
    }
    if (depth !== 0) return null;
    const argsText = s.slice(start + 1, i - 1);
    chain.push({ method, argsText });
  }

  if (chain.length === 0) return null;
  return { collection, chain };
}

/**
 * 解析 mongosh 调用时的实参列表。argsText 形如:
 *   "{a:1}, {sort:{x:-1}}"
 *
 * 我们把它包装成一个 EJSON 数组 "[<text>]" 再 parse。
 * 也容许 JS 风格的 unquoted key（{a:1}）— 通过简单预处理把不带引号的 key 加上引号。
 */
export function parseShellArgs(argsText: string): unknown[] {
  const t = argsText.trim();
  if (!t) return [];
  const normalized = relaxJsonKeys(t);
  try {
    const arr = EJSON.parse(`[${normalized}]`, { relaxed: true });
    return Array.isArray(arr) ? arr : [arr];
  } catch (e: any) {
    throw new Error(`参数解析失败: ${e?.message ?? e}（应为 JSON / EJSON）`);
  }
}

/**
 * 把 mongosh 里常见的不带引号 key 转换成合法 JSON：
 *   { a: 1, $and: [...] }  →  { "a": 1, "$and": [...] }
 *
 * 仅在 JSON 顶层 / 嵌套里识别"标识符 :"，引号内不动。
 */
export function relaxJsonKeys(text: string): string {
  let out = '';
  let inSingle = false, inDouble = false, inBack = false, escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) { out += ch; escape = false; continue; }
    if (ch === '\\') { out += ch; escape = true; continue; }
    if (inSingle) { out += ch; if (ch === "'") inSingle = false; continue; }
    if (inDouble) { out += ch; if (ch === '"') inDouble = false; continue; }
    if (inBack)   { out += ch; if (ch === '`') inBack = false; continue; }
    if (ch === "'") { inSingle = true; out += '"'; continue; } // 单引号统一转双引号
    if (ch === '"') { inDouble = true; out += ch; continue; }
    if (ch === '`') { inBack = true; out += ch; continue; }

    // 识别 { ident: 或 , ident: 模式
    if (ch === '{' || ch === ',') {
      // 写出当前字符 + 跳过空白 + 检查标识符
      out += ch;
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) { out += text[j]; j++; }
      if (j < text.length && /[A-Za-z_$]/.test(text[j])) {
        let k = j;
        while (k < text.length && /[A-Za-z0-9_$]/.test(text[k])) k++;
        // 跳过空白后必须是 :
        let p = k;
        while (p < text.length && /\s/.test(text[p])) p++;
        if (p < text.length && text[p] === ':') {
          const ident = text.slice(j, k);
          out += `"${ident}"`;
          i = k - 1; // 让外层 for 把空白和 : 读完
          continue;
        }
      }
      continue;
    }
    out += ch;
  }
  return out;
}

// =============================================================================
// 驱动实现
// =============================================================================

export const MongoDriver: DbDriver = {
  type: 'MongoDB',

  async test(cfg) {
    const c = new MongoClient(buildUri(cfg), { serverSelectionTimeoutMS: 5000, ...mongoTlsOptions(cfg) });
    try {
      await c.connect();
      await c.db().command({ ping: 1 });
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
      const c = new MongoClient(buildUri(cfg), { serverSelectionTimeoutMS: 5000, ...mongoTlsOptions(cfg) });
      await c.connect();
      await c.db().command({ ping: 1 });
      clients.set(cfg.name, c);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const c = clients.get(name);
    if (c) { try { await c.close(); } catch { /* ignore */ } clients.delete(name); }
    configs.delete(name);
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) runningQueries.delete(qid);
    }
  },

  async listDatabases(name) {
    const c = getClient(name);
    const r = await c.db().admin().listDatabases();
    return r.databases.map((d) => d.name).sort();
  },

  async listTables(name, db) {
    const c = getClient(name);
    const colls = await c.db(db).listCollections({}, { nameOnly: false }).toArray();
    const out: TableMeta[] = [];
    for (const col of colls) {
      // 视图不进表清单（listViews 单独提供）
      if (col.type === 'view') continue;
      let count = 0;
      let engineLabel = 'collection';
      const opts: any = col.options ?? {};
      if (opts.capped) engineLabel = 'capped';
      if (opts.timeseries) engineLabel = 'timeseries';
      if (opts.viewOn) engineLabel = 'view';
      try {
        count = await c.db(db).collection(col.name).estimatedDocumentCount();
      } catch { /* ignore */ }
      const commentBits: string[] = [];
      if (opts.capped) commentBits.push(`capped: max=${opts.max ?? '-'} size=${opts.size ?? '-'}B`);
      if (opts.timeseries?.timeField) commentBits.push(`timeseries(timeField=${opts.timeseries.timeField})`);
      if (opts.validator) commentBits.push('schema validator');
      out.push({
        name: col.name,
        rows: count,
        engine: `MongoDB · ${engineLabel}`,
        comment: commentBits.join(' · ')
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },

  async listViews(name, db) {
    const c = getClient(name);
    const colls = await c.db(db).listCollections({ type: 'view' }).toArray();
    return colls.map((col) => col.name).sort();
  },

  async listFunctions() { return { functions: [], procedures: [] }; },
  async listSequences() { return []; },
  async listMaterializedViews() { return []; },
  async listSynonyms() { return []; },
  async listPartitions() { return []; },

  async listTriggers(name, db) {
    // MongoDB 没有传统触发器；但 Atlas Triggers / Change Streams 在概念上接近。
    // 我们枚举所有 capped collection 的 oplog.* 标记，给 UI 以提示但不强行返回数据。
    void name; void db;
    return [];
  },

  async getTableColumns(name, db, table) {
    const c = getClient(name);
    const coll = c.db(db).collection(table);

    // 取索引（用于 PK 标记 + nullability 提示）
    let indexes: Document[] = [];
    try { indexes = await coll.indexes(); } catch { /* ignore */ }
    const uniqueFields = new Set<string>();
    for (const idx of indexes) {
      if (idx.unique) for (const k of Object.keys(idx.key ?? {})) uniqueFields.add(k);
    }

    // 抽样 200 文档，按字段出现次数 + 类型并集推断
    let docs: Document[] = [];
    try {
      docs = await coll.find({}, { limit: 200 }).toArray();
    } catch { /* ignore */ }

    const fields = new Map<string, { types: Set<string>; nullCount: number; total: number; firstSeen: number }>();
    for (let i = 0; i < docs.length; i++) {
      for (const [k, v] of Object.entries(docs[i])) {
        const meta = fields.get(k) ?? { types: new Set(), nullCount: 0, total: 0, firstSeen: i };
        meta.total++;
        if (v === null || v === undefined) meta.nullCount++;
        meta.types.add(bsonTypeName(v));
        fields.set(k, meta);
      }
    }

    // _id 始终是第一列；其余按首次出现顺序
    const ordered = Array.from(fields.entries())
      .sort((a, b) => {
        if (a[0] === '_id') return -1;
        if (b[0] === '_id') return 1;
        return a[1].firstSeen - b[1].firstSeen;
      });

    return ordered.map(([n, meta]): ColumnMeta => {
      const types = Array.from(meta.types).sort();
      const typeStr = types.length === 0 ? 'mixed' : types.join('|');
      const inferredNullable = meta.total === 0 ? true : meta.nullCount > 0 || meta.total < docs.length;
      return {
        name: n,
        type: typeStr,
        nullable: n === '_id' ? false : inferredNullable,
        pk: n === '_id',
        comment: docs.length === 0
          ? '(空集合，无样本)'
          : uniqueFields.has(n)
            ? `存在唯一索引 · 抽样 ${meta.total}/${docs.length}`
            : `抽样 ${meta.total}/${docs.length}`
      };
    });
  },

  async getTableIndexes(name, db, table) {
    const c = getClient(name);
    try {
      const indexes = await c.db(db).collection(table).indexes();
      return indexes.map((idx): IndexMeta => {
        const keyEntries = Object.entries(idx.key ?? {});
        const cols = keyEntries.map(([k, dir]) => `${k}${typeof dir === 'number' ? `:${dir}` : `:${dir}`}`);
        // 索引类型：text / 2dsphere / hashed / 普通 BTREE
        const dirVals = keyEntries.map((e) => e[1]);
        let type = 'BTREE';
        if (dirVals.includes('text')) type = 'TEXT';
        else if (dirVals.includes('hashed')) type = 'HASH';
        else if (dirVals.includes('2d') || dirVals.includes('2dsphere')) type = 'GEO';
        return {
          name: String(idx.name ?? '?'),
          type,
          method: type,
          columns: cols,
          unique: !!idx.unique,
          comment: [
            idx.sparse ? 'sparse' : '',
            idx.partialFilterExpression ? 'partial' : '',
            idx.expireAfterSeconds !== undefined ? `TTL=${idx.expireAfterSeconds}s` : '',
            idx.background ? 'background' : ''
          ].filter(Boolean).join(' · ')
        };
      });
    } catch { return []; }
  },

  async getTableForeignKeys() { return []; },

  async getTableData(name, db, table, page, pageSize) {
    const c = getClient(name);
    const coll = c.db(db).collection(table);
    let total = 0;
    try { total = await coll.estimatedDocumentCount(); } catch { /* ignore */ }
    const offset = Math.max(0, (page - 1) * pageSize);
    const docs = await coll.find({}, { skip: offset, limit: pageSize, sort: { _id: 1 } }).toArray();
    return {
      rows: docs.map((d) => mongoDocToRow(d)),
      total
    };
  },

  async getAllTableData(name, db, table) {
    const c = getClient(name);
    const docs = await c.db(db).collection(table).find({}, { sort: { _id: 1 } }).toArray();
    return docs.map((d) => mongoDocToRow(d));
  },

  // ===== 命令 / 脚本 =====

  async execute(name, command, db) {
    return runMongoCommand(name, command, db);
  },

  async executeScript(name, sql, db) {
    const stmts = splitMongoScript(sql);
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await runMongoCommand(name, stmt, db);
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
    return { results, totalOk, totalFail };
  },

  async executeCancellable(name, sql, db, queryId) {
    const c = getClient(name);
    const session = c.startSession();
    runningQueries.set(queryId, { connName: name, session });
    try {
      return await runMongoCommand(name, sql, db, session);
    } finally {
      runningQueries.delete(queryId);
      try { await session.endSession(); } catch { /* ignore */ }
    }
  },

  async cancelQuery(_name, queryId) {
    const info = runningQueries.get(queryId);
    if (!info) return { ok: false, error: '查询已结束或不存在' };
    try {
      // ClientSession.abortTransaction 会让进行中的事务中止；
      // 没有事务的 cursor 也会因 endSession 而被清理。
      try { await info.session.abortTransaction(); } catch { /* not in txn */ }
      try { await info.session.endSession(); } catch { /* ignore */ }
      runningQueries.delete(queryId);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async getCreateTableDDL(name, db, table) {
    return buildCollectionDDL(name, db, table);
  },

  async getObjectDDL(name, db, kind, objName) {
    if (kind === 'TABLE' || kind === 'VIEW' || kind === 'MATERIALIZED_VIEW') {
      return buildCollectionDDL(name, db, objName);
    }
    return `// MongoDB 不支持对象类型: ${kind}`;
  },

  async createDatabase(name, db) {
    try {
      const c = getClient(name);
      // MongoDB 创建库 = 在该库里创建一个占位集合，再立即删除（保留空库）
      await c.db(db).createCollection('__navicat_init__');
      await c.db(db).collection('__navicat_init__').drop();
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropDatabase(name, db) {
    try { await getClient(name).db(db).dropDatabase(); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropTable(name, db, table) {
    try { await getClient(name).db(db).collection(table).drop(); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async truncateTable(name, db, table) {
    try { await getClient(name).db(db).collection(table).deleteMany({}); return { ok: true }; }
    catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...(options ?? {}) };
    const c = getClient(name);
    const tables = await this.listTables(name, db);
    const lines: string[] = [];
    lines.push(`// Navicat MongoDB 导出 (mongosh 脚本)`);
    lines.push(`// Database: ${db}`);
    lines.push(`// Generated: ${new Date().toISOString()}`);
    lines.push(`// 用法: mongosh "<connection>/${db}" --file dump.mongo.js`);
    lines.push(``);
    lines.push(`use("${jsString(db)}");`);
    lines.push(``);

    for (const t of tables) {
      lines.push(`// ===== Collection: ${t.name} =====`);
      if (opts.addDropTable) {
        lines.push(`db.${t.name}.drop();`);
      }
      if (opts.includeStructure) {
        const ddl = await buildCollectionDDL(name, db, t.name);
        lines.push(ddl.replace(/^\/\/ Navicat .*$/m, '').trim());
        lines.push('');
      }
      if (opts.includeData) {
        const docs = await c.db(db).collection(t.name).find().toArray();
        if (docs.length > 0) {
          // 按 500 一批拆分 insertMany，避免单条命令过大
          for (let i = 0; i < docs.length; i += 500) {
            const slice = docs.slice(i, i + 500);
            lines.push(`db.${t.name}.insertMany(${EJSON.stringify(slice, { relaxed: true })});`);
          }
        } else {
          lines.push(`// (空集合 ${t.name})`);
        }
        lines.push('');
      }
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      const coll = c.db(db).collection(table);
      if (mode === 'replace') await coll.deleteMany({});
      const docs = rows.map((r) => {
        const d: Record<string, unknown> = {};
        for (const col of columns) {
          if (r[col] === undefined) continue;
          const v = parseEjsonValue(r[col]);
          if (v === null && col === '_id') continue; // 让 Mongo 自动生成
          d[col] = v;
        }
        return d;
      });
      if (mode === 'update') {
        // upsert by _id
        let modified = 0;
        for (const doc of docs) {
          const id = doc._id;
          if (id === undefined) {
            await coll.insertOne(doc as any);
            modified++;
          } else {
            const r2 = await coll.replaceOne({ _id: id as any }, doc as any, { upsert: true });
            modified += (r2.modifiedCount ?? 0) + (r2.upsertedCount ?? 0);
          }
        }
        return { ok: true, affectedRows: modified };
      }
      const r = await coll.insertMany(docs as any[], { ordered: mode !== 'copy' });
      return { ok: true, affectedRows: r.insertedCount };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      const coll = c.db(db).collection(table);
      const filter = buildPkFilter(pkColumns, pkValues);
      // 不允许更新 _id（Mongo 限制）；保存"$set"前剔除
      const safeChanges = { ...changes };
      delete safeChanges._id;
      const revived = reviveDocument(safeChanges);
      const r = await coll.updateOne(filter, { $set: revived });
      // matchedCount 0 时，提示"快照未匹配"
      if (r.matchedCount === 0) {
        return { ok: false, affectedRows: 0, error: '没有文档与主键匹配（可能已被删除）' };
      }
      return { ok: true, affectedRows: r.modifiedCount };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient(name);
      const coll = c.db(db).collection(table);
      const filters = pkValuesList.map((pkv) => buildPkFilter(pkColumns, pkv));
      const r = await coll.deleteMany({ $or: filters });
      return { ok: true, affectedRows: r.deletedCount };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async insertRow(name, db, table, row) {
    try {
      const c = getClient(name);
      const coll = c.db(db).collection(table);
      const doc: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === undefined) continue;
        if (k === '_id' && (v === null || v === '')) continue; // 自动生成
        doc[k] = parseEjsonValue(v);
      }
      const r = await coll.insertOne(doc as any);
      return {
        ok: true,
        affectedRows: r.acknowledged ? 1 : 0,
        insertedId: r.insertedId instanceof ObjectId ? r.insertedId.toHexString() : String(r.insertedId)
      };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async alterDatabase() { return { ok: false, error: 'MongoDB 不支持库级字符集修改' }; },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const c = getClient(name);
      // 复制集合结构（options + 索引）
      const colls = await c.db(db).listCollections({ name: srcTable }, { nameOnly: false }).toArray();
      const opts: any = colls[0]?.options ?? {};
      // 把 viewOn 之类传错的字段剔掉
      const safeOpts: any = {};
      for (const k of ['capped', 'size', 'max', 'storageEngine', 'validator', 'validationLevel', 'validationAction', 'collation', 'expireAfterSeconds', 'timeseries']) {
        if (opts[k] !== undefined) safeOpts[k] = opts[k];
      }
      await c.db(db).createCollection(newTable, safeOpts);

      // 拷索引（除了 _id_）
      try {
        const idx = await c.db(db).collection(srcTable).indexes();
        const toCreate: IndexDescription[] = idx
          .filter((i) => i.name !== '_id_')
          .map((i) => ({
            key: i.key,
            name: i.name,
            unique: i.unique,
            sparse: i.sparse,
            partialFilterExpression: i.partialFilterExpression,
            expireAfterSeconds: i.expireAfterSeconds,
            collation: i.collation
          }));
        if (toCreate.length > 0) {
          await c.db(db).collection(newTable).createIndexes(toCreate);
        }
      } catch { /* ignore */ }

      if (includeData) {
        await c.db(db).collection(srcTable).aggregate([{ $merge: { into: newTable, whenMatched: 'replace' } }]).toArray();
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      await getClient(name).db(db).collection(oldName).rename(newName);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const c = getClient(name);
      if (op === 'analyze') {
        const r: any = await c.db(db).command({ collStats: table });
        return { ok: true, output: EJSON.stringify(r, { relaxed: true }) };
      } else if (op === 'optimize') {
        try {
          const r: any = await c.db(db).command({ compact: table, force: true });
          return { ok: true, output: `compact ok\n${EJSON.stringify(r, { relaxed: true })}` };
        } catch (e: any) {
          // standalone 才允许 compact；副本集会拒绝
          return { ok: false, output: '', error: `compact 失败: ${e?.message ?? e}（副本集成员请在 secondary 上手动执行）` };
        }
      } else if (op === 'repair') {
        const r: any = await c.db(db).command({ reIndex: table });
        return { ok: true, output: `reIndex ok\n${EJSON.stringify(r, { relaxed: true })}` };
      } else if (op === 'check') {
        const r: any = await c.db(db).command({ validate: table, full: false });
        return { ok: true, output: EJSON.stringify(r, { relaxed: true }) };
      }
      return { ok: false, output: '', error: '未知操作' };
    } catch (e: any) { return { ok: false, output: '', error: e?.message ?? String(e) }; }
  },

  async searchInDatabase(name, db, keyword, options) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...(options ?? {}) };
    const objects: any[] = [];
    const rows: any[] = [];
    if (!keyword) return { objects, rows };
    try {
      const c = getClient(name);
      const colls = await c.db(db).listCollections().toArray();

      // 集合名匹配
      if (opts.searchObjectNames) {
        for (const col of colls) {
          const hay = opts.caseSensitive ? col.name : col.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: 'table', name: col.name, table: col.name });
          }
        }
      }

      if (opts.searchData) {
        // RegExp 转义
        const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const flag = opts.caseSensitive ? '' : 'i';
        for (const col of colls) {
          if (col.type === 'view') continue;
          try {
            const sample = await c.db(db).collection(col.name).find().limit(50).toArray();
            const stringFields = inferStringFields(sample);
            if (stringFields.length === 0) continue;
            const orClauses = stringFields.map((f) => ({ [f]: { $regex: escaped, $options: flag } }));
            const matches = await c.db(db).collection(col.name).find({ $or: orClauses }, { limit: 200 }).toArray();
            for (const m of matches) {
              for (const f of stringFields) {
                const v = (m as any)[f];
                if (typeof v === 'string') {
                  const hay = opts.caseSensitive ? v : v.toLowerCase();
                  if (hay.includes(opts.caseSensitive ? keyword : keyword.toLowerCase())) {
                    rows.push({
                      table: col.name,
                      column: f,
                      value: v.slice(0, 200),
                      pk: { _id: m._id instanceof ObjectId ? m._id.toHexString() : String(m._id) }
                    });
                  }
                }
              }
              if (rows.length >= 500) break;
            }
            if (rows.length >= 500) break;
          } catch { /* ignore per coll */ }
        }
      }
    } catch { /* ignore */ }
    return { objects, rows };
  },

  // ===== 监控：会话 / 进程 =====

  async listSessions(name) {
    const c = getClient(name);
    try {
      const ops: any = await (c.db('admin') as any).command({ currentOp: 1, $all: true });
      const inprog: any[] = ops?.inprog ?? [];
      return inprog.map((o): import('./types').DbSessionInfo => ({
        id: o.opid ?? o.client ?? o.connectionId ?? 'unknown',
        user: o.effectiveUsers?.[0]?.user ?? '',
        host: o.client ?? '',
        db: o.ns ?? '',
        command: typeof o.op === 'string' ? o.op : 'op',
        state: o.waitingForLock ? 'waiting' : 'running',
        durationSec: typeof o.secs_running === 'number' ? o.secs_running : 0,
        sql: o.command ? EJSON.stringify(o.command, { relaxed: true }).slice(0, 500) : ''
      }));
    } catch { return []; }
  },

  async killSession(name, sessionId) {
    const c = getClient(name);
    try {
      const opid = Number(sessionId);
      if (!Number.isFinite(opid)) return { ok: false, error: '无效的 opid' };
      await (c.db('admin') as any).command({ killOp: 1, op: opid });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  // ===== 服务器统计 =====

  async serverStats(name) {
    const c = getClient(name);
    const variables: { name: string; value: string; group?: string }[] = [];
    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const buildInfo: any = await (c.db('admin') as any).command({ buildInfo: 1 });
      for (const k of ['version', 'gitVersion', 'sysInfo', 'maxBsonObjectSize', 'storageEngines', 'modules', 'allocator', 'javascriptEngine', 'bits', 'debug', 'openssl']) {
        if (buildInfo[k] !== undefined) {
          variables.push({ name: k, value: jsonString(buildInfo[k]), group: 'BuildInfo' });
        }
      }
    } catch { /* ignore */ }
    try {
      const params: any = await (c.db('admin') as any).command({ getParameter: '*' }).catch(() => ({}));
      for (const [k, v] of Object.entries(params)) {
        if (k === 'ok' || k === '$clusterTime' || k === 'operationTime') continue;
        variables.push({ name: k, value: jsonString(v), group: 'Parameter' });
      }
    } catch { /* ignore */ }
    try {
      const hostInfo: any = await (c.db('admin') as any).command({ hostInfo: 1 });
      flattenInto(hostInfo.system ?? {}, '', 'HostInfo.system', variables);
      flattenInto(hostInfo.os ?? {}, '', 'HostInfo.os', variables);
      flattenInto(hostInfo.extra ?? {}, '', 'HostInfo.extra', variables);
    } catch { /* ignore */ }
    try {
      const ss: any = await (c.db('admin') as any).command({ serverStatus: 1 });
      for (const k of ['connections', 'opcounters', 'opcountersRepl', 'network', 'mem', 'globalLock', 'locks', 'wiredTiger', 'metrics', 'transactions', 'tcmalloc', 'extra_info', 'asserts', 'flowControl']) {
        if (ss?.[k] && typeof ss[k] === 'object') {
          flattenInto(ss[k], '', k, status);
        }
      }
      // 汇总顶层简单字段
      for (const k of ['host', 'version', 'process', 'pid', 'uptime', 'uptimeMillis', 'localTime']) {
        if (ss?.[k] !== undefined) status.push({ name: k, value: jsonString(ss[k]), group: 'general' });
      }
    } catch { /* ignore */ }
    try {
      const repl: any = await (c.db('admin') as any).command({ replSetGetStatus: 1 });
      flattenInto(repl, '', 'ReplicaSet', status);
    } catch { /* not a replica set */ }
    try {
      const sh: any = await (c.db('admin') as any).command({ getShardMap: 1 });
      flattenInto(sh, '', 'Sharding', status);
    } catch { /* not sharded */ }
    return { variables, status };
  },

  // ===== 用户管理 =====

  async listUsers(name, db) {
    const c = getClient(name);
    try {
      const targetDb = db ?? 'admin';
      const r: any = await (c.db(targetDb) as any).command({ usersInfo: 1 });
      return ((r.users ?? []) as any[]).map((u): import('./types').DbUserInfo => ({
        user: String(u.user ?? ''),
        host: String(u.db ?? targetDb),
        plugin: Array.isArray(u.mechanisms) ? u.mechanisms.join(',') : 'SCRAM',
        locked: false,
        superuser: Array.isArray(u.roles) && u.roles.some((rr: any) =>
          rr.role === 'root' || rr.role === 'userAdminAnyDatabase' || rr.role === 'dbOwner'),
        comment: Array.isArray(u.roles)
          ? u.roles.map((rr: any) => `${rr.role}@${rr.db}`).join(', ')
          : ''
      }));
    } catch { return []; }
  },

  async createUser(name, opts) {
    const c = getClient(name);
    try {
      const targetDb = opts.defaultDb ?? 'admin';
      const roles: any[] = opts.superuser
        ? [{ role: 'root', db: 'admin' }]
        : [{ role: 'readWrite', db: targetDb }];
      await (c.db(targetDb) as any).command({
        createUser: opts.user,
        pwd: opts.password ?? opts.user,
        roles
      });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user, host) {
    const c = getClient(name);
    try {
      await (c.db(host || 'admin') as any).command({ dropUser: user });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password, host) {
    const c = getClient(name);
    try {
      await (c.db(host || 'admin') as any).command({ updateUser: user, pwd: password });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked() {
    return { ok: false, error: 'MongoDB 没有原生 LOCK 概念，请改密 / DROP 用户后重建' };
  },

  async listUserGrants(name, user, host) {
    const c = getClient(name);
    try {
      const r: any = await (c.db(host || 'admin') as any).command({
        usersInfo: { user, db: host || 'admin' },
        showPrivileges: true
      });
      const u = (r.users ?? [])[0];
      if (!u) return [];
      const grants: string[] = [];
      for (const role of (u.roles ?? [])) grants.push(`ROLE ${role.role} ON ${role.db}`);
      for (const p of (u.inheritedPrivileges ?? [])) {
        const res = p.resource ? jsonString(p.resource) : '?';
        const acts = (p.actions ?? []).join(',');
        grants.push(`PRIV ${acts} ON ${res}`);
      }
      return grants;
    } catch { return []; }
  },

  async grantPrivileges(name, change) {
    const c = getClient(name);
    try {
      const targetDb = change.db || 'admin';
      const role = change.privileges === 'ALL'
        ? 'dbOwner'
        : (change.privileges as string[]).every((p) => p.toUpperCase() === 'SELECT') ? 'read' : 'readWrite';
      await (c.db(targetDb) as any).command({
        grantRolesToUser: change.user,
        roles: [{ role, db: targetDb }]
      });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    const c = getClient(name);
    try {
      const targetDb = change.db || 'admin';
      const role = change.privileges === 'ALL'
        ? 'dbOwner'
        : (change.privileges as string[]).every((p) => p.toUpperCase() === 'SELECT') ? 'read' : 'readWrite';
      await (c.db(targetDb) as any).command({
        revokeRolesFromUser: change.user,
        roles: [{ role, db: targetDb }]
      });
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

// =============================================================================
// 辅助实现
// =============================================================================

/** 把 _id 字符串还原成 ObjectId，构造 updateOne / deleteMany 的 filter。 */
function buildPkFilter(pkColumns: string[], pkValues: Record<string, unknown>): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (pkColumns.length === 0) {
    if (pkValues._id !== undefined) filter._id = parseEjsonValue(pkValues._id);
    return filter;
  }
  for (const col of pkColumns) {
    const v = pkValues[col];
    filter[col] = col === '_id' ? parseEjsonValue(v) : v;
  }
  return filter;
}

/** 把 mongo 命令 / mongosh 调用统一执行。 */
async function runMongoCommand(
  name: string,
  command: string,
  db: string | undefined,
  session?: ClientSession
): Promise<import('./types').ExecuteResult> {
  const c = getClient(name);
  const text = (command ?? '').trim().replace(/;\s*$/, '');
  if (!text) return { rows: [] };

  // 1) 直接 JSON 命令（{ ping: 1 }）
  if (text.startsWith('{')) {
    try {
      const parsed = EJSON.parse(relaxJsonKeys(text), { relaxed: true }) as Document;
      const r = await c.db(db ?? 'admin').command(parsed, { session });
      return { rows: [mongoDocToRow(r)] };
    } catch (e: any) {
      return { error: `命令执行失败: ${e?.message ?? e}` };
    }
  }

  // 2) mongosh 风格：db.<coll>.<method>(...)
  const parsed = parseShellCommand(text);
  if (!parsed) {
    return { error: 'MongoDB 命令解析失败：请输入 JSON（如 {"ping":1}）或 mongosh 风格调用（如 db.coll.find({}).limit(10)）' };
  }

  try {
    return await execShellChain(c, db, parsed, session);
  } catch (e: any) {
    return { error: e?.message ?? String(e) };
  }
}

/** 执行 db.<coll>.<method>(...) 链 */
async function execShellChain(
  c: MongoClient,
  db: string | undefined,
  parsed: ParsedShellCommand,
  session?: ClientSession
): Promise<import('./types').ExecuteResult> {
  const dbName = db ?? 'admin';
  if (parsed.isDbCommand) {
    const m = parsed.chain[0];
    const args = parseShellArgs(m.argsText);
    if (m.method === 'adminCommand') {
      const r = await c.db('admin').command(args[0] as Document, { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === 'runCommand') {
      const r = await c.db(dbName).command(args[0] as Document, { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === 'getCollectionNames') {
      const list = await c.db(dbName).listCollections().toArray();
      return { rows: list.map((x) => ({ name: x.name, type: x.type })) };
    }
    if (m.method === 'stats') {
      const r: any = await c.db(dbName).command({ dbStats: 1 }, { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === 'version') {
      const r: any = await c.db('admin').command({ buildInfo: 1 }, { session });
      return { rows: [{ version: r.version }] };
    }
    return { error: `不支持的 db.${m.method}(...) 调用` };
  }

  const coll = c.db(dbName).collection(parsed.collection);
  // 第一段必须是 collection-level 操作；后续是 cursor 修饰符
  const head = parsed.chain[0];
  const headArgs = parseShellArgs(head.argsText);

  // 把 cursor 修饰符（limit/skip/sort/project/forEach/toArray/count/explain 等）累积起来
  const tail = parsed.chain.slice(1);
  let limit: number | undefined;
  let skip: number | undefined;
  let sort: Document | undefined;
  let project: Document | undefined;
  let returnAsCount = false;
  let returnAsExplain: 'queryPlanner' | 'executionStats' | undefined;

  for (const t of tail) {
    const a = parseShellArgs(t.argsText);
    if (t.method === 'limit') limit = Number(a[0]);
    else if (t.method === 'skip') skip = Number(a[0]);
    else if (t.method === 'sort') sort = a[0] as Document;
    else if (t.method === 'project' || t.method === 'projection') project = a[0] as Document;
    else if (t.method === 'count' || t.method === 'size') returnAsCount = true;
    else if (t.method === 'explain') returnAsExplain = (a[0] as any) === 'executionStats' ? 'executionStats' : 'queryPlanner';
    else if (t.method === 'toArray' || t.method === 'forEach' || t.method === 'pretty' || t.method === 'next') { /* no-op */ }
    else throw new Error(`不支持的 cursor 修饰符: ${t.method}`);
  }

  switch (head.method) {
    case 'find': {
      const filter = (headArgs[0] as Document) ?? {};
      const proj = (headArgs[1] as Document) ?? project;
      let cursor = coll.find(filter, { projection: proj, session });
      if (sort) cursor = cursor.sort(sort);
      if (skip) cursor = cursor.skip(skip);
      if (limit) cursor = cursor.limit(limit);
      if (returnAsExplain) {
        const ex: any = await cursor.explain(returnAsExplain);
        return { rows: [mongoDocToRow(ex)] };
      }
      if (returnAsCount) {
        const n = await coll.countDocuments(filter, { session });
        return { rows: [{ count: n }] };
      }
      const docs = await cursor.toArray();
      return { rows: docs.map((d) => mongoDocToRow(d)) };
    }
    case 'findOne': {
      const filter = (headArgs[0] as Document) ?? {};
      const proj = (headArgs[1] as Document) ?? project;
      const doc = await coll.findOne(filter, { projection: proj, session });
      return { rows: doc ? [mongoDocToRow(doc)] : [] };
    }
    case 'count':
    case 'countDocuments': {
      const filter = (headArgs[0] as Document) ?? {};
      const n = await coll.countDocuments(filter, { session });
      return { rows: [{ count: n }] };
    }
    case 'estimatedDocumentCount': {
      const n = await coll.estimatedDocumentCount();
      return { rows: [{ count: n }] };
    }
    case 'distinct': {
      const field = String(headArgs[0]);
      const filter = (headArgs[1] as Document) ?? {};
      const arr = await coll.distinct(field, filter, { session });
      return { rows: arr.map((v, i) => ({ '#': i + 1, value: bsonToDisplay(v) })) };
    }
    case 'aggregate': {
      const pipeline = (headArgs[0] as any[]) ?? [];
      const docs = await coll.aggregate(pipeline as Document[], { session, allowDiskUse: true }).toArray();
      return { rows: docs.map((d) => mongoDocToRow(d)) };
    }
    case 'insertOne': {
      const doc = headArgs[0] as Document;
      const r = await coll.insertOne(doc, { session });
      return { rows: [{ acknowledged: r.acknowledged, insertedId: bsonToDisplay(r.insertedId) }], affectedRows: 1 };
    }
    case 'insertMany': {
      const docs = headArgs[0] as Document[];
      const r = await coll.insertMany(docs, { session });
      return {
        rows: [{ acknowledged: r.acknowledged, insertedCount: r.insertedCount }],
        affectedRows: r.insertedCount
      };
    }
    case 'updateOne': {
      const filter = headArgs[0] as Document;
      const update = headArgs[1] as Document;
      const opts = (headArgs[2] as Document) ?? {};
      const r = await coll.updateOne(filter, update, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount, upsertedId: r.upsertedId ? bsonToDisplay(r.upsertedId) : null }],
        affectedRows: r.modifiedCount
      };
    }
    case 'updateMany': {
      const filter = headArgs[0] as Document;
      const update = headArgs[1] as Document;
      const opts = (headArgs[2] as Document) ?? {};
      const r = await coll.updateMany(filter, update, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount }],
        affectedRows: r.modifiedCount
      };
    }
    case 'replaceOne': {
      const filter = headArgs[0] as Document;
      const replacement = headArgs[1] as Document;
      const opts = (headArgs[2] as Document) ?? {};
      const r = await coll.replaceOne(filter, replacement, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount }],
        affectedRows: r.modifiedCount
      };
    }
    case 'deleteOne': {
      const filter = headArgs[0] as Document;
      const r = await coll.deleteOne(filter, { session });
      return { rows: [{ deletedCount: r.deletedCount }], affectedRows: r.deletedCount };
    }
    case 'deleteMany':
    case 'remove': {
      const filter = (headArgs[0] as Document) ?? {};
      const r = await coll.deleteMany(filter, { session });
      return { rows: [{ deletedCount: r.deletedCount }], affectedRows: r.deletedCount };
    }
    case 'createIndex': {
      const keys = headArgs[0] as Document;
      const opts = (headArgs[1] as Document) ?? {};
      const idxName = await coll.createIndex(keys, opts);
      return { rows: [{ createdIndex: idxName }] };
    }
    case 'createIndexes': {
      const idx = headArgs[0] as IndexDescription[];
      const r = await coll.createIndexes(idx);
      return { rows: r.map((n, i) => ({ '#': i + 1, name: n })) };
    }
    case 'dropIndex': {
      const r = await coll.dropIndex(String(headArgs[0]));
      return { rows: [mongoDocToRow(r as any)] };
    }
    case 'dropIndexes': {
      const r = await coll.dropIndexes();
      return { rows: [mongoDocToRow(r as any)] };
    }
    case 'getIndexes':
    case 'indexes': {
      const idx = await coll.indexes();
      return { rows: idx.map((i) => mongoDocToRow(i as any)) };
    }
    case 'stats': {
      const r: any = await c.db(dbName).command({ collStats: parsed.collection });
      return { rows: [mongoDocToRow(r)] };
    }
    case 'drop': {
      const r = await coll.drop();
      return { rows: [{ dropped: r }] };
    }
    case 'renameCollection': {
      const newName = String(headArgs[0]);
      await coll.rename(newName);
      return { rows: [{ ok: 1, renamedTo: newName }] };
    }
    case 'bulkWrite': {
      const ops = headArgs[0] as any[];
      const r = await coll.bulkWrite(ops, { session });
      return { rows: [{
        insertedCount: r.insertedCount,
        matchedCount: r.matchedCount,
        modifiedCount: r.modifiedCount,
        deletedCount: r.deletedCount,
        upsertedCount: r.upsertedCount
      }], affectedRows: (r.modifiedCount ?? 0) + (r.insertedCount ?? 0) + (r.deletedCount ?? 0) + (r.upsertedCount ?? 0) };
    }
    default:
      throw new Error(`不支持的方法: ${head.method}`);
  }
}

/**
 * 拆分多条 mongo 命令。
 *
 * 简单规则：用 ;\n 或行末 ;<eol> 作为分隔符，但要避免被字符串里的 ; 误伤。
 */
export function splitMongoScript(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  let inSingle = false, inDouble = false, inBack = false, escape = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) { buf += ch; escape = false; continue; }
    if (ch === '\\') { buf += ch; escape = true; continue; }
    if (inSingle) { buf += ch; if (ch === "'") inSingle = false; continue; }
    if (inDouble) { buf += ch; if (ch === '"') inDouble = false; continue; }
    if (inBack)   { buf += ch; if (ch === '`') inBack = false; continue; }
    if (ch === "'") { inSingle = true; buf += ch; continue; }
    if (ch === '"') { inDouble = true; buf += ch; continue; }
    if (ch === '`') { inBack = true; buf += ch; continue; }
    if (ch === '{' || ch === '[' || ch === '(') { depth++; buf += ch; continue; }
    if (ch === '}' || ch === ']' || ch === ')') { depth--; buf += ch; continue; }
    if (ch === ';' && depth === 0) {
      const s = buf.trim();
      if (s) out.push(s);
      buf = '';
      continue;
    }
    buf += ch;
  }
  // 兼容多行：换行也尝试拆分（仅在 depth==0 且 buf 已完整）
  const last = buf.trim();
  if (last) {
    // 进一步按 \n 拆，避免一些用户漏掉分号
    for (const piece of last.split(/\n(?=db\.|use\b|\{)/)) {
      const p = piece.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

/** 集合的 mongosh 风格 DDL：createCollection + 索引 + 抽样字段说明 + 一份样例文档 */
async function buildCollectionDDL(name: string, db: string, table: string): Promise<string> {
  try {
    const c = getClient(name);
    const colls = await c.db(db).listCollections({ name: table }, { nameOnly: false }).toArray();
    if (colls.length === 0) return `// 集合不存在: ${db}.${table}`;
    const meta: any = colls[0];
    const opts: any = meta.options ?? {};

    const lines: string[] = [];
    lines.push(`// Navicat MongoDB DDL`);
    lines.push(`// Database:   ${db}`);
    lines.push(`// Collection: ${table}`);
    lines.push(`// Type:       ${meta.type ?? 'collection'}`);
    lines.push('');
    lines.push(`use("${jsString(db)}");`);
    lines.push('');

    // createCollection / createView
    if (meta.type === 'view' && opts.viewOn) {
      lines.push(`db.createView(${EJSON.stringify({ name: table }, { relaxed: true })}, ${jsString(opts.viewOn)}, ${EJSON.stringify(opts.pipeline ?? [], { relaxed: true })});`);
    } else if (opts.timeseries) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ timeseries: opts.timeseries, expireAfterSeconds: opts.expireAfterSeconds }, { relaxed: true })});`);
    } else if (opts.capped) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ capped: true, size: opts.size, max: opts.max }, { relaxed: true })});`);
    } else if (opts.validator) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ validator: opts.validator, validationLevel: opts.validationLevel, validationAction: opts.validationAction }, { relaxed: true })});`);
    } else {
      lines.push(`db.createCollection(${jsString(table)});`);
    }
    lines.push('');

    // 索引
    try {
      const idx = await c.db(db).collection(table).indexes();
      const non_id = idx.filter((i) => i.name !== '_id_');
      if (non_id.length > 0) {
        lines.push(`// ----- Indexes (${non_id.length}) -----`);
        for (const i of non_id) {
          const optsObj: any = {
            name: i.name,
            unique: i.unique,
            sparse: i.sparse,
            partialFilterExpression: i.partialFilterExpression,
            expireAfterSeconds: i.expireAfterSeconds,
            collation: i.collation
          };
          // 清掉 undefined
          for (const k of Object.keys(optsObj)) if (optsObj[k] === undefined) delete optsObj[k];
          lines.push(`db.${table}.createIndex(${EJSON.stringify(i.key, { relaxed: true })}, ${EJSON.stringify(optsObj, { relaxed: true })});`);
        }
        lines.push('');
      }
    } catch { /* ignore */ }

    // 抽样字段
    try {
      const cols = await MongoDriver.getTableColumns(name, db, table);
      if (cols.length > 0) {
        lines.push(`// ----- Inferred fields (sampled) -----`);
        for (const c2 of cols) {
          lines.push(`//   ${c2.pk ? '*' : ' '} ${c2.name.padEnd(24)} ${c2.type.padEnd(12)} ${c2.comment ?? ''}`);
        }
        lines.push('');
      }
      const sample = await c.db(db).collection(table).findOne();
      if (sample) {
        lines.push(`// ----- Sample document -----`);
        lines.push(`// ${EJSON.stringify(sample, { relaxed: true })}`);
      }
    } catch { /* ignore */ }

    return lines.join('\n');
  } catch (e: any) {
    return `// 获取 DDL 失败: ${e?.message ?? e}`;
  }
}

/** 推断字符串字段（用于全库搜索） */
function inferStringFields(docs: Document[]): string[] {
  const fields = new Set<string>();
  for (const d of docs) {
    for (const [k, v] of Object.entries(d)) {
      if (typeof v === 'string') fields.add(k);
    }
  }
  return Array.from(fields);
}

/** 把任意值变成 JS 字符串字面量 */
function jsString(s: string | number | undefined): string {
  return JSON.stringify(String(s ?? ''));
}

/** EJSON 序列化但兜底 */
function jsonString(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return EJSON.stringify(v as Document, { relaxed: true }); } catch { return String(v); }
}

/** 把对象拍平塞进 KV 列表 */
function flattenInto(
  obj: any, prefix: string, group: string,
  arr: { name: string; value: string; group?: string }[]
) {
  if (!obj || typeof obj !== 'object') return;
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      flattenInto(v, full, group, arr);
    } else {
      arr.push({ name: full, value: jsonString(v), group });
    }
  }
}

export async function closeAllMongo(): Promise<void> {
  for (const [n, c] of clients.entries()) {
    try { await c.close(); } catch { /* ignore */ }
    clients.delete(n);
  }
  configs.clear();
  runningQueries.clear();
}
