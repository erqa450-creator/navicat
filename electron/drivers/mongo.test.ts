/**
 * MongoDB 驱动单元测试
 *
 * 这里只覆盖不依赖网络的纯函数（解析器 / EJSON 互转 / 命令拆分 / 接口形状）。
 * 真正的 IO 测试要本地 mongod，CI 不跑。
 */

import { describe, it, expect } from 'vitest';
import { ObjectId, Decimal128, Long, Binary } from 'mongodb';
import {
  MongoDriver,
  bsonToDisplay,
  parseEjsonValue,
  reviveDocument,
  parseShellCommand,
  parseShellArgs,
  relaxJsonKeys,
  splitMongoScript,
  mongoDocToRow
} from './mongo';

describe('MongoDriver shape', () => {
  it('exposes all required driver methods', () => {
    expect(MongoDriver.type).toBe('MongoDB');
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
      expect(typeof (MongoDriver as any)[m], `missing method ${m}`).toBe('function');
    }
  });

  it('exposes optional advanced methods', () => {
    const optional = [
      'executeCancellable', 'cancelQuery',
      'getTableIndexes', 'getTableForeignKeys',
      'listSequences', 'listMaterializedViews', 'listSynonyms',
      'listPartitions', 'listTriggers',
      'listSessions', 'killSession',
      'serverStats',
      'listUsers', 'createUser', 'dropUser',
      'setUserPassword', 'setUserLocked', 'listUserGrants',
      'grantPrivileges', 'revokePrivileges',
      'getObjectDDL'
    ];
    for (const m of optional) {
      expect(typeof (MongoDriver as any)[m], `missing optional method ${m}`).toBe('function');
    }
  });

  it('throws when client not opened', async () => {
    await expect(MongoDriver.listDatabases('not-opened')).rejects.toThrow(/未打开/);
    await expect(MongoDriver.listTables('not-opened', 'admin')).rejects.toThrow(/未打开/);
  });

  it('alterDatabase always rejects (Mongo has no charset alter)', async () => {
    const r = await MongoDriver.alterDatabase('any', 'db', 'utf8');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/字符集/);
  });

  it('setUserLocked rejects (Mongo has no LOCK concept)', async () => {
    const r = await MongoDriver.setUserLocked!('any', 'u', true);
    expect(r.ok).toBe(false);
  });

  it('cancelQuery returns ok=false when queryId not found', async () => {
    const r = await MongoDriver.cancelQuery!('any', 'q_nope');
    expect(r.ok).toBe(false);
  });

  it('returns empty for SQL-only object listings', async () => {
    expect(await MongoDriver.listFunctions('a', 'd')).toEqual({ functions: [], procedures: [] });
    expect(await MongoDriver.listSequences!('a', 'd')).toEqual([]);
    expect(await MongoDriver.listMaterializedViews!('a', 'd')).toEqual([]);
    expect(await MongoDriver.listSynonyms!('a', 'd')).toEqual([]);
    expect(await MongoDriver.listPartitions!('a', 'd', 't')).toEqual([]);
    expect(await MongoDriver.listTriggers!('a', 'd')).toEqual([]);
    expect(await MongoDriver.getTableForeignKeys!('a', 'd', 't')).toEqual([]);
  });
});

describe('BSON serialization helpers', () => {
  it('renders ObjectId as ObjectId("...")', () => {
    const oid = new ObjectId('5f1b9c2c8e7c4f3a2b1c0d9e');
    expect(bsonToDisplay(oid)).toBe('ObjectId("5f1b9c2c8e7c4f3a2b1c0d9e")');
  });

  it('renders Date as ISODate', () => {
    const d = new Date('2024-01-15T10:30:00.000Z');
    expect(bsonToDisplay(d)).toBe('ISODate("2024-01-15T10:30:00.000Z")');
  });

  it('renders Decimal128 as NumberDecimal', () => {
    const dec = Decimal128.fromString('123.456');
    expect(bsonToDisplay(dec)).toBe('NumberDecimal("123.456")');
  });

  it('renders Long as NumberLong', () => {
    const lg = Long.fromString('9007199254740993');
    expect(bsonToDisplay(lg)).toBe('NumberLong("9007199254740993")');
  });

  it('renders Binary as BinData(sub, hex)', () => {
    const bin = new Binary(Buffer.from([0x01, 0x02, 0xff]), 0);
    const out = bsonToDisplay(bin);
    expect(out).toMatch(/^BinData\(0, "0102ff"\)$/);
  });

  it('serializes plain primitives unchanged', () => {
    expect(bsonToDisplay('hello')).toBe('hello');
    expect(bsonToDisplay(42)).toBe(42);
    expect(bsonToDisplay(null)).toBeNull();
    expect(bsonToDisplay(undefined)).toBeNull();
    expect(bsonToDisplay(true)).toBe(true);
  });

  it('serializes arrays / objects via EJSON', () => {
    const out = bsonToDisplay({ a: 1, b: ['x', 'y'] });
    expect(typeof out).toBe('string');
    expect(JSON.parse(out as string)).toEqual({ a: 1, b: ['x', 'y'] });
  });

  it('mongoDocToRow handles a mixed-type doc', () => {
    const oid = new ObjectId('5f1b9c2c8e7c4f3a2b1c0d9e');
    const row = mongoDocToRow({ _id: oid, name: 'alice', age: 30, tags: ['a', 'b'], created: new Date('2024-01-01T00:00:00.000Z') });
    expect(row._id).toBe('ObjectId("5f1b9c2c8e7c4f3a2b1c0d9e")');
    expect(row.name).toBe('alice');
    expect(row.age).toBe(30);
    expect(row.created).toBe('ISODate("2024-01-01T00:00:00.000Z")');
  });
});

describe('parseEjsonValue', () => {
  it('parses ObjectId(...) literal', () => {
    const v = parseEjsonValue('ObjectId("5f1b9c2c8e7c4f3a2b1c0d9e")');
    expect(v).toBeInstanceOf(ObjectId);
    expect((v as ObjectId).toHexString()).toBe('5f1b9c2c8e7c4f3a2b1c0d9e');
  });

  it('parses ISODate(...) literal', () => {
    const v = parseEjsonValue('ISODate("2024-01-15T10:30:00.000Z")') as Date;
    expect(v).toBeInstanceOf(Date);
    expect(v.getUTCFullYear()).toBe(2024);
  });

  it('parses NumberDecimal / NumberLong literals', () => {
    expect(parseEjsonValue('NumberDecimal("3.14")')).toBeInstanceOf(Decimal128);
    expect(parseEjsonValue('NumberLong("123")')).toBeInstanceOf(Long);
  });

  it('parses 24-hex string as ObjectId', () => {
    const v = parseEjsonValue('5f1b9c2c8e7c4f3a2b1c0d9e');
    expect(v).toBeInstanceOf(ObjectId);
  });

  it('parses EJSON object/array literal', () => {
    expect(parseEjsonValue('{"a":1}')).toEqual({ a: 1 });
    expect(parseEjsonValue('[1,2,3]')).toEqual([1, 2, 3]);
  });

  it('passes through plain non-string values', () => {
    expect(parseEjsonValue(42)).toBe(42);
    expect(parseEjsonValue(true)).toBe(true);
    expect(parseEjsonValue(null)).toBeNull();
  });

  it('passes through unrecognized strings', () => {
    expect(parseEjsonValue('hello world')).toBe('hello world');
    expect(parseEjsonValue('   ')).toBe('   ');
  });
});

describe('reviveDocument', () => {
  it('revives strings inside the doc', () => {
    const out = reviveDocument({ _id: '5f1b9c2c8e7c4f3a2b1c0d9e', name: 'alice', when: 'ISODate("2024-01-01T00:00:00.000Z")' });
    expect(out._id).toBeInstanceOf(ObjectId);
    expect(out.name).toBe('alice');
    expect(out.when).toBeInstanceOf(Date);
  });

  it('keeps already-typed values as-is', () => {
    const oid = new ObjectId();
    const out = reviveDocument({ _id: oid, n: 1 });
    expect(out._id).toBe(oid);
    expect(out.n).toBe(1);
  });
});

describe('relaxJsonKeys', () => {
  it('quotes unquoted keys', () => {
    expect(relaxJsonKeys('{a:1}')).toBe('{"a":1}');
    expect(relaxJsonKeys('{a:1, b:2}')).toBe('{"a":1, "b":2}');
  });

  it('handles nested objects', () => {
    expect(relaxJsonKeys('{a:{b:1}}')).toBe('{"a":{"b":1}}');
  });

  it('handles dollar-prefixed keys', () => {
    expect(relaxJsonKeys('{$and:[]}')).toBe('{"$and":[]}');
  });

  it('does not touch keys that are already quoted', () => {
    expect(relaxJsonKeys('{"a":1}')).toBe('{"a":1}');
  });

  it('does not rewrite content inside string literals', () => {
    expect(relaxJsonKeys('{"raw":"a:1"}')).toBe('{"raw":"a:1"}');
  });
});

describe('parseShellCommand', () => {
  it('parses db.coll.find({})', () => {
    const r = parseShellCommand('db.users.find({})');
    expect(r).not.toBeNull();
    expect(r!.collection).toBe('users');
    expect(r!.chain).toEqual([{ method: 'find', argsText: '{}' }]);
  });

  it('parses chained calls', () => {
    const r = parseShellCommand('db.orders.find({status:"x"}).limit(10).sort({_id:-1})');
    expect(r).not.toBeNull();
    expect(r!.collection).toBe('orders');
    expect(r!.chain.map((c) => c.method)).toEqual(['find', 'limit', 'sort']);
  });

  it('handles parens inside string literals', () => {
    const r = parseShellCommand('db.t.find({n:")(\\"weird"})');
    expect(r).not.toBeNull();
    expect(r!.chain[0].method).toBe('find');
  });

  it('parses db.adminCommand(...) as db-level', () => {
    const r = parseShellCommand('db.adminCommand({ping:1})');
    expect(r?.isDbCommand).toBe(true);
    expect(r?.chain[0].method).toBe('adminCommand');
  });

  it('returns null for non-db prefixes', () => {
    expect(parseShellCommand('foo.bar()')).toBeNull();
    expect(parseShellCommand('SELECT 1')).toBeNull();
  });

  it('strips trailing semicolon', () => {
    const r = parseShellCommand('db.t.find({});');
    expect(r).not.toBeNull();
  });
});

describe('parseShellArgs', () => {
  it('parses single arg', () => {
    expect(parseShellArgs('{a:1}')).toEqual([{ a: 1 }]);
  });

  it('parses multiple args', () => {
    expect(parseShellArgs('{a:1}, {sort:{x:-1}}')).toEqual([{ a: 1 }, { sort: { x: -1 } }]);
  });

  it('handles no args', () => {
    expect(parseShellArgs('')).toEqual([]);
    expect(parseShellArgs('   ')).toEqual([]);
  });

  it('throws on malformed JSON', () => {
    expect(() => parseShellArgs('{a:}')).toThrow(/参数解析失败/);
  });
});

describe('splitMongoScript', () => {
  it('splits multiple statements by semicolon', () => {
    const out = splitMongoScript('db.a.find({});\ndb.b.insertOne({x:1});');
    expect(out).toEqual(['db.a.find({})', 'db.b.insertOne({x:1})']);
  });

  it('keeps semicolons inside braces / strings intact', () => {
    const out = splitMongoScript('db.a.insertOne({s:"a;b"});\ndb.b.find({});');
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('a;b');
  });

  it('returns single statement when no separators', () => {
    expect(splitMongoScript('db.a.find({})')).toEqual(['db.a.find({})']);
  });

  it('skips empty statements', () => {
    expect(splitMongoScript(';;db.a.find({});;')).toEqual(['db.a.find({})']);
  });
});
