/**
 * 给非 MySQL 驱动用的"通用回退实现"。
 *
 * 重要安全说明：
 *   - 标识符（库名 / 表名 / 列名）来自连接元数据查询的结果，理论上可信，
 *     但仍按方言规则严格 quote，避免错误的反引号 / 引号选择导致的语法错误。
 *   - 关键字（用户输入）一律走"参数化"路径：driver.execute 仍是单 SQL 字符串接口，
 *     无法直接传参数化数组，但我们用 quoteLiteral 做严格转义后再拼接，
 *     不存在 driver.execute 参数化签名时这是唯一能做的；
 *     标识符 + LIKE 字面量两者分别走自己的 quote，杜绝把用户输入当作标识符使用。
 */

import type { DbDriver } from './types';

export const notSupported = (op: string) => async () => ({ ok: false, error: `当前驱动暂未实现 ${op}` });

/** 用 execute() 实现简单的 alterDatabase / renameTable */
// driver 形参占位以便保留签名一致；本回退函数不需要直接调用 driver
export function buildAlterDatabase(_driver: DbDriver) {
  return async (_name: string, _db: string, _charset?: string, _collation?: string) => {
    return { ok: false, error: '该数据库类型不支持修改字符集' };
  };
}

export function buildRenameTable(driver: DbDriver) {
  return async (name: string, db: string, oldName: string, newName: string) => {
    const q = quoteIdent(driver.type, oldName);
    const q2 = quoteIdent(driver.type, newName);
    const r = await driver.execute(name, `ALTER TABLE ${q} RENAME TO ${q2}`, db);
    if (r.error) return { ok: false, error: r.error };
    return { ok: true };
  };
}

export function buildDuplicateTable(driver: DbDriver) {
  return async (name: string, db: string, srcTable: string, newTable: string, includeData: boolean) => {
    const src = quoteIdent(driver.type, srcTable);
    const dst = quoteIdent(driver.type, newTable);
    // 通用回退：CREATE TABLE AS SELECT
    const sql = includeData
      ? `CREATE TABLE ${dst} AS SELECT * FROM ${src}`
      : `CREATE TABLE ${dst} AS SELECT * FROM ${src} WHERE 1=0`;
    const r = await driver.execute(name, sql, db);
    if (r.error) return { ok: false, error: r.error };
    return { ok: true };
  };
}

export function buildMaintainStub() {
  return async () => ({ ok: false, output: '', error: '该数据库类型不支持表维护操作' });
}

export function buildSearchInDatabase(driver: DbDriver) {
  return async (name: string, db: string, keyword: string, options: any = {}) => {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects: any[] = [];
    const rows: any[] = [];

    // 关键字非空校验（空关键字搜索没意义且代价大）
    if (!keyword || typeof keyword !== 'string') {
      return { objects, rows };
    }
    const kwLower = keyword.toLowerCase();

    if (opts.searchObjectNames) {
      try {
        const tables = await driver.listTables(name, db);
        for (const t of tables) {
          if (!t?.name) continue;
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : kwLower;
          if (hay.includes(needle)) {
            objects.push({ type: 'table', name: t.name, table: t.name });
          }
        }
      } catch { /* ignore */ }
    }

    if (opts.searchData) {
      try {
        const tables = await driver.listTables(name, db);
        // 关键字字面量按 SQL 字符串安全转义；驱动的 execute 接受单字符串 SQL，
        // 我们把这一段当作"已经引号化的字面量"传入。
        const literal = quoteStringLiteral(keyword);
        const likeOp = opts.caseSensitive ? 'LIKE' : ilikeOp(driver.type);
        for (const t of tables) {
          if (!t?.name) continue;
          try {
            const cols = await driver.getTableColumns(name, db, t.name);
            const stringCols = cols.filter((c) =>
              /char|text|string|varchar|clob/i.test(c.type ?? '')
            );
            for (const col of stringCols) {
              if (!isSafeIdentifier(t.name) || !isSafeIdentifier(col.name)) continue;
              const tableQ = quoteIdent(driver.type, t.name);
              const colQ = quoteIdent(driver.type, col.name);
              const sql = buildSearchSelect(driver.type, tableQ, colQ, likeOp, literal, 50);
              const r = await driver.execute(name, sql, db);
              if (r.rows) {
                r.rows.forEach((row) => {
                  rows.push({
                    table: t.name, column: col.name,
                    value: String((row as any).v ?? '').slice(0, 200)
                  });
                });
              }
            }
          } catch { /* ignore individual */ }
        }
      } catch { /* ignore */ }
    }

    return { objects, rows };
  };
}

// =====================================================================
// 工具函数（不依赖 src/utils/sqlDialects，电子主进程独立可复用）
// =====================================================================

/**
 * 按方言生成标识符引号。
 * - MySQL / MariaDB / ClickHouse: 反引号
 * - PostgreSQL / SQLite / Oracle: 双引号
 * - SQL Server: 方括号
 * - Cassandra: 双引号
 *
 * 严禁直接拼接来自外部的字符串——这里仅对识别为合法的标识符做 escape，
 * 否则抛错以暴露 bug。
 */
export function quoteIdent(type: string, name: string): string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('标识符不能为空');
  }
  if (!isSafeIdentifier(name)) {
    throw new Error(`非法标识符: ${truncate(name, 60)}`);
  }
  switch (type) {
    case 'MySQL':
    case 'MariaDB':
    case 'ClickHouse':
      return '`' + name.replace(/`/g, '``') + '`';
    case 'SQL Server':
      return '[' + name.replace(/]/g, ']]') + ']';
    case 'PostgreSQL':
    case 'SQLite':
    case 'Oracle':
    case 'Cassandra':
    default:
      return '"' + name.replace(/"/g, '""') + '"';
  }
}

/**
 * 比较宽松但安全的标识符校验：
 *   - 长度 1..128
 *   - 不含 NUL、ASCII 控制字符、引号、反引号、方括号、分号、注释片段（-- / 等）
 *   - 允许：字母、数字、下划线、点、中划线、Unicode 字母（中文 / 日文标识符）
 */
export function isSafeIdentifier(s: string): boolean {
  if (typeof s !== 'string') return false;
  if (s.length === 0 || s.length > 128) return false;
  if (/[\x00-\x1F`\"\[\]';]/.test(s)) return false;
  if (s.includes('--') || s.includes('/*') || s.includes('*/')) return false;
  return true;
}

/**
 * 字符串字面量转义（SQL 标准两单引号 + 反斜杠转义）。
 * 注意 NUL / 换行 / 制表 / 反斜杠都需要处理，否则部分驱动会出错。
 */
export function quoteStringLiteral(value: string): string {
  // 用户输入只用作字面量，不解释为标识符；这里先强制转字符串
  const s = String(value ?? '');
  // 通过 LIKE 模式时，% 和 _ 是通配符；调用方需要时自行 escape；这里只关心 SQL 字符串安全
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "''")
    .replace(/\r?\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\x00/g, '\\0');
  // LIKE 通配符前置 / 后置百分号
  return `'%${escaped}%'`;
}

function ilikeOp(type: string): string {
  switch (type) {
    case 'PostgreSQL':
      return 'ILIKE';
    case 'MySQL':
    case 'MariaDB':
      // MySQL 默认排序规则不区分大小写；保持 LIKE
      return 'LIKE';
    case 'SQL Server':
      // 通过 COLLATE Latin1_General_CI_AI 实现大小写不敏感；这里简单使用 LIKE
      return 'LIKE';
    default:
      return 'LIKE';
  }
}

/**
 * 各方言下"取前 N 行"的 SELECT。
 * - SQL Server 12+ 使用 SELECT TOP n
 * - Oracle 12c+ 使用 FETCH FIRST n ROWS ONLY
 * - 其他用 LIMIT n
 */
function buildSearchSelect(
  type: string, tableQ: string, colQ: string, likeOp: string, literal: string, n: number
): string {
  const safeN = Math.max(1, Math.floor(Number.isFinite(n) ? n : 50));
  switch (type) {
    case 'SQL Server':
      return `SELECT TOP ${safeN} ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal}`;
    case 'Oracle':
      return `SELECT ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal} FETCH FIRST ${safeN} ROWS ONLY`;
    case 'Cassandra':
    case 'MySQL':
    case 'MariaDB':
    case 'PostgreSQL':
    case 'SQLite':
    case 'ClickHouse':
    default:
      return `SELECT ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal} LIMIT ${safeN}`;
  }
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + '...';
}
