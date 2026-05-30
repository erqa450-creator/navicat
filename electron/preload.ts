import { contextBridge, ipcRenderer } from 'electron';

export interface DbApi {
  test(cfg: { type: string; host: string; port: number; user: string; password: string; database?: string; ssl?: any; ssh?: any; http?: any }): Promise<{ ok: boolean; error?: string }>;
  testSsh(cfg: { ssh?: any }): Promise<{ ok: boolean; error?: string }>;
  open(cfg: { name: string; type: string; host: string; port: number; user: string; password: string; database?: string; ssl?: any; ssh?: any; http?: any }): Promise<{ ok: boolean; error?: string }>;
  close(name: string): Promise<{ ok: boolean }>;
  listDatabases(name: string): Promise<string[]>;
  listTables(name: string, db: string): Promise<{ name: string; rows: number; engine?: string; comment?: string; createdAt?: string }[]>;
  listViews(name: string, db: string): Promise<string[]>;
  listFunctions(name: string, db: string): Promise<{ functions: string[]; procedures: string[] }>;
  getTableColumns(name: string, db: string, table: string): Promise<{ name: string; type: string; nullable: boolean; pk: boolean; comment?: string; defaultValue?: string | null; autoIncrement?: boolean; unsigned?: boolean; zerofill?: boolean; virtual?: boolean; charset?: string | null; collation?: string | null }[]>;
  getTableIndexes(name: string, db: string, table: string): Promise<{ name: string; type: string; method?: string; columns: string[]; unique: boolean; comment?: string }[]>;
  getTableForeignKeys(name: string, db: string, table: string): Promise<{ name: string; columns: string[]; referencedSchema?: string; referencedTable: string; referencedColumns: string[]; onUpdate?: string; onDelete?: string }[]>;
  getTableData(name: string, db: string, table: string, page: number, pageSize: number): Promise<{ rows: Record<string, unknown>[]; total: number }>;
  getAllTableData(name: string, db: string, table: string): Promise<Record<string, unknown>[]>;
  execute(name: string, sql: string, db?: string): Promise<{ rows?: Record<string, unknown>[]; affectedRows?: number; columns?: string[]; error?: string }>;
  executeScript(name: string, sql: string, db?: string): Promise<{ results: { sql: string; ok: boolean; affectedRows?: number; rowCount?: number; error?: string }[]; totalOk: number; totalFail: number }>;
  executeCancellable(name: string, sql: string, db: string | undefined, queryId: string): Promise<{ rows?: Record<string, unknown>[]; affectedRows?: number; columns?: string[]; error?: string }>;
  cancelQuery(name: string, queryId: string): Promise<{ ok: boolean; error?: string }>;
  getCreateTableDDL(name: string, db: string, table: string): Promise<string>;
  createDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;
  dropDatabase(name: string, db: string): Promise<{ ok: boolean; error?: string }>;
  dropTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;
  truncateTable(name: string, db: string, table: string): Promise<{ ok: boolean; error?: string }>;
  dumpDatabase(name: string, db: string, options?: { includeStructure?: boolean; includeData?: boolean; addDropTable?: boolean }): Promise<string>;
  bulkInsert(name: string, db: string, table: string, columns: string[], rows: Record<string, unknown>[], mode?: 'append' | 'replace' | 'update' | 'copy'): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
  updateRow(name: string, db: string, table: string, pkCols: string[], pkVals: Record<string, unknown>, changes: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
  deleteRows(name: string, db: string, table: string, pkCols: string[], pkValsList: Record<string, unknown>[]): Promise<{ ok: boolean; affectedRows: number; error?: string }>;
  insertRow(name: string, db: string, table: string, row: Record<string, unknown>): Promise<{ ok: boolean; affectedRows: number; insertedId?: unknown; error?: string }>;
  alterDatabase(name: string, db: string, charset?: string, collation?: string): Promise<{ ok: boolean; error?: string }>;
  duplicateTable(name: string, db: string, src: string, dst: string, withData: boolean): Promise<{ ok: boolean; error?: string }>;
  renameTable(name: string, db: string, oldName: string, newName: string): Promise<{ ok: boolean; error?: string }>;
  maintainTable(name: string, db: string, table: string, op: 'analyze' | 'optimize' | 'check' | 'repair'): Promise<{ ok: boolean; output: string; error?: string }>;
  searchInDatabase(name: string, db: string, keyword: string, options?: { searchObjectNames?: boolean; searchData?: boolean; caseSensitive?: boolean }): Promise<{
    objects: { type: 'table' | 'column' | 'view' | 'function'; table?: string; column?: string; name: string }[];
    rows: { table: string; column: string; value: string; pk?: Record<string, unknown> }[];
  }>;

  // 扩展能力
  listSequences(name: string, db: string): Promise<{ name: string; lastValue?: number | null; minValue?: number | null; maxValue?: number | null; incrementBy?: number; cycleFlag?: boolean; cacheSize?: number; comment?: string }[]>;
  createSequence(name: string, db: string, seq: string, opts?: { startWith?: number; incrementBy?: number; minValue?: number; maxValue?: number; cache?: number; cycle?: boolean }): Promise<{ ok: boolean; error?: string }>;
  dropSequence(name: string, db: string, seq: string): Promise<{ ok: boolean; error?: string }>;
  listTriggers(name: string, db: string, table?: string): Promise<{ name: string; table: string; timing: string; event: string; body?: string; enabled?: boolean }[]>;
  setTriggerEnabled(name: string, db: string, trigger: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>;
  dropTrigger(name: string, db: string, trigger: string): Promise<{ ok: boolean; error?: string }>;
  listMaterializedViews(name: string, db: string): Promise<{ name: string; refreshMode?: string; refreshMethod?: string; lastRefresh?: string; query?: string; comment?: string }[]>;
  refreshMaterializedView(name: string, db: string, mv: string, method?: 'COMPLETE' | 'FAST'): Promise<{ ok: boolean; error?: string }>;
  dropMaterializedView(name: string, db: string, mv: string): Promise<{ ok: boolean; error?: string }>;
  listSynonyms(name: string, db: string): Promise<{ name: string; targetSchema?: string; targetObject: string; isPublic?: boolean }[]>;
  listPartitions(name: string, db: string, table: string): Promise<{ name: string; partitionType: string; highValue?: string; rows?: number; tablespace?: string }[]>;
  listSessions(name: string): Promise<{ id: string | number; user?: string; host?: string; db?: string; command?: string; state?: string; durationSec?: number; sql?: string }[]>;
  killSession(name: string, sessionId: string | number): Promise<{ ok: boolean; error?: string }>;
  getObjectDDL(name: string, db: string, kind: 'TABLE' | 'VIEW' | 'TRIGGER' | 'SEQUENCE' | 'FUNCTION' | 'PROCEDURE' | 'PACKAGE' | 'PACKAGE_BODY' | 'MATERIALIZED_VIEW' | 'SYNONYM', objName: string): Promise<string>;

  // 监控 / 用户管理
  serverStats(name: string): Promise<{ variables: { name: string; value: string; group?: string }[]; status: { name: string; value: string; group?: string }[] }>;
  listUsers(name: string, db?: string): Promise<{ user: string; host?: string; plugin?: string; expires?: string; locked?: boolean; superuser?: boolean; comment?: string }[]>;
  createUser(name: string, opts: { user: string; host?: string; password?: string; plugin?: string; defaultDb?: string; superuser?: boolean }): Promise<{ ok: boolean; error?: string }>;
  dropUser(name: string, user: string, host?: string): Promise<{ ok: boolean; error?: string }>;
  setUserPassword(name: string, user: string, password: string, host?: string): Promise<{ ok: boolean; error?: string }>;
  setUserLocked(name: string, user: string, locked: boolean, host?: string): Promise<{ ok: boolean; error?: string }>;
  listUserGrants(name: string, user: string, host?: string): Promise<string[]>;
  grantPrivileges(name: string, change: { user: string; host?: string; privileges: string[] | 'ALL'; db?: string; table?: string; withGrantOption?: boolean }): Promise<{ ok: boolean; error?: string }>;
  revokePrivileges(name: string, change: { user: string; host?: string; privileges: string[] | 'ALL'; db?: string; table?: string; withGrantOption?: boolean }): Promise<{ ok: boolean; error?: string }>;
  onConnectionEvent(listener: (event: { type: 'closed'; name: string; reason: 'ssh-disconnected'; message: string }) => void): () => void;
}

const dbApi: DbApi = {
  test: (cfg) => ipcRenderer.invoke('db:test', cfg),
  testSsh: (cfg) => ipcRenderer.invoke('db:testSsh', cfg),
  open: (cfg) => ipcRenderer.invoke('db:open', cfg),
  close: (name) => ipcRenderer.invoke('db:close', name),
  listDatabases: (name) => ipcRenderer.invoke('db:listDatabases', name),
  listTables: (name, db) => ipcRenderer.invoke('db:listTables', name, db),
  listViews: (name, db) => ipcRenderer.invoke('db:listViews', name, db),
  listFunctions: (name, db) => ipcRenderer.invoke('db:listFunctions', name, db),
  getTableColumns: (name, db, table) => ipcRenderer.invoke('db:getTableColumns', name, db, table),
  getTableIndexes: (name, db, table) => ipcRenderer.invoke('db:getTableIndexes', name, db, table),
  getTableForeignKeys: (name, db, table) => ipcRenderer.invoke('db:getTableForeignKeys', name, db, table),
  getTableData: (name, db, table, page, pageSize) => ipcRenderer.invoke('db:getTableData', name, db, table, page, pageSize),
  getAllTableData: (name, db, table) => ipcRenderer.invoke('db:getAllTableData', name, db, table),
  execute: (name, sql, db) => ipcRenderer.invoke('db:execute', name, sql, db),
  executeScript: (name, sql, db) => ipcRenderer.invoke('db:executeScript', name, sql, db),
  executeCancellable: (name, sql, db, queryId) => ipcRenderer.invoke('db:executeCancellable', name, sql, db, queryId),
  cancelQuery: (name, queryId) => ipcRenderer.invoke('db:cancelQuery', name, queryId),
  getCreateTableDDL: (name, db, table) => ipcRenderer.invoke('db:getCreateTableDDL', name, db, table),
  createDatabase: (name, db, charset, collation) => ipcRenderer.invoke('db:createDatabase', name, db, charset, collation),
  dropDatabase: (name, db) => ipcRenderer.invoke('db:dropDatabase', name, db),
  dropTable: (name, db, table) => ipcRenderer.invoke('db:dropTable', name, db, table),
  truncateTable: (name, db, table) => ipcRenderer.invoke('db:truncateTable', name, db, table),
  dumpDatabase: (name, db, options) => ipcRenderer.invoke('db:dumpDatabase', name, db, options),
  bulkInsert: (name, db, table, columns, rows, mode) => ipcRenderer.invoke('db:bulkInsert', name, db, table, columns, rows, mode),
  updateRow: (name, db, table, pkCols, pkVals, changes) => ipcRenderer.invoke('db:updateRow', name, db, table, pkCols, pkVals, changes),
  deleteRows: (name, db, table, pkCols, pkValsList) => ipcRenderer.invoke('db:deleteRows', name, db, table, pkCols, pkValsList),
  insertRow: (name, db, table, row) => ipcRenderer.invoke('db:insertRow', name, db, table, row),
  alterDatabase: (name, db, charset, collation) => ipcRenderer.invoke('db:alterDatabase', name, db, charset, collation),
  duplicateTable: (name, db, src, dst, withData) => ipcRenderer.invoke('db:duplicateTable', name, db, src, dst, withData),
  renameTable: (name, db, oldName, newName) => ipcRenderer.invoke('db:renameTable', name, db, oldName, newName),
  maintainTable: (name, db, table, op) => ipcRenderer.invoke('db:maintainTable', name, db, table, op),
  searchInDatabase: (name, db, keyword, options) => ipcRenderer.invoke('db:searchInDatabase', name, db, keyword, options),

  listSequences: (name, db) => ipcRenderer.invoke('db:listSequences', name, db),
  createSequence: (name, db, seq, opts) => ipcRenderer.invoke('db:createSequence', name, db, seq, opts),
  dropSequence: (name, db, seq) => ipcRenderer.invoke('db:dropSequence', name, db, seq),
  listTriggers: (name, db, table) => ipcRenderer.invoke('db:listTriggers', name, db, table),
  setTriggerEnabled: (name, db, trigger, enabled) => ipcRenderer.invoke('db:setTriggerEnabled', name, db, trigger, enabled),
  dropTrigger: (name, db, trigger) => ipcRenderer.invoke('db:dropTrigger', name, db, trigger),
  listMaterializedViews: (name, db) => ipcRenderer.invoke('db:listMaterializedViews', name, db),
  refreshMaterializedView: (name, db, mv, method) => ipcRenderer.invoke('db:refreshMaterializedView', name, db, mv, method),
  dropMaterializedView: (name, db, mv) => ipcRenderer.invoke('db:dropMaterializedView', name, db, mv),
  listSynonyms: (name, db) => ipcRenderer.invoke('db:listSynonyms', name, db),
  listPartitions: (name, db, table) => ipcRenderer.invoke('db:listPartitions', name, db, table),
  listSessions: (name) => ipcRenderer.invoke('db:listSessions', name),
  killSession: (name, sessionId) => ipcRenderer.invoke('db:killSession', name, sessionId),
  getObjectDDL: (name, db, kind, objName) => ipcRenderer.invoke('db:getObjectDDL', name, db, kind, objName),

  serverStats: (name) => ipcRenderer.invoke('db:serverStats', name),
  listUsers: (name, db) => ipcRenderer.invoke('db:listUsers', name, db),
  createUser: (name, opts) => ipcRenderer.invoke('db:createUser', name, opts),
  dropUser: (name, user, host) => ipcRenderer.invoke('db:dropUser', name, user, host),
  setUserPassword: (name, user, password, host) => ipcRenderer.invoke('db:setUserPassword', name, user, password, host),
  setUserLocked: (name, user, locked, host) => ipcRenderer.invoke('db:setUserLocked', name, user, locked, host),
  listUserGrants: (name, user, host) => ipcRenderer.invoke('db:listUserGrants', name, user, host),
  grantPrivileges: (name, change) => ipcRenderer.invoke('db:grantPrivileges', name, change),
  revokePrivileges: (name, change) => ipcRenderer.invoke('db:revokePrivileges', name, change),
  onConnectionEvent: (listener) => {
    const wrapped = (_event: unknown, payload: { type: 'closed'; name: string; reason: 'ssh-disconnected'; message: string }) => {
      listener(payload);
    };
    ipcRenderer.on('db:connection-event', wrapped);
    return () => {
      ipcRenderer.off('db:connection-event', wrapped);
    };
  }
};

export interface StorageApi {
  read<T = unknown>(key: 'settings' | 'queries' | 'preferences'): Promise<T | null>;
  write(key: 'settings' | 'queries' | 'preferences', data: unknown): Promise<{ ok: boolean }>;
  readConnections(): Promise<any[]>;
  writeConnections(list: any[]): Promise<{ ok: boolean }>;
  userDataPath(): Promise<string>;
}

export interface FileApi {
  chooseExportDirectory(): Promise<string | null>;
  chooseOpenFile(options?: { title?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  writeExportFile(directory: string, filename: string, data: string | Uint8Array): Promise<{ ok: boolean; path: string }>;
  startExportFile(directory: string, filename: string): Promise<{ id: string; path: string }>;
  appendExportFile(id: string, chunk: string | Uint8Array): Promise<{ ok: boolean }>;
  finishExportFile(id: string): Promise<{ ok: boolean; path?: string }>;
  abortExportFile(id: string): Promise<{ ok: boolean }>;
}

const storageApi: StorageApi = {
  read: (key) => ipcRenderer.invoke('storage:read', key),
  write: (key, data) => ipcRenderer.invoke('storage:write', key, data),
  readConnections: () => ipcRenderer.invoke('storage:readConnections'),
  writeConnections: (list) => ipcRenderer.invoke('storage:writeConnections', list),
  userDataPath: () => ipcRenderer.invoke('storage:userDataPath')
};

const fileApi: FileApi = {
  chooseExportDirectory: () => ipcRenderer.invoke('file:chooseExportDirectory'),
  chooseOpenFile: (options) => ipcRenderer.invoke('file:chooseOpenFile', options),
  writeExportFile: (directory, filename, data) => ipcRenderer.invoke('file:writeExportFile', directory, filename, data),
  startExportFile: (directory, filename) => ipcRenderer.invoke('file:startExportFile', directory, filename),
  appendExportFile: (id, chunk) => ipcRenderer.invoke('file:appendExportFile', id, chunk),
  finishExportFile: (id) => ipcRenderer.invoke('file:finishExportFile', id),
  abortExportFile: (id) => ipcRenderer.invoke('file:abortExportFile', id)
};

contextBridge.exposeInMainWorld('navicat', {
  version: '0.1.0',
  db: dbApi,
  storage: storageApi,
  file: fileApi
});
