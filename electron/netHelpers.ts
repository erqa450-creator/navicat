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
  // 当作文件路径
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

/**
 * 一个隧道实例：
 *   - 在本地 127.0.0.1 上监听一个随机端口
 *   - 每次本地连接就 forwardOut 到远端 dbHost:dbPort
 */
interface Tunnel {
  client: SSHClientType;
  localServer: net.Server;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

/** key = ConnectionConfig.name；同一连接关闭后再开会复用 */
const tunnels = new Map<string, Tunnel>();

function readPrivateKey(input: string | undefined): Buffer | string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (/-----BEGIN/.test(trimmed)) return trimmed;
  try {
    return fs.readFileSync(trimmed);
  } catch (e) {
    throw new Error(`读取 SSH 私钥失败: ${trimmed}: ${(e as Error).message}`);
  }
}

/** 验证 SSH 配置 */
function buildSshConfig(opts: SshTunnelOptions): SSHConfig {
  if (!opts.host) throw new Error('SSH 主机不能为空');
  if (!opts.user) throw new Error('SSH 用户名不能为空');
  const cfg: SSHConfig = {
    host: opts.host,
    port: opts.port || 22,
    username: opts.user,
    readyTimeout: 10000,
    keepaliveInterval: 30000
  };
  const method = opts.authMethod ?? (opts.privateKey ? 'key' : 'password');
  if (method === 'password') {
    if (!opts.password) throw new Error('SSH 密码不能为空');
    cfg.password = opts.password;
  } else {
    const key = readPrivateKey(opts.privateKey);
    if (!key) throw new Error('SSH 私钥不能为空');
    cfg.privateKey = key;
    if (opts.passphrase) cfg.passphrase = opts.passphrase;
  }
  return cfg;
}

/**
 * 建立 SSH 隧道。
 * @param connName  连接名（用于复用 / 释放）
 * @param ssh       SSH 配置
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
  // 同一连接已存在隧道：直接复用
  const existing = tunnels.get(connName);
  if (existing && existing.remoteHost === remoteHost && existing.remotePort === remotePort) {
    return { host: '127.0.0.1', port: existing.localPort };
  }
  // 远端目标变了：先拆掉旧的
  if (existing) {
    await closeTunnel(connName);
  }

  const sshConfig = buildSshConfig(ssh);

  const { Client } = loadSsh2();
  const client = new Client();

  // 1) 连接 SSH
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onReady = () => { if (!settled) { settled = true; resolve(); } };
    const onError = (e: Error) => { if (!settled) { settled = true; reject(e); } };
    client.once('ready', onReady);
    client.once('error', onError);
    client.connect(sshConfig);
  });

  // 2) 在 127.0.0.1 上监听一个空闲端口
  const localServer = net.createServer();
  localServer.on('error', (err) => {
    // 出错就清理
    // eslint-disable-next-line no-console
    console.error(`[SSH 隧道] 本地监听错误 (${connName}):`, err.message);
  });

  localServer.on('connection', (socket) => {
    client.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      remoteHost,
      remotePort,
      (err: Error | undefined, stream: ClientChannel) => {
        if (err) {
          socket.destroy();
          return;
        }
        socket.pipe(stream).pipe(socket);
        // 任一端关闭就关另一端
        const closeBoth = () => { try { socket.destroy(); } catch { /*ignore*/ } try { stream.destroy(); } catch { /*ignore*/ } };
        socket.on('error', closeBoth);
        stream.on('error', closeBoth);
        socket.on('close', closeBoth);
        stream.on('close', closeBoth);
      }
    );
  });

  // listen on a random free port (port 0)
  await new Promise<void>((resolve, reject) => {
    localServer.once('error', reject);
    localServer.listen(0, '127.0.0.1', () => {
      localServer.removeListener('error', reject);
      resolve();
    });
  });
  const addr = localServer.address();
  if (!addr || typeof addr === 'string') {
    localServer.close();
    client.end();
    throw new Error('无法分配本地端口');
  }
  const localPort = addr.port;

  tunnels.set(connName, { client, localServer, localPort, remoteHost, remotePort });

  // SSH 客户端断了：清理
  client.on('close', () => {
    const t = tunnels.get(connName);
    if (t && t.client === client) {
      try { t.localServer.close(); } catch { /* ignore */ }
      tunnels.delete(connName);
    }
  });

  return { host: '127.0.0.1', port: localPort };
}

/** 拆除某连接的隧道 */
export async function closeTunnel(connName: string): Promise<void> {
  const t = tunnels.get(connName);
  if (!t) return;
  tunnels.delete(connName);
  try { t.localServer.close(); } catch { /* ignore */ }
  try { t.client.end(); } catch { /* ignore */ }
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
