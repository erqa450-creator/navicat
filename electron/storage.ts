/**
 * 主进程持久化模块。
 *
 * 文件布局（位于项目根目录的 `userdata/` 下，便携式）：
 *   settings.json     — UI 与首选项
 *   connections.json  — 连接列表（密码字段使用 safeStorage 加密）
 *   queries.json      — 已保存的查询
 *   .secret           — 仅当 safeStorage 不可用时使用的本地随机密钥（0o600）
 *
 * 加密策略（优先级从高到低）：
 *   1) Electron safeStorage（macOS Keychain / Windows DPAPI / Linux Secret Service） — 前缀 `enc:`
 *   2) AES-256-GCM，密钥 = HMAC-SHA256(主机名+用户名+随机盐) — 前缀 `aes:`
 *      - 第一次启动时在 userdata/.secret 生成 32B 随机盐 + 32B 随机密钥（仅文件权限保护）。
 *      - 每条记录有独立 12B nonce 与 16B auth tag。篡改后会解密失败并被丢弃。
 *
 * 旧 `b64:` 前缀（Base64 混淆）会在读取时透传明文，但 *写入* 永远不会再用它；
 * 这样既保留向后兼容，又避免新数据落到不安全的存储路径。
 */

import { app, safeStorage } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

const DIRNAME = 'userdata';
const SECRET_FILE = '.secret';

function userDataDir(): string {
  // 优先使用项目根目录（便携式：在开发态和未打包运行时直接落到 ./userdata）。
  // 已打包（asar 只读）时，回落到操作系统的 userData 路径，避免写入失败。
  let root: string;
  if (app.isPackaged) {
    root = app.getPath('userData');
  } else {
    root = process.cwd();
  }
  const dir = path.join(root, DIRNAME);
  if (!fsSync.existsSync(dir)) {
    fsSync.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export async function readJSON<T>(filename: string, fallback: T): Promise<T> {
  const file = path.join(userDataDir(), filename);
  try {
    const text = await fs.readFile(file, 'utf-8');
    if (!text.trim()) return fallback;
    return JSON.parse(text) as T;
  } catch (e: any) {
    if (e?.code === 'ENOENT') return fallback;
    // JSON 损坏时不抛出，直接落到 fallback，避免应用启动失败
    console.error(`[storage] read ${filename} failed:`, e?.message ?? e);
    return fallback;
  }
}

export async function writeJSON(filename: string, data: unknown): Promise<void> {
  const file = path.join(userDataDir(), filename);
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
  // 原子替换，避免写到一半断电造成 0 字节文件
  await fs.rename(tmp, file);
}

// =============================================================================
// AES-GCM 兜底密钥
// =============================================================================

/** 缓存读出的密钥，避免每条记录都做磁盘 IO。 */
let cachedKey: Buffer | null = null;

/**
 * 读取 / 创建本地兜底密钥（32B）。
 * 文件内容为：32B 盐 + 32B 密钥（共 64B）；用 HMAC-SHA256(主机名+用户名+盐) 派生
 * 实际加密密钥，再次防止单纯磁盘读取后立即解密。
 */
function loadOrCreateLocalKey(): Buffer {
  if (cachedKey) return cachedKey;
  const file = path.join(userDataDir(), SECRET_FILE);
  let saltAndKey: Buffer;
  if (fsSync.existsSync(file)) {
    try {
      saltAndKey = fsSync.readFileSync(file);
      if (saltAndKey.length < 64) throw new Error('密钥文件长度不足');
    } catch (e) {
      // 文件损坏：重建，原文件备份
      try { fsSync.renameSync(file, file + '.broken'); } catch { /* ignore */ }
      saltAndKey = generateAndPersistSecret(file);
    }
  } else {
    saltAndKey = generateAndPersistSecret(file);
  }
  const salt = saltAndKey.subarray(0, 32);
  const raw = saltAndKey.subarray(32, 64);
  const id = `${os.hostname()}|${os.userInfo().username}`;
  cachedKey = crypto.createHmac('sha256', salt).update(id).update(raw).digest();
  return cachedKey;
}

function generateAndPersistSecret(file: string): Buffer {
  const buf = Buffer.concat([crypto.randomBytes(32), crypto.randomBytes(32)]);
  // 写入 + 收紧权限：Windows 上 chmod 大多无效，但仍尝试一次
  fsSync.writeFileSync(file, buf, { mode: 0o600 });
  try { fsSync.chmodSync(file, 0o600); } catch { /* ignore */ }
  return buf;
}

function aesEncrypt(plaintext: string): string {
  const key = loadOrCreateLocalKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // 序列化：iv(12) + tag(16) + ct
  return 'aes:' + Buffer.concat([iv, tag, enc]).toString('base64');
}

function aesDecrypt(stored: string): string | null {
  try {
    const key = loadOrCreateLocalKey();
    const buf = Buffer.from(stored.slice(4), 'base64');
    if (buf.length < 12 + 16 + 1) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
    return dec.toString('utf-8');
  } catch {
    // 篡改 / 密钥变更 / 损坏
    return null;
  }
}

// =============================================================================
// 加 / 解密 API
// =============================================================================

export function encryptText(text: string): string {
  if (!text) return '';
  // 1) 优先使用 OS 级密钥库
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(text).toString('base64');
    }
  } catch { /* fallthrough */ }
  // 2) 退化为 AES-GCM；不再使用 Base64 混淆
  return aesEncrypt(text);
}

export function decryptText(stored: string): string {
  if (!stored) return '';
  if (stored.startsWith('enc:')) {
    try {
      if (!safeStorage.isEncryptionAvailable()) return '';
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    } catch {
      return '';
    }
  }
  if (stored.startsWith('aes:')) {
    return aesDecrypt(stored) ?? '';
  }
  if (stored.startsWith('b64:')) {
    // 兼容旧版本写入的 Base64 混淆。新版本不再产生该前缀。
    try {
      return Buffer.from(stored.slice(4), 'base64').toString('utf-8');
    } catch {
      return '';
    }
  }
  // 未识别前缀：直接返回（兼容更早期的纯明文，不应再产生）
  return stored;
}

/**
 * 把列表里指定字段加密 / 解密。fields 中字段不存在时直接跳过。
 * 支持点号路径访问嵌套字段，例如 "ssh.password"、"ssh.privateKey"。
 * 用于 connections.json 这类含敏感字段的集合文件。
 */
export function transformList<T extends Record<string, any>>(
  list: T[],
  direction: 'encrypt' | 'decrypt',
  fields: string[]
): T[] {
  const fn = direction === 'encrypt' ? encryptText : decryptText;
  return list.map((item) => {
    const next: any = JSON.parse(JSON.stringify(item ?? {}));
    for (const path of fields) {
      const parts = path.split('.');
      // 找到最后一段所在的对象
      let cur: any = next;
      for (let i = 0; i < parts.length - 1; i++) {
        if (cur == null || typeof cur !== 'object') { cur = null; break; }
        cur = cur[parts[i]];
      }
      const last = parts[parts.length - 1];
      if (cur && typeof cur === 'object' && typeof cur[last] === 'string' && cur[last]) {
        cur[last] = fn(cur[last]);
      }
    }
    return next as T;
  });
}

export function getUserDataDir(): string {
  return userDataDir();
}

/**
 * 用于测试 / 诊断：返回当前的加密能力描述。
 *   - 'safeStorage' : 使用 OS 级密钥库
 *   - 'aes-gcm'     : 使用本地 AES-256-GCM 兜底
 *   - 'unavailable' : 异常情况
 */
export function describeEncryption(): 'safeStorage' | 'aes-gcm' | 'unavailable' {
  try {
    if (safeStorage.isEncryptionAvailable()) return 'safeStorage';
  } catch { /* ignore */ }
  try {
    loadOrCreateLocalKey();
    return 'aes-gcm';
  } catch {
    return 'unavailable';
  }
}
