import IORedis, { Redis } from 'ioredis';
import {
  ConnectionConfig, ColumnMeta, TableMeta,
  DbDriver
} from './types';
import { buildTlsOptions } from '../netHelpers';

/**
 * Redis 驱动 - 概念映射：
 *   "数据库"   = Redis 的 16 个 DB（db0 ~ db15）
 *   "表"       = key 模式分组（按第一段冒号前缀分组，如 user:* / session:*）
 *   "列"       = 固定 4 列：key / type / ttl / value（serialize 后）
 *   "DDL"      = 分组的统计信息（key 数、类型分布、估算内存占用）
 *
 * 由于 Redis 不是 SQL，渲染端的 SQL 流程在 dbService 里会被重定向到此驱动的
 * getTableData / insertRow / updateRow / deleteRows 上，使数据网格、编辑、
 * 删除等业务流和 SQL 数据库保持一致体验。
 *
 * 行编辑约定：
 *   row = {
 *     key:   string,                   // 必填
 *     type:  'string'|'list'|'set'|'zset'|'hash'|'stream',  // 默认 string
 *     ttl?:  number,                   // 秒；-1 = 永不过期；undefined = 不动 ttl
 *     value: any                       // 内容
 *       string  → 字符串
 *       list    → JSON 数组（按顺序 RPUSH）
 *       set     → JSON 数组（SADD，自动去重）
 *       hash    → JSON 对象（{field: value} → HSET）
 *       zset    → JSON 数组 [{member, score}] 或对象 {member: score}（ZADD）
 *   }
 */

const clients = new Map<string, Redis>();
const configs = new Map<string, ConnectionConfig>();
/** 跟踪正在执行的可取消请求，键: queryId */
const runningQueries = new Map<string, { connName: string; client: Redis }>();

type RedisType = 'string' | 'list' | 'set' | 'zset' | 'hash' | 'stream' | 'none';

function makeClient(cfg: ConnectionConfig, dbIdx = 0): Redis {
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  return new IORedis({
    host: cfg.host,
    port: cfg.port,
    username: cfg.user || undefined,
    password: cfg.password || undefined,
    db: dbIdx,
    connectTimeout: 5000,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    tls: tls
      ? {
          ca: tls.ca as any,
          cert: tls.cert as any,
          key: tls.key as any,
          rejectUnauthorized: tls.rejectUnauthorized,
          servername: tls.servername
        }
      : undefined
  });
}

function getClient(name: string): Redis {
  const c = clients.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}

async function selectDb(client: Redis, db: string) {
  const idx = Number(String(db).replace(/^db/i, '')) || 0;
  await client.select(idx);
}

/** 把 SCAN 拆分的所有匹配 key 一次性取出（带数量上限保护） */
async function scanAllKeys(client: Redis, pattern: string, hardLimit = 200000): Promise<string[]> {
  const keys: string[] = [];
  let cursor = '0';
  do {
    const [next, batch] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
    cursor = next;
    if (batch.length > 0) keys.push(...batch);
    if (keys.length >= hardLimit) break;
  } while (cursor !== '0');
  return keys;
}

/** 解析"行 row" 中的 type 字段，缺省为 string */
function rowType(row: Record<string, unknown>): RedisType {
  const t = String(row.type ?? 'string').toLowerCase();
  if (['string', 'list', 'set', 'zset', 'hash', 'stream'].includes(t)) return t as RedisType;
  return 'string';
}

/** 把 row.value 转换为对应类型的有效负载 */
function parseValueForType(value: unknown, type: RedisType): any {
  if (value === null || value === undefined) return null;
  if (type === 'string' || type === 'stream') return String(value);

  // 其他类型支持 JSON 字符串或已是对象 / 数组
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return type === 'hash' ? {} : [];
    try { return JSON.parse(trimmed); }
    catch {
      // 不是 JSON：list/set 当成单元素，hash/zset 报错
      if (type === 'list' || type === 'set') return [trimmed];
      throw new Error(`${type} 类型 value 必须是 JSON ${type === 'hash' ? '对象' : '数组'}`);
    }
  }
  return value;
}

/** 写入一个 key（给定类型 + 已解析 value） */
async function writeKey(c: Redis, key: string, type: RedisType, parsed: any): Promise<void> {
  if (type === 'string') {
    await c.set(key, String(parsed ?? ''));
    return;
  }
  if (type === 'list') {
    if (!Array.isArray(parsed)) throw new Error('list 类型 value 必须是数组');
    await c.del(key);
    if (parsed.length > 0) await c.rpush(key, ...parsed.map(String));
    return;
  }
  if (type === 'set') {
    if (!Array.isArray(parsed)) throw new Error('set 类型 value 必须是数组');
    await c.del(key);
    if (parsed.length > 0) await c.sadd(key, ...parsed.map(String));
    return;
  }
  if (type === 'hash') {
    if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null) {
      throw new Error('hash 类型 value 必须是 JSON 对象');
    }
    await c.del(key);
    const flat: string[] = [];
    for (const [f, v] of Object.entries(parsed as Record<string, unknown>)) {
      flat.push(f, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    if (flat.length > 0) await (c as any).hset(key, ...flat);
    return;
  }
  if (type === 'zset') {
    let pairs: [number, string][] = [];
    if (Array.isArray(parsed)) {
      pairs = parsed.map((it: any) => {
        if (it && typeof it === 'object' && 'member' in it) return [Number(it.score ?? 0), String(it.member)];
        if (Array.isArray(it) && it.length >= 2) return [Number(it[1] ?? 0), String(it[0])];
        return [0, String(it)];
      });
    } else if (parsed && typeof parsed === 'object') {
      pairs = Object.entries(parsed as Record<string, unknown>).map(([m, s]) => [Number(s) || 0, String(m)]);
    }
    await c.del(key);
    if (pairs.length > 0) {
      const args: (string | number)[] = [];
      for (const [score, member] of pairs) args.push(score, member);
      await (c as any).zadd(key, ...args);
    }
    return;
  }
  throw new Error(`不支持的 Redis 类型: ${type}`);
}

/** 读取一个 key 的 value（按类型自动序列化） */
async function readValue(c: Redis, key: string, type: RedisType): Promise<unknown> {
  try {
    if (type === 'string') return await c.get(key);
    if (type === 'list') return await c.lrange(key, 0, -1);
    if (type === 'set') return await c.smembers(key);
    if (type === 'hash') return await c.hgetall(key);
    if (type === 'zset') {
      const arr = await c.zrange(key, 0, -1, 'WITHSCORES');
      const out: { member: string; score: number }[] = [];
      for (let i = 0; i < arr.length; i += 2) out.push({ member: String(arr[i]), score: Number(arr[i + 1]) });
      return out;
    }
    if (type === 'stream') {
      try {
        const r: any = await (c as any).xrange(key, '-', '+', 'COUNT', 100);
        return r;
      } catch { return null; }
    }
  } catch { return null; }
  return null;
}

/** 对字符串 SQL escape：把任意 UTF-8 字符串嵌入双引号字面量。 */
function quoteRedisLiteral(s: string): string {
  return '"' + String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"';
}

/** 把命令字符串拆分（支持 "GET \"with space\"" / 'SET k v') */
function splitCommandLine(cmd: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inSingle = false, inDouble = false;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (inSingle) {
      if (ch === "'") inSingle = false; else cur += ch;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < cmd.length) { cur += cmd[++i]; continue; }
      if (ch === '"') inDouble = false; else cur += ch;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export const RedisDriver: DbDriver = {
  type: 'Redis',

  async test(cfg) {
    const c = makeClient(cfg);
    try {
      await c.connect();
      await c.ping();
      c.disconnect();
      return { ok: true };
    } catch (e: any) {
      try { c.disconnect(); } catch { /* ignore */ }
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async open(cfg) {
    if (clients.has(cfg.name)) return { ok: true };
    try {
      const c = makeClient(cfg);
      await c.connect();
      await c.ping();
      clients.set(cfg.name, c);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async close(name) {
    const c = clients.get(name);
    if (c) { try { c.disconnect(); } catch { /* ignore */ } clients.delete(name); }
    configs.delete(name);
    // 清理可能残留的 query 引用
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) runningQueries.delete(qid);
    }
  },

  async listDatabases(name) {
    const c = getClient(name);
    let dbCount = 16;
    try {
      const r = await c.config('GET', 'databases');
      if (Array.isArray(r) && r[1]) dbCount = Number(r[1]);
    } catch { /* ignore */ }
    return Array.from({ length: dbCount }).map((_, i) => `db${i}`);
  },

  async listTables(name, db) {
    const c = getClient(name);
    await selectDb(c, db);
    const groups = new Map<string, number>();
    let cursor = '0';
    do {
      const [next, batch] = await c.scan(cursor, 'COUNT', 1000);
      cursor = next;
      for (const k of batch) {
        const idx = k.indexOf(':');
        const seg = idx >= 0 ? k.slice(0, idx) : '(无前缀)';
        groups.set(seg, (groups.get(seg) ?? 0) + 1);
      }
    } while (cursor !== '0');
    return Array.from(groups).map(([prefix, count]): TableMeta => ({
      name: prefix,
      rows: count,
      engine: 'Redis',
      comment: prefix === '(无前缀)' ? '不带冒号前缀的 key' : `按 ${prefix}:* 模式分组的 keys`
    }));
  },

  async listViews() { return []; },
  async listFunctions() { return { functions: [], procedures: [] }; },
  async listTriggers() { return []; },
  async listSequences() { return []; },
  async listMaterializedViews() { return []; },
  async listSynonyms() { return []; },
  async listPartitions() { return []; },
  async getTableIndexes() { return []; },
  async getTableForeignKeys() { return []; },

  async getTableColumns(_name, _db, _table) {
    return [
      { name: 'key', type: 'string', nullable: false, pk: true } as ColumnMeta,
      { name: 'type', type: 'enum(string,list,set,hash,zset,stream)', nullable: false, pk: false },
      { name: 'ttl', type: 'integer', nullable: true, pk: false, comment: '剩余秒数；-1 = 永不过期；-2 = 已过期' },
      { name: 'value', type: 'json', nullable: true, pk: false, comment: '内容；list/set/hash/zset 自动 JSON 序列化' }
    ];
  },

  async getTableData(name, db, table, page, pageSize) {
    const c = getClient(name);
    await selectDb(c, db);

    const isUngrouped = table === '(无前缀)';
    const pattern = isUngrouped ? '*' : `${table}:*`;

    const allKeys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await c.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
      cursor = next;
      if (isUngrouped) {
        // pattern 是 *，要再过滤掉所有带 ':' 的
        for (const k of batch) if (!k.includes(':')) allKeys.push(k);
      } else {
        allKeys.push(...batch);
      }
      if (allKeys.length >= 200000) break;
    } while (cursor !== '0');

    // 按 key 排序，便于稳定分页
    allKeys.sort();
    const total = allKeys.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const slice = allKeys.slice(offset, offset + pageSize);

    // pipeline 拉取 type / ttl，加速
    if (slice.length === 0) return { rows: [], total };

    const pipe = c.pipeline();
    for (const k of slice) { pipe.type(k); pipe.ttl(k); }
    const ress = await pipe.exec();
    const types: RedisType[] = [];
    const ttls: number[] = [];
    for (let i = 0; i < slice.length; i++) {
      const tRes = ress?.[i * 2];
      const ttlRes = ress?.[i * 2 + 1];
      types.push((tRes?.[1] as RedisType) ?? 'none');
      ttls.push(Number(ttlRes?.[1] ?? -2));
    }

    // pipeline 拉取 value（按类型）
    const valuePipe = c.pipeline();
    for (let i = 0; i < slice.length; i++) {
      const t = types[i];
      const k = slice[i];
      if (t === 'string') valuePipe.get(k);
      else if (t === 'list') valuePipe.lrange(k, 0, 99);
      else if (t === 'set') valuePipe.smembers(k);
      else if (t === 'hash') valuePipe.hgetall(k);
      else if (t === 'zset') valuePipe.zrange(k, 0, 99, 'WITHSCORES');
      else valuePipe.exists(k);
    }
    const valRess = await valuePipe.exec();

    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < slice.length; i++) {
      const t = types[i];
      const raw = valRess?.[i]?.[1];
      let value: unknown;
      if (t === 'zset' && Array.isArray(raw)) {
        const out: { member: string; score: number }[] = [];
        for (let j = 0; j < (raw as any[]).length; j += 2) {
          out.push({ member: String((raw as any[])[j]), score: Number((raw as any[])[j + 1]) });
        }
        value = out;
      } else if (t === 'string') {
        value = raw;
      } else {
        value = raw;
      }
      rows.push({
        key: slice[i],
        type: t,
        ttl: ttls[i],
        value: typeof value === 'object' && value !== null ? JSON.stringify(value) : value
      });
    }
    return { rows, total };
  },

  async getAllTableData(name, db, table) {
    const r = await this.getTableData(name, db, table, 1, Number.MAX_SAFE_INTEGER);
    return r.rows;
  },

  async execute(name, cmd, db) {
    try {
      const c = getClient(name);
      if (db) await selectDb(c, db);
      const trimmed = (cmd ?? '').trim();
      if (!trimmed) return { rows: [] };

      const parts = splitCommandLine(trimmed);
      if (parts.length === 0) return { rows: [] };
      const op = parts[0].toUpperCase();
      const args = parts.slice(1);
      const r = await (c as any).call(op, ...args);
      // 把结果统一规整成行集合，方便 UI 表格渲染
      return { rows: redisResultToRows(op, r) };
    } catch (e: any) {
      return { error: e?.message ?? String(e) };
    }
  },

  async executeScript(name, sql, db) {
    const lines = (sql ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const results: any[] = [];
    let totalOk = 0, totalFail = 0;
    for (const line of lines) {
      const r = await this.execute(name, line, db);
      if (r.error) {
        results.push({ sql: line, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({ sql: line, ok: true, rowCount: r.rows?.length ?? 0 });
        totalOk++;
      }
    }
    return { results, totalOk, totalFail };
  },

  async executeCancellable(name, sql, db, queryId) {
    const c = getClient(name);
    runningQueries.set(queryId, { connName: name, client: c });
    try {
      return await this.execute(name, sql, db);
    } finally {
      runningQueries.delete(queryId);
    }
  },

  async cancelQuery(_name, queryId) {
    const info = runningQueries.get(queryId);
    if (!info) return { ok: false, error: '查询已结束或不存在' };
    try {
      // ioredis 不能撤销已发出的命令，但可以通过 disconnect+reconnect 终止长任务
      info.client.disconnect();
      runningQueries.delete(queryId);
      // 重新建立连接（用原 cfg）
      const cfg = configs.get(info.connName);
      if (cfg) {
        const fresh = makeClient(cfg);
        await fresh.connect();
        clients.set(info.connName, fresh);
      }
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  },

  async getCreateTableDDL(name, db, table) {
    // 给出该 prefix 分组的概览（key 数 / 类型分布 / 估计内存）
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const isUngrouped = table === '(无前缀)';
      const pattern = isUngrouped ? '*' : `${table}:*`;
      const keys = await scanAllKeys(c, pattern, 50000);
      const filtered = isUngrouped ? keys.filter((k) => !k.includes(':')) : keys;
      const sample = filtered.slice(0, 1000);

      const typeCount: Record<string, number> = {};
      let totalMem = 0;
      const pipe = c.pipeline();
      for (const k of sample) { pipe.type(k); pipe.call('MEMORY', 'USAGE', k); }
      const ress = await pipe.exec();
      for (let i = 0; i < sample.length; i++) {
        const t = String(ress?.[i * 2]?.[1] ?? 'none');
        typeCount[t] = (typeCount[t] ?? 0) + 1;
        const m = Number(ress?.[i * 2 + 1]?.[1] ?? 0);
        if (Number.isFinite(m)) totalMem += m;
      }
      const avgMem = sample.length > 0 ? Math.round(totalMem / sample.length) : 0;

      const lines: string[] = [];
      lines.push(`-- Redis 分组概览: ${table}`);
      lines.push(`-- 数据库: ${db}`);
      lines.push(`-- 键模式: ${isUngrouped ? '(不含冒号)' : `${table}:*`}`);
      lines.push(`-- 键总数: ${filtered.length}${filtered.length >= 50000 ? ' (>= 上限，已截断)' : ''}`);
      lines.push(`-- 抽样: ${sample.length}`);
      lines.push(`-- 类型分布:`);
      for (const [t, n] of Object.entries(typeCount)) {
        lines.push(`--   ${t.padEnd(8)} ${n} (${((n / sample.length) * 100).toFixed(1)}%)`);
      }
      lines.push(`-- 抽样平均内存: ${avgMem} bytes/key`);
      lines.push(`-- 估算分组内存: ${(avgMem * filtered.length / 1024).toFixed(1)} KB`);
      lines.push('');
      lines.push(`# 写入示例 (string):`);
      lines.push(`SET ${table}:<id> <value>`);
      lines.push(`# 写入示例 (hash):`);
      lines.push(`HSET ${table}:<id> field1 value1 field2 value2`);
      lines.push(`# 删除该分组所有 keys:`);
      lines.push(isUngrouped ? `# 不可用 (无前缀分组无法批量删除)` : `# 通过 SCAN + DEL，参考"清空表"操作`);
      return lines.join('\n');
    } catch (e: any) {
      return `-- 获取分组信息失败: ${e?.message ?? e}`;
    }
  },

  async getObjectDDL(name, db, kind, objName) {
    if (kind === 'TABLE') return this.getCreateTableDDL!(name, db, objName);
    return `# Redis 不支持对象类型: ${kind}`;
  },

  async createDatabase(_name, _db) {
    return { ok: false, error: 'Redis 数据库个数由 server 配置 databases 决定，不能动态创建' };
  },

  async dropDatabase(name, db) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      await c.flushdb();
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropTable(name, db, table) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const isUngrouped = table === '(无前缀)';
      const pattern = isUngrouped ? '*' : `${table}:*`;
      let cursor = '0';
      let total = 0;
      do {
        const [next, batch] = await c.scan(cursor, 'MATCH', pattern, 'COUNT', 1000);
        cursor = next;
        const targets = isUngrouped ? batch.filter((k) => !k.includes(':')) : batch;
        if (targets.length > 0) {
          // 分块 DEL，避免命令过长
          for (let i = 0; i < targets.length; i += 500) {
            const chunk = targets.slice(i, i + 500);
            total += await c.del(...chunk);
          }
        }
      } while (cursor !== '0');
      return { ok: true, affectedRows: total } as any;
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async truncateTable(name, db, table) {
    return this.dropTable(name, db, table);
  },

  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...(options ?? {}) };
    const c = getClient(name);
    await selectDb(c, db);
    const lines: string[] = [];
    lines.push(`# Redis 导出 - ${db}`);
    lines.push(`# Generated: ${new Date().toISOString()}`);
    lines.push(`# 通过 redis-cli 直接执行：cat dump.txt | redis-cli`);
    lines.push('');

    // 分组概览
    if (opts.includeStructure) {
      const tables = await this.listTables(name, db);
      lines.push(`# 分组概览:`);
      for (const t of tables) {
        lines.push(`#   ${t.name.padEnd(20)} ${t.rows} keys`);
      }
      lines.push('');
    }

    if (opts.addDropTable) {
      lines.push(`# 清空目标库（执行前请确认）:`);
      lines.push(`# FLUSHDB`);
      lines.push('');
    }

    if (opts.includeData) {
      let cursor = '0';
      const seenKeys: string[] = [];
      do {
        const [next, batch] = await c.scan(cursor, 'COUNT', 1000);
        cursor = next;
        seenKeys.push(...batch);
      } while (cursor !== '0');

      // pipeline 取 type + ttl
      const typePipe = c.pipeline();
      for (const k of seenKeys) { typePipe.type(k); typePipe.ttl(k); }
      const tres = await typePipe.exec();

      for (let i = 0; i < seenKeys.length; i++) {
        const k = seenKeys[i];
        const type = String(tres?.[i * 2]?.[1] ?? 'none') as RedisType;
        const ttl = Number(tres?.[i * 2 + 1]?.[1] ?? -1);
        try {
          if (type === 'string') {
            const v = await c.get(k);
            lines.push(`SET ${quoteRedisLiteral(k)} ${quoteRedisLiteral(String(v ?? ''))}`);
          } else if (type === 'list') {
            const items = await c.lrange(k, 0, -1);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            for (const it of items) lines.push(`RPUSH ${quoteRedisLiteral(k)} ${quoteRedisLiteral(it)}`);
          } else if (type === 'set') {
            const items = await c.smembers(k);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            if (items.length > 0) lines.push(`SADD ${quoteRedisLiteral(k)} ${items.map(quoteRedisLiteral).join(' ')}`);
          } else if (type === 'hash') {
            const obj = await c.hgetall(k);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            for (const [hk, hv] of Object.entries(obj)) {
              lines.push(`HSET ${quoteRedisLiteral(k)} ${quoteRedisLiteral(hk)} ${quoteRedisLiteral(hv)}`);
            }
          } else if (type === 'zset') {
            const items = await c.zrange(k, 0, -1, 'WITHSCORES');
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            const pairs: string[] = [];
            for (let j = 0; j < items.length; j += 2) {
              pairs.push(String(items[j + 1]), quoteRedisLiteral(items[j]));
            }
            if (pairs.length > 0) lines.push(`ZADD ${quoteRedisLiteral(k)} ${pairs.join(' ')}`);
          } else {
            lines.push(`# (skip ${type}) ${k}`);
            continue;
          }
          if (ttl > 0) lines.push(`EXPIRE ${quoteRedisLiteral(k)} ${ttl}`);
        } catch (e: any) {
          lines.push(`# ! 导出 ${k} 失败: ${e?.message ?? e}`);
        }
      }
    }
    return lines.join('\n');
  },

  async bulkInsert(name, db, _table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    if (!columns.includes('key')) {
      return { ok: false, affectedRows: 0, error: 'Redis 批量插入需要 key 列' };
    }
    const c = getClient(name);
    await selectDb(c, db);

    // replace 模式：先清空目标分组
    if (mode === 'replace') {
      const prefixes = new Set<string>();
      for (const r of rows) {
        const k = String(r.key ?? '');
        const idx = k.indexOf(':');
        if (idx >= 0) prefixes.add(k.slice(0, idx));
      }
      for (const p of prefixes) {
        try { await this.dropTable(name, db, p); } catch { /* ignore */ }
      }
    }

    let total = 0;
    const errors: string[] = [];
    // 使用 pipeline 批量加速
    const batchSize = 500;
    for (let i = 0; i < rows.length; i += batchSize) {
      const slice = rows.slice(i, i + batchSize);
      const pipe = c.pipeline();
      const tasks: { key: string; ttl?: number }[] = [];
      for (const r of slice) {
        const key = String(r.key ?? '');
        if (!key) { errors.push('空 key 行已跳过'); continue; }
        const t = rowType(r);
        try {
          const parsed = parseValueForType(r.value, t);
          // pipeline 模式下用底层命令直接组装
          if (t === 'string') {
            pipe.set(key, String(parsed ?? ''));
          } else if (t === 'list') {
            if (!Array.isArray(parsed)) throw new Error('list value 必须是数组');
            pipe.del(key);
            if (parsed.length > 0) pipe.rpush(key, ...parsed.map(String));
          } else if (t === 'set') {
            if (!Array.isArray(parsed)) throw new Error('set value 必须是数组');
            pipe.del(key);
            if (parsed.length > 0) pipe.sadd(key, ...parsed.map(String));
          } else if (t === 'hash') {
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('hash value 必须是对象');
            pipe.del(key);
            const flat: string[] = [];
            for (const [f, v] of Object.entries(parsed as Record<string, unknown>)) {
              flat.push(f, typeof v === 'object' ? JSON.stringify(v) : String(v));
            }
            if (flat.length > 0) (pipe as any).hset(key, ...flat);
          } else if (t === 'zset') {
            let pairs: [number, string][] = [];
            if (Array.isArray(parsed)) {
              pairs = parsed.map((it: any) => [Number(it.score ?? 0), String(it.member ?? it[0] ?? it)]);
            } else if (parsed && typeof parsed === 'object') {
              pairs = Object.entries(parsed as any).map(([m, s]) => [Number(s) || 0, String(m)]);
            }
            pipe.del(key);
            if (pairs.length > 0) {
              const args: (string | number)[] = [];
              for (const [score, member] of pairs) args.push(score, member);
              (pipe as any).zadd(key, ...args);
            }
          }
          const ttl = Number(r.ttl);
          if (Number.isFinite(ttl) && ttl > 0) pipe.expire(key, ttl);
          tasks.push({ key, ttl: ttl > 0 ? ttl : undefined });
        } catch (e: any) {
          errors.push(`[${key}] ${e?.message ?? e}`);
        }
      }
      try {
        await pipe.exec();
        total += tasks.length;
      } catch (e: any) {
        errors.push(`pipeline exec 失败: ${e?.message ?? e}`);
      }
    }
    if (errors.length > 0 && total === 0) {
      return { ok: false, affectedRows: 0, error: errors.slice(0, 5).join('；') };
    }
    return { ok: true, affectedRows: total, error: errors.length > 0 ? errors.slice(0, 5).join('；') : undefined };
  },

  async updateRow(name, db, _table, _pkColumns, pkValues, changes) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const oldKey = String(pkValues.key ?? '');
      if (!oldKey) return { ok: false, affectedRows: 0, error: '没有指定 key' };

      let count = 0;

      // 修改 key 名称（rename）
      if ('key' in changes && changes.key !== undefined && changes.key !== null && String(changes.key) !== oldKey) {
        const newKey = String(changes.key);
        try { await c.rename(oldKey, newKey); count++; }
        catch (e: any) { return { ok: false, affectedRows: 0, error: `重命名 key 失败: ${e?.message ?? e}` }; }
        // 后续操作改用 newKey
        (pkValues as any).key = newKey;
      }
      const key = String(pkValues.key);

      // 修改类型 + value（type 改了等于"重建"）
      const newType = changes.type ? rowType(changes) : null;
      const valueChanged = 'value' in changes;
      if (newType || valueChanged) {
        const targetType = newType ?? (await c.type(key)) as RedisType;
        const parsed = parseValueForType(valueChanged ? changes.value : await readValue(c, key, targetType), targetType);
        await writeKey(c, key, targetType, parsed);
        count++;
      }

      // 修改 ttl
      if ('ttl' in changes) {
        const ttl = Number(changes.ttl);
        if (Number.isFinite(ttl)) {
          if (ttl > 0) await c.expire(key, ttl);
          else if (ttl === -1) await c.persist(key);
          count++;
        }
      }

      return { ok: true, affectedRows: count };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async deleteRows(name, db, _table, _pkColumns, pkValuesList) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const keys = pkValuesList.map((v) => String(v.key ?? '')).filter(Boolean);
      if (keys.length === 0) return { ok: true, affectedRows: 0 };
      let total = 0;
      // 分批 DEL
      for (let i = 0; i < keys.length; i += 500) {
        const chunk = keys.slice(i, i + 500);
        total += await c.del(...chunk);
      }
      return { ok: true, affectedRows: total };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async insertRow(name, db, _table, row) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const key = String(row.key ?? '');
      if (!key) return { ok: false, affectedRows: 0, error: 'Redis 插入需要 key 字段' };
      const type = rowType(row);
      const parsed = parseValueForType(row.value ?? '', type);
      await writeKey(c, key, type, parsed);
      const ttl = Number(row.ttl);
      if (Number.isFinite(ttl) && ttl > 0) await c.expire(key, ttl);
      return { ok: true, affectedRows: 1, insertedId: key };
    } catch (e: any) {
      return { ok: false, affectedRows: 0, error: e?.message ?? String(e) };
    }
  },

  async alterDatabase() { return { ok: false, error: 'Redis 不支持修改数据库字符集' }; },

  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      if (srcTable === newTable) return { ok: false, error: '新分组名不能与源相同' };
      if (!includeData) {
        // 仅"创建"分组的概念在 Redis 不存在；什么都不做，仍标记成功。
        return { ok: true };
      }
      const srcPrefix = `${srcTable}:`;
      const dstPrefix = `${newTable}:`;
      let cursor = '0';
      let copied = 0;
      const errors: string[] = [];
      do {
        const [next, batch] = await c.scan(cursor, 'MATCH', `${srcTable}:*`, 'COUNT', 1000);
        cursor = next;
        for (const k of batch) {
          const newKey = dstPrefix + k.slice(srcPrefix.length);
          try {
            // Redis 6.2+ COPY 命令；不可用则手动 type/dump/restore
            const r: any = await (c as any).call('COPY', k, newKey, 'REPLACE');
            if (r) { copied++; continue; }
          } catch { /* fall through */ }
          // 回退方案：按类型读 + 写
          try {
            const t = (await c.type(k)) as RedisType;
            const v = await readValue(c, k, t);
            const ttl = await c.ttl(k);
            await writeKey(c, newKey, t, v);
            if (ttl > 0) await c.expire(newKey, ttl);
            copied++;
          } catch (e: any) {
            errors.push(`${k}: ${e?.message ?? e}`);
          }
        }
      } while (cursor !== '0');
      if (errors.length > 0 && copied === 0) {
        return { ok: false, error: errors.slice(0, 3).join('; ') };
      }
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async renameTable(name, db, oldName, newName) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const srcPrefix = `${oldName}:`;
      const dstPrefix = `${newName}:`;
      let cursor = '0';
      const errors: string[] = [];
      do {
        const [next, batch] = await c.scan(cursor, 'MATCH', `${oldName}:*`, 'COUNT', 1000);
        cursor = next;
        for (const k of batch) {
          const nk = dstPrefix + k.slice(srcPrefix.length);
          try { await c.rename(k, nk); }
          catch (e: any) { errors.push(`${k}: ${e?.message ?? e}`); }
        }
      } while (cursor !== '0');
      if (errors.length > 0) return { ok: false, error: errors.slice(0, 3).join('; ') };
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async maintainTable(name, db, table, op) {
    try {
      const c = getClient(name);
      await selectDb(c, db);
      const isUngrouped = table === '(无前缀)';
      const pattern = isUngrouped ? '*' : `${table}:*`;
      const keys = await scanAllKeys(c, pattern, 50000);
      const filtered = isUngrouped ? keys.filter((k) => !k.includes(':')) : keys;

      if (op === 'analyze') {
        const sample = filtered.slice(0, 1000);
        const typeCount: Record<string, number> = {};
        let totalMem = 0, ttlCount = 0;
        const pipe = c.pipeline();
        for (const k of sample) { pipe.type(k); pipe.call('MEMORY', 'USAGE', k); pipe.ttl(k); }
        const ress = await pipe.exec();
        for (let i = 0; i < sample.length; i++) {
          const t = String(ress?.[i * 3]?.[1] ?? 'none');
          typeCount[t] = (typeCount[t] ?? 0) + 1;
          totalMem += Number(ress?.[i * 3 + 1]?.[1] ?? 0) || 0;
          if (Number(ress?.[i * 3 + 2]?.[1] ?? -1) > 0) ttlCount++;
        }
        const out = [
          `分组: ${table}`,
          `键总数: ${filtered.length}`,
          `抽样: ${sample.length}`,
          `类型分布:`,
          ...Object.entries(typeCount).map(([t, n]) => `  ${t}: ${n} (${((n / sample.length) * 100).toFixed(1)}%)`),
          `平均内存: ${sample.length > 0 ? Math.round(totalMem / sample.length) : 0} bytes/key`,
          `估算分组内存: ${(filtered.length * (sample.length > 0 ? totalMem / sample.length : 0) / 1024 / 1024).toFixed(2)} MB`,
          `带 TTL 比例: ${sample.length > 0 ? ((ttlCount / sample.length) * 100).toFixed(1) : '0.0'}%`
        ].join('\n');
        return { ok: true, output: out };
      }

      if (op === 'check') {
        const sample = filtered.slice(0, 200);
        const issues: string[] = [];
        for (const k of sample) {
          try {
            const t = await c.type(k);
            if (t === 'none') issues.push(`${k}: 已过期但仍在索引`);
          } catch (e: any) { issues.push(`${k}: ${e?.message ?? e}`); }
        }
        return { ok: true, output: issues.length === 0 ? `检查 ${sample.length} 个 key 未发现异常` : issues.join('\n') };
      }

      if (op === 'optimize' || op === 'repair') {
        // 持久化 / 重写 AOF
        try {
          const r = await (c as any).call('BGREWRITEAOF');
          return { ok: true, output: `已发送 BGREWRITEAOF 命令\n服务端响应: ${String(r)}` };
        } catch (e: any) {
          return { ok: false, output: '', error: e?.message ?? String(e) };
        }
      }

      return { ok: false, output: '', error: `未知操作: ${op}` };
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
      await selectDb(c, db);
      const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();

      // 分组名
      if (opts.searchObjectNames) {
        const tables = await this.listTables(name, db);
        for (const t of tables) {
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: 'table', name: t.name, table: t.name });
          }
        }
      }

      // 在 key + value 中搜索
      if (opts.searchData) {
        let cursor = '0';
        let scanned = 0;
        do {
          const [next, batch] = await c.scan(cursor, 'MATCH', '*', 'COUNT', 1000);
          cursor = next;
          for (const k of batch) {
            scanned++;
            const hayK = opts.caseSensitive ? k : k.toLowerCase();
            const groupName = (() => {
              const idx = k.indexOf(':');
              return idx >= 0 ? k.slice(0, idx) : '(无前缀)';
            })();
            if (hayK.includes(needle)) {
              rows.push({ table: groupName, column: 'key', value: k });
            }
            try {
              const t = await c.type(k);
              if (t === 'string') {
                const v = await c.get(k);
                if (v != null) {
                  const hayV = opts.caseSensitive ? v : v.toLowerCase();
                  if (hayV.includes(needle)) {
                    rows.push({ table: groupName, column: 'value', value: v.slice(0, 200), pk: { key: k } });
                  }
                }
              } else if (t === 'hash') {
                const obj = await c.hgetall(k);
                for (const [f, v] of Object.entries(obj)) {
                  const hayV = opts.caseSensitive ? v : (v ?? '').toLowerCase();
                  if (hayV.includes(needle)) {
                    rows.push({ table: groupName, column: `hash[${f}]`, value: String(v).slice(0, 200), pk: { key: k } });
                  }
                }
              }
            } catch { /* ignore */ }
            if (rows.length >= 500 || scanned >= 50000) break;
          }
          if (rows.length >= 500 || scanned >= 50000) break;
        } while (cursor !== '0');
      }
    } catch { /* ignore */ }
    return { objects, rows };
  },

  // ===== 监控 =====
  async listSessions(name) {
    try {
      const c = getClient(name);
      const out = await c.client('LIST');
      const lines = String(out ?? '').split('\n').filter(Boolean);
      return lines.map((l): import('./types').DbSessionInfo => {
        const kv: Record<string, string> = {};
        l.split(' ').forEach((p) => { const [k, v] = p.split('='); if (k) kv[k] = v ?? ''; });
        return {
          id: kv.id ?? '?',
          user: kv.user ?? '',
          host: kv.addr ?? '',
          db: kv.db ?? '',
          command: kv.cmd ?? '',
          state: kv.flags ?? '',
          durationSec: Number(kv.age ?? 0),
          sql: kv.cmd ?? ''
        };
      });
    } catch { return []; }
  },

  async killSession(name, sessionId) {
    try {
      const c = getClient(name);
      await c.client('KILL', 'ID', String(sessionId));
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async serverStats(name) {
    const c = getClient(name);
    const variables: { name: string; value: string; group?: string }[] = [];
    const status: { name: string; value: string; group?: string }[] = [];
    try {
      const cfg = await c.config('GET', '*') as string[];
      for (let i = 0; i < cfg.length; i += 2) {
        variables.push({ name: cfg[i], value: cfg[i + 1] ?? '', group: 'Config' });
      }
    } catch { /* ignore */ }
    try {
      const info = String(await c.info());
      let curGroup = 'General';
      for (const line of info.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith('#')) { curGroup = t.replace('#', '').trim() || 'General'; continue; }
        const idx = t.indexOf(':');
        if (idx < 0) continue;
        status.push({ name: t.slice(0, idx).trim(), value: t.slice(idx + 1).trim(), group: curGroup });
      }
    } catch { /* ignore */ }
    return { variables, status };
  },

  // ===== 用户管理（Redis 6+ ACL） =====
  async listUsers(name) {
    try {
      const c = getClient(name);
      const list = await c.acl('LIST') as string[];
      return list.map((line): import('./types').DbUserInfo => {
        const parts = line.split(' ');
        const user = parts[1] ?? '';
        const isOn = parts.includes('on');
        const isSuper = parts.includes('+@all') || parts.includes('allcommands');
        return {
          user,
          plugin: 'ACL',
          locked: !isOn,
          superuser: isSuper,
          comment: line
        };
      });
    } catch {
      return [];
    }
  },

  async createUser(name, opts) {
    try {
      const c = getClient(name);
      const args: string[] = [opts.user, 'on'];
      if (opts.password) args.push(`>${opts.password}`);
      else args.push('nopass');
      if (opts.superuser) args.push('+@all', '~*');
      else args.push('+@read', `~${opts.defaultDb ?? '*'}:*`);
      await (c.acl as any)('SETUSER', ...args);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async dropUser(name, user) {
    try {
      await getClient(name).acl('DELUSER', user);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserPassword(name, user, password) {
    try {
      const c = getClient(name);
      await (c.acl as any)('SETUSER', user, 'resetpass', `>${password}`);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async setUserLocked(name, user, locked) {
    try {
      const c = getClient(name);
      await (c.acl as any)('SETUSER', user, locked ? 'off' : 'on');
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async listUserGrants(name, user) {
    try {
      const r = await getClient(name).acl('GETUSER', user) as any[];
      const out: string[] = [];
      for (let i = 0; i < r.length; i += 2) {
        const k = r[i];
        const v = r[i + 1];
        if (k === 'commands') out.push(`COMMANDS ${v}`);
        else if (k === 'keys' && Array.isArray(v)) out.push(`KEYS ${v.join(' ')}`);
        else if (k === 'channels' && Array.isArray(v)) out.push(`CHANNELS ${v.join(' ')}`);
        else if (k === 'flags' && Array.isArray(v)) out.push(`FLAGS ${v.join(' ')}`);
      }
      return out;
    } catch { return []; }
  },

  async grantPrivileges(name, change) {
    try {
      const c = getClient(name);
      const cmd = change.privileges === 'ALL' ? '+@all'
        : (change.privileges as string[]).map((p) => `+${p.toLowerCase()}`).join(' ');
      const keys = change.table ? `~${change.table}:*` : (change.db ? `~${change.db}:*` : '~*');
      await (c.acl as any)('SETUSER', change.user, ...cmd.split(' '), keys);
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  },

  async revokePrivileges(name, change) {
    try {
      const c = getClient(name);
      const cmd = change.privileges === 'ALL' ? '-@all'
        : (change.privileges as string[]).map((p) => `-${p.toLowerCase()}`).join(' ');
      await (c.acl as any)('SETUSER', change.user, ...cmd.split(' '));
      return { ok: true };
    } catch (e: any) { return { ok: false, error: e?.message ?? String(e) }; }
  }
};

/** 把 Redis 命令的返回值规整成"行集合"，便于 UI 表格展示 */
function redisResultToRows(op: string, r: unknown): Record<string, unknown>[] {
  if (r === null || r === undefined) return [{ result: null }];
  if (typeof r === 'string' || typeof r === 'number' || typeof r === 'boolean') {
    return [{ result: r }];
  }
  if (Array.isArray(r)) {
    // ZRANGE WITHSCORES: 偶数下标 member，奇数下标 score
    const upper = op.toUpperCase();
    if ((upper === 'ZRANGE' || upper === 'ZREVRANGE' || upper === 'ZRANGEBYSCORE') && r.length % 2 === 0
        && r.every((v) => typeof v === 'string' || typeof v === 'number')) {
      const looksLikeScore = r.some((v, i) => i % 2 === 1 && /^-?\d+(\.\d+)?$/.test(String(v)));
      if (looksLikeScore) {
        const out: Record<string, unknown>[] = [];
        for (let i = 0; i < r.length; i += 2) {
          out.push({ '#': i / 2 + 1, member: r[i], score: Number(r[i + 1]) });
        }
        return out;
      }
    }
    // 一维数组 → 单列表
    return (r as unknown[]).map((v, i) => ({ '#': i + 1, value: typeof v === 'object' ? JSON.stringify(v) : v }));
  }
  if (typeof r === 'object') {
    // hash / 对象 → 拆成 key/value 行
    return Object.entries(r as Record<string, unknown>).map(([k, v]) => ({
      key: k, value: typeof v === 'object' ? JSON.stringify(v) : v
    }));
  }
  return [{ result: String(r) }];
}

export async function closeAllRedis(): Promise<void> {
  for (const [n, c] of clients.entries()) {
    try { c.disconnect(); } catch { /* ignore */ }
    clients.delete(n);
  }
  configs.clear();
  runningQueries.clear();
}
