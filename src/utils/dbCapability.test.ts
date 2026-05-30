import { describe, it, expect } from 'vitest';
import {
  isNoSqlType, isRelationalType, isMongoLike, isElasticsearchLike,
  supportsCharset, supportsViews, supportsRoutines,
  supportsForeignKeys, supportsTriggers,
  supportsSequences, supportsPartitions, supportsPackages,
  isMysqlFamily, isMariaDb,
  tableTerm, databaseTerm, editorLanguage
} from './dbCapability';

describe('dbCapability', () => {
  it('isMongoLike: only MongoDB returns true', () => {
    expect(isMongoLike('MongoDB')).toBe(true);
    expect(isMongoLike('MySQL')).toBe(false);
    expect(isMongoLike('Redis')).toBe(false);
    expect(isMongoLike('Elasticsearch')).toBe(false);
    expect(isMongoLike(undefined)).toBe(false);
  });

  it('isElasticsearchLike: only Elasticsearch returns true', () => {
    expect(isElasticsearchLike('Elasticsearch')).toBe(true);
    expect(isElasticsearchLike('MongoDB')).toBe(false);
    expect(isElasticsearchLike('MySQL')).toBe(false);
    expect(isElasticsearchLike(undefined)).toBe(false);
  });

  it('isNoSqlType groups MongoDB / Redis / Elasticsearch', () => {
    expect(isNoSqlType('MongoDB')).toBe(true);
    expect(isNoSqlType('Redis')).toBe(true);
    expect(isNoSqlType('Elasticsearch')).toBe(true);
    expect(isNoSqlType('MySQL')).toBe(false);
    expect(isNoSqlType('Cassandra')).toBe(false);
  });

  it('isRelationalType excludes NoSQL', () => {
    expect(isRelationalType('MySQL')).toBe(true);
    expect(isRelationalType('PostgreSQL')).toBe(true);
    expect(isRelationalType('SQLite')).toBe(true);
    expect(isRelationalType('SQL Server')).toBe(true);
    expect(isRelationalType('Oracle')).toBe(true);
    expect(isRelationalType('ClickHouse')).toBe(true);
    expect(isRelationalType('Cassandra')).toBe(true);
    expect(isRelationalType('Snowflake')).toBe(true);
    expect(isRelationalType('MongoDB')).toBe(false);
    expect(isRelationalType('Redis')).toBe(false);
    expect(isRelationalType('Elasticsearch')).toBe(false);
    expect(isRelationalType(undefined)).toBe(false);
  });

  it('supportsCharset only for MySQL family + PG + MSSQL', () => {
    expect(supportsCharset('MySQL')).toBe(true);
    expect(supportsCharset('MariaDB')).toBe(true);
    expect(supportsCharset('PostgreSQL')).toBe(true);
    expect(supportsCharset('SQL Server')).toBe(true);
    expect(supportsCharset('MongoDB')).toBe(false);
    expect(supportsCharset('Redis')).toBe(false);
    expect(supportsCharset('SQLite')).toBe(false);
    expect(supportsCharset('Cassandra')).toBe(false);
    expect(supportsCharset('Elasticsearch')).toBe(false);
  });

  it('supportsViews excludes Mongo / Redis / Cassandra / Elasticsearch', () => {
    expect(supportsViews('MySQL')).toBe(true);
    expect(supportsViews('PostgreSQL')).toBe(true);
    expect(supportsViews('Oracle')).toBe(true);
    expect(supportsViews('SQL Server')).toBe(true);
    expect(supportsViews('SQLite')).toBe(true);
    expect(supportsViews('ClickHouse')).toBe(true);
    expect(supportsViews('MongoDB')).toBe(false);
    expect(supportsViews('Redis')).toBe(false);
    expect(supportsViews('Cassandra')).toBe(false);
    expect(supportsViews('Elasticsearch')).toBe(false);
  });

  it('supportsRoutines excludes NoSQL / Cassandra / ClickHouse / SQLite', () => {
    expect(supportsRoutines('MySQL')).toBe(true);
    expect(supportsRoutines('PostgreSQL')).toBe(true);
    expect(supportsRoutines('Oracle')).toBe(true);
    expect(supportsRoutines('SQL Server')).toBe(true);
    expect(supportsRoutines('SQLite')).toBe(false);
    expect(supportsRoutines('MongoDB')).toBe(false);
    expect(supportsRoutines('Redis')).toBe(false);
    expect(supportsRoutines('ClickHouse')).toBe(false);
    expect(supportsRoutines('Cassandra')).toBe(false);
    expect(supportsRoutines('Elasticsearch')).toBe(false);
  });

  it('supportsForeignKeys excludes NoSQL / Cassandra / ClickHouse', () => {
    expect(supportsForeignKeys('MySQL')).toBe(true);
    expect(supportsForeignKeys('PostgreSQL')).toBe(true);
    expect(supportsForeignKeys('SQL Server')).toBe(true);
    expect(supportsForeignKeys('Oracle')).toBe(true);
    expect(supportsForeignKeys('SQLite')).toBe(true);
    expect(supportsForeignKeys('MongoDB')).toBe(false);
    expect(supportsForeignKeys('Redis')).toBe(false);
    expect(supportsForeignKeys('ClickHouse')).toBe(false);
    expect(supportsForeignKeys('Cassandra')).toBe(false);
    expect(supportsForeignKeys('Elasticsearch')).toBe(false);
  });

  it('supportsTriggers excludes NoSQL / Cassandra / ClickHouse / SQLite / Snowflake', () => {
    expect(supportsTriggers('MySQL')).toBe(true);
    expect(supportsTriggers('PostgreSQL')).toBe(true);
    expect(supportsTriggers('SQL Server')).toBe(true);
    expect(supportsTriggers('Oracle')).toBe(true);
    expect(supportsTriggers('MongoDB')).toBe(false);
    expect(supportsTriggers('Redis')).toBe(false);
    expect(supportsTriggers('SQLite')).toBe(false);
    expect(supportsTriggers('ClickHouse')).toBe(false);
    expect(supportsTriggers('Cassandra')).toBe(false);
    expect(supportsTriggers('Elasticsearch')).toBe(false);
    expect(supportsTriggers('Snowflake')).toBe(false);
  });

  it('tableTerm returns 集合/键空间/索引 for NoSQL, 表 otherwise', () => {
    expect(tableTerm('MongoDB')).toBe('集合');
    expect(tableTerm('Redis')).toBe('键空间');
    expect(tableTerm('Elasticsearch')).toBe('索引');
    expect(tableTerm('MySQL')).toBe('表');
    expect(tableTerm('PostgreSQL')).toBe('表');
    expect(tableTerm(undefined)).toBe('表');
  });

  it('databaseTerm overrides Redis and Elasticsearch', () => {
    expect(databaseTerm('Redis')).toBe('DB 索引');
    expect(databaseTerm('Elasticsearch')).toBe('索引分组');
    expect(databaseTerm('MongoDB')).toBe('数据库');
    expect(databaseTerm('MySQL')).toBe('数据库');
  });

  it('editorLanguage maps Mongo→javascript, Redis→plaintext, ES→json, else sql', () => {
    expect(editorLanguage('MongoDB')).toBe('javascript');
    expect(editorLanguage('Redis')).toBe('plaintext');
    expect(editorLanguage('Elasticsearch')).toBe('json');
    expect(editorLanguage('MySQL')).toBe('sql');
    expect(editorLanguage('PostgreSQL')).toBe('sql');
    expect(editorLanguage(undefined)).toBe('sql');
  });

  it('supportsSequences: PG / Oracle / Snowflake / MariaDB only', () => {
    expect(supportsSequences('PostgreSQL')).toBe(true);
    expect(supportsSequences('Oracle')).toBe(true);
    expect(supportsSequences('Snowflake')).toBe(true);
    // MariaDB 10.3+ 原生支持序列；MySQL 完全没有
    expect(supportsSequences('MariaDB')).toBe(true);
    expect(supportsSequences('MySQL')).toBe(false);
    expect(supportsSequences('SQLite')).toBe(false);
    expect(supportsSequences('SQL Server')).toBe(false);
    expect(supportsSequences('MongoDB')).toBe(false);
    expect(supportsSequences(undefined)).toBe(false);
  });

  it('supportsPartitions: relational engines that natively support partitioning', () => {
    expect(supportsPartitions('MySQL')).toBe(true);
    expect(supportsPartitions('MariaDB')).toBe(true);
    expect(supportsPartitions('PostgreSQL')).toBe(true);
    expect(supportsPartitions('Oracle')).toBe(true);
    expect(supportsPartitions('SQL Server')).toBe(true);
    expect(supportsPartitions('SQLite')).toBe(false);
    expect(supportsPartitions('MongoDB')).toBe(false);
    expect(supportsPartitions('ClickHouse')).toBe(false);
  });

  it('supportsPackages: Oracle and MariaDB only', () => {
    expect(supportsPackages('Oracle')).toBe(true);
    // MariaDB 10.3+ 在 sql_mode=ORACLE 下支持 PACKAGE
    expect(supportsPackages('MariaDB')).toBe(true);
    expect(supportsPackages('MySQL')).toBe(false);
    expect(supportsPackages('PostgreSQL')).toBe(false);
  });

  it('isMysqlFamily groups MySQL and MariaDB', () => {
    expect(isMysqlFamily('MySQL')).toBe(true);
    expect(isMysqlFamily('MariaDB')).toBe(true);
    expect(isMysqlFamily('PostgreSQL')).toBe(false);
    expect(isMysqlFamily(undefined)).toBe(false);
  });

  it('isMariaDb: only MariaDB', () => {
    expect(isMariaDb('MariaDB')).toBe(true);
    expect(isMariaDb('MySQL')).toBe(false);
    expect(isMariaDb(undefined)).toBe(false);
  });
});
