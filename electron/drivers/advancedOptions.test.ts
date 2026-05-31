import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from './types';
import { resolveMysqlRuntimeOptions } from './mysql';
import { resolvePostgresPoolConfig } from './postgres';
import { resolveOracleConnectionOptions, resolveOraclePoolOptions, validateOracleAdvancedOptions } from './oracle';

describe('advanced connection option mapping', () => {
  it('maps MySQL advanced settings to runtime options', () => {
    const cfg = {
      name: 'mysql-1',
      type: 'MySQL',
      host: 'db.internal',
      port: 3306,
      user: 'root',
      password: 'secret',
      advanced: {
        clientCharset: 'utf8mb4',
        keepAliveEnabled: true,
        keepAliveSeconds: 120,
        sessionLimitEnabled: true,
        sessionLimit: 12,
        connectTimeoutEnabled: true,
        connectTimeoutSeconds: 20,
        readTimeoutEnabled: true,
        readTimeoutSeconds: 40,
        writeTimeoutEnabled: true,
        writeTimeoutSeconds: 15,
        compress: true,
        socketEnabled: true,
        socketPath: '/tmp/mysql.sock'
      }
    } satisfies ConnectionConfig;

    expect(resolveMysqlRuntimeOptions(cfg)).toMatchObject({
      charset: 'utf8mb4',
      keepAliveEnabled: true,
      keepAliveInitialDelay: 120000,
      sessionLimit: 12,
      connectTimeoutMs: 20000,
      ioTimeoutMs: 15000,
      compress: true,
      socketPath: '/tmp/mysql.sock'
    });
  });

  it('maps PostgreSQL advanced settings to pool config', () => {
    const cfg = {
      name: 'pg-1',
      type: 'PostgreSQL',
      host: 'pg.internal',
      port: 5432,
      user: 'postgres',
      password: 'secret',
      advanced: {
        clientCharset: 'UTF8',
        keepAliveEnabled: true,
        keepAliveSeconds: 90,
        sessionLimitEnabled: true,
        sessionLimit: 8
      }
    } satisfies ConnectionConfig;

    expect(resolvePostgresPoolConfig(cfg, 'appdb')).toMatchObject({
      database: 'appdb',
      client_encoding: 'UTF8',
      keepAlive: true,
      keepAliveInitialDelayMillis: 90000,
      max: 8
    });
  });

  it('maps Oracle advanced settings to connection and pool config', () => {
    const oracleStub = {
      SYSDBA: 1,
      thin: false
    };
    const cfg = {
      name: 'ora-1',
      type: 'Oracle',
      host: 'ora.internal',
      port: 1521,
      user: 'system',
      password: 'secret',
      database: 'XEPDB1',
      advanced: {
        role: 'SYSDBA',
        osAuthentication: true,
        keepAliveEnabled: true,
        keepAliveSeconds: 180,
        sessionLimitEnabled: true,
        sessionLimit: 9
      }
    } satisfies ConnectionConfig;

    expect(resolveOracleConnectionOptions(cfg, oracleStub)).toMatchObject({
      connectString: 'ora.internal:1521/XEPDB1',
      externalAuth: true,
      privilege: 1
    });
    expect(resolveOracleConnectionOptions(cfg, oracleStub)).not.toHaveProperty('user');
    expect(resolveOraclePoolOptions(cfg, oracleStub)).toMatchObject({
      poolMax: 9,
      poolPingInterval: 180
    });
  });

  it('rejects unsupported Oracle advanced options early', () => {
    const thinOracleStub = { thin: true };
    const osAuthCfg = {
      name: 'ora-os-auth',
      type: 'Oracle',
      host: 'ora.internal',
      port: 1521,
      user: 'system',
      password: '',
      advanced: {
        osAuthentication: true
      }
    } satisfies ConnectionConfig;

    const charsetCfg = {
      name: 'ora-charset',
      type: 'Oracle',
      host: 'ora.internal',
      port: 1521,
      user: 'system',
      password: 'secret',
      advanced: {
        clientCharset: 'ZHS16GBK'
      }
    } satisfies ConnectionConfig;

    expect(() => validateOracleAdvancedOptions(osAuthCfg, thinOracleStub)).toThrow(/Thick 模式/);
    expect(() => validateOracleAdvancedOptions(charsetCfg, { thin: false })).toThrow(/AL32UTF8/);
  });
});
