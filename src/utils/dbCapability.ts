/**
 * 数据库能力探测：把"该数据库类型支持哪些功能"的判断集中到一处。
 *
 * UI 层的对话框 / Pane 都通过这些谓词来决定：
 *   - 是否显示字符集 / 排序规则
 *   - 是否启用外键 / 触发器 / 视图
 *   - 是否切换 SQL 编辑器到 mongosh / Lua 等模式
 *
 * 这样 UI 不再到处写 `connType === 'MongoDB' || connType === 'Redis'`，
 * 集中维护、避免遗漏。
 */

import type { DbType } from './sqlDialects';

/** Mongo / Redis / Elasticsearch 等没有 SQL 表的数据库 */
export function isNoSqlType(t: DbType | undefined): boolean {
  return t === 'MongoDB' || t === 'Redis' || t === 'Elasticsearch';
}

/** 是否需要 SQL 引号 / 字符集 / 排序规则等"关系型"概念 */
export function isRelationalType(t: DbType | undefined): boolean {
  if (!t) return false;
  return t === 'MySQL' || t === 'MariaDB' || t === 'PostgreSQL'
      || t === 'SQLite' || t === 'SQL Server' || t === 'Oracle'
      || t === 'ClickHouse' || t === 'Cassandra' || t === 'Snowflake';
}

/** 是否是 MongoDB 系（DocumentDB / CosmosDB(Mongo API) 都走 MongoDB 协议） */
export function isMongoLike(t: DbType | undefined): boolean {
  return t === 'MongoDB';
}

/** 是否是 Elasticsearch 系（OpenSearch / 阿里云 ES 都走 ES REST 协议） */
export function isElasticsearchLike(t: DbType | undefined): boolean {
  return t === 'Elasticsearch';
}

/** 该方言是否支持创建数据库时设置字符集 + 排序规则 */
export function supportsCharset(t: DbType | undefined): boolean {
  return t === 'MySQL' || t === 'MariaDB' || t === 'PostgreSQL'
      || t === 'SQL Server';
}

/** 是否支持视图（VIEW） */
export function supportsViews(t: DbType | undefined): boolean {
  return !(isNoSqlType(t) || t === 'Cassandra');
  // MongoDB 的 view 是通过 db.createView 提供的，行为不同；这里返回 false，
  // UI 单独入口（视图设计器 / 集合设计器）来管理。
  // Elasticsearch 的"别名"在概念上类似视图，但语法完全不同；UI 通过专用入口管理。
}

/** 是否支持函数 / 存储过程 */
export function supportsRoutines(t: DbType | undefined): boolean {
  return !(isNoSqlType(t) || t === 'Cassandra' || t === 'ClickHouse' || t === 'SQLite');
}

/** 是否支持外键 / 关系约束 */
export function supportsForeignKeys(t: DbType | undefined): boolean {
  // Snowflake 允许声明 FK，但不强制（informational only）；UI 仍按支持处理，让用户能看
  return !(isNoSqlType(t) || t === 'Cassandra' || t === 'ClickHouse');
}

/** 是否支持 SQL 触发器 */
export function supportsTriggers(t: DbType | undefined): boolean {
  // Snowflake 没有传统触发器，但 STREAM + TASK 是替代品；我们当作"不支持触发器"处理
  return !(isNoSqlType(t) || t === 'Cassandra' || t === 'ClickHouse' || t === 'SQLite' || t === 'Snowflake');
}

/**
 * 是否支持原生 SEQUENCE 对象（CREATE SEQUENCE / NEXT VALUE FOR / DROP SEQUENCE）。
 *
 * - PostgreSQL / Oracle / Snowflake：原生支持
 * - MariaDB：10.3+ 原生支持（早期版本不支持，但 UI 仍允许列出，实际 SQL 失败时由用户自己处理）
 * - SQLite：仅有 sqlite_sequence 内部表跟踪 AUTOINCREMENT，不算独立对象，UI 当作不支持
 * - MySQL：完全不支持
 */
export function supportsSequences(t: DbType | undefined): boolean {
  return t === 'PostgreSQL' || t === 'Oracle' || t === 'Snowflake' || t === 'MariaDB';
}

/** 是否支持表分区 */
export function supportsPartitions(t: DbType | undefined): boolean {
  return t === 'MySQL' || t === 'MariaDB' || t === 'PostgreSQL' || t === 'Oracle' || t === 'SQL Server';
}

/** 是否支持 PACKAGE / PACKAGE BODY（Oracle 模式） */
export function supportsPackages(t: DbType | undefined): boolean {
  // Oracle 原生支持；MariaDB 10.3+ 在 sql_mode=ORACLE 下也支持
  return t === 'Oracle' || t === 'MariaDB';
}

/**
 * 是否是 MySQL/MariaDB 系（共享 wire protocol、INFORMATION_SCHEMA、反引号、ENGINE= 等）。
 * 这是 UI 用来"两者都展示一些 MySQL 风格控件"的快捷判断，
 * 但 MariaDB 还多支持 SEQUENCE / 系统版本化等，需要再用 supportsSequences 等细粒度判断。
 */
export function isMysqlFamily(t: DbType | undefined): boolean {
  return t === 'MySQL' || t === 'MariaDB';
}

/** 是否是 MariaDB（仅 MariaDB；用于 MariaDB-specific 功能如 SEQUENCE / Galera 监控） */
export function isMariaDb(t: DbType | undefined): boolean {
  return t === 'MariaDB';
}

/** "表" / "集合" / "Hash key" 等术语 */
export function tableTerm(t: DbType | undefined): string {
  if (t === 'MongoDB') return '集合';
  if (t === 'Redis') return '键空间';
  if (t === 'Elasticsearch') return '索引';
  return '表';
}

/** 数据库 / 实例 / 库 等术语 */
export function databaseTerm(t: DbType | undefined): string {
  if (t === 'Redis') return 'DB 索引';
  if (t === 'Elasticsearch') return '索引分组';
  return '数据库';
}

/** Monaco 编辑器使用的语言（mongo 用 javascript 高亮 mongosh 命令） */
export function editorLanguage(t: DbType | undefined): string {
  if (t === 'MongoDB') return 'javascript';
  if (t === 'Redis') return 'plaintext';
  if (t === 'Elasticsearch') return 'json';
  return 'sql';
}
