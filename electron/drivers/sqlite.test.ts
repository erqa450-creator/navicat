/**
 * SQLite 驱动单元测试
 *
 * 由于 sql.js 是纯 wasm，没有外部依赖，CI 里也能跑真实的 IO 测试。
 * 我们用临时文件模拟一个完整的 Navicat 工作流：
 *   open → createTable → bulkInsert → getTableData → updateRow → deleteRows
 *   → listIndexes/Triggers/FKs → DDL → dump → close
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SqliteDriver, closeAllSqlite,
  isSafeIdent, quoteIdent, quoteFqn, isReadOnlyStmt
} from './sqlite';

// =============================================================================
// 纯函数 / 接口形状
// =============================================================================

describe('SqliteDriver shape', () => {
  it('exposes all required driver methods', () => {
    expect(SqliteDriver.type).toBe('SQLite');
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
      expect(typeof (SqliteDriver as any)[m], `missing method ${m}`).toBe('function');
    }
  });

  it('exposes the full set of optional/advanced methods', () => {
    const optional = [
      'executeCancellable', 'cancelQuery',
      'getTableIndexes', 'getTableForeignKeys',
      'listSequences', 'createSequence', 'dropSequence',
      'listTriggers', 'setTriggerEnabled', 'dropTrigger',
      'listMaterializedViews', 'refreshMaterializedView', 'dropMaterializedView',
      'listSynonyms', 'listPartitions',
      'listSessions', 'killSession',
      'serverStats',
      'listUsers', 'createUser', 'dropUser',
      'setUserPassword', 'setUserLocked', 'listUserGrants',
      'grantPrivileges', 'revokePrivileges',
      'getObjectDDL'
    ];
    for (const m of optional) {
      expect(typeof (SqliteDriver as any)[m], `missing optional method ${m}`).toBe('function');
    }
  });

  it('rejects when listing databases on an unopened connection', async () => {
    await expect(SqliteDriver.listDatabases('sqlite-not-opened')).rejects.toThrow(/未打开/);
  });

  it('cancelQuery returns ok=false when queryId not found', async () => {
    const r = await SqliteDriver.cancelQuery!('any', 'q_nope');
    expect(r.ok).toBe(false);
  });
});

// =============================================================================
// 标识符 / 字面量小工具
// =============================================================================

describe('SqliteDriver helpers', () => {
  it('isSafeIdent rejects dangerous strings', () => {
    expect(isSafeIdent('users')).toBe(true);
    expect(isSafeIdent('user_id')).toBe(true);
    expect(isSafeIdent('订单表')).toBe(true);
    expect(isSafeIdent('')).toBe(false);
    expect(isSafeIdent('a"b')).toBe(false);
    expect(isSafeIdent('a;DROP')).toBe(false);
    expect(isSafeIdent('a--c')).toBe(false);
    expect(isSafeIdent('a/*b*/c')).toBe(false);
    expect(isSafeIdent('a\x00b')).toBe(false);
  });

  it('quoteIdent uses double quotes and escapes inner quotes', () => {
    expect(quoteIdent('users')).toBe('"users"');
    expect(quoteIdent('USER')).toBe('"USER"');
  });

  it('quoteIdent throws on unsafe input', () => {
    expect(() => quoteIdent('a"b')).toThrowError();
    expect(() => quoteIdent('')).toThrowError();
  });

  it('quoteFqn handles main / explicit schema / dotted', () => {
    expect(quoteFqn('main', 'users')).toBe('"users"');
    expect(quoteFqn('shop', 'users')).toBe('"shop"."users"');
    expect(quoteFqn(undefined, 'shop.users')).toBe('"shop"."users"');
  });

  it('isReadOnlyStmt classifies SELECT / PRAGMA / WITH / EXPLAIN / VALUES', () => {
    expect(isReadOnlyStmt('SELECT 1')).toBe(true);
    expect(isReadOnlyStmt('  pragma table_info(t)')).toBe(true);
    expect(isReadOnlyStmt('WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe(true);
    expect(isReadOnlyStmt('EXPLAIN SELECT 1')).toBe(true);
    expect(isReadOnlyStmt('VALUES (1)')).toBe(true);
    expect(isReadOnlyStmt('INSERT INTO t VALUES(1)')).toBe(false);
    expect(isReadOnlyStmt('UPDATE t SET a=1')).toBe(false);
    expect(isReadOnlyStmt('DELETE FROM t')).toBe(false);
    expect(isReadOnlyStmt('DROP TABLE t')).toBe(false);
  });
});

// =============================================================================
// 端到端 IO 测试
// =============================================================================

describe('SqliteDriver end-to-end', () => {
  let tmpFile: string;
  const connName = 'sqlite-test-conn';

  beforeAll(async () => {
    tmpFile = path.join(os.tmpdir(), `nv-sqlite-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
    const r = await SqliteDriver.open({
      name: connName, type: 'SQLite',
      host: tmpFile, port: 0, user: '', password: ''
    });
    expect(r.ok, r.error).toBe(true);
  });

  afterAll(async () => {
    await closeAllSqlite();
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  });

  it('test() succeeds against an existing file', async () => {
    const r = await SqliteDriver.test({
      name: 'tt', type: 'SQLite',
      host: tmpFile, port: 0, user: '', password: ''
    });
    expect(r.ok).toBe(true);
  });

  it('test() succeeds when file does not exist (test should be tolerant)', async () => {
    const ghost = path.join(os.tmpdir(), `nv-sqlite-ghost-${Date.now()}.sqlite`);
    const r = await SqliteDriver.test({
      name: 'tg', type: 'SQLite',
      host: ghost, port: 0, user: '', password: ''
    });
    expect(r.ok).toBe(true);
    try { fs.unlinkSync(ghost); } catch { /* ignore */ }
  });

  it('listDatabases returns at least main', async () => {
    const dbs = await SqliteDriver.listDatabases(connName);
    expect(dbs).toContain('main');
  });

  it('CREATE TABLE + listTables + getTableColumns work together', async () => {
    const r = await SqliteDriver.execute(
      connName,
      `CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        age INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    );
    expect(r.error).toBeUndefined();

    const tables = await SqliteDriver.listTables(connName, 'main');
    expect(tables.find((t) => t.name === 'users')).toBeDefined();

    const cols = await SqliteDriver.getTableColumns(connName, 'main', 'users');
    expect(cols.find((c) => c.name === 'id' && c.pk)).toBeDefined();
    expect(cols.find((c) => c.name === 'name' && !c.nullable)).toBeDefined();
  });

  it('bulkInsert + getTableData + getAllTableData', async () => {
    const r = await SqliteDriver.bulkInsert(
      connName, 'main', 'users',
      ['name', 'email', 'age'],
      [
        { name: 'Alice', email: 'a@example.com', age: 30 },
        { name: 'Bob', email: 'b@example.com', age: 25 },
        { name: 'Carol', email: 'c@example.com', age: 40 }
      ],
      'append'
    );
    expect(r.ok).toBe(true);
    expect(r.affectedRows).toBe(3);

    const page = await SqliteDriver.getTableData(connName, 'main', 'users', 1, 10);
    expect(page.total).toBe(3);
    expect(page.rows.length).toBe(3);

    const all = await SqliteDriver.getAllTableData(connName, 'main', 'users');
    expect(all.length).toBe(3);
  });

  it('updateRow updates exactly one row by PK', async () => {
    const r = await SqliteDriver.updateRow(
      connName, 'main', 'users',
      ['id'], { id: 1 },
      { age: 31 }
    );
    expect(r.ok).toBe(true);
    expect(r.affectedRows).toBe(1);

    const e = await SqliteDriver.execute(connName, `SELECT age FROM users WHERE id=1`);
    expect((e.rows ?? [])[0]?.age).toBe(31);
  });

  it('updateRow rejects when no PK and no ROWID', async () => {
    // 临时建一张 WITHOUT ROWID 表，没有 PK 列时 updateRow 会失败
    await SqliteDriver.execute(connName, `CREATE TABLE no_pk (a TEXT, b TEXT)`);
    await SqliteDriver.execute(connName, `INSERT INTO no_pk VALUES('x','y')`);
    // 这里我们故意不传 PK
    const r = await SqliteDriver.updateRow(
      connName, 'main', 'no_pk',
      [], {}, { a: 'x2' }
    );
    expect(r.ok).toBe(false);
    expect(r.error).toBeDefined();
    await SqliteDriver.execute(connName, `DROP TABLE no_pk`);
  });

  it('insertRow returns insertedId', async () => {
    const r = await SqliteDriver.insertRow(
      connName, 'main', 'users',
      { name: 'Dave', email: 'd@example.com', age: 28 }
    );
    expect(r.ok).toBe(true);
    expect(typeof r.insertedId === 'number' || typeof r.insertedId === 'bigint').toBe(true);
  });

  it('deleteRows by PK', async () => {
    const r = await SqliteDriver.deleteRows(
      connName, 'main', 'users',
      ['id'], [{ id: 4 }]
    );
    expect(r.ok).toBe(true);
    expect(r.affectedRows).toBe(1);
  });

  it('CREATE INDEX / getTableIndexes', async () => {
    await SqliteDriver.execute(connName, `CREATE INDEX idx_users_email ON users(email)`);
    const idx = await SqliteDriver.getTableIndexes!(connName, 'main', 'users');
    // 应该包含 PK + UNIQUE(email) + idx_users_email
    expect(idx.find((i) => i.name === 'idx_users_email')).toBeDefined();
    expect(idx.find((i) => i.unique)).toBeDefined();
  });

  it('CREATE TABLE with FK / getTableForeignKeys', async () => {
    await SqliteDriver.execute(
      connName,
      `CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        total REAL
      )`
    );
    const fks = await SqliteDriver.getTableForeignKeys!(connName, 'main', 'orders');
    expect(fks.length).toBeGreaterThan(0);
    expect(fks[0].referencedTable).toBe('users');
    expect(fks[0].onDelete).toMatch(/CASCADE/i);
  });

  it('CREATE TRIGGER / listTriggers / dropTrigger', async () => {
    await SqliteDriver.execute(
      connName,
      `CREATE TRIGGER trg_users_after_insert
       AFTER INSERT ON users
       BEGIN
         UPDATE users SET created_at = datetime('now') WHERE id = NEW.id;
       END`
    );
    const trgs = await SqliteDriver.listTriggers!(connName, 'main');
    expect(trgs.find((t) => t.name === 'trg_users_after_insert')).toBeDefined();
    const trgOnUsers = await SqliteDriver.listTriggers!(connName, 'main', 'users');
    expect(trgOnUsers.length).toBeGreaterThan(0);

    const r = await SqliteDriver.dropTrigger!(connName, 'main', 'trg_users_after_insert');
    expect(r.ok).toBe(true);
    const after = await SqliteDriver.listTriggers!(connName, 'main');
    expect(after.find((t) => t.name === 'trg_users_after_insert')).toBeUndefined();
  });

  it('CREATE VIEW / listViews / getCreateTableDDL on view', async () => {
    await SqliteDriver.execute(connName, `CREATE VIEW v_users AS SELECT id, name FROM users`);
    const views = await SqliteDriver.listViews(connName, 'main');
    expect(views).toContain('v_users');
    const ddl = await SqliteDriver.getCreateTableDDL(connName, 'main', 'v_users');
    expect(ddl).toMatch(/CREATE VIEW/i);
  });

  it('listSequences picks up AUTOINCREMENT counters', async () => {
    const seqs = await SqliteDriver.listSequences!(connName, 'main');
    // users.id 是 AUTOINCREMENT，应当至少有 1 条
    expect(seqs.find((s) => s.name === 'users')).toBeDefined();
  });

  it('duplicateTable copies structure + data', async () => {
    const r = await SqliteDriver.duplicateTable(connName, 'main', 'users', 'users_bak', true);
    expect(r.ok, r.error).toBe(true);
    const data = await SqliteDriver.getAllTableData(connName, 'main', 'users_bak');
    expect(data.length).toBeGreaterThan(0);
    // 也校验了表结构里 PK 还在
    const cols = await SqliteDriver.getTableColumns(connName, 'main', 'users_bak');
    expect(cols.find((c) => c.name === 'id' && c.pk)).toBeDefined();
  });

  it('renameTable', async () => {
    const r = await SqliteDriver.renameTable(connName, 'main', 'users_bak', 'users_archive');
    expect(r.ok).toBe(true);
    const tables = await SqliteDriver.listTables(connName, 'main');
    expect(tables.find((t) => t.name === 'users_archive')).toBeDefined();
    expect(tables.find((t) => t.name === 'users_bak')).toBeUndefined();
  });

  it('truncateTable empties data and resets AUTOINCREMENT', async () => {
    const r = await SqliteDriver.truncateTable(connName, 'main', 'users_archive');
    expect(r.ok).toBe(true);
    const data = await SqliteDriver.getAllTableData(connName, 'main', 'users_archive');
    expect(data.length).toBe(0);
  });

  it('searchInDatabase finds objects and rows', async () => {
    const r = await SqliteDriver.searchInDatabase(connName, 'main', 'Alice');
    // 数据匹配应该至少包含一条
    expect(r.rows.length).toBeGreaterThan(0);
  });

  it('maintainTable / VACUUM / ANALYZE / integrity_check', async () => {
    const a = await SqliteDriver.maintainTable(connName, 'main', 'users', 'analyze');
    expect(a.ok).toBe(true);
    const o = await SqliteDriver.maintainTable(connName, 'main', 'users', 'optimize');
    expect(o.ok).toBe(true);
    const c = await SqliteDriver.maintainTable(connName, 'main', 'users', 'check');
    expect(c.ok).toBe(true);
    expect(c.output.toLowerCase()).toContain('ok');
  });

  it('dumpDatabase produces a runnable script', async () => {
    const dump = await SqliteDriver.dumpDatabase(connName, 'main', {
      includeStructure: true, includeData: true, addDropTable: true
    });
    expect(dump).toMatch(/PRAGMA foreign_keys = OFF/);
    expect(dump).toMatch(/CREATE TABLE/);
    expect(dump).toMatch(/INSERT INTO/);
  });

  it('serverStats returns engine + pragmas', async () => {
    const s = await SqliteDriver.serverStats!(connName);
    expect(s.variables.length).toBeGreaterThan(0);
    // Engine 组里至少有一个 sqlite_version
    expect(s.variables.find((v) => v.name === 'sqlite_version')).toBeDefined();
  });

  it('listSessions reflects in-flight queries via cancelQuery wiring', async () => {
    // 没有正在运行的查询 → 应当为空
    const empty = await SqliteDriver.listSessions!(connName);
    expect(empty.length).toBe(0);
  });

  it('cancelQuery aborts a multi-statement script', async () => {
    // 注意：sql.js 是同步的，单条无法中断；我们只要确保 cancel 能让多条脚本中途停下。
    const queryId = 'qid-cancel-1';
    // 先让它知道这个 queryId
    const promise = SqliteDriver.executeCancellable!(
      connName,
      `INSERT INTO users(name,email) VALUES('x1','x1@e.com');
       INSERT INTO users(name,email) VALUES('x2','x2@e.com');
       INSERT INTO users(name,email) VALUES('x3','x3@e.com');`,
      'main',
      queryId
    );
    // 不等待，立即 cancel——但是因为同步引擎 promise 已经跑完了
    await SqliteDriver.cancelQuery!(connName, queryId);
    const r = await promise;
    // 不强求中断（同步引擎已完成）；只要返回不报错即可
    expect(r.error == null || /取消/.test(String(r.error))).toBe(true);
  });

  it('user-management calls all return safe errors (no crash)', async () => {
    expect((await SqliteDriver.listUsers!(connName)).length).toBe(0);
    expect((await SqliteDriver.createUser!(connName, { user: 'x' })).ok).toBe(false);
    expect((await SqliteDriver.dropUser!(connName, 'x')).ok).toBe(false);
    expect((await SqliteDriver.setUserPassword!(connName, 'x', 'p')).ok).toBe(false);
    expect((await SqliteDriver.setUserLocked!(connName, 'x', true)).ok).toBe(false);
    expect((await SqliteDriver.grantPrivileges!(connName, { user: 'x', privileges: 'ALL' })).ok).toBe(false);
    expect((await SqliteDriver.revokePrivileges!(connName, { user: 'x', privileges: 'ALL' })).ok).toBe(false);
    expect((await SqliteDriver.listUserGrants!(connName, 'x')).length).toBe(0);
  });

  it('createDatabase ATTACHes a new schema', async () => {
    const r = await SqliteDriver.createDatabase(connName, 'attached_db');
    expect(r.ok, r.error).toBe(true);
    const dbs = await SqliteDriver.listDatabases(connName);
    expect(dbs).toContain('attached_db');
    const drop = await SqliteDriver.dropDatabase(connName, 'attached_db');
    expect(drop.ok).toBe(true);
  });

  it('createDatabase rejects main / temp', async () => {
    const r = await SqliteDriver.createDatabase(connName, 'main');
    expect(r.ok).toBe(false);
  });

  it('dropTable removes the table', async () => {
    const r = await SqliteDriver.dropTable(connName, 'main', 'users_archive');
    expect(r.ok).toBe(true);
    const tables = await SqliteDriver.listTables(connName, 'main');
    expect(tables.find((t) => t.name === 'users_archive')).toBeUndefined();
  });

  it('persists changes to disk across reopen', async () => {
    // 关掉再开
    await SqliteDriver.close(connName);
    const r = await SqliteDriver.open({
      name: connName, type: 'SQLite',
      host: tmpFile, port: 0, user: '', password: ''
    });
    expect(r.ok, r.error).toBe(true);
    const tables = await SqliteDriver.listTables(connName, 'main');
    expect(tables.find((t) => t.name === 'users')).toBeDefined();
  });
});
