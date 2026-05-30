/**
 * Snowflake 驱动单元测试。
 *
 * 真正的 IO 测试需要 Snowflake 账号 + warehouse，CI 里不跑。
 * 这里只覆盖：
 *   - 接口形状（必填 + 推荐方法）
 *   - 错误路径（未打开连接 / 取消不存在的查询）
 *   - 纯函数：标识符 quote、字面量 quote、FQN 拆分、buildSnowflakeOptions
 */

import { describe, it, expect } from 'vitest';
import {
  SnowflakeDriver,
  sfIdent, sfLit, splitFqn, sfFqn, displayName, sfMetaName,
  buildSnowflakeOptions
} from './snowflake';

describe('SnowflakeDriver shape', () => {
  it('exposes all required driver methods', () => {
    expect(SnowflakeDriver.type).toBe('Snowflake');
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
      expect(typeof (SnowflakeDriver as any)[m], `missing method ${m}`).toBe('function');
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
      expect(typeof (SnowflakeDriver as any)[m], `missing optional method ${m}`).toBe('function');
    }
  });

  it('rejects when listing databases on an unopened connection', async () => {
    await expect(SnowflakeDriver.listDatabases('snow-not-opened')).rejects.toThrow(/未打开/);
  });

  it('rejects when listing tables on an unopened connection', async () => {
    await expect(SnowflakeDriver.listTables('snow-not-opened', 'X')).rejects.toThrow(/未打开/);
  });

  it('cancelQuery returns ok=false when queryId not found', async () => {
    const r = await SnowflakeDriver.cancelQuery!('snow-not-opened', 'q_nope');
    expect(r.ok).toBe(false);
  });

  it('refreshMaterializedView returns a clear error', async () => {
    const r = await SnowflakeDriver.refreshMaterializedView!('snow-not-opened', 'DB', 'MV');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/自动刷新/);
  });

  it('alterDatabase always rejects (no charset concept)', async () => {
    const r = await SnowflakeDriver.alterDatabase('snow-not-opened', 'X');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/字符集/);
  });

  it('setTriggerEnabled returns clear error (Snowflake STREAM cannot be disabled)', async () => {
    const r = await SnowflakeDriver.setTriggerEnabled!('snow-not-opened', 'DB', 'TRG', false);
    expect(r.ok).toBe(false);
  });
});

describe('SnowflakeDriver helpers', () => {
  it('sfIdent uses double quotes and escapes inner quotes', () => {
    expect(sfIdent('USERS')).toBe('"USERS"');
    expect(sfIdent('My"Table')).toBe('"My""Table"');
  });

  it('sfIdent rejects empty / control-char input', () => {
    expect(() => sfIdent('')).toThrowError();
    expect(() => sfIdent('a\x00b')).toThrowError();
  });

  it('sfLit handles primitives and NULL', () => {
    expect(sfLit(null)).toBe('NULL');
    expect(sfLit(undefined)).toBe('NULL');
    expect(sfLit(42)).toBe('42');
    expect(sfLit(3.14)).toBe('3.14');
    expect(sfLit(true)).toBe('TRUE');
    expect(sfLit(false)).toBe('FALSE');
    expect(sfLit("O'Brien")).toBe("'O''Brien'");
    expect(sfLit('a\\b')).toBe("'a\\\\b'");
  });

  it('splitFqn splits dotted name', () => {
    expect(splitFqn('PUBLIC.USERS')).toEqual({ schema: 'PUBLIC', tname: 'USERS' });
    expect(splitFqn('USERS')).toEqual({ schema: 'PUBLIC', tname: 'USERS' });
  });

  it('splitFqn handles quoted form', () => {
    expect(splitFqn('"my schema"."my table"')).toEqual({ schema: 'my schema', tname: 'my table' });
  });

  it('sfFqn produces three-part quoted name', () => {
    expect(sfFqn('MYDB', 'PUBLIC.USERS')).toBe('"MYDB"."PUBLIC"."USERS"');
    expect(sfFqn('MYDB', 'USERS')).toBe('"MYDB"."PUBLIC"."USERS"');
  });

  it('displayName hides PUBLIC schema', () => {
    expect(displayName('PUBLIC', 'USERS')).toBe('USERS');
    expect(displayName('MYSCHEMA', 'USERS')).toBe('MYSCHEMA.USERS');
  });

  it('sfMetaName uppercases unquoted names', () => {
    expect(sfMetaName('users')).toBe('USERS');
    expect(sfMetaName('MyTable')).toBe('MYTABLE');
    expect(sfMetaName('PUBLIC')).toBe('PUBLIC');
  });

  it('sfMetaName preserves case of quoted names', () => {
    expect(sfMetaName('"users"')).toBe('users');
    expect(sfMetaName('"MyTable"')).toBe('MyTable');
  });

  it('sfMetaName unescapes inner double quotes from quoted form', () => {
    expect(sfMetaName('"My""Table"')).toBe('My"Table');
  });

  it('sfMetaName handles empty / non-string gracefully', () => {
    expect(sfMetaName('')).toBe('');
    // @ts-expect-error: testing fallback
    expect(sfMetaName(null)).toBe(null);
  });
});

describe('buildSnowflakeOptions', () => {
  it('accepts a bare account identifier', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'myorg-myacct', port: 443,
      user: 'alice', password: 'pw'
    });
    expect(o.account).toBe('myorg-myacct');
    expect(o.username).toBe('alice');
    expect(o.password).toBe('pw');
  });

  it('strips https:// and .snowflakecomputing.com from host', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'https://myorg-myacct.snowflakecomputing.com/', port: 443,
      user: 'a', password: 'p'
    });
    expect(o.account).toBe('myorg-myacct');
  });

  it('parses database "MYDB.PUBLIC" into database+schema', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'h', port: 443, user: 'u', password: 'p',
      database: 'MYDB.PUBLIC'
    });
    expect(o.database).toBe('MYDB');
    expect(o.schema).toBe('PUBLIC');
  });

  it('supports warehouse / role / schema via http.headers', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'h', port: 443, user: 'u', password: 'p',
      database: 'MYDB',
      http: {
        headers: { warehouse: 'WH1', role: 'SYSADMIN', schema: 'STAGING' }
      }
    });
    expect(o.warehouse).toBe('WH1');
    expect(o.role).toBe('SYSADMIN');
    expect(o.schema).toBe('STAGING');
  });

  it('supports custom accessUrl via http.pathPrefix when it is a full URL', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'myorg-myacct', port: 443, user: 'u', password: 'p',
      http: { pathPrefix: 'https://myorg-myacct.privatelink.snowflakecomputing.com' }
    });
    expect(o.accessUrl).toBe('https://myorg-myacct.privatelink.snowflakecomputing.com');
  });

  it('throws when host is empty', () => {
    expect(() => buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: '', port: 443, user: 'u', password: 'p'
    })).toThrowError(/account/);
  });

  it('disables OCSP checks when ssl.rejectUnauthorized=false', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'h', port: 443, user: 'u', password: 'p',
      ssl: { enabled: true, rejectUnauthorized: false }
    });
    expect(o.disableOCSPChecks).toBe(true);
  });

  it('uses port 443 by default and ignores it from cfg if set to 443', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'h', port: 443, user: 'u', password: 'p'
    });
    expect(o.port).toBeUndefined();
  });

  it('preserves non-default port', () => {
    const o = buildSnowflakeOptions({
      name: 'sf', type: 'Snowflake' as any,
      host: 'h', port: 8443, user: 'u', password: 'p'
    });
    expect(o.port).toBe(8443);
  });
});
