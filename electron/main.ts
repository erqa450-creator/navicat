import { app, BrowserWindow, Menu, ipcMain, dialog } from 'electron';
import type { OpenDialogOptions } from 'electron';
import path from 'node:path';
import { createWriteStream, promises as fs } from 'node:fs';
import type { WriteStream } from 'node:fs';
import * as db from './dbManager';
import * as storage from './storage';

const isDev = !!process.env.VITE_DEV_SERVER_URL;
const allowedExportDirs = new Set<string>();
const exportStreams = new Map<string, { stream: WriteStream; filePath: string }>();

function sanitizeExportFilename(filename: string): string {
  const cleaned = String(filename || 'export')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 180);
  const safe = cleaned || 'export';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

function resolveExportTarget(directory: string, filename: string): { dir: string; filePath: string } {
  const dir = path.resolve(directory);
  if (!allowedExportDirs.has(dir)) {
    throw new Error('导出目录未经过用户选择授权');
  }
  const safeName = sanitizeExportFilename(filename);
  const filePath = path.resolve(dir, safeName);
  const rel = path.relative(dir, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('导出文件路径越界');
  }
  return { dir, filePath };
}

function writeStreamChunk(stream: WriteStream, chunk: string | Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (err) => err ? reject(err) : resolve());
  });
}

function toFileBuffer(data: unknown): string | Buffer {
  if (typeof data === 'string') return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.from(data as number[]);
  if (data && typeof data === 'object' && Array.isArray((data as any).data)) {
    return Buffer.from((data as any).data);
  }
  throw new Error('不支持的写入数据类型');
}

function registerIpc() {
  ipcMain.handle('db:test', async (_e, cfg) => db.testConnection(cfg));
  ipcMain.handle('db:testSsh', async (_e, cfg) => db.testSshConnection(cfg));
  ipcMain.handle('db:open', async (_e, cfg) => db.openConnection(cfg));
  ipcMain.handle('db:close', async (_e, name: string) => { await db.closeConnection(name); return { ok: true }; });
  ipcMain.handle('db:listDatabases', async (_e, name: string) => db.listDatabases(name));
  ipcMain.handle('db:listTables', async (_e, name: string, dbName: string) => db.listTables(name, dbName));
  ipcMain.handle('db:listViews', async (_e, name: string, dbName: string) => db.listViews(name, dbName));
  ipcMain.handle('db:listFunctions', async (_e, name: string, dbName: string) => db.listFunctions(name, dbName));
  ipcMain.handle('db:getTableColumns', async (_e, name: string, dbName: string, table: string) => db.getTableColumns(name, dbName, table));
  ipcMain.handle('db:getTableIndexes', async (_e, name: string, dbName: string, table: string) => db.getTableIndexes(name, dbName, table));
  ipcMain.handle('db:getTableForeignKeys', async (_e, name: string, dbName: string, table: string) => db.getTableForeignKeys(name, dbName, table));
  ipcMain.handle('db:getTableData', async (_e, name: string, dbName: string, table: string, page: number, pageSize: number) =>
    db.getTableData(name, dbName, table, page, pageSize));
  ipcMain.handle('db:getAllTableData', async (_e, name: string, dbName: string, table: string) => db.getAllTableData(name, dbName, table));
  ipcMain.handle('db:execute', async (_e, name: string, sql: string, dbName?: string) => db.executeSQL(name, sql, dbName));
  ipcMain.handle('db:executeScript', async (_e, name: string, sql: string, dbName?: string) => db.executeSqlScript(name, sql, dbName));
  ipcMain.handle('db:executeCancellable', async (_e, name: string, sql: string, dbName: string | undefined, queryId: string) => db.executeCancellable(name, sql, dbName, queryId));
  ipcMain.handle('db:cancelQuery', async (_e, name: string, queryId: string) => db.cancelQuery(name, queryId));
  ipcMain.handle('db:getCreateTableDDL', async (_e, name: string, dbName: string, table: string) => db.getCreateTableDDL(name, dbName, table));
  ipcMain.handle('db:createDatabase', async (_e, name: string, dbName: string, charset?: string, collation?: string) => db.createDatabase(name, dbName, charset, collation));
  ipcMain.handle('db:dropDatabase', async (_e, name: string, dbName: string) => db.dropDatabase(name, dbName));
  ipcMain.handle('db:dropTable', async (_e, name: string, dbName: string, table: string) => db.dropTable(name, dbName, table));
  ipcMain.handle('db:truncateTable', async (_e, name: string, dbName: string, table: string) => db.truncateTable(name, dbName, table));
  ipcMain.handle('db:dumpDatabase', async (_e, name: string, dbName: string, options?: any) => db.dumpDatabase(name, dbName, options));
  ipcMain.handle('db:bulkInsert', async (_e, name: string, dbName: string, table: string, columns: string[], rows: Record<string, unknown>[], mode?: any) =>
    db.bulkInsert(name, dbName, table, columns, rows, mode));
  ipcMain.handle('db:updateRow', async (_e, name: string, dbName: string, table: string, pkCols: string[], pkVals: Record<string, unknown>, changes: Record<string, unknown>) =>
    db.updateRow(name, dbName, table, pkCols, pkVals, changes));
  ipcMain.handle('db:deleteRows', async (_e, name: string, dbName: string, table: string, pkCols: string[], pkValsList: Record<string, unknown>[]) =>
    db.deleteRows(name, dbName, table, pkCols, pkValsList));
  ipcMain.handle('db:insertRow', async (_e, name: string, dbName: string, table: string, row: Record<string, unknown>) =>
    db.insertRow(name, dbName, table, row));
  ipcMain.handle('db:alterDatabase', async (_e, name: string, dbName: string, charset?: string, collation?: string) =>
    db.alterDatabase(name, dbName, charset, collation));
  ipcMain.handle('db:duplicateTable', async (_e, name: string, dbName: string, src: string, dst: string, withData: boolean) =>
    db.duplicateTable(name, dbName, src, dst, withData));
  ipcMain.handle('db:renameTable', async (_e, name: string, dbName: string, oldName: string, newName: string) =>
    db.renameTable(name, dbName, oldName, newName));
  ipcMain.handle('db:maintainTable', async (_e, name: string, dbName: string, table: string, op: any) =>
    db.maintainTable(name, dbName, table, op));
  ipcMain.handle('db:searchInDatabase', async (_e, name: string, dbName: string, keyword: string, options?: any) =>
    db.searchInDatabase(name, dbName, keyword, options));

  // ===== 扩展能力 =====
  ipcMain.handle('db:listSequences', async (_e, name: string, dbName: string) => db.listSequences(name, dbName));
  ipcMain.handle('db:createSequence', async (_e, name: string, dbName: string, seq: string, opts?: any) => db.createSequence(name, dbName, seq, opts));
  ipcMain.handle('db:dropSequence', async (_e, name: string, dbName: string, seq: string) => db.dropSequence(name, dbName, seq));
  ipcMain.handle('db:listTriggers', async (_e, name: string, dbName: string, table?: string) => db.listTriggers(name, dbName, table));
  ipcMain.handle('db:setTriggerEnabled', async (_e, name: string, dbName: string, trg: string, enabled: boolean) => db.setTriggerEnabled(name, dbName, trg, enabled));
  ipcMain.handle('db:dropTrigger', async (_e, name: string, dbName: string, trg: string) => db.dropTrigger(name, dbName, trg));
  ipcMain.handle('db:listMaterializedViews', async (_e, name: string, dbName: string) => db.listMaterializedViews(name, dbName));
  ipcMain.handle('db:refreshMaterializedView', async (_e, name: string, dbName: string, mv: string, method?: any) => db.refreshMaterializedView(name, dbName, mv, method));
  ipcMain.handle('db:dropMaterializedView', async (_e, name: string, dbName: string, mv: string) => db.dropMaterializedView(name, dbName, mv));
  ipcMain.handle('db:listSynonyms', async (_e, name: string, dbName: string) => db.listSynonyms(name, dbName));
  ipcMain.handle('db:listPartitions', async (_e, name: string, dbName: string, table: string) => db.listPartitions(name, dbName, table));
  ipcMain.handle('db:listSessions', async (_e, name: string) => db.listSessions(name));
  ipcMain.handle('db:killSession', async (_e, name: string, sessionId: string | number) => db.killSession(name, sessionId));
  ipcMain.handle('db:getObjectDDL', async (_e, name: string, dbName: string, kind: string, objName: string) => db.getObjectDDL(name, dbName, kind, objName));

  // ===== 监控 / 用户管理 =====
  ipcMain.handle('db:serverStats', async (_e, name: string) => db.serverStats(name));
  ipcMain.handle('db:listUsers', async (_e, name: string, dbName?: string) => db.listUsers(name, dbName));
  ipcMain.handle('db:createUser', async (_e, name: string, opts: any) => db.createUser(name, opts));
  ipcMain.handle('db:dropUser', async (_e, name: string, user: string, host?: string) => db.dropUser(name, user, host));
  ipcMain.handle('db:setUserPassword', async (_e, name: string, user: string, password: string, host?: string) =>
    db.setUserPassword(name, user, password, host));
  ipcMain.handle('db:setUserLocked', async (_e, name: string, user: string, locked: boolean, host?: string) =>
    db.setUserLocked(name, user, locked, host));
  ipcMain.handle('db:listUserGrants', async (_e, name: string, user: string, host?: string) =>
    db.listUserGrants(name, user, host));
  ipcMain.handle('db:grantPrivileges', async (_e, name: string, change: any) => db.grantPrivileges(name, change));
  ipcMain.handle('db:revokePrivileges', async (_e, name: string, change: any) => db.revokePrivileges(name, change));

  // ============== 本地持久化 ==============

  /**
   * 通用读取 / 写入，仅限白名单内的文件名，避免渲染端被篡改后越权读写任意文件。
   */
  const FILES = {
    settings: { file: 'settings.json' },
    queries: { file: 'queries.json' },
    preferences: { file: 'preferences.json' }
  } as const;
  type FileKey = keyof typeof FILES;

  ipcMain.handle('storage:read', async (_e, key: FileKey) => {
    const conf = FILES[key];
    if (!conf) throw new Error(`unknown storage key: ${key}`);
    return storage.readJSON(conf.file, null);
  });

  ipcMain.handle('storage:write', async (_e, key: FileKey, data: unknown) => {
    const conf = FILES[key];
    if (!conf) throw new Error(`unknown storage key: ${key}`);
    await storage.writeJSON(conf.file, data);
    return { ok: true };
  });

  // 连接单独走，因为要做密码加解密
  ipcMain.handle('storage:readConnections', async () => {
    const list = await storage.readJSON<any[]>('connections.json', []);
    return storage.transformList(
      list ?? [], 'decrypt',
      ['password', 'ssh.password', 'ssh.privateKeyText', 'ssh.passphrase', 'ssl.key', 'ssl.cert', 'ssl.ca']
    );
  });

  ipcMain.handle('storage:writeConnections', async (_e, list: any[]) => {
    const safe = storage.transformList(
      list ?? [], 'encrypt',
      ['password', 'ssh.password', 'ssh.privateKeyText', 'ssh.passphrase', 'ssl.key', 'ssl.cert', 'ssl.ca']
    );
    await storage.writeJSON('connections.json', safe);
    return { ok: true };
  });

  ipcMain.handle('storage:userDataPath', async () => storage.getUserDataDir());

  // ============== 本地导出文件 ==============
  ipcMain.handle('file:chooseExportDirectory', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: '选择导出文件夹',
      properties: ['openDirectory', 'createDirectory']
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (r.canceled || r.filePaths.length === 0) return null;
    const dir = path.resolve(r.filePaths[0]);
    allowedExportDirs.add(dir);
    return dir;
  });

  ipcMain.handle('file:chooseOpenFile', async (event, options?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions: OpenDialogOptions = {
      title: options?.title ?? '选择文件',
      properties: ['openFile'],
      filters: options?.filters
    };
    const r = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    if (r.canceled || r.filePaths.length === 0) return null;
    return path.resolve(r.filePaths[0]);
  });

  ipcMain.handle('file:writeExportFile', async (_event, directory: string, filename: string, data: unknown) => {
    const { dir, filePath } = resolveExportTarget(directory, filename);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, toFileBuffer(data));
    return { ok: true, path: filePath };
  });

  ipcMain.handle('file:startExportFile', async (_event, directory: string, filename: string) => {
    const { dir, filePath } = resolveExportTarget(directory, filename);
    await fs.mkdir(dir, { recursive: true });
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const stream = createWriteStream(filePath, { flags: 'w' });
    exportStreams.set(id, { stream, filePath });
    return { id, path: filePath };
  });

  ipcMain.handle('file:appendExportFile', async (_event, id: string, chunk: unknown) => {
    const entry = exportStreams.get(id);
    if (!entry) throw new Error('导出文件流不存在或已关闭');
    await writeStreamChunk(entry.stream, toFileBuffer(chunk));
    return { ok: true };
  });

  ipcMain.handle('file:finishExportFile', async (_event, id: string) => {
    const entry = exportStreams.get(id);
    if (!entry) return { ok: true };
    exportStreams.delete(id);
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      entry.stream.once('error', onError);
      entry.stream.end(() => {
        entry.stream.off('error', onError);
        resolve();
      });
    });
    return { ok: true, path: entry.filePath };
  });

  ipcMain.handle('file:abortExportFile', async (_event, id: string) => {
    const entry = exportStreams.get(id);
    if (!entry) return { ok: true };
    exportStreams.delete(id);
    entry.stream.destroy();
    try { await fs.unlink(entry.filePath); } catch { /* ignore */ }
    return { ok: true };
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: 'Navicat Premium 16',
    backgroundColor: '#f3f5f8',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.whenReady().then(() => {
  registerIpc();
  db.setConnectionLifecycleListener((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('db:connection-event', event);
      }
    }
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', async () => {
  await db.closeAll();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  await db.closeAll();
});
