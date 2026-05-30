/**
 * 网络辅助：
 *   1) SSL 选项归一化（把 PEM 字符串/文件路径都转成 Buffer/字符串）
 *   2) SSH 隧道管理：在主进程里维护"连接名 → 隧道"映射，
 *      建立时返回本地 127.0.0.1:port，驱动用这个本地地址连接真实数据库。
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import type { Client as SSHClientType, ClientChannel, ConnectConfig as SSHConfig } from 'ssh2';
import type { SslOptions, SshTunnelOptions } from './drivers/types';

// 懒加载 ssh2，避免在不需要 SSH 时把它打入 bundle / 触发原生模块初始化
let _ssh2: typeof import('ssh2') | null = null;
function loadSsh2(): typeof import('ssh2') {
  if (!_ssh2) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    _ssh2 = require('ssh2');
  }
  return _ssh2!;
}

export const DEFAULT_SSH_TIMEOUT_SECONDS = 10;

// ============================================================
// SSL 归一化
// ============================================================

/** 字符串是 PEM 内容还是文件路径？只要包含 BEGIN ... 视为内容。 */
function looksLikePem(v: string): boolean {
  return /-----BEGIN [A-Z ]+-----/.test(v);
}

/** 读取 PEM：如果是路径就读文件，否则直接用字符串。空串/undefined 返回 undefined。 */
function readPem(v: string | undefined): Buffer | string | undefined {
  if (!v) return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  if (looksLikePem(trimmed)) return trimmed;
  try {
    return fs.readFileSync(trimmed);
  } catch (e) {
    throw new Error(`读取 PEM 文件失败: ${trimmed}: ${(e as Error).message}`);
  }
}

/**
 * 把 SslOptions 转成 Node TLS 能用的对象。
 * 各驱动可以再自行映射到 mysql2/pg/mssql 的 ssl 选项语义。
 */
export function buildTlsOptions(ssl: SslOptions | undefined, host: string): {
  key?: Buffer | string;
  cert?: Buffer | string;
  ca?: Buffer | string;
  rejectUnauthorized: boolean;
  servername?: string;
} | null {
  if (!ssl || !ssl.enabled) return null;
  return {
    key: readPem(ssl.key),
    cert: readPem(ssl.cert),
    ca: readPem(ssl.ca),
    rejectUnauthorized: ssl.rejectUnauthorized !== false,
    servername: ssl.servername || host
  };
}

// ============================================================
// SSH 隧道管理
// ============================================================

interface Tunnel {
  client: SSHClientType;
  localServer: net.Server;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  closedIntentionally: boolean;
  onUnexpectedClose?: (event: { connName: string; error?: string }) => void;
}

export interface EnsureTunnelOptions {
  onUnexpectedClose?: (event: { connName: string; error?: string }) => void;
}

/** key = ConnectionConfig.name；同一连接关闭后再开会复用 */
const tunnels = new Map<string, Tunnel>();

function getTimeoutMs(opts: SshTunnelOptions): number {
  const seconds = Number(opts.timeoutSeconds ?? DEFAULT_SSH_TIMEOUT_SECONDS);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_SSH_TIMEOUT_SECONDS * 1000;
  return Math.round(seconds * 1000);
}

function readPrivateKeyFromPath(filePath: string): Buffer {
  try {
    return fs.readFileSync(filePath);
  } catch {
    throw new Error('无效的私钥文件/内容，请检查格式');
  }
}

function resolvePrivateKey(opts: SshTunnelOptions): Buffer | string | undefined {
  const method = opts.authMethod ?? (opts.privateKeyPath ? 'privateKeyFile' : opts.privateKey ? 'privateKeyText' : 'password');
  if (method === 'privateKeyFile') {
    const filePath = String(opts.privateKeyPath ?? '').trim();
    if (!filePath) throw new Error('SSH 私钥文件不能为空');
    return readPrivateKeyFromPath(filePath);
  }
  if (method === 'privateKeyText') {
    const text = String(opts.privateKey ?? '').trim();
    if (!text) throw new Error('SSH 私钥内容不能为空');
    if (!looksLikePem(text)) throw new Error('无效的私钥文件/内容，请检查格式');
    return text;
  }
  return undefined;
}

function mapSshConnectError(opts: SshTunnelOptions, error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const msg = raw.toLowerCase();
  const host = `${opts.host}:${opts.port || 22}`;

  if (
    msg.includes('bad passphrase')
    || msg.includes('incorrect passphrase')
    || msg.includes('failed to generate information to decrypt key')
    || msg.includes('cannot parse privatekey')
    || msg.includes('decipher')
  ) {
    return new Error('私钥口令错误');
  }

  if (
    msg.includes('unsupported key format')
    || msg.includes('invalid key')
    || msg.includes('not a valid private key')
    || (msg.includes('private key') && msg.includes('parse'))
  ) {
    return new Error('无效的私钥文件/内容，请检查格式');
  }

  if (
    msg.includes('all configured authentication methods failed')
    || msg.includes('authentication failed')
    || msg.includes('permission denied')
  ) {
    return new Error('SSH 认证失败：用户名或密码/密钥错误');
  }

  if (
    msg.includes('timed out')
    || msg.includes('timeout')
  ) {
    return new Error('SSH 连接超时');
  }

  if (
    msg.includes('econnrefused')
    || msg.includes('enotfound')
    || msg.includes('ehostunreach')
    || msg.includes('enetunreach')
    || msg.includes('network is unreachable')
    || msg.includes('connect failed')
    || msg.includes('connect econnreset')
  ) {
    return new Error(`无法连接到 SSH 服务器 ${host}，请检查地址和网络`);
  }

  if (raw.startsWith('SSH ')) return new Error(raw);
  return new Error(`SSH 连接失败: ${raw}`);
}

function mapForwardError(remoteHost: string, remotePort: number, error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const msg = raw.toLowerCase();
  if (
    msg.includes('administratively prohibited')
    || msg.includes('connect failed')
    || msg.includes('econnrefused')
    || msg.includes('ehostunreach')
    || msg.includes('enetunreach')
    || msg.includes('no route to host')
  ) {
    return new Error(`SSH 隧道建立失败：无法从 SSH 服务器访问 ${remoteHost}:${remotePort}，请检查数据库地址是否可达`);
  }
  return new Error(`SSH 隧道建立失败：无法从 SSH 服务器访问 ${remoteHost}:${remotePort}，请检查数据库地址是否可达`);
}

function mapLocalListenError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return new Error(`SSH 隧道建立失败：本地端口分配失败，请检查本地端口资源（${raw}）`);
}

/** 验证 SSH 配置 */
function buildSshConfig(opts: SshTunnelOptions): SSHConfig {
  if (!opts.host) throw new Error('SSH 主机不能为空');
  if (!opts.user) throw new Error('SSH 用户名不能为空');
  const timeoutMs = getTimeoutMs(opts);
  const cfg: SSHConfig = {
    host: opts.host,
    port: opts.port || 22,
    username: opts.user,
    readyTimeout: timeoutMs,
    keepaliveInterval: 30000,
    keepaliveCountMax: 3
  };
  const method = opts.authMethod ?? (opts.privateKeyPath ? 'privateKeyFile' : opts.privateKey ? 'privateKeyText' : 'password');
  if (method === 'password') {
    if (!opts.password) throw new Error('SSH 密码不能为空');
    cfg.password = opts.password;
  } else {
    const key = resolvePrivateKey(opts);
    if (!key) throw new Error('SSH 私钥不能为空');
    cfg.privateKey = key;
    if (opts.passphrase) cfg.passphrase = opts.passphrase;
  }
  return cfg;
}

async function connectSsh(client: SSHClientType, opts: SshTunnelOptions): Promise<void> {
  const timeoutMs = getTimeoutMs(opts);
  const sshConfig = buildSshConfig(opts);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { client.end(); } catch { /* ignore */ }
      reject(new Error('SSH 连接超时'));
    }, timeoutMs + 250);

    const cleanup = () => {
      clearTimeout(timer);
      client.off('ready', onReady);
      client.off('error', onError);
      client.off('close', onCloseBeforeReady);
    };

    const onReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(mapSshConnectError(opts, error));
    };

    const onCloseBeforeReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('SSH 连接失败: 连接已关闭'));
    };

    client.once('ready', onReady);
    client.once('error', onError);
    client.once('close', onCloseBeforeReady);

    try {
      client.connect(sshConfig);
    } catch (error) {
      onError(mapSshConnectError(opts, error));
    }
  });
}

async function probeForward(client: SSHClientType, remoteHost: string, remotePort: number): Promise<void> {
  const stream = await new Promise<ClientChannel>((resolve, reject) => {
    client.forwardOut(
      '127.0.0.1',
      0,
      remoteHost,
      remotePort,
      (error: Error | undefined, channel: ClientChannel) => {
        if (error) {
          reject(mapForwardError(remoteHost, remotePort, error));
          return;
        }
        resolve(channel);
      }
    );
  });
  await new Promise<void>((resolve) => {
    stream.once('close', () => resolve());
    stream.end();
  });
}

async function listenOnRandomPort(server: net.Server): Promise<number> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off('error', onError);
          reject(error);
        };
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', onError);
          resolve();
        });
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('无法分配本地端口');
      return addr.port;
    } catch (error) {
      lastError = error;
      try {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      } catch {
        /* ignore */
      }
    }
  }
  throw mapLocalListenError(lastError);
}

function finalizeTunnelClose(connName: string, client: SSHClientType, error?: string) {
  const tunnel = tunnels.get(connName);
  if (!tunnel || tunnel.client !== client) return;
  tunnels.delete(connName);

  const intentional = tunnel.closedIntentionally;
  try { tunnel.localServer.close(); } catch { /* ignore */ }
  try { client.end(); } catch { /* ignore */ }

  if (!intentional) {
    tunnel.onUnexpectedClose?.({
      connName,
      error: error || 'SSH 连接已断开，数据库连接已关闭'
    });
  }
}

export async function testSshConnection(ssh: SshTunnelOptions): Promise<void> {
  const { Client } = loadSsh2();
  const client = new Client();
  try {
    await connectSsh(client, ssh);
  } finally {
    try { client.end(); } catch { /* ignore */ }
  }
}

/**
 * 建立 SSH 隧道。
 * @param connName 连接名（用于复用 / 释放）
 * @param ssh SSH 配置
 * @param remoteHost 真实数据库主机（远端可达，但本地不一定可达）
 * @param remotePort 真实数据库端口
 * @returns 本地 host/port，让数据库驱动改连本地端口
 */
export async function ensureTunnel(
  connName: string,
  ssh: SshTunnelOptions,
  remoteHost: string,
  remotePort: number,
  options?: EnsureTunnelOptions
): Promise<{ host: string; port: number }> {
  const existing = tunnels.get(connName);
  if (existing && existing.remoteHost === remoteHost && existing.remotePort === remotePort) {
    existing.onUnexpectedClose = options?.onUnexpectedClose ?? existing.onUnexpectedClose;
    return { host: '127.0.0.1', port: existing.localPort };
  }
  if (existing) {
    await closeTunnel(connName);
  }

  const { Client } = loadSsh2();
  const client = new Client();
  await connectSsh(client, ssh);

  try {
    await probeForward(client, remoteHost, remotePort);
  } catch (error) {
    try { client.end(); } catch { /* ignore */ }
    throw error;
  }

  const localServer = net.createServer();
  localServer.on('connection', (socket) => {
    client.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      remoteHost,
      remotePort,
      (error: Error | undefined, stream: ClientChannel) => {
        if (error) {
          socket.destroy(mapForwardError(remoteHost, remotePort, error));
          return;
        }
        socket.pipe(stream).pipe(socket);
        const closeBoth = () => {
          try { socket.destroy(); } catch { /* ignore */ }
          try { stream.destroy(); } catch { /* ignore */ }
        };
        socket.on('error', closeBoth);
        stream.on('error', closeBoth);
        socket.on('close', closeBoth);
        stream.on('close', closeBoth);
      }
    );
  });

  const localPort = await listenOnRandomPort(localServer);
  tunnels.set(connName, {
    client,
    localServer,
    localPort,
    remoteHost,
    remotePort,
    closedIntentionally: false,
    onUnexpectedClose: options?.onUnexpectedClose
  });

  client.on('error', (error) => {
    finalizeTunnelClose(connName, client, mapSshConnectError(ssh, error).message);
  });
  client.on('close', () => {
    finalizeTunnelClose(connName, client);
  });
  client.on('end', () => {
    finalizeTunnelClose(connName, client);
  });

  return { host: '127.0.0.1', port: localPort };
}

/** 拆除某连接的隧道 */
export async function closeTunnel(connName: string): Promise<void> {
  const tunnel = tunnels.get(connName);
  if (!tunnel) return;
  tunnel.closedIntentionally = true;
  tunnels.delete(connName);
  try {
    await new Promise<void>((resolve) => tunnel.localServer.close(() => resolve()));
  } catch {
    /* ignore */
  }
  try { tunnel.client.end(); } catch { /* ignore */ }
}

/** 关闭所有隧道（应用退出时调用） */
export async function closeAllTunnels(): Promise<void> {
  for (const name of Array.from(tunnels.keys())) {
    await closeTunnel(name);
  }
}

/** 当前活跃隧道数 - 用于诊断 */
export function activeTunnelCount(): number {
  return tunnels.size;
}

export const __test__ = {
  getTimeoutMs,
  buildSshConfig,
  mapSshConnectError,
  mapForwardError
};
