/**
 * PostgreSQL 驱动单元测试
 *
 * 这里只测试不依赖网络的纯函数与契约：
 *   - 驱动接口形状（所有必需 + 推荐方法）
 *   - 异常路径（未打开连接）
 *
 * 真正的 IO 测试需要本地 postgres 实例，CI 里不跑。
 */

import { describe, it, expect } from 'vitest';
import { PostgresDriver } from './postgres';

describe('PostgresDriver shape', () => {
  it('exposes all required driver methods', () => {
    expect(PostgresDriver.type).toBe('PostgreSQL');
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
      expect(typeof (PostgresDriver as any)[m], `missing method ${m}`).toBe('function');
    }
  });

  it('exposes the full set of optional/advanced methods', () => {
    const optional = [
      'executeCancellable', 'cancelQuery',
      'getTableIndexes', 'getTableForeignKeys',
      'listSequences', 'createSequence', 'dropSequence',
      'listTriggers', 'setTriggerEnabled', 'dropTrigger',
      'listMaterializedViews', 'refreshMaterializedView', 'dropMaterializedView',
      'listPartitions',
      'listSessions', 'killSession',
      'serverStats',
      'listUsers', 'createUser', 'dropUser',
      'setUserPassword', 'setUserLocked', 'listUserGrants',
      'grantPrivileges', 'revokePrivileges',
      'getObjectDDL'
    ];
    for (const m of optional) {
      expect(typeof (PostgresDriver as any)[m], `missing optional method ${m}`).toBe('function');
    }
  });

  it('rejects when listing databases on an unopened connection', async () => {
    await expect(PostgresDriver.listDatabases('pg-not-opened')).rejects.toThrow(/未打开/);
  });

  it('rejects when listing tables on an unopened connection', async () => {
    // getDbPool 也会检查 configs.has(name)
    await expect(PostgresDriver.listTables('pg-not-opened', 'postgres')).rejects.toThrow(/未打开/);
  });

  it('alterDatabase always rejects (PG has no charset alter)', async () => {
    const r = await PostgresDriver.alterDatabase('pg-not-opened', 'postgres', 'UTF8');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/字符集/);
  });

  it('cancelQuery returns ok=false when queryId not found', async () => {
    const r = await PostgresDriver.cancelQuery!('pg-not-opened', 'q_nope');
    expect(r.ok).toBe(false);
  });
});
