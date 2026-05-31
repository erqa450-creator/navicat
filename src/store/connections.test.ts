/**
 * 测试 connections store 的 hydrate 规范化逻辑：
 *   - 已识别 runtimeType 的连接被保留
 *   - 未识别 type 的连接被丢弃（不会再回退到 MySQL）
 *   - addConnection 拒绝重名 / 空名 / 非法类型
 *
 * 我们 mock 掉持久化层，避免触碰真实磁盘 / IPC。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../services/storageService', () => ({
  loadConnections: vi.fn(),
  saveConnections: vi.fn(),
  debounce: <T extends (...a: any[]) => any>(fn: T) => fn
}));

vi.mock('../services/dbService', () => ({
  listDatabases: vi.fn(),
  listTables: vi.fn(),
  getTableColumns: vi.fn(),
  getTableData: vi.fn(),
  listViews: vi.fn(),
  listFunctions: vi.fn(),
  openConnectionRemote: vi.fn(),
  closeConnectionRemote: vi.fn()
}));

import { loadConnections } from '../services/storageService';
import { useConnections } from './connections';
import { openConnectionRemote } from '../services/dbService';

beforeEach(() => {
  // 重置 store
  useConnections.setState({
    connections: [],
    opened: new Set(),
    cache: {},
    hydrated: false
  });
  vi.clearAllMocks();
});

describe('connections.hydrate normalization', () => {
  it('keeps recognised types as-is', async () => {
    (loadConnections as any).mockResolvedValue([
      { name: 'A', type: 'MySQL', host: 'h1', port: 3306, user: 'u' },
      { name: 'B', type: 'PostgreSQL', host: 'h2', port: 5432, user: 'u' }
    ]);
    await useConnections.getState().hydrate();
    const list = useConnections.getState().connections;
    expect(list).toHaveLength(2);
    expect(list[0].type).toBe('MySQL');
    expect(list[1].type).toBe('PostgreSQL');
  });

  it('normalises legacy "Microsoft SQL Server" to "SQL Server"', async () => {
    (loadConnections as any).mockResolvedValue([
      { name: 'legacy', type: 'Microsoft SQL Server', host: 'h', port: 1433, user: 'u' }
    ]);
    await useConnections.getState().hydrate();
    const list = useConnections.getState().connections;
    expect(list).toHaveLength(1);
    expect(list[0].type).toBe('SQL Server');
  });

  it('drops connections with truly unknown types instead of falling back to MySQL', async () => {
    (loadConnections as any).mockResolvedValue([
      { name: 'unknown1', type: 'Hyperdrive9000', host: 'h', port: 443, user: 'u' },
      { name: 'good', type: 'MariaDB', host: 'h', port: 3306, user: 'u' }
    ]);
    await useConnections.getState().hydrate();
    const list = useConnections.getState().connections;
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('good');
  });

  it('skips empty / duplicate names', async () => {
    (loadConnections as any).mockResolvedValue([
      { name: '', type: 'MySQL', host: 'h', port: 3306, user: 'u' },
      { name: 'A', type: 'MySQL', host: 'h', port: 3306, user: 'u' },
      { name: 'A', type: 'MySQL', host: 'h2', port: 3306, user: 'u' }
    ]);
    await useConnections.getState().hydrate();
    const list = useConnections.getState().connections;
    expect(list).toHaveLength(1);
    expect(list[0].host).toBe('h');
  });

  it('preserves ssl / ssh / http blobs verbatim', async () => {
    (loadConnections as any).mockResolvedValue([{
      name: 'A',
      type: 'MySQL',
      host: 'h', port: 3306, user: 'u',
      advanced: { autoConnect: true, clientCharset: 'utf8mb4', connectTimeoutSeconds: 45, sessionLimitEnabled: true, sessionLimit: 12 },
      ssl: { enabled: true, rejectUnauthorized: false },
      ssh: { enabled: true, host: 'jump', port: 22, user: 'me', authMethod: 'privateKeyText', privateKeyText: '---pem---', timeoutSeconds: 15 },
      http: { https: true, pathPrefix: '/clickhouse' }
    }]);
    await useConnections.getState().hydrate();
    const c = useConnections.getState().connections[0];
    expect(c.advanced?.autoConnect).toBe(true);
    expect(c.advanced?.clientCharset).toBe('utf8mb4');
    expect(c.advanced?.connectTimeoutSeconds).toBe(45);
    expect(c.advanced?.sessionLimit).toBe(12);
    expect(c.ssl?.enabled).toBe(true);
    expect(c.ssh?.host).toBe('jump');
    expect(c.ssh?.authMethod).toBe('privateKeyText');
    expect(c.ssh?.timeoutSeconds).toBe(15);
    expect(c.http?.pathPrefix).toBe('/clickhouse');
  });

  it('auto-opens connections marked with autoConnect during hydrate', async () => {
    (loadConnections as any).mockResolvedValue([
      { name: 'auto', type: 'PostgreSQL', host: 'pg', port: 5432, user: 'u', advanced: { autoConnect: true } },
      { name: 'manual', type: 'MySQL', host: 'mysql', port: 3306, user: 'u', advanced: { autoConnect: false } }
    ]);
    (openConnectionRemote as any).mockResolvedValue(undefined);
    await useConnections.getState().hydrate();
    expect(openConnectionRemote).toHaveBeenCalledTimes(1);
    expect((openConnectionRemote as any).mock.calls[0][0].name).toBe('auto');
  });

  it('migrates legacy ssh.key payloads into the new auth model', async () => {
    (loadConnections as any).mockResolvedValue([{
      name: 'legacy-key',
      type: 'MySQL',
      host: 'h', port: 3306, user: 'u',
      ssh: { enabled: true, host: 'jump', port: 22, user: 'me', authMethod: 'key', privateKey: '/tmp/id_rsa' }
    }]);
    await useConnections.getState().hydrate();
    const c = useConnections.getState().connections[0];
    expect(c.ssh?.authMethod).toBe('privateKeyFile');
    expect(c.ssh?.privateKeyFile).toBe('/tmp/id_rsa');
  });
});

describe('connections.addConnection', () => {
  beforeEach(() => {
    useConnections.setState({ connections: [], opened: new Set(), cache: {}, hydrated: true });
  });

  it('adds a normal connection', () => {
    useConnections.getState().addConnection({
      name: 'A', type: 'MySQL', host: 'h', port: 3306, user: 'u', password: '', status: 'disconnected'
    });
    expect(useConnections.getState().connections).toHaveLength(1);
  });

  it('throws on empty name', () => {
    expect(() => useConnections.getState().addConnection({
      name: '   ', type: 'MySQL', host: 'h', port: 3306, user: 'u', password: '', status: 'disconnected'
    })).toThrow(/连接名/);
  });

  it('throws on duplicate name', () => {
    useConnections.getState().addConnection({
      name: 'A', type: 'MySQL', host: 'h', port: 3306, user: 'u', password: '', status: 'disconnected'
    });
    expect(() => useConnections.getState().addConnection({
      name: 'A', type: 'MySQL', host: 'h2', port: 3306, user: 'u', password: '', status: 'disconnected'
    })).toThrow(/已存在同名连接/);
  });

  it('throws on unknown type', () => {
    expect(() => useConnections.getState().addConnection({
      name: 'X', type: 'NotADb' as any, host: 'h', port: 1, user: 'u', password: '', status: 'disconnected'
    })).toThrow(/未识别的数据库类型/);
  });

  it('restores disconnected state when openConnection fails', async () => {
    useConnections.getState().addConnection({
      name: 'A', type: 'MySQL', host: 'h', port: 3306, user: 'u', password: '', status: 'disconnected'
    });
    (openConnectionRemote as any).mockRejectedValue(new Error('boom'));
    await useConnections.getState().openConnection('A');
    const state = useConnections.getState();
    expect(state.opened.has('A')).toBe(false);
    expect(state.connections[0].status).toBe('disconnected');
    expect(state.cache.A.state).toBe('error');
  });

  it('marks the connection closed when the main process reports a remote disconnect', () => {
    useConnections.setState({
      connections: [{ name: 'A', type: 'MySQL', host: 'h', port: 3306, user: 'u', password: '', status: 'connected' }],
      opened: new Set(['A']),
      cache: { A: { state: 'loaded', databases: ['db'], tablesByDb: {}, viewsByDb: {}, funcsByDb: {}, columnsByTable: {}, dataByTable: {} } },
      hydrated: true
    });
    useConnections.getState().handleRemoteDisconnect('A');
    const state = useConnections.getState();
    expect(state.opened.has('A')).toBe(false);
    expect(state.connections[0].status).toBe('disconnected');
    expect(state.cache.A.state).toBe('unloaded');
  });
});
