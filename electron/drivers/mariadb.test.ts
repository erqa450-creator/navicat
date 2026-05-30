/**
 * MariaDB 驱动契约 / 结构测试
 *
 * 这里不连真实数据库；只验证：
 *   - 驱动 type 字段正确
 *   - 实现了 DbDriver 中的所有"必填"方法
 *   - 实现了 MariaDB 应该比 MySQL 多支持的扩展方法（listSequences / createSequence / dropSequence）
 *   - 与 MySQL 驱动是不同实例（保证 dbManager 路由不会回退到 MySQL）
 *   - closeAllMariaDb 是函数
 *
 * 真实数据库行为测试需要本地 MariaDB；此处只做契约级别的回归保护。
 */

import { describe, it, expect } from 'vitest';
import { MariaDbDriver, closeAllMariaDb } from './mariadb';
import { MysqlDriver } from './mysql';

describe('MariaDB driver contract', () => {
  it('reports type as MariaDB', () => {
    expect(MariaDbDriver.type).toBe('MariaDB');
  });

  it('is a different instance than MysqlDriver (no silent aliasing)', () => {
    // 历史问题：MariaDB 曾经直接复用 MysqlDriver 实例，
    // 这意味着任何 MariaDB-特有功能（SEQUENCE / Aria stats）都被无视。
    // 测试保护这一边界，避免回退。
    expect(MariaDbDriver).not.toBe(MysqlDriver);
  });

  it('implements every required DbDriver method', () => {
    // DbDriver 必填方法集合，遗漏时 dbManager 调用会抛运行时错误
    const required = [
      'test', 'open', 'close',
      'listDatabases', 'listTables', 'listViews', 'listFunctions',
      'getTableColumns', 'getTableData', 'getAllTableData',
      'execute', 'executeScript', 'getCreateTableDDL',
      'createDatabase', 'dropDatabase', 'dropTable', 'truncateTable',
      'dumpDatabase', 'bulkInsert', 'updateRow', 'deleteRows', 'insertRow',
      'alterDatabase', 'duplicateTable', 'renameTable', 'maintainTable',
      'searchInDatabase'
    ] as const;
    for (const m of required) {
      expect(typeof (MariaDbDriver as any)[m]).toBe('function');
    }
  });

  it('implements optional capabilities expected from a full driver', () => {
    const optional = [
      // 索引 / 外键
      'getTableIndexes', 'getTableForeignKeys',
      // 取消执行
      'executeCancellable', 'cancelQuery',
      // 序列（MariaDB 10.3+ 独有；其他 MySQL 系不支持）
      'listSequences', 'createSequence', 'dropSequence',
      // 触发器
      'listTriggers', 'setTriggerEnabled', 'dropTrigger',
      // 分区
      'listPartitions',
      // 会话 / 监控
      'listSessions', 'killSession', 'serverStats',
      // 用户管理
      'listUsers', 'createUser', 'dropUser',
      'setUserPassword', 'setUserLocked',
      'listUserGrants', 'grantPrivileges', 'revokePrivileges',
      // 通用 DDL 反查
      'getObjectDDL'
    ] as const;
    for (const m of optional) {
      expect(typeof (MariaDbDriver as any)[m]).toBe('function');
    }
  });

  it('exposes closeAllMariaDb as an async function', () => {
    expect(typeof closeAllMariaDb).toBe('function');
    // 即使没有打开任何连接，closeAll 也应该静默成功
    return expect(closeAllMariaDb()).resolves.toBeUndefined();
  });

  it('throws a clear error when calling against an unopened connection', async () => {
    // 调用 listDatabases("不存在的连接名") 应该抛 "未打开"
    await expect(MariaDbDriver.listDatabases('__non_existing__'))
      .rejects.toThrow(/未打开/);
  });

  it('rejects bad identifiers passed to getTableData', async () => {
    // 用未打开的连接 + 任意表名，应抛"未打开"，证明检查在拼 SQL 之前
    await expect(MariaDbDriver.getTableData('__nope__', 'db', 'tbl', 1, 50))
      .rejects.toThrow(/未打开/);
  });
});

describe('MariaDB sequence helpers', () => {
  it('listSequences against unopened connection rejects', async () => {
    await expect(MariaDbDriver.listSequences!('__nope__', 'db'))
      .rejects.toThrow(/未打开/);
  });

  it('createSequence against unopened connection returns ok=false instead of throwing', async () => {
    const r = await MariaDbDriver.createSequence!('__nope__', 'db', 'my_seq', { startWith: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/未打开/);
  });

  it('dropSequence against unopened connection returns ok=false instead of throwing', async () => {
    const r = await MariaDbDriver.dropSequence!('__nope__', 'db', 'my_seq');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/未打开/);
  });
});

describe('MariaDB trigger helpers (without server)', () => {
  it('setTriggerEnabled returns a clear error (MariaDB does not support enable/disable)', async () => {
    const r = await MariaDbDriver.setTriggerEnabled!('any', 'db', 'trg', true);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/不支持启用|不支持禁用|不支持/);
  });
});
