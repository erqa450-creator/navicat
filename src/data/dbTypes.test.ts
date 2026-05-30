import { describe, it, expect } from 'vitest';
import {
  DB_TYPES,
  findDbType,
  isPickable,
  isAllowedRuntimeType,
  normalizeRuntimeType,
  ALLOWED_RUNTIME_TYPES,
  dbTypesByVendor,
  isFromVendor,
  activeVendors
} from './dbTypes';

describe('dbTypes integrity', () => {
  it('every non-unsupported entry has a valid runtimeType', () => {
    for (const t of DB_TYPES) {
      if (t.support === 'unsupported') {
        expect(t.runtimeType).toBeNull();
      } else {
        expect(t.runtimeType).not.toBeNull();
        expect(isAllowedRuntimeType(t.runtimeType!)).toBe(true);
      }
    }
  });

  it('keys are unique', () => {
    const set = new Set<string>();
    for (const t of DB_TYPES) {
      expect(set.has(t.key)).toBe(false);
      set.add(t.key);
    }
  });

  it('display name does not need to match runtimeType', () => {
    // 这是历史 bug 的反向测试：MS SQL Server 卡片 name 是 "Microsoft SQL Server"，
    // 但 runtimeType 必须是 'SQL Server'，否则提交后会被主进程拒绝。
    const mssql = findDbType('mssql')!;
    expect(mssql.name).toBe('Microsoft SQL Server');
    expect(mssql.runtimeType).toBe('SQL Server');
  });

  it('ALLOWED_RUNTIME_TYPES covers exactly 12 drivers', () => {
    expect(ALLOWED_RUNTIME_TYPES).toHaveLength(12);
  });

  it('isPickable rejects unsupported entries', () => {
    const unsup = DB_TYPES.find((t) => t.support === 'unsupported')!;
    expect(isPickable(unsup)).toBe(false);
    expect(isPickable(undefined)).toBe(false);
  });

  it('isPickable accepts complete and basic entries', () => {
    const complete = DB_TYPES.find((t) => t.support === 'complete')!;
    const basic = DB_TYPES.find((t) => t.support === 'basic')!;
    expect(isPickable(complete)).toBe(true);
    expect(isPickable(basic)).toBe(true);
  });
});

describe('normalizeRuntimeType', () => {
  it('passes through canonical names', () => {
    expect(normalizeRuntimeType('MySQL')).toBe('MySQL');
    expect(normalizeRuntimeType('PostgreSQL')).toBe('PostgreSQL');
    expect(normalizeRuntimeType('SQL Server')).toBe('SQL Server');
    expect(normalizeRuntimeType('Oracle')).toBe('Oracle');
    expect(normalizeRuntimeType('Cassandra')).toBe('Cassandra');
  });

  it('maps the historical "Microsoft SQL Server" bug to SQL Server', () => {
    expect(normalizeRuntimeType('Microsoft SQL Server')).toBe('SQL Server');
    expect(normalizeRuntimeType('mssql')).toBe('SQL Server');
    expect(normalizeRuntimeType('sqlserver')).toBe('SQL Server');
  });

  it('maps common aliases', () => {
    expect(normalizeRuntimeType('postgres')).toBe('PostgreSQL');
    expect(normalizeRuntimeType('pg')).toBe('PostgreSQL');
    expect(normalizeRuntimeType('mongo')).toBe('MongoDB');
    expect(normalizeRuntimeType('scylla')).toBe('Cassandra');
    expect(normalizeRuntimeType('ch')).toBe('ClickHouse');
  });

  it('returns null for garbage so caller does not silently fall back', () => {
    expect(normalizeRuntimeType('')).toBeNull();
    expect(normalizeRuntimeType(null)).toBeNull();
    expect(normalizeRuntimeType(undefined)).toBeNull();
    expect(normalizeRuntimeType('NotARealDb')).toBeNull();
  });
});

describe('阿里云 / 腾讯云 数据库集成', () => {
  // 用户业务诉求：阿里云、腾讯云的所有云数据库都要能新建连接，
  // 走对应的协议驱动；UI 能编辑 / 查阅 / 导出（这些都来自 runtimeType 复用）。
  // 这里的测试用来防止"加完不通"或"未来重构悄悄漏掉"。

  const aliyun = dbTypesByVendor('aliyun');
  const tencent = dbTypesByVendor('tencent');

  it('阿里云 至少覆盖核心产品线', () => {
    const keys = aliyun.map((d) => d.key);
    // RDS 全家桶
    expect(keys).toContain('aliyun_rds_mysql');
    expect(keys).toContain('aliyun_rds_mariadb');
    expect(keys).toContain('aliyun_rds_pg');
    expect(keys).toContain('aliyun_rds_mssql');
    // PolarDB
    expect(keys).toContain('aliyun_polardb_mysql');
    expect(keys).toContain('aliyun_polardb_pg');
    expect(keys).toContain('aliyun_polardb_x');
    // 分析型 / OceanBase
    expect(keys).toContain('aliyun_oceanbase');
    expect(keys).toContain('aliyun_adb_mysql');
    expect(keys).toContain('aliyun_adb_pg');
    // NoSQL / 缓存 / 分析
    expect(keys).toContain('aliyun_mongodb');
    expect(keys).toContain('aliyun_redis');
    expect(keys).toContain('aliyun_tair');
    expect(keys).toContain('aliyun_clickhouse');
    expect(keys).toContain('aliyun_es');
  });

  it('腾讯云 至少覆盖核心产品线', () => {
    const keys = tencent.map((d) => d.key);
    // CDB
    expect(keys).toContain('tencent_cdb_mysql');
    expect(keys).toContain('tencent_cdb_mariadb');
    expect(keys).toContain('tencent_cdb_pg');
    expect(keys).toContain('tencent_cdb_mssql');
    // TDSQL 系列
    expect(keys).toContain('tencent_tdsql_mysql');
    expect(keys).toContain('tencent_tdsql_pg');
    expect(keys).toContain('tencent_tdsql_mysql_share');
    expect(keys).toContain('tencent_tdsql_postgres_xz');
    // NoSQL / 缓存 / 分析
    expect(keys).toContain('tencent_mongodb');
    expect(keys).toContain('tencent_redis');
    expect(keys).toContain('tencent_keewidb');
    expect(keys).toContain('tencent_clickhouse');
    expect(keys).toContain('tencent_es');
  });

  it('阿里云 / 腾讯云 所有 basic 项都路由到合法 runtimeType（不可静默回退到 MySQL）', () => {
    for (const d of [...aliyun, ...tencent]) {
      if (d.support === 'basic') {
        expect(d.runtimeType).not.toBeNull();
        expect(isAllowedRuntimeType(d.runtimeType!)).toBe(true);
      } else if (d.support === 'unsupported') {
        expect(d.runtimeType).toBeNull();
      }
    }
  });

  it('阿里云 / 腾讯云 所有 basic 项都可被新建连接（isPickable 为 true）', () => {
    for (const d of [...aliyun, ...tencent]) {
      if (d.support === 'basic') {
        expect(isPickable(d)).toBe(true);
      }
    }
  });

  it('阿里云 / 腾讯云 都被归入 cloud 或 analytics 类别', () => {
    for (const d of [...aliyun, ...tencent]) {
      expect(['cloud', 'analytics']).toContain(d.category);
    }
  });

  it('阿里云 / 腾讯云 卡片都给出 hint，引导用户处理白名单 / 端点 / SSL', () => {
    for (const d of [...aliyun, ...tencent]) {
      // hint 是连云数据库时必不可少的——白名单、连接地址类型、SSL 等都要提示
      expect(d.hint).toBeTruthy();
    }
  });

  it('isFromVendor 正确区分厂商', () => {
    const ali = findDbType('aliyun_rds_mysql')!;
    const tx = findDbType('tencent_cdb_mysql')!;
    const aurora = findDbType('aurora_mysql')!;
    expect(isFromVendor(ali, 'aliyun')).toBe(true);
    expect(isFromVendor(ali, 'tencent')).toBe(false);
    expect(isFromVendor(tx, 'tencent')).toBe(true);
    expect(isFromVendor(aurora, 'aws')).toBe(true);
    expect(isFromVendor(aurora, 'aliyun')).toBe(false);
    expect(isFromVendor(undefined, 'aliyun')).toBe(false);
  });

  it('activeVendors 包含 aliyun + tencent', () => {
    const v = activeVendors();
    expect(v).toContain('aliyun');
    expect(v).toContain('tencent');
  });

  it('PolarDB-X 路由到 MySQL，TDSQL-C MySQL 也路由到 MySQL，等等', () => {
    expect(findDbType('aliyun_polardb_x')!.runtimeType).toBe('MySQL');
    expect(findDbType('tencent_tdsql_mysql')!.runtimeType).toBe('MySQL');
    expect(findDbType('aliyun_polardb_pg')!.runtimeType).toBe('PostgreSQL');
    expect(findDbType('tencent_tdsql_pg')!.runtimeType).toBe('PostgreSQL');
    expect(findDbType('aliyun_rds_mariadb')!.runtimeType).toBe('MariaDB');
    expect(findDbType('tencent_cdb_mariadb')!.runtimeType).toBe('MariaDB');
    expect(findDbType('aliyun_redis')!.runtimeType).toBe('Redis');
    expect(findDbType('tencent_redis')!.runtimeType).toBe('Redis');
    expect(findDbType('aliyun_mongodb')!.runtimeType).toBe('MongoDB');
    expect(findDbType('tencent_mongodb')!.runtimeType).toBe('MongoDB');
    expect(findDbType('aliyun_clickhouse')!.runtimeType).toBe('ClickHouse');
    expect(findDbType('tencent_clickhouse')!.runtimeType).toBe('ClickHouse');
    expect(findDbType('aliyun_es')!.runtimeType).toBe('Elasticsearch');
    expect(findDbType('tencent_es')!.runtimeType).toBe('Elasticsearch');
  });
});
