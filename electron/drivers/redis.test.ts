/**
 * Redis 驱动单元测试
 *
 * 这里只测试不依赖网络的纯函数与契约：
 *   - 驱动接口形状
 *   - 数据库列表（不连接，断言行为型契约）
 *   - 列定义为固定 4 列
 *
 * 真正的 IO 测试需要本地 redis 实例，CI 里不跑。
 */

import { describe, it, expect } from 'vitest';
import { RedisDriver } from './redis';

describe('RedisDriver shape', () => {
  it('exposes all required driver methods', () => {
    expect(RedisDriver.type).toBe('Redis');
    const methods = [
      'test', 'open', 'close', 'listDatabases', 'listTables', 'listViews',
      'listFunctions', 'getTableColumns', 'getTableData', 'getAllTableData',
      'execute', 'executeScript', 'getCreateTableDDL',
      'createDatabase', 'dropDatabase', 'dropTable', 'truncateTable',
      'dumpDatabase', 'bulkInsert', 'updateRow', 'deleteRows', 'insertRow',
      'alterDatabase', 'duplicateTable', 'renameTable', 'maintainTable',
      'searchInDatabase'
    ];
    for (const m of methods) {
      expect(typeof (RedisDriver as any)[m], `missing method ${m}`).toBe('function');
    }
  });

  it('exposes optional advanced methods', () => {
    const optional = [
      'executeCancellable', 'cancelQuery', 'listSessions', 'killSession',
      'serverStats', 'listUsers', 'createUser', 'dropUser',
      'setUserPassword', 'setUserLocked', 'listUserGrants',
      'grantPrivileges', 'revokePrivileges',
      'listSequences', 'listMaterializedViews', 'listTriggers',
      'getObjectDDL'
    ];
    for (const m of optional) {
      expect(typeof (RedisDriver as any)[m], `missing optional method ${m}`).toBe('function');
    }
  });

  it('returns 4 fixed columns for any table', async () => {
    const cols = await RedisDriver.getTableColumns('any', 'db0', 'session');
    const names = cols.map((c) => c.name);
    expect(names).toEqual(['key', 'type', 'ttl', 'value']);
    // key 是主键
    expect(cols.find((c) => c.name === 'key')?.pk).toBe(true);
    // 其他都不是 PK
    for (const c of cols) {
      if (c.name !== 'key') expect(c.pk).toBe(false);
    }
  });

  it('returns empty for SQL-only object listings', async () => {
    expect(await RedisDriver.listViews('a', 'db0')).toEqual([]);
    expect(await RedisDriver.listFunctions('a', 'db0')).toEqual({ functions: [], procedures: [] });
    expect(await RedisDriver.listTriggers!('a', 'db0')).toEqual([]);
    expect(await RedisDriver.listSequences!('a', 'db0')).toEqual([]);
    expect(await RedisDriver.listMaterializedViews!('a', 'db0')).toEqual([]);
    expect(await RedisDriver.listSynonyms!('a', 'db0')).toEqual([]);
    expect(await RedisDriver.listPartitions!('a', 'db0', 't')).toEqual([]);
    expect(await RedisDriver.getTableIndexes!('a', 'db0', 't')).toEqual([]);
    expect(await RedisDriver.getTableForeignKeys!('a', 'db0', 't')).toEqual([]);
  });

  it('createDatabase rejects (Redis db count is server-fixed)', async () => {
    const r = await RedisDriver.createDatabase('a', 'db99');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/databases/);
  });

  it('alterDatabase rejects (no charset concept)', async () => {
    const r = await RedisDriver.alterDatabase('a', 'db0', 'utf8');
    expect(r.ok).toBe(false);
  });

  it('throws when client not opened', async () => {
    await expect(RedisDriver.listDatabases('not-opened')).rejects.toThrow(/未打开/);
  });
});
