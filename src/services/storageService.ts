/**
 * 渲染端持久化服务。
 *
 * - Electron 内：通过 IPC 走主进程读写项目根目录 `userdata/` 下的 JSON 文件。
 * - 浏览器内（开发热重载或非 Electron 环境）：fall back 到 localStorage，
 *   保证开发期也能保留状态，避免不停地重新输入连接。
 */

type FileKey = 'settings' | 'queries' | 'preferences';

const LS_PREFIX = 'navicat:';

function sanitizeBrowserConnectionSecrets<T>(list: T): T {
  if (!Array.isArray(list)) return list;
  return list.map((item: any) => ({
    ...item,
    password: '',
    ssh: item?.ssh ? {
      ...item.ssh,
      password: '',
      privateKeyText: '',
      passphrase: ''
    } : item?.ssh,
    ssl: item?.ssl ? {
      ...item.ssl,
      key: '',
      cert: '',
      ca: ''
    } : item?.ssl
  })) as T;
}

function inElectron(): boolean {
  return !!window.navicat?.storage;
}

export async function loadJSON<T>(key: FileKey, fallback: T): Promise<T> {
  if (inElectron()) {
    try {
      const r = await window.navicat!.storage!.read<T>(key);
      return (r ?? fallback) as T;
    } catch (e) {
      console.warn(`[storage] load ${key} failed`, e);
      return fallback;
    }
  }
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function saveJSON(key: FileKey, value: unknown): Promise<void> {
  if (inElectron()) {
    try { await window.navicat!.storage!.write(key, value); }
    catch (e) { console.warn(`[storage] save ${key} failed`, e); }
    return;
  }
  try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); }
  catch (e) { console.warn(`[storage] localStorage save failed`, e); }
}

export async function loadConnections<T>(fallback: T): Promise<T> {
  if (inElectron()) {
    try {
      const r = await window.navicat!.storage!.readConnections();
      if (Array.isArray(r) && r.length > 0) return r as T;
      return fallback;
    } catch (e) {
      console.warn('[storage] load connections failed', e);
      return fallback;
    }
  }
  try {
    const raw = localStorage.getItem(LS_PREFIX + 'connections');
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function saveConnections(list: any[]): Promise<void> {
  if (inElectron()) {
    try { await window.navicat!.storage!.writeConnections(list); }
    catch (e) { console.warn('[storage] save connections failed', e); }
    return;
  }
  try { localStorage.setItem(LS_PREFIX + 'connections', JSON.stringify(sanitizeBrowserConnectionSecrets(list))); }
  catch (e) { console.warn('[storage] localStorage save failed', e); }
}

export async function getStorageLocation(): Promise<string> {
  if (inElectron()) {
    try { return await window.navicat!.storage!.userDataPath(); }
    catch { return '(unknown)'; }
  }
  return 'localStorage (browser)';
}

/** 防抖工具，给 zustand subscribe 用 */
export function debounce<T extends (...args: any[]) => any>(fn: T, ms: number): T {
  let t: any = null;
  return ((...args: any[]) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  }) as T;
}
