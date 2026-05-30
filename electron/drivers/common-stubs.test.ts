import { describe, it, expect } from 'vitest';
import { isSafeIdentifier, quoteIdent, quoteStringLiteral } from './common-stubs';

describe('isSafeIdentifier', () => {
  it('accepts ordinary names', () => {
    expect(isSafeIdentifier('users')).toBe(true);
    expect(isSafeIdentifier('user_table')).toBe(true);
    expect(isSafeIdentifier('schema.users')).toBe(true);
    expect(isSafeIdentifier('用户表')).toBe(true);
    expect(isSafeIdentifier('a-b')).toBe(true);
  });

  it('rejects empty and over-long names', () => {
    expect(isSafeIdentifier('')).toBe(false);
    expect(isSafeIdentifier('a'.repeat(129))).toBe(false);
  });

  it('rejects identifiers containing quote / control / SQL break chars', () => {
    expect(isSafeIdentifier("a';drop table x;--")).toBe(false);
    expect(isSafeIdentifier('a"b')).toBe(false);
    expect(isSafeIdentifier('a`b')).toBe(false);
    expect(isSafeIdentifier('a[b')).toBe(false);
    expect(isSafeIdentifier('a]b')).toBe(false);
    expect(isSafeIdentifier('a;b')).toBe(false);
    expect(isSafeIdentifier('a\nb')).toBe(false);
    expect(isSafeIdentifier('a\x00b')).toBe(false);
  });

  it('rejects SQL comment fragments', () => {
    expect(isSafeIdentifier('a--b')).toBe(false);
    expect(isSafeIdentifier('a/*b')).toBe(false);
    expect(isSafeIdentifier('a*/b')).toBe(false);
  });

  it('rejects non-string values', () => {
    expect(isSafeIdentifier(undefined as any)).toBe(false);
    expect(isSafeIdentifier(null as any)).toBe(false);
    expect(isSafeIdentifier(123 as any)).toBe(false);
  });
});

describe('quoteIdent', () => {
  it('uses backticks for MySQL/MariaDB/ClickHouse', () => {
    expect(quoteIdent('MySQL', 'users')).toBe('`users`');
    expect(quoteIdent('MariaDB', 'a.b')).toBe('`a.b`');
    expect(quoteIdent('ClickHouse', 'x')).toBe('`x`');
  });

  it('uses brackets for SQL Server', () => {
    expect(quoteIdent('SQL Server', 'users')).toBe('[users]');
  });

  it('uses double quotes for PG/SQLite/Oracle/Cassandra', () => {
    expect(quoteIdent('PostgreSQL', 'users')).toBe('"users"');
    expect(quoteIdent('SQLite', 'users')).toBe('"users"');
    expect(quoteIdent('Oracle', 'USERS')).toBe('"USERS"');
    expect(quoteIdent('Cassandra', 'users')).toBe('"users"');
  });

  it('throws on injection attempts', () => {
    expect(() => quoteIdent('MySQL', "x`;drop table y;--")).toThrow(/非法标识符/);
    expect(() => quoteIdent('PostgreSQL', '"; drop table x; --')).toThrow(/非法标识符/);
    expect(() => quoteIdent('SQL Server', 'a]b')).toThrow(/非法标识符/);
  });

  it('throws on empty input', () => {
    expect(() => quoteIdent('MySQL', '')).toThrow();
  });
});

describe('quoteStringLiteral', () => {
  it('wraps in % LIKE pattern with quotes', () => {
    const out = quoteStringLiteral('hello');
    expect(out).toBe("'%hello%'");
  });

  it('escapes single quotes correctly', () => {
    const out = quoteStringLiteral("O'Reilly");
    // Single quote becomes two single quotes
    expect(out).toBe("'%O''Reilly%'");
  });

  it('escapes backslashes and control chars', () => {
    const out = quoteStringLiteral('a\\b\nc\rd\te');
    expect(out).toBe("'%a\\\\b\\nc\\rd\\te%'");
  });

  it('handles null and undefined safely', () => {
    expect(quoteStringLiteral(null as any)).toBe("'%%'");
    expect(quoteStringLiteral(undefined as any)).toBe("'%%'");
  });
});
