import { describe, it, expect } from 'vitest';
import { buildSshConfig, normalizeForwardErrorMessage, normalizeSshConnectErrorMessage } from './netHelpers';

describe('netHelpers SSH error mapping', () => {
  it('maps SSH auth failures to a user-facing message', () => {
    const err = new Error('All configured authentication methods failed');
    expect(normalizeSshConnectErrorMessage(err, { host: 'jump.example.com', port: 22 }))
      .toBe('SSH 认证失败：用户名或密码/密钥错误');
  });

  it('maps SSH network failures to a user-facing message', () => {
    const err = new Error('connect ECONNREFUSED 10.0.0.1:22');
    expect(normalizeSshConnectErrorMessage(err, { host: '10.0.0.1', port: 22 }))
      .toBe('无法连接到 SSH 服务器 [10.0.0.1]:[22]，请检查地址和网络');
  });

  it('maps SSH forward failures to a user-facing message', () => {
    const err = new Error('Channel open failure');
    expect(normalizeForwardErrorMessage(err, '127.0.0.1', 3306))
      .toBe('SSH 隧道建立失败：无法从 SSH 服务器访问 [127.0.0.1]:[3306]，请检查数据库地址是否可达');
  });
});

describe('netHelpers SSH config validation', () => {
  it('builds password auth configs with timeout', () => {
    const cfg = buildSshConfig({
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      user: 'root',
      password: 'secret',
      authMethod: 'password',
      timeoutSeconds: 12
    });
    expect(cfg.host).toBe('jump.example.com');
    expect(cfg.port).toBe(22);
    expect(cfg.username).toBe('root');
    expect(cfg.password).toBe('secret');
    expect(cfg.readyTimeout).toBe(12000);
  });
});
