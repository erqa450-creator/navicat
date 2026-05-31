/**
 * 测试 storage.ts 的加解密 / transformList。
 *
 * 这里 mock 掉 'electron'：
 *   - app.isPackaged = false → userdata 落到 process.cwd()/userdata
 *   - safeStorage.isEncryptionAvailable() = false → 走 AES-GCM 兜底路径
 *
 * 同时把 process.cwd() 切到一个临时目录，避免污染仓库。
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => os.tmpdir()
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => ''
  }
}));

let tmpDir: string;
let originalCwd: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nav-storage-'));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
});

afterAll(() => {
  process.chdir(originalCwd);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('storage AES-GCM fallback', () => {
  it('round-trips plaintext through encrypt/decrypt', async () => {
    const { encryptText, decryptText } = await import('./storage');
    const plain = 'p4$$w0rd-with-中文-and-symbols-!@#%';
    const enc = encryptText(plain);
    expect(enc.startsWith('aes:')).toBe(true);
    expect(decryptText(enc)).toBe(plain);
  });

  it('produces different ciphertext each call (random IV)', async () => {
    const { encryptText } = await import('./storage');
    const a = encryptText('hello');
    const b = encryptText('hello');
    expect(a).not.toBe(b);
  });

  it('returns empty string for tampered ciphertext', async () => {
    const { encryptText, decryptText } = await import('./storage');
    const enc = encryptText('hello');
    const tampered = enc.slice(0, -2) + 'XX'; // flip a couple of base64 chars
    expect(decryptText(tampered)).toBe('');
  });

  it('still reads legacy b64: payloads', async () => {
    const { decryptText } = await import('./storage');
    const legacy = 'b64:' + Buffer.from('legacy-secret', 'utf-8').toString('base64');
    expect(decryptText(legacy)).toBe('legacy-secret');
  });

  it('returns empty for empty input', async () => {
    const { encryptText, decryptText } = await import('./storage');
    expect(encryptText('')).toBe('');
    expect(decryptText('')).toBe('');
  });

  it('describeEncryption reports aes-gcm in this environment', async () => {
    const { describeEncryption } = await import('./storage');
    expect(describeEncryption()).toBe('aes-gcm');
  });
});

describe('storage.transformList', () => {
  it('encrypts then decrypts nested fields', async () => {
    const { transformList } = await import('./storage');
    const list = [
      { name: 'A', password: 'p1', ssh: { password: 's1', privateKeyText: 'pk1', passphrase: 'pp1' } },
      { name: 'B', password: '', ssh: { password: '' } }
    ];
    const enc = transformList(list, 'encrypt', ['password', 'ssh.password', 'ssh.privateKeyText', 'ssh.passphrase']);
    expect(enc[0].password).not.toBe('p1');
    expect((enc[0].ssh as any).password).not.toBe('s1');
    expect((enc[0].ssh as any).privateKeyText).not.toBe('pk1');
    expect((enc[0].ssh as any).passphrase).not.toBe('pp1');
    // Empty strings stay empty
    expect((enc[1] as any).password).toBe('');

    const dec = transformList(enc, 'decrypt', ['password', 'ssh.password', 'ssh.privateKeyText', 'ssh.passphrase']);
    expect(dec[0].password).toBe('p1');
    expect((dec[0].ssh as any).password).toBe('s1');
    expect((dec[0].ssh as any).privateKeyText).toBe('pk1');
    expect((dec[0].ssh as any).passphrase).toBe('pp1');
  });

  it('skips missing fields gracefully', async () => {
    const { transformList } = await import('./storage');
    const list: any[] = [{ name: 'A' }];
    const out = transformList(list, 'encrypt', ['password', 'ssh.password']);
    expect(out[0].name).toBe('A');
  });
});
