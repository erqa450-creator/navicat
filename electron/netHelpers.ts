/**
 * 网络辅助：
 *   1) SSL 选项归一化（把 PEM 字符串/文件路径都转成 Buffer/字符串）
 *   2) SSH 隧道管理：在主进程里维护"连接名 → 隧道"映射，
 *      建立时返回本地 127.0.0.1:port，驱动用这个本地地址连接真实数据库。
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import type { Client as SSHClientType, ClientChannel, ConnectConfig as SSHConfig } from 'ssh2';
import type { SshTunnelOptions, SslOptions } from './drivers/types';

const LOCAL_BIND_HOST = '127.0.0.1';
const DEFAULT_SSH_TIMEOUT_SECONDS = 10;
const MAX_LOCAL_PORT_RETRIES = 5;

// 懒加载 ssh2，避免在不需要 SSH 时把它打入 bundle / 触发原生模块初始化
let _ssh2: typeof import('ssh2') | null = null;
function loadSsh2(): typeof import('ssh2') {
  if (!_ssh2) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    _ssh2 = require('ssh2');
  }
  return _ssh2!;
}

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
  closing: boolean;
}

type UnexpectedTunnelCloseHandler = (payload: { connName: string; reason: string }) => void | Promise<void>;

/** key = ConnectionConfig.name；同一连接关闭后再开会复用 */
const tunnels = new Map<string, Tunnel>();
let unexpectedTunnelCloseHandler: UnexpectedTunnelCloseHandler | null = null;

export function setUnexpectedTunnelCloseHandler(handler: UnexpectedTunnelCloseHandler | null): void {
  unexpectedTunnelCloseHandler = handler;
}

function sshTimeoutMs(opts: SshTunnelOptions): number {
  const seconds = Number(opts.timeoutSeconds ?? DEFAULT_SSH_TIMEOUT_SECONDS) || DEFAULT_SSH_TIMEOUT_SECONDS;
  return Math.max(1, seconds) * 1000;
}

function createUserVisibleError(message: string): Error {
  const err = new Error(message);
  err.name = 'UserVisibleSshError';
  return err;
}

function isAlreadyLocalized(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  return /^(SSH |无法连接到 SSH 服务器|无效的私钥文件\/内容|私钥口令错误|无法分配本地端口)/.test(message);
}

function normalizePrivateKeyErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/bad passphrase|no passphrase|unable to authenticate data/i.test(message)) {
    return '私钥口令错误';
  }
  return '无效的私钥文件/内容，请检查格式';
}

export function normalizeSshConnectErrorMessage(err: unknown, ssh: Pick<SshTunnelOptions, 'host' | 'port'>): string {
  if (isAlreadyLocalized(err)) return err instanceof Error ? err.message : String(err);

  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/bad passphrase|no passphrase|unable to authenticate data|Cannot parse privateKey/i.test(message)) {
    return normalizePrivateKeyErrorMessage(err);
  }
  if (/Timed out|timeout/i.test(message)) {
    return 'SSH 连接超时';
  }
  if (/All configured authentication methods failed|authentication failed|permission denied|userauth/i.test(message)) {
    return 'SSH 认证失败：用户名或密码/密钥错误';
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|getaddrinfo|No route to host/i.test(message)) {
    return `无法连接到 SSH 服务器 [${ssh.host}]:[${ssh.port}]，请检查地址和网络`;
  }
  return `无法连接到 SSH 服务器 [${ssh.host}]:[${ssh.port}]，请检查地址和网络`;
}

export function normalizeForwardErrorMessage(err: unknown, remoteHost: string, remotePort: number): string {
  if (isAlreadyLocalized(err)) return err instanceof Error ? err.message : String(err);
  return `SSH 隧道建立失败：无法从 SSH 服务器访问 [${remoteHost}]:[${remotePort}]，请检查数据库地址是否可达`;
}

function readPrivateKeySource(opts: SshTunnelOptions): Buffer | string | undefined {
  const authMethod = opts.authMethod
    ?? (opts.privateKeyText ? 'privateKeyText' : opts.privateKeyFile ? 'privateKeyFile' : 'password');

  if (authMethod === 'password') {
    if (!opts.password) throw createUserVisibleError('SSH 密码不能为空');
    return undefined;
  }

  let privateKey: Buffer | string | undefined;
  if (authMethod === 'privateKeyFile') {
    const filePath = opts.privateKeyFile?.trim();
    if (!filePath) throw createUserVisibleError('SSH 私钥文件不能为空');
    try {
      privateKey = fs.readFileSync(filePath);
    } catch {
      throw createUserVisibleError('无效的私钥文件/内容，请检查格式');
    }
  } else {
    const privateKeyText = opts.privateKeyText?.trim();
    if (!privateKeyText) throw createUserVisibleError('SSH 私钥内容不能为空');
    privateKey = privateKeyText;
  }

  const { utils } = loadSsh2();
  const parsed = utils.parseKey(privateKey, opts.passphrase);
  if (parsed instanceof Error) {
    throw createUserVisibleError(normalizePrivateKeyErrorMessage(parsed));
  }

  return privateKey;
}

/** 验证 SSH 配置并构造 ssh2 ConnectConfig */
export function buildSshConfig(opts: SshTunnelOptions): SSHConfig {
  if (!opts.host?.trim()) throw createUserVisibleError('SSH 主机不能为空');
  if (!opts.user?.trim()) throw createUserVisibleError('SSH 用户名不能为空');

  const cfg: SSHConfig = {
    host: opts.host.trim(),
    port: opts.port || 22,
    username: opts.user.trim(),
    readyTimeout: sshTimeoutMs(opts),
    keepaliveInterval: 30000
  };

  const authMethod = opts.authMethod
    ?? (opts.privateKeyText ? 'privateKeyText' : opts.privateKeyFile ? 'privateKeyFile' : 'password');

  if (authMethod === 'password') {
    if (!opts.password) throw createUserVisibleError('SSH 密码不能为空');
    cfg.password = opts.password;
    return cfg;
  }

  const privateKey = readPrivateKeySource({ ...opts, authMethod });
  if (!privateKey) throw createUserVisibleError('无效的私钥文件/内容，请检查格式');
  cfg.privateKey = privateKey;
  if (opts.passphrase) cfg.passphrase = opts.passphrase;
  return cfg;
}

async function connectSshClient(opts: SshTunnelOptions): Promise<SSHClientType> {
  const sshConfig = buildSshConfig(opts);
  const timeoutMs = sshTimeoutMs(opts);
  const { Client } = loadSsh2();
  const client = new Client();

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(createUserVisibleError('SSH 连接超时'));
        try { client.end(); } catch { /* ignore */ }
      }, timeoutMs + 250);

      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      client.once('ready', () => finish());
      client.once('error', (err: Error) => finish(err));
      client.connect(sshConfig);
    });
    return client;
  } catch (err) {
    try { client.removeAllListeners(); } catch { /* ignore */ }
    try { client.end(); } catch { /* ignore */ }
    throw createUserVisibleError(normalizeSshConnectErrorMessage(err, { host: opts.host, port: opts.port || 22 }));
  }
}

async function verifyForwardAccess(client: SSHClientType, remoteHost: string, remotePort: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    client.forwardOut(LOCAL_BIND_HOST, 0, remoteHost, remotePort, (err: Error | undefined, stream: ClientChannel) => {
      if (err) {
        reject(createUserVisibleError(normalizeForwardErrorMessage(err, remoteHost, remotePort)));
        return;
      }
      stream.once('close', () => resolve());
      stream.end();
    });
  });
}

async function listenOnRandomLocalPort(localServer: net.Server): Promise<void> {
  let attempt = 0;
  let lastError: unknown = null;

  while (attempt < MAX_LOCAL_PORT_RETRIES) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          localServer.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          localServer.off('error', onError);
          resolve();
        };
        localServer.once('error', onError);
        localServer.once('listening', onListening);
        localServer.listen(0, LOCAL_BIND_HOST);
      });
      return;
    } catch (err: any) {
      lastError = err;
      if (err?.code !== 'EADDRINUSE') break;
      attempt += 1;
    }
  }

  throw createUserVisibleError(
    lastError && isAlreadyLocalized(lastError)
      ? lastError instanceof Error ? lastError.message : String(lastError)
      : '无法分配本地端口，请检查本地端口资源'
  );
}

async function notifyUnexpectedTunnelClose(connName: string): Promise<void> {
  if (!unexpectedTunnelCloseHandler) return;
  await unexpectedTunnelCloseHandler({
    connName,
    reason: `SSH 连接已断开，数据库连接 ${connName} 已自动关闭`
  });
}

async function handleTunnelClientClose(connName: string, client: SSHClientType): Promise<void> {
  const tunnel = tunnels.get(connName);
  if (!tunnel || tunnel.client !== client) return;

  tunnels.delete(connName);
  try { tunnel.localServer.close(); } catch { /* ignore */ }

  if (!tunnel.closing) {
    await notifyUnexpectedTunnelClose(connName);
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
  remotePort: number
): Promise<{ host: string; port: number }> {
  const existing = tunnels.get(connName);
  if (existing && existing.remoteHost === remoteHost && existing.remotePort === remotePort) {
    return { host: LOCAL_BIND_HOST, port: existing.localPort };
  }
  if (existing) {
    await closeTunnel(connName);
  }

  const client = await connectSshClient(ssh);
  try {
    await verifyForwardAccess(client, remoteHost, remotePort);
  } catch (err) {
    try { client.end(); } catch { /* ignore */ }
    throw err;
  }

  const localServer = net.createServer();
  localServer.on('connection', (socket) => {
    client.forwardOut(
      socket.remoteAddress || LOCAL_BIND_HOST,
      socket.remotePort || 0,
      remoteHost,
      remotePort,
      (err: Error | undefined, stream: ClientChannel) => {
        if (err) {
          socket.destroy(createUserVisibleError(normalizeForwardErrorMessage(err, remoteHost, remotePort)));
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

  try {
    await listenOnRandomLocalPort(localServer);
  } catch (err) {
    try { localServer.close(); } catch { /* ignore */ }
    try { client.end(); } catch { /* ignore */ }
    throw err;
  }

  const addr = localServer.address();
  if (!addr || typeof addr === 'string') {
    try { localServer.close(); } catch { /* ignore */ }
    try { client.end(); } catch { /* ignore */ }
    throw createUserVisibleError('无法分配本地端口，请检查本地端口资源');
  }

  const tunnel: Tunnel = {
    client,
    localServer,
    localPort: addr.port,
    remoteHost,
    remotePort,
    closing: false
  };
  tunnels.set(connName, tunnel);

  client.on('close', () => {
    void handleTunnelClientClose(connName, client);
  });

  return { host: LOCAL_BIND_HOST, port: tunnel.localPort };
}

export async function testSshConnection(ssh: SshTunnelOptions): Promise<void> {
  const client = await connectSshClient(ssh);
  try {
    client.end();
  } catch {
    /* ignore */
  }
}

/** 拆除某连接的隧道 */
export async function closeTunnel(connName: string): Promise<void> {
  const tunnel = tunnels.get(connName);
  if (!tunnel) return;

  tunnel.closing = true;
  tunnels.delete(connName);
  try { tunnel.localServer.close(); } catch { /* ignore */ }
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
