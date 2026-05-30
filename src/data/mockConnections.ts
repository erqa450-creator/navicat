/**
 * 这个文件**只定义类型**，不再含任何静态数据。
 * 所有连接、数据库、表、字段、行数据都通过 src/services/dbService.ts
 * 走 IPC 到主进程的 mysql2 真实查询。
 *
 * 历史上叫 MockConnection 是因为最早只做 UI 骨架，名字保留以减少改动面，
 * 但语义上等同于 ConnectionInfo。
 */

export interface MockColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk?: boolean;
  comment?: string;
}

export interface MockTable {
  name: string;
  rows: number;
  columns: MockColumn[];
  data: Record<string, unknown>[];
}

export interface MockDatabase {
  name: string;
  tables: MockTable[];
  views: string[];
  functions: string[];
  procedures: string[];
  events: string[];
  queries: string[];
  backups: string[];
}

export interface MockConnection {
  name: string;
  type: 'MySQL' | 'PostgreSQL' | 'SQLite' | 'SQL Server' | 'Oracle' | 'MariaDB' | 'MongoDB' | 'Redis' | 'ClickHouse' | 'Cassandra' | 'Elasticsearch' | 'Snowflake';
  host: string;
  port: number;
  status: 'connected' | 'disconnected';
  databases: MockDatabase[];
}

/**
 * @deprecated 已废弃。不要再读这里，请用 useConnections store。
 *             保留导出仅为防止遗留 import 报错，永远是空数组。
 */
export const MOCK_CONNECTIONS: MockConnection[] = [];

/** @deprecated 用 useConnections store + dbService 代替 */
export function findConnection(_name: string): MockConnection | undefined {
  return undefined;
}
/** @deprecated */
export function findDatabase(_conn: string, _db: string): MockDatabase | undefined {
  return undefined;
}
/** @deprecated */
export function findTable(_conn: string, _db: string, _table: string): MockTable | undefined {
  return undefined;
}
