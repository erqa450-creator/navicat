import { describe, expect, it } from 'vitest';
import { __test__, DEFAULT_SSH_TIMEOUT_SECONDS } from './netHelpers';

describe('netHelpers SSH helpers', () => {
  it('builds password auth configs with the requested timeout', () => {
    const cfg = __test__.buildSshConfig({
      enabled: true,
      host: 'jump.example.com',
      port: 2222,
      user: 'alice',
      password: 'secret',
      authMethod: 'password',
      timeoutSeconds: 12
    });

    expect(cfg).toMatchObject({
      host: 'jump.example.com',
      port: 2222,
      username: 'alice',
      password: 'secret',
      readyTimeout: 12000
    });
  });

  it('falls back to the default timeout when input is invalid', () => {
    expect(__test__.getTimeoutMs({
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      user: 'alice',
      password: 'secret',
      authMethod: 'password',
      timeoutSeconds: 0
    })).toBe(DEFAULT_SSH_TIMEOUT_SECONDS * 1000);
  });

  it('rejects invalid private key files before trying to connect', () => {
    expect(() => __test__.buildSshConfig({
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      user: 'alice',
      authMethod: 'privateKeyFile',
      privateKeyPath: '/definitely/missing/key.pem'
    })).toThrow('无效的私钥文件/内容，请检查格式');
  });

  it('maps authentication failures and tunnel forwarding failures to user-facing messages', () => {
    expect(__test__.mapSshConnectError({
      enabled: true,
      host: 'jump.example.com',
      port: 22,
      user: 'alice',
      password: 'secret',
      authMethod: 'password'
    }, new Error('All configured authentication methods failed')).message).toBe('SSH 认证失败：用户名或密码/密钥错误');

    expect(__test__.mapForwardError('10.0.0.5', 3306, new Error('connect failed')).message)
      .toBe('SSH 隧道建立失败：无法从 SSH 服务器访问 10.0.0.5:3306，请检查数据库地址是否可达');
  });
});
