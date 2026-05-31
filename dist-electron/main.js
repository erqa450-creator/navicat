"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
const electron = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const mysql = require("mysql2/promise");
const net = require("node:net");
const pg = require("pg");
const initSqlJs = require("sql.js");
const sql = require("mssql");
const mongodb = require("mongodb");
const IORedis = require("ioredis");
const fs$1 = require("node:fs/promises");
const os = require("node:os");
const crypto = require("node:crypto");
function _interopNamespaceDefault(e) {
  const n = Object.create(null, { [Symbol.toStringTag]: { value: "Module" } });
  if (e) {
    for (const k in e) {
      if (k !== "default") {
        const d = Object.getOwnPropertyDescriptor(e, k);
        Object.defineProperty(n, k, d.get ? d : {
          enumerable: true,
          get: () => e[k]
        });
      }
    }
  }
  n.default = e;
  return Object.freeze(n);
}
const path__namespace = /* @__PURE__ */ _interopNamespaceDefault(path);
const fs__namespace = /* @__PURE__ */ _interopNamespaceDefault(fs);
const net__namespace = /* @__PURE__ */ _interopNamespaceDefault(net);
const sql__namespace = /* @__PURE__ */ _interopNamespaceDefault(sql);
function serializeValue(v) {
  if (v == null) return null;
  if (Buffer.isBuffer(v)) return `0x${v.toString("hex").toUpperCase()}`;
  if (v instanceof Date) return v.toISOString().replace("T", " ").replace("Z", "").slice(0, 19);
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}
function serializeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = serializeValue(v);
  return out;
}
function splitSQLStatements(sql2) {
  const out = [];
  let buf = "";
  let inSingle = false, inDouble = false, inBacktick = false;
  let inLineComment = false, inBlockComment = false;
  for (let i = 0; i < sql2.length; i++) {
    const ch = sql2[i];
    const next = sql2[i + 1];
    if (inLineComment) {
      buf += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      buf += ch;
      if (ch === "*" && next === "/") {
        buf += next;
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "\\" && next) {
        buf += next;
        i++;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === "\\" && next) {
        buf += next;
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBacktick) {
      buf += ch;
      if (ch === "`") inBacktick = false;
      continue;
    }
    if (ch === "-" && next === "-") {
      inLineComment = true;
      buf += ch;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      buf += ch + next;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === "`") {
      inBacktick = true;
      buf += ch;
      continue;
    }
    if (ch === ";") {
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = "";
      continue;
    }
    buf += ch;
  }
  const last = buf.trim();
  if (last) out.push(last);
  return out;
}
function escapeSqlValue(v) {
  if (v === null || v === void 0) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "1" : "0";
  const s = String(v);
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "''").replace(/\r?\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/\0/g, "\\0")}'`;
}
let _ssh2 = null;
function loadSsh2() {
  if (!_ssh2) {
    _ssh2 = require("ssh2");
  }
  return _ssh2;
}
function looksLikePem(v) {
  return /-----BEGIN [A-Z ]+-----/.test(v);
}
function readPem(v) {
  if (!v) return void 0;
  const trimmed = v.trim();
  if (!trimmed) return void 0;
  if (looksLikePem(trimmed)) return trimmed;
  try {
    return fs__namespace.readFileSync(trimmed);
  } catch (e) {
    throw new Error(`读取 PEM 文件失败: ${trimmed}: ${e.message}`);
  }
}
function buildTlsOptions(ssl, host) {
  if (!ssl || !ssl.enabled) return null;
  return {
    key: readPem(ssl.key),
    cert: readPem(ssl.cert),
    ca: readPem(ssl.ca),
    rejectUnauthorized: ssl.rejectUnauthorized !== false,
    servername: ssl.servername || host
  };
}
const tunnels = /* @__PURE__ */ new Map();
function readPrivateKey(input) {
  if (!input) return void 0;
  const trimmed = input.trim();
  if (!trimmed) return void 0;
  if (/-----BEGIN/.test(trimmed)) return trimmed;
  try {
    return fs__namespace.readFileSync(trimmed);
  } catch (e) {
    throw new Error(`读取 SSH 私钥失败: ${trimmed}: ${e.message}`);
  }
}
function buildSshConfig(opts) {
  if (!opts.host) throw new Error("SSH 主机不能为空");
  if (!opts.user) throw new Error("SSH 用户名不能为空");
  const cfg = {
    host: opts.host,
    port: opts.port || 22,
    username: opts.user,
    readyTimeout: 1e4,
    keepaliveInterval: 3e4
  };
  const method = opts.authMethod ?? (opts.privateKey ? "key" : "password");
  if (method === "password") {
    if (!opts.password) throw new Error("SSH 密码不能为空");
    cfg.password = opts.password;
  } else {
    const key = readPrivateKey(opts.privateKey);
    if (!key) throw new Error("SSH 私钥不能为空");
    cfg.privateKey = key;
    if (opts.passphrase) cfg.passphrase = opts.passphrase;
  }
  return cfg;
}
async function ensureTunnel(connName, ssh, remoteHost, remotePort) {
  const existing = tunnels.get(connName);
  if (existing && existing.remoteHost === remoteHost && existing.remotePort === remotePort) {
    return { host: "127.0.0.1", port: existing.localPort };
  }
  if (existing) {
    await closeTunnel(connName);
  }
  const sshConfig = buildSshConfig(ssh);
  const { Client } = loadSsh2();
  const client = new Client();
  await new Promise((resolve, reject) => {
    let settled = false;
    const onReady = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const onError = (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    };
    client.once("ready", onReady);
    client.once("error", onError);
    client.connect(sshConfig);
  });
  const localServer = net__namespace.createServer();
  localServer.on("error", (err) => {
    console.error(`[SSH 隧道] 本地监听错误 (${connName}):`, err.message);
  });
  localServer.on("connection", (socket) => {
    client.forwardOut(
      socket.remoteAddress || "127.0.0.1",
      socket.remotePort || 0,
      remoteHost,
      remotePort,
      (err, stream) => {
        if (err) {
          socket.destroy();
          return;
        }
        socket.pipe(stream).pipe(socket);
        const closeBoth = () => {
          try {
            socket.destroy();
          } catch {
          }
          try {
            stream.destroy();
          } catch {
          }
        };
        socket.on("error", closeBoth);
        stream.on("error", closeBoth);
        socket.on("close", closeBoth);
        stream.on("close", closeBoth);
      }
    );
  });
  await new Promise((resolve, reject) => {
    localServer.once("error", reject);
    localServer.listen(0, "127.0.0.1", () => {
      localServer.removeListener("error", reject);
      resolve();
    });
  });
  const addr = localServer.address();
  if (!addr || typeof addr === "string") {
    localServer.close();
    client.end();
    throw new Error("无法分配本地端口");
  }
  const localPort = addr.port;
  tunnels.set(connName, { client, localServer, localPort, remoteHost, remotePort });
  client.on("close", () => {
    const t = tunnels.get(connName);
    if (t && t.client === client) {
      try {
        t.localServer.close();
      } catch {
      }
      tunnels.delete(connName);
    }
  });
  return { host: "127.0.0.1", port: localPort };
}
async function closeTunnel(connName) {
  const t = tunnels.get(connName);
  if (!t) return;
  tunnels.delete(connName);
  try {
    t.localServer.close();
  } catch {
  }
  try {
    t.client.end();
  } catch {
  }
}
async function closeAllTunnels() {
  for (const name of Array.from(tunnels.keys())) {
    await closeTunnel(name);
  }
}
const pools$4 = /* @__PURE__ */ new Map();
const runningQueries$8 = /* @__PURE__ */ new Map();
function getPool$4(name) {
  const pool = pools$4.get(name);
  if (!pool) throw new Error(`连接 "${name}" 未打开`);
  return pool;
}
const MysqlDriver = {
  type: "MySQL",
  async test(cfg) {
    let conn;
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      conn = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        connectTimeout: 5e3,
        ...ssl ? { ssl } : {}
      });
      await conn.query("SELECT 1");
      await conn.end();
      return { ok: true };
    } catch (e) {
      try {
        await (conn == null ? void 0 : conn.end());
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (pools$4.has(cfg.name)) return { ok: true };
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      const pool = mysql.createPool({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: cfg.database,
        connectionLimit: 5,
        waitForConnections: true,
        multipleStatements: true,
        connectTimeout: 5e3,
        dateStrings: true,
        ...ssl ? { ssl } : {}
      });
      const c = await pool.getConnection();
      await c.query("SELECT 1");
      c.release();
      pools$4.set(cfg.name, pool);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const pool = pools$4.get(name);
    if (pool) {
      try {
        await pool.end();
      } catch {
      }
      pools$4.delete(name);
    }
  },
  async listDatabases(name) {
    const [rows] = await getPool$4(name).query("SHOW DATABASES");
    return rows.map((r) => r.Database);
  },
  async listTables(name, db) {
    const [rows] = await getPool$4(name).query(
      `SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT, CREATE_TIME
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r) => ({
      name: r.TABLE_NAME,
      rows: Number(r.TABLE_ROWS ?? 0),
      engine: r.ENGINE ?? "",
      comment: r.TABLE_COMMENT ?? "",
      createdAt: r.CREATE_TIME ? String(r.CREATE_TIME) : ""
    }));
  },
  async listViews(name, db) {
    const [rows] = await getPool$4(name).query(
      `SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r) => r.TABLE_NAME);
  },
  async listFunctions(name, db) {
    const [rows] = await getPool$4(name).query(
      `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME`,
      [db]
    );
    const functions = [];
    const procedures = [];
    rows.forEach((r) => {
      const n = r.ROUTINE_NAME;
      if (r.ROUTINE_TYPE === "FUNCTION") functions.push(n);
      else procedures.push(n);
    });
    return { functions, procedures };
  },
  async getTableColumns(name, db, table) {
    const [rows] = await getPool$4(name).query(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_COMMENT,
              COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, ORDINAL_POSITION
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [db, table]
    );
    return rows.map((r) => {
      const colType = String(r.COLUMN_TYPE ?? "").toLowerCase();
      const extra = String(r.EXTRA ?? "").toLowerCase();
      return {
        name: r.COLUMN_NAME,
        type: r.COLUMN_TYPE,
        nullable: r.IS_NULLABLE === "YES",
        pk: r.COLUMN_KEY === "PRI",
        comment: r.COLUMN_COMMENT ?? "",
        defaultValue: r.COLUMN_DEFAULT === null ? null : String(r.COLUMN_DEFAULT),
        autoIncrement: extra.includes("auto_increment"),
        unsigned: / unsigned/.test(colType) || colType.endsWith("unsigned"),
        zerofill: /zerofill/.test(colType),
        virtual: /virtual generated|stored generated/.test(extra),
        charset: r.CHARACTER_SET_NAME ? String(r.CHARACTER_SET_NAME) : null,
        collation: r.COLLATION_NAME ? String(r.COLLATION_NAME) : null
      };
    });
  },
  async getTableIndexes(name, db, table) {
    const [rows] = await getPool$4(name).query(
      `SHOW INDEX FROM \`${db}\`.\`${table}\``
    );
    const grouped = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const keyName = String(r.Key_name);
      const colName = String(r.Column_name);
      const indexType = String(r.Index_type ?? "BTREE");
      const nonUnique = Number(r.Non_unique ?? 1) === 1;
      const comment = String(r.Index_comment ?? "");
      let g = grouped.get(keyName);
      if (!g) {
        g = {
          name: keyName,
          type: indexType,
          method: indexType,
          unique: !nonUnique,
          columns: [],
          comment
        };
        grouped.set(keyName, g);
      }
      g.columns.push(colName);
    }
    const out = Array.from(grouped.values());
    out.sort((a, b) => {
      if (a.name === "PRIMARY") return -1;
      if (b.name === "PRIMARY") return 1;
      return a.name.localeCompare(b.name);
    });
    return out;
  },
  async getTableForeignKeys(name, db, table) {
    const [rows] = await getPool$4(name).query(
      `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA,
              k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, k.ORDINAL_POSITION,
              r.UPDATE_RULE, r.DELETE_RULE
       FROM information_schema.KEY_COLUMN_USAGE k
       LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [db, table]
    );
    const grouped = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const cname = String(r.CONSTRAINT_NAME);
      let g = grouped.get(cname);
      if (!g) {
        g = {
          name: cname,
          columns: [],
          referencedSchema: r.REFERENCED_TABLE_SCHEMA ? String(r.REFERENCED_TABLE_SCHEMA) : void 0,
          referencedTable: String(r.REFERENCED_TABLE_NAME),
          referencedColumns: [],
          onUpdate: r.UPDATE_RULE ? String(r.UPDATE_RULE) : void 0,
          onDelete: r.DELETE_RULE ? String(r.DELETE_RULE) : void 0
        };
        grouped.set(cname, g);
      }
      g.columns.push(String(r.COLUMN_NAME));
      g.referencedColumns.push(String(r.REFERENCED_COLUMN_NAME));
    }
    return Array.from(grouped.values());
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const pool = getPool$4(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const [cnt] = await pool.query(`SELECT COUNT(*) AS c FROM \`${db}\`.\`${table}\``);
    const total = Number(((_a = cnt[0]) == null ? void 0 : _a.c) ?? 0);
    const [data] = await pool.query(
      `SELECT * FROM \`${db}\`.\`${table}\` LIMIT ? OFFSET ?`,
      [pageSize, offset]
    );
    return { rows: data.map(serializeRow), total };
  },
  async getAllTableData(name, db, table) {
    const [rows] = await getPool$4(name).query(`SELECT * FROM \`${db}\`.\`${table}\``);
    return rows.map(serializeRow);
  },
  async execute(name, sql2, db) {
    const pool = getPool$4(name);
    try {
      const conn = await pool.getConnection();
      if (db) await conn.query(`USE \`${db}\``);
      const [result, fields] = await conn.query(sql2);
      conn.release();
      if (Array.isArray(result)) {
        return { rows: result.map(serializeRow), columns: (fields == null ? void 0 : fields.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: result.affectedRows ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeCancellable(name, sql2, db, queryId) {
    var _a;
    const pool = getPool$4(name);
    const conn = await pool.getConnection();
    try {
      const [idRows] = await conn.query("SELECT CONNECTION_ID() AS id");
      const connId = Number(((_a = idRows[0]) == null ? void 0 : _a.id) ?? 0);
      runningQueries$8.set(queryId, { conn, connId });
      if (db) await conn.query(`USE \`${db}\``);
      const [result, fields] = await conn.query(sql2);
      if (Array.isArray(result)) {
        return { rows: result.map(serializeRow), columns: (fields == null ? void 0 : fields.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: result.affectedRows ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    } finally {
      runningQueries$8.delete(queryId);
      try {
        conn.release();
      } catch {
      }
    }
  },
  async cancelQuery(name, queryId) {
    const entry = runningQueries$8.get(queryId);
    if (!entry) return { ok: false, error: "没有匹配的运行中查询" };
    try {
      const pool = getPool$4(name);
      await pool.query(`KILL QUERY ${entry.connId}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    const pool = getPool$4(name);
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    const conn = await pool.getConnection();
    try {
      if (db) await conn.query(`USE \`${db}\``);
      for (const stmt of stmts) {
        try {
          const [r] = await conn.query(stmt);
          if (Array.isArray(r)) results.push({ sql: stmt, ok: true, rowCount: r.length });
          else results.push({ sql: stmt, ok: true, affectedRows: r.affectedRows ?? 0 });
          totalOk++;
        } catch (e) {
          results.push({ sql: stmt, ok: false, error: (e == null ? void 0 : e.message) ?? String(e) });
          totalFail++;
        }
      }
    } finally {
      conn.release();
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    const [rows] = await getPool$4(name).query(`SHOW CREATE TABLE \`${db}\`.\`${table}\``);
    if (!rows[0]) throw new Error(`表 ${db}.${table} 不存在`);
    return String(rows[0]["Create Table"] ?? rows[0]["Create View"] ?? "");
  },
  async createDatabase(name, db, charset = "utf8mb4", collation = "utf8mb4_general_ci") {
    try {
      await getPool$4(name).query(`CREATE DATABASE \`${db}\` DEFAULT CHARACTER SET ${charset} COLLATE ${collation}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getPool$4(name).query(`DROP DATABASE \`${db}\``);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      await getPool$4(name).query(`DROP TABLE \`${db}\`.\`${table}\``);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await getPool$4(name).query(`TRUNCATE TABLE \`${db}\`.\`${table}\``);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    const now = (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19);
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (MySQL)`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET NAMES utf8mb4;`);
    lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
    lines.push(``);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS \`${t.name}\`;`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ";");
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => `\`${c}\``).join(",");
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((c) => escapeSqlValue(r[c])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO \`${t.name}\` (${colList}) VALUES
${values};`);
          }
          lines.push(``);
        }
      }
    }
    lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const pool = getPool$4(name);
    const conn = await pool.getConnection();
    try {
      if (mode === "replace") await conn.query(`TRUNCATE TABLE \`${db}\`.\`${table}\``);
      const verb = mode === "copy" ? "INSERT IGNORE" : mode === "update" ? "REPLACE" : "INSERT";
      const colList = columns.map((c) => `\`${c}\``).join(",");
      const placeholders = "(" + columns.map(() => "?").join(",") + ")";
      let total = 0;
      for (let i = 0; i < rows.length; i += 1e3) {
        const chunk = rows.slice(i, i + 1e3);
        const sql2 = `${verb} INTO \`${db}\`.\`${table}\` (${colList}) VALUES ${chunk.map(() => placeholders).join(",")}`;
        const params = [];
        for (const r of chunk) for (const c of columns) params.push(r[c] === void 0 ? null : r[c]);
        const [result] = await conn.query(sql2, params);
        total += result.affectedRows ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const pool = getPool$4(name);
      const setCols = Object.keys(changes);
      const setPart = setCols.map((c) => `\`${c}\` = ?`).join(", ");
      const wherePart = pkColumns.map((c) => `\`${c}\` = ?`).join(" AND ");
      const sql2 = `UPDATE \`${db}\`.\`${table}\` SET ${setPart} WHERE ${wherePart} LIMIT 1`;
      const params = [...setCols.map((c) => changes[c]), ...pkColumns.map((c) => pkValues[c])];
      const [r] = await pool.query(sql2, params);
      return { ok: true, affectedRows: r.affectedRows ?? 0 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    const pool = getPool$4(name);
    const conn = await pool.getConnection();
    try {
      let total = 0;
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const sql2 = `DELETE FROM \`${db}\`.\`${table}\` WHERE \`${col}\` IN (${vals.map(() => "?").join(",")})`;
        const [r] = await conn.query(sql2, vals);
        total = r.affectedRows ?? 0;
      } else {
        const wherePart = pkColumns.map((c) => `\`${c}\` = ?`).join(" AND ");
        const sql2 = `DELETE FROM \`${db}\`.\`${table}\` WHERE ${wherePart} LIMIT 1`;
        for (const pkv of pkValuesList) {
          const [r] = await conn.query(sql2, pkColumns.map((c) => pkv[c]));
          total += r.affectedRows ?? 0;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const pool = getPool$4(name);
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const colList = cols.map((c) => `\`${c}\``).join(",");
      const placeholders = cols.map(() => "?").join(",");
      const sql2 = `INSERT INTO \`${db}\`.\`${table}\` (${colList}) VALUES (${placeholders})`;
      const [r] = await pool.query(sql2, cols.map((c) => row[c]));
      return {
        ok: true,
        affectedRows: r.affectedRows ?? 0,
        insertedId: r.insertId ?? void 0
      };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase(name, db, charset, collation) {
    try {
      const cs = charset || "utf8mb4";
      const co = collation || "utf8mb4_general_ci";
      await getPool$4(name).query(`ALTER DATABASE \`${db}\` CHARACTER SET ${cs} COLLATE ${co}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const pool = getPool$4(name);
    const conn = await pool.getConnection();
    try {
      await conn.query(`CREATE TABLE \`${db}\`.\`${newTable}\` LIKE \`${db}\`.\`${srcTable}\``);
      if (includeData) {
        await conn.query(`INSERT INTO \`${db}\`.\`${newTable}\` SELECT * FROM \`${db}\`.\`${srcTable}\``);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      await getPool$4(name).query(`RENAME TABLE \`${db}\`.\`${oldName}\` TO \`${db}\`.\`${newName}\``);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    try {
      const verb = { analyze: "ANALYZE", optimize: "OPTIMIZE", check: "CHECK", repair: "REPAIR" }[op];
      const [rows] = await getPool$4(name).query(`${verb} TABLE \`${db}\`.\`${table}\``);
      const lines = rows.map((r) => `${r.Op ?? op}: ${r.Msg_type ?? ""} - ${r.Msg_text ?? r["Msg_text"] ?? ""}`);
      return { ok: true, output: lines.join("\n") };
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    const pool = getPool$4(name);
    if (opts.searchObjectNames) {
      const [t] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      t.forEach((r) => objects.push({ type: "table", name: r.TABLE_NAME, table: r.TABLE_NAME }));
      const [c] = await pool.query(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      c.forEach((r) => objects.push({ type: "column", name: r.COLUMN_NAME, table: r.TABLE_NAME, column: r.COLUMN_NAME }));
    }
    if (opts.searchData) {
      const [cols] = await pool.query(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND DATA_TYPE IN ('char','varchar','text','tinytext','mediumtext','longtext')`,
        [db]
      );
      const op = opts.caseSensitive ? "LIKE BINARY" : "LIKE";
      for (const c of cols) {
        const t = c.TABLE_NAME;
        const cn = c.COLUMN_NAME;
        try {
          const [r] = await pool.query(
            `SELECT \`${cn}\` AS v FROM \`${db}\`.\`${t}\` WHERE \`${cn}\` ${op} ? LIMIT 50`,
            [`%${keyword}%`]
          );
          r.forEach((row) => rows.push({ table: t, column: cn, value: String(row.v ?? "").slice(0, 200) }));
        } catch {
        }
      }
    }
    return { objects, rows };
  },
  // ===== 通用会话/进程接口 =====
  async listSessions(name) {
    const [rows] = await getPool$4(name).query(`SHOW FULL PROCESSLIST`);
    return rows.map((r) => ({
      id: r.Id,
      user: r.User ?? "",
      host: r.Host ?? "",
      db: r.db ?? "",
      command: r.Command ?? "",
      state: r.State ?? "",
      durationSec: Number(r.Time ?? 0),
      sql: r.Info ? String(r.Info) : ""
    }));
  },
  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: "无效的会话 ID" };
      await getPool$4(name).query(`KILL ${id}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 监控：变量 + 状态 =====
  async serverStats(name) {
    const pool = getPool$4(name);
    const [varRows] = await pool.query("SHOW GLOBAL VARIABLES");
    const [statRows] = await pool.query("SHOW GLOBAL STATUS");
    const variables = varRows.map((r) => ({
      name: String(r.Variable_name ?? ""),
      value: r.Value === null || r.Value === void 0 ? "" : String(r.Value),
      group: groupForMysql(String(r.Variable_name ?? ""))
    }));
    const status = statRows.map((r) => ({
      name: String(r.Variable_name ?? ""),
      value: r.Value === null || r.Value === void 0 ? "" : String(r.Value),
      group: groupForMysql(String(r.Variable_name ?? ""))
    }));
    return { variables, status };
  },
  // ===== 用户管理 =====
  async listUsers(name) {
    const pool = getPool$4(name);
    try {
      const [rows] = await pool.query(
        `SELECT User AS user, Host AS host, plugin,
                password_expired AS expires, account_locked AS locked
         FROM mysql.user
         ORDER BY User, Host`
      );
      return rows.map((r) => ({
        user: String(r.user ?? ""),
        host: String(r.host ?? ""),
        plugin: String(r.plugin ?? ""),
        expires: String(r.expires ?? "N"),
        locked: r.locked === "Y" || r.locked === 1 || r.locked === true
      }));
    } catch {
      const [rows] = await pool.query(
        `SELECT User AS user, Host AS host FROM mysql.user ORDER BY User, Host`
      );
      return rows.map((r) => ({
        user: String(r.user ?? ""),
        host: String(r.host ?? "")
      }));
    }
  },
  async createUser(name, opts) {
    const pool = getPool$4(name);
    try {
      const userExpr2 = mysqlUserExpr(opts.user, opts.host);
      const auth = opts.plugin && opts.password ? ` IDENTIFIED WITH ${ident$1(opts.plugin)} BY ${quoteSqlString$1(opts.password)}` : opts.password ? ` IDENTIFIED BY ${quoteSqlString$1(opts.password)}` : "";
      await pool.query(`CREATE USER ${userExpr2}${auth}`);
      if (opts.superuser) {
        await pool.query(`GRANT ALL PRIVILEGES ON *.* TO ${userExpr2} WITH GRANT OPTION`);
      } else if (opts.defaultDb) {
        await pool.query(`GRANT ALL PRIVILEGES ON \`${opts.defaultDb.replace(/`/g, "``")}\`.* TO ${userExpr2}`);
      }
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user, host) {
    try {
      await getPool$4(name).query(`DROP USER ${mysqlUserExpr(user, host)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password, host) {
    try {
      const pool = getPool$4(name);
      const expr = mysqlUserExpr(user, host);
      await pool.query(`ALTER USER ${expr} IDENTIFIED BY ${quoteSqlString$1(password)}`);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked, host) {
    try {
      const expr = mysqlUserExpr(user, host);
      await getPool$4(name).query(`ALTER USER ${expr} ACCOUNT ${locked ? "LOCK" : "UNLOCK"}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user, host) {
    const pool = getPool$4(name);
    const expr = mysqlUserExpr(user, host);
    try {
      const [rows] = await pool.query(`SHOW GRANTS FOR ${expr}`);
      return rows.map((r) => {
        const k = Object.keys(r)[0];
        return String(r[k] ?? "");
      }).filter(Boolean);
    } catch (e) {
      if (/no such grant|no privileges/i.test((e == null ? void 0 : e.message) ?? "")) return [];
      throw e;
    }
  },
  async grantPrivileges(name, change) {
    try {
      const sql2 = buildMysqlGrantStmt(change, "GRANT");
      const pool = getPool$4(name);
      await pool.query(sql2);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const sql2 = buildMysqlGrantStmt(change, "REVOKE");
      const pool = getPool$4(name);
      await pool.query(sql2);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 触发器 =====
  async listTriggers(name, db, table) {
    const pool = getPool$4(name);
    const params = [db];
    let where = `TRIGGER_SCHEMA = ?`;
    if (table) {
      where += ` AND EVENT_OBJECT_TABLE = ?`;
      params.push(table);
    }
    const [rows] = await pool.query(
      `SELECT TRIGGER_NAME, EVENT_OBJECT_SCHEMA, EVENT_OBJECT_TABLE,
              ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
       FROM information_schema.TRIGGERS
       WHERE ${where}
       ORDER BY TRIGGER_NAME`,
      params
    );
    return rows.map((r) => ({
      name: String(r.TRIGGER_NAME ?? ""),
      table: String(r.EVENT_OBJECT_TABLE ?? ""),
      timing: String(r.ACTION_TIMING ?? ""),
      event: String(r.EVENT_MANIPULATION ?? ""),
      body: r.ACTION_STATEMENT ? String(r.ACTION_STATEMENT) : "",
      // MySQL/MariaDB 没有触发器开关；信息表里能看到的就是启用的
      enabled: true
    }));
  },
  async setTriggerEnabled() {
    return { ok: false, error: "MySQL / MariaDB 不支持单独启用 / 禁用触发器，需重建该触发器" };
  },
  async dropTrigger(name, db, trigger) {
    try {
      await getPool$4(name).query(`DROP TRIGGER IF EXISTS ${ident$1(db)}.${ident$1(trigger)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 表分区 =====
  async listPartitions(name, db, table) {
    const [rows] = await getPool$4(name).query(
      `SELECT PARTITION_NAME, PARTITION_METHOD, SUBPARTITION_METHOD,
              PARTITION_EXPRESSION, PARTITION_DESCRIPTION,
              TABLE_ROWS, TABLESPACE_NAME
       FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND PARTITION_NAME IS NOT NULL
       ORDER BY PARTITION_ORDINAL_POSITION`,
      [db, table]
    );
    return rows.map((r) => ({
      name: String(r.PARTITION_NAME ?? ""),
      partitionType: String(r.PARTITION_METHOD ?? ""),
      highValue: r.PARTITION_DESCRIPTION ? String(r.PARTITION_DESCRIPTION) : "",
      rows: Number(r.TABLE_ROWS ?? 0),
      tablespace: r.TABLESPACE_NAME ? String(r.TABLESPACE_NAME) : ""
    }));
  },
  // ===== 通用对象 DDL 反查 =====
  async getObjectDDL(name, db, kind, objName) {
    const pool = getPool$4(name);
    switch (kind) {
      case "TABLE": {
        return this.getCreateTableDDL(name, db, objName);
      }
      case "VIEW": {
        const [rows] = await pool.query(
          `SHOW CREATE VIEW ${ident$1(db)}.${ident$1(objName)}`
        );
        if (!rows[0]) throw new Error(`视图 ${db}.${objName} 不存在`);
        return String(rows[0]["Create View"] ?? "") + ";";
      }
      case "TRIGGER": {
        const [rows] = await pool.query(
          `SHOW CREATE TRIGGER ${ident$1(db)}.${ident$1(objName)}`
        );
        if (!rows[0]) throw new Error(`触发器 ${db}.${objName} 不存在`);
        const k = Object.keys(rows[0]).find((k2) => /SQL Original Statement|Create Trigger|Statement/i.test(k2));
        return k ? String(rows[0][k] ?? "") + ";" : `-- 未能解析触发器 ${objName}`;
      }
      case "FUNCTION": {
        const [rows] = await pool.query(
          `SHOW CREATE FUNCTION ${ident$1(db)}.${ident$1(objName)}`
        );
        if (!rows[0]) throw new Error(`函数 ${db}.${objName} 不存在`);
        return String(rows[0]["Create Function"] ?? "") + ";";
      }
      case "PROCEDURE": {
        const [rows] = await pool.query(
          `SHOW CREATE PROCEDURE ${ident$1(db)}.${ident$1(objName)}`
        );
        if (!rows[0]) throw new Error(`存储过程 ${db}.${objName} 不存在`);
        return String(rows[0]["Create Procedure"] ?? "") + ";";
      }
      case "SEQUENCE": {
        return `-- MySQL 不支持 SEQUENCE 对象（MariaDB 10.3+ 才有）`;
      }
      case "MATERIALIZED_VIEW":
      case "PACKAGE":
      case "PACKAGE_BODY":
      case "SYNONYM":
        return `-- MySQL 不支持 ${kind}`;
      default:
        return `-- 不识别的对象类型: ${kind}`;
    }
  }
};
function ident$1(s) {
  return "`" + String(s).replace(/`/g, "``") + "`";
}
function quoteSqlString$1(s) {
  return `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}
function mysqlUserExpr(user, host) {
  return `${quoteSqlString$1(user)}@${quoteSqlString$1(host || "%")}`;
}
function buildMysqlGrantStmt(change, op) {
  const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
  if (!privs) throw new Error("权限列表为空");
  const dbPart = change.db ? ident$1(change.db) : "*";
  const tablePart = change.table ? ident$1(change.table) : "*";
  const target = `${dbPart}.${tablePart}`;
  const userExpr2 = mysqlUserExpr(change.user, change.host);
  if (op === "GRANT") {
    const grantOpt = change.withGrantOption ? " WITH GRANT OPTION" : "";
    return `GRANT ${privs} ON ${target} TO ${userExpr2}${grantOpt}`;
  }
  return `REVOKE ${privs}${change.withGrantOption ? ", GRANT OPTION" : ""} ON ${target} FROM ${userExpr2}`;
}
function groupForMysql(name) {
  const lower = name.toLowerCase();
  if (lower.startsWith("innodb_")) return "InnoDB";
  if (lower.startsWith("binlog_") || lower.startsWith("log_")) return "Logging";
  if (lower.startsWith("replica_") || lower.startsWith("slave_") || lower.startsWith("master_")) return "Replication";
  if (lower.startsWith("ssl_") || lower.startsWith("tls_")) return "SSL/TLS";
  if (lower.startsWith("thread_") || lower.startsWith("threads_")) return "Threads";
  if (lower.startsWith("connections") || lower === "max_connections" || lower.startsWith("aborted_")) return "Connections";
  if (lower.startsWith("com_")) return "Commands";
  if (lower.startsWith("handler_")) return "Handler";
  if (lower.startsWith("com_select") || lower.startsWith("select_")) return "Query";
  if (lower.includes("cache")) return "Cache";
  if (lower.includes("buffer")) return "Buffers";
  return "General";
}
async function closeAllMysql() {
  for (const [n, p] of pools$4.entries()) {
    try {
      await p.end();
    } catch {
    }
    pools$4.delete(n);
  }
}
const pools$3 = /* @__PURE__ */ new Map();
const runningQueries$7 = /* @__PURE__ */ new Map();
function getPool$3(name) {
  const pool = pools$3.get(name);
  if (!pool) throw new Error(`连接 "${name}" 未打开`);
  return pool;
}
function ident(s) {
  if (typeof s !== "string" || s.length === 0) throw new Error("标识符不能为空");
  return "`" + s.replace(/`/g, "``") + "`";
}
function quoteSqlString(s) {
  return `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}
function userExpr(user, host) {
  return `${quoteSqlString(user)}@${quoteSqlString(host || "%")}`;
}
function buildGrantStmt(change, op) {
  const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
  if (!privs) throw new Error("权限列表为空");
  const dbPart = change.db ? ident(change.db) : "*";
  const tablePart = change.table ? ident(change.table) : "*";
  const target = `${dbPart}.${tablePart}`;
  const u = userExpr(change.user, change.host);
  if (op === "GRANT") {
    const grantOpt = change.withGrantOption ? " WITH GRANT OPTION" : "";
    return `GRANT ${privs} ON ${target} TO ${u}${grantOpt}`;
  }
  return `REVOKE ${privs}${change.withGrantOption ? ", GRANT OPTION" : ""} ON ${target} FROM ${u}`;
}
function groupForMariaDb(varName) {
  const lower = varName.toLowerCase();
  if (lower.startsWith("innodb_")) return "InnoDB";
  if (lower.startsWith("aria_")) return "Aria";
  if (lower.startsWith("myrocks_") || lower.startsWith("rocksdb_")) return "MyRocks";
  if (lower.startsWith("tokudb_")) return "TokuDB";
  if (lower.startsWith("columnstore_")) return "ColumnStore";
  if (lower.startsWith("wsrep_")) return "Galera (wsrep)";
  if (lower.startsWith("spider_")) return "Spider";
  if (lower.startsWith("binlog_") || lower.startsWith("log_")) return "Logging";
  if (lower.startsWith("replica_") || lower.startsWith("slave_") || lower.startsWith("master_")) return "Replication";
  if (lower.startsWith("ssl_") || lower.startsWith("tls_")) return "SSL/TLS";
  if (lower.startsWith("thread_") || lower.startsWith("threads_")) return "Threads";
  if (lower === "max_connections" || lower.startsWith("connections") || lower.startsWith("aborted_")) return "Connections";
  if (lower.startsWith("com_")) return "Commands";
  if (lower.startsWith("handler_")) return "Handler";
  if (lower.includes("cache")) return "Cache";
  if (lower.includes("buffer")) return "Buffers";
  if (lower.startsWith("performance_schema")) return "Performance Schema";
  if (lower.startsWith("thread_pool_")) return "Thread Pool";
  return "General";
}
const MariaDbDriver = {
  type: "MariaDB",
  async test(cfg) {
    var _a;
    let conn;
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      conn = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        connectTimeout: 5e3,
        ...ssl ? { ssl } : {}
      });
      const [rows] = await conn.query("SELECT VERSION() AS v");
      const v = String(((_a = rows[0]) == null ? void 0 : _a.v) ?? "");
      await conn.end();
      return { ok: true, error: /mariadb/i.test(v) ? void 0 : `已连接，但服务器自报版本看似不是 MariaDB（${v}）。如果是 MySQL 请使用 MySQL 类型；MariaDB 与 MySQL 协议兼容，仍可继续使用。` };
    } catch (e) {
      try {
        await (conn == null ? void 0 : conn.end());
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (pools$3.has(cfg.name)) return { ok: true };
    try {
      const ssl = buildTlsOptions(cfg.ssl, cfg.host);
      const pool = mysql.createPool({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: cfg.database,
        connectionLimit: 5,
        waitForConnections: true,
        multipleStatements: true,
        connectTimeout: 5e3,
        dateStrings: true,
        ...ssl ? { ssl } : {}
      });
      const c = await pool.getConnection();
      await c.query("SELECT 1");
      c.release();
      pools$3.set(cfg.name, pool);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const pool = pools$3.get(name);
    if (pool) {
      try {
        await pool.end();
      } catch {
      }
      pools$3.delete(name);
    }
  },
  async listDatabases(name) {
    const [rows] = await getPool$3(name).query("SHOW DATABASES");
    return rows.map((r) => r.Database);
  },
  async listTables(name, db) {
    const [rows] = await getPool$3(name).query(
      `SELECT TABLE_NAME, TABLE_ROWS, ENGINE, TABLE_COMMENT, CREATE_TIME, TABLE_TYPE
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED')
       ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r) => {
      const type = String(r.TABLE_TYPE ?? "");
      const cmt = String(r.TABLE_COMMENT ?? "");
      const comment = type === "SYSTEM VERSIONED" ? cmt ? `${cmt} [系统版本化]` : "[系统版本化]" : cmt;
      return {
        name: r.TABLE_NAME,
        rows: Number(r.TABLE_ROWS ?? 0),
        engine: r.ENGINE ?? "",
        comment,
        createdAt: r.CREATE_TIME ? String(r.CREATE_TIME) : ""
      };
    });
  },
  async listViews(name, db) {
    const [rows] = await getPool$3(name).query(
      `SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
      [db]
    );
    return rows.map((r) => r.TABLE_NAME);
  },
  async listFunctions(name, db) {
    const [rows] = await getPool$3(name).query(
      `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES
       WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME`,
      [db]
    );
    const functions = [];
    const procedures = [];
    rows.forEach((r) => {
      const n = r.ROUTINE_NAME;
      if (r.ROUTINE_TYPE === "FUNCTION") functions.push(n);
      else procedures.push(n);
    });
    return { functions, procedures };
  },
  async getTableColumns(name, db, table) {
    const [rows] = await getPool$3(name).query(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_COMMENT,
              COLUMN_DEFAULT, EXTRA, CHARACTER_SET_NAME, COLLATION_NAME, ORDINAL_POSITION
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [db, table]
    );
    return rows.map((r) => {
      const colType = String(r.COLUMN_TYPE ?? "").toLowerCase();
      const extra = String(r.EXTRA ?? "").toLowerCase();
      return {
        name: r.COLUMN_NAME,
        type: r.COLUMN_TYPE,
        nullable: r.IS_NULLABLE === "YES",
        pk: r.COLUMN_KEY === "PRI",
        comment: r.COLUMN_COMMENT ?? "",
        defaultValue: r.COLUMN_DEFAULT === null ? null : String(r.COLUMN_DEFAULT),
        autoIncrement: extra.includes("auto_increment"),
        unsigned: / unsigned/.test(colType) || colType.endsWith("unsigned"),
        zerofill: /zerofill/.test(colType),
        // MariaDB 的虚拟列 EXTRA 形如 'VIRTUAL GENERATED' / 'PERSISTENT GENERATED' / 'STORED GENERATED'
        virtual: /virtual generated|persistent generated|stored generated/.test(extra),
        charset: r.CHARACTER_SET_NAME ? String(r.CHARACTER_SET_NAME) : null,
        collation: r.COLLATION_NAME ? String(r.COLLATION_NAME) : null
      };
    });
  },
  async getTableIndexes(name, db, table) {
    const [rows] = await getPool$3(name).query(
      `SHOW INDEX FROM ${ident(db)}.${ident(table)}`
    );
    const grouped = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const keyName = String(r.Key_name);
      const colName = String(r.Column_name);
      const indexType = String(r.Index_type ?? "BTREE");
      const nonUnique = Number(r.Non_unique ?? 1) === 1;
      const comment = String(r.Index_comment ?? "");
      let g = grouped.get(keyName);
      if (!g) {
        g = { name: keyName, type: indexType, method: indexType, unique: !nonUnique, columns: [], comment };
        grouped.set(keyName, g);
      }
      g.columns.push(colName);
    }
    const out = Array.from(grouped.values());
    out.sort((a, b) => {
      if (a.name === "PRIMARY") return -1;
      if (b.name === "PRIMARY") return 1;
      return a.name.localeCompare(b.name);
    });
    return out;
  },
  async getTableForeignKeys(name, db, table) {
    const [rows] = await getPool$3(name).query(
      `SELECT k.CONSTRAINT_NAME, k.COLUMN_NAME, k.REFERENCED_TABLE_SCHEMA,
              k.REFERENCED_TABLE_NAME, k.REFERENCED_COLUMN_NAME, k.ORDINAL_POSITION,
              r.UPDATE_RULE, r.DELETE_RULE
       FROM information_schema.KEY_COLUMN_USAGE k
       LEFT JOIN information_schema.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [db, table]
    );
    const grouped = /* @__PURE__ */ new Map();
    for (const r of rows) {
      const cname = String(r.CONSTRAINT_NAME);
      let g = grouped.get(cname);
      if (!g) {
        g = {
          name: cname,
          columns: [],
          referencedSchema: r.REFERENCED_TABLE_SCHEMA ? String(r.REFERENCED_TABLE_SCHEMA) : void 0,
          referencedTable: String(r.REFERENCED_TABLE_NAME),
          referencedColumns: [],
          onUpdate: r.UPDATE_RULE ? String(r.UPDATE_RULE) : void 0,
          onDelete: r.DELETE_RULE ? String(r.DELETE_RULE) : void 0
        };
        grouped.set(cname, g);
      }
      g.columns.push(String(r.COLUMN_NAME));
      g.referencedColumns.push(String(r.REFERENCED_COLUMN_NAME));
    }
    return Array.from(grouped.values());
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const pool = getPool$3(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const [cnt] = await pool.query(`SELECT COUNT(*) AS c FROM ${ident(db)}.${ident(table)}`);
    const total = Number(((_a = cnt[0]) == null ? void 0 : _a.c) ?? 0);
    const [data] = await pool.query(
      `SELECT * FROM ${ident(db)}.${ident(table)} LIMIT ? OFFSET ?`,
      [pageSize, offset]
    );
    return { rows: data.map(serializeRow), total };
  },
  async getAllTableData(name, db, table) {
    const [rows] = await getPool$3(name).query(`SELECT * FROM ${ident(db)}.${ident(table)}`);
    return rows.map(serializeRow);
  },
  async execute(name, sql2, db) {
    const pool = getPool$3(name);
    try {
      const conn = await pool.getConnection();
      if (db) await conn.query(`USE ${ident(db)}`);
      const [result, fields] = await conn.query(sql2);
      conn.release();
      if (Array.isArray(result)) {
        return { rows: result.map(serializeRow), columns: (fields == null ? void 0 : fields.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: result.affectedRows ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeCancellable(name, sql2, db, queryId) {
    var _a;
    const pool = getPool$3(name);
    const conn = await pool.getConnection();
    try {
      const [idRows] = await conn.query("SELECT CONNECTION_ID() AS id");
      const connId = Number(((_a = idRows[0]) == null ? void 0 : _a.id) ?? 0);
      runningQueries$7.set(queryId, { conn, connId });
      if (db) await conn.query(`USE ${ident(db)}`);
      const [result, fields] = await conn.query(sql2);
      if (Array.isArray(result)) {
        return { rows: result.map(serializeRow), columns: (fields == null ? void 0 : fields.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: result.affectedRows ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    } finally {
      runningQueries$7.delete(queryId);
      try {
        conn.release();
      } catch {
      }
    }
  },
  async cancelQuery(name, queryId) {
    const entry = runningQueries$7.get(queryId);
    if (!entry) return { ok: false, error: "没有匹配的运行中查询" };
    try {
      const pool = getPool$3(name);
      await pool.query(`KILL QUERY ${entry.connId}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    const pool = getPool$3(name);
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    const conn = await pool.getConnection();
    try {
      if (db) await conn.query(`USE ${ident(db)}`);
      for (const stmt of stmts) {
        try {
          const [r] = await conn.query(stmt);
          if (Array.isArray(r)) results.push({ sql: stmt, ok: true, rowCount: r.length });
          else results.push({ sql: stmt, ok: true, affectedRows: r.affectedRows ?? 0 });
          totalOk++;
        } catch (e) {
          results.push({ sql: stmt, ok: false, error: (e == null ? void 0 : e.message) ?? String(e) });
          totalFail++;
        }
      }
    } finally {
      conn.release();
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    const [rows] = await getPool$3(name).query(`SHOW CREATE TABLE ${ident(db)}.${ident(table)}`);
    if (!rows[0]) throw new Error(`表 ${db}.${table} 不存在`);
    return String(rows[0]["Create Table"] ?? rows[0]["Create View"] ?? "");
  },
  async createDatabase(name, db, charset = "utf8mb4", collation = "utf8mb4_general_ci") {
    try {
      await getPool$3(name).query(`CREATE DATABASE ${ident(db)} DEFAULT CHARACTER SET ${charset} COLLATE ${collation}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getPool$3(name).query(`DROP DATABASE ${ident(db)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      await getPool$3(name).query(`DROP TABLE ${ident(db)}.${ident(table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await getPool$3(name).query(`TRUNCATE TABLE ${ident(db)}.${ident(table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    const now = (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19);
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (MariaDB)`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET NAMES utf8mb4;`);
    lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
    lines.push(``);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${ident(t.name)};`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ";");
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => ident(c)).join(",");
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((c) => escapeSqlValue(r[c])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO ${ident(t.name)} (${colList}) VALUES
${values};`);
          }
          lines.push(``);
        }
      }
    }
    try {
      const seqs = await this.listSequences(name, db);
      for (const s of seqs) {
        lines.push(`-- ----- Sequence: ${s.name} -----`);
        if (opts.addDropTable) lines.push(`DROP SEQUENCE IF EXISTS ${ident(s.name)};`);
        if (opts.includeStructure) {
          const ddl = await this.getObjectDDL(name, db, "SEQUENCE", s.name);
          if (ddl && !ddl.startsWith("--")) lines.push(ddl);
        }
        lines.push(``);
      }
    } catch {
    }
    lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const pool = getPool$3(name);
    const conn = await pool.getConnection();
    try {
      if (mode === "replace") await conn.query(`TRUNCATE TABLE ${ident(db)}.${ident(table)}`);
      const verb = mode === "copy" ? "INSERT IGNORE" : mode === "update" ? "REPLACE" : "INSERT";
      const colList = columns.map((c) => ident(c)).join(",");
      const placeholders = "(" + columns.map(() => "?").join(",") + ")";
      let total = 0;
      for (let i = 0; i < rows.length; i += 1e3) {
        const chunk = rows.slice(i, i + 1e3);
        const sql2 = `${verb} INTO ${ident(db)}.${ident(table)} (${colList}) VALUES ${chunk.map(() => placeholders).join(",")}`;
        const params = [];
        for (const r of chunk) for (const c of columns) params.push(r[c] === void 0 ? null : r[c]);
        const [result] = await conn.query(sql2, params);
        total += result.affectedRows ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const pool = getPool$3(name);
      const setCols = Object.keys(changes);
      const setPart = setCols.map((c) => `${ident(c)} = ?`).join(", ");
      const wherePart = pkColumns.map((c) => `${ident(c)} = ?`).join(" AND ");
      const sql2 = `UPDATE ${ident(db)}.${ident(table)} SET ${setPart} WHERE ${wherePart} LIMIT 1`;
      const params = [...setCols.map((c) => changes[c]), ...pkColumns.map((c) => pkValues[c])];
      const [r] = await pool.query(sql2, params);
      return { ok: true, affectedRows: r.affectedRows ?? 0 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    const pool = getPool$3(name);
    const conn = await pool.getConnection();
    try {
      let total = 0;
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const sql2 = `DELETE FROM ${ident(db)}.${ident(table)} WHERE ${ident(col)} IN (${vals.map(() => "?").join(",")})`;
        const [r] = await conn.query(sql2, vals);
        total = r.affectedRows ?? 0;
      } else {
        const wherePart = pkColumns.map((c) => `${ident(c)} = ?`).join(" AND ");
        const sql2 = `DELETE FROM ${ident(db)}.${ident(table)} WHERE ${wherePart} LIMIT 1`;
        for (const pkv of pkValuesList) {
          const [r] = await conn.query(sql2, pkColumns.map((c) => pkv[c]));
          total += r.affectedRows ?? 0;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const pool = getPool$3(name);
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const colList = cols.map((c) => ident(c)).join(",");
      const placeholders = cols.map(() => "?").join(",");
      const sql2 = `INSERT INTO ${ident(db)}.${ident(table)} (${colList}) VALUES (${placeholders})`;
      const [r] = await pool.query(sql2, cols.map((c) => row[c]));
      return {
        ok: true,
        affectedRows: r.affectedRows ?? 0,
        insertedId: r.insertId ?? void 0
      };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase(name, db, charset, collation) {
    try {
      const cs = charset || "utf8mb4";
      const co = collation || "utf8mb4_general_ci";
      await getPool$3(name).query(`ALTER DATABASE ${ident(db)} CHARACTER SET ${cs} COLLATE ${co}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const pool = getPool$3(name);
    const conn = await pool.getConnection();
    try {
      await conn.query(`CREATE TABLE ${ident(db)}.${ident(newTable)} LIKE ${ident(db)}.${ident(srcTable)}`);
      if (includeData) {
        await conn.query(`INSERT INTO ${ident(db)}.${ident(newTable)} SELECT * FROM ${ident(db)}.${ident(srcTable)}`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    } finally {
      conn.release();
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      await getPool$3(name).query(`RENAME TABLE ${ident(db)}.${ident(oldName)} TO ${ident(db)}.${ident(newName)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    try {
      const verb = { analyze: "ANALYZE", optimize: "OPTIMIZE", check: "CHECK", repair: "REPAIR" }[op];
      const [rows] = await getPool$3(name).query(`${verb} TABLE ${ident(db)}.${ident(table)}`);
      const lines = rows.map((r) => `${r.Op ?? op}: ${r.Msg_type ?? ""} - ${r.Msg_text ?? ""}`);
      return { ok: true, output: lines.join("\n") };
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    const pool = getPool$3(name);
    if (opts.searchObjectNames) {
      const [t] = await pool.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      t.forEach((r) => objects.push({ type: "table", name: r.TABLE_NAME, table: r.TABLE_NAME }));
      const [c] = await pool.query(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_NAME LIKE ?`,
        [db, `%${keyword}%`]
      );
      c.forEach((r) => objects.push({ type: "column", name: r.COLUMN_NAME, table: r.TABLE_NAME, column: r.COLUMN_NAME }));
    }
    if (opts.searchData) {
      const [cols] = await pool.query(
        `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND DATA_TYPE IN ('char','varchar','text','tinytext','mediumtext','longtext')`,
        [db]
      );
      const op = opts.caseSensitive ? "LIKE BINARY" : "LIKE";
      for (const c of cols) {
        const t = c.TABLE_NAME;
        const cn = c.COLUMN_NAME;
        try {
          const [r] = await pool.query(
            `SELECT ${ident(cn)} AS v FROM ${ident(db)}.${ident(t)} WHERE ${ident(cn)} ${op} ? LIMIT 50`,
            [`%${keyword}%`]
          );
          r.forEach((row) => rows.push({ table: t, column: cn, value: String(row.v ?? "").slice(0, 200) }));
        } catch {
        }
      }
    }
    return { objects, rows };
  },
  // ===== 会话 / 进程 =====
  async listSessions(name) {
    const [rows] = await getPool$3(name).query(`SHOW FULL PROCESSLIST`);
    return rows.map((r) => ({
      id: r.Id,
      user: r.User ?? "",
      host: r.Host ?? "",
      db: r.db ?? "",
      command: r.Command ?? "",
      state: r.State ?? "",
      durationSec: Number(r.Time ?? 0),
      sql: r.Info ? String(r.Info) : ""
    }));
  },
  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: "无效的会话 ID" };
      await getPool$3(name).query(`KILL ${id}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 监控：变量 + 状态 =====
  async serverStats(name) {
    const pool = getPool$3(name);
    const [varRows] = await pool.query("SHOW GLOBAL VARIABLES");
    const [statRows] = await pool.query("SHOW GLOBAL STATUS");
    const variables = varRows.map((r) => ({
      name: String(r.Variable_name ?? ""),
      value: r.Value === null || r.Value === void 0 ? "" : String(r.Value),
      group: groupForMariaDb(String(r.Variable_name ?? ""))
    }));
    const status = statRows.map((r) => ({
      name: String(r.Variable_name ?? ""),
      value: r.Value === null || r.Value === void 0 ? "" : String(r.Value),
      group: groupForMariaDb(String(r.Variable_name ?? ""))
    }));
    return { variables, status };
  },
  // ===== 用户管理 =====
  async listUsers(name) {
    const pool = getPool$3(name);
    try {
      const [rows] = await pool.query(
        `SELECT User AS user, Host AS host, plugin,
                password_expired AS expires, account_locked AS locked
         FROM mysql.user
         ORDER BY User, Host`
      );
      return rows.map((r) => ({
        user: String(r.user ?? ""),
        host: String(r.host ?? ""),
        plugin: String(r.plugin ?? ""),
        expires: String(r.expires ?? "N"),
        locked: r.locked === "Y" || r.locked === 1 || r.locked === true
      }));
    } catch {
      const [rows] = await pool.query(
        `SELECT User AS user, Host AS host FROM mysql.user ORDER BY User, Host`
      );
      return rows.map((r) => ({
        user: String(r.user ?? ""),
        host: String(r.host ?? "")
      }));
    }
  },
  async createUser(name, opts) {
    const pool = getPool$3(name);
    try {
      const u = userExpr(opts.user, opts.host);
      const auth = opts.plugin && opts.password ? ` IDENTIFIED WITH ${ident(opts.plugin)} BY ${quoteSqlString(opts.password)}` : opts.plugin ? ` IDENTIFIED VIA ${ident(opts.plugin)}` : opts.password ? ` IDENTIFIED BY ${quoteSqlString(opts.password)}` : "";
      await pool.query(`CREATE USER ${u}${auth}`);
      if (opts.superuser) {
        await pool.query(`GRANT ALL PRIVILEGES ON *.* TO ${u} WITH GRANT OPTION`);
      } else if (opts.defaultDb) {
        await pool.query(`GRANT ALL PRIVILEGES ON ${ident(opts.defaultDb)}.* TO ${u}`);
      }
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user, host) {
    try {
      await getPool$3(name).query(`DROP USER ${userExpr(user, host)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password, host) {
    try {
      const pool = getPool$3(name);
      const u = userExpr(user, host);
      await pool.query(`ALTER USER ${u} IDENTIFIED BY ${quoteSqlString(password)}`);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      try {
        const pool = getPool$3(name);
        const u = userExpr(user, host);
        await pool.query(`SET PASSWORD FOR ${u} = PASSWORD(${quoteSqlString(password)})`);
        await pool.query(`FLUSH PRIVILEGES`);
        return { ok: true };
      } catch (e2) {
        return { ok: false, error: (e2 == null ? void 0 : e2.message) ?? (e == null ? void 0 : e.message) ?? String(e) };
      }
    }
  },
  async setUserLocked(name, user, locked, host) {
    try {
      const u = userExpr(user, host);
      await getPool$3(name).query(`ALTER USER ${u} ACCOUNT ${locked ? "LOCK" : "UNLOCK"}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user, host) {
    const pool = getPool$3(name);
    const u = userExpr(user, host);
    try {
      const [rows] = await pool.query(`SHOW GRANTS FOR ${u}`);
      return rows.map((r) => {
        const k = Object.keys(r)[0];
        return String(r[k] ?? "");
      }).filter(Boolean);
    } catch (e) {
      if (/no such grant|no privileges/i.test((e == null ? void 0 : e.message) ?? "")) return [];
      throw e;
    }
  },
  async grantPrivileges(name, change) {
    try {
      const sql2 = buildGrantStmt(change, "GRANT");
      const pool = getPool$3(name);
      await pool.query(sql2);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const sql2 = buildGrantStmt(change, "REVOKE");
      const pool = getPool$3(name);
      await pool.query(sql2);
      await pool.query(`FLUSH PRIVILEGES`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 触发器 =====
  async listTriggers(name, db, table) {
    const pool = getPool$3(name);
    const params = [db];
    let where = `TRIGGER_SCHEMA = ?`;
    if (table) {
      where += ` AND EVENT_OBJECT_TABLE = ?`;
      params.push(table);
    }
    const [rows] = await pool.query(
      `SELECT TRIGGER_NAME, EVENT_OBJECT_SCHEMA, EVENT_OBJECT_TABLE,
              ACTION_TIMING, EVENT_MANIPULATION, ACTION_STATEMENT
       FROM information_schema.TRIGGERS
       WHERE ${where}
       ORDER BY TRIGGER_NAME`,
      params
    );
    return rows.map((r) => ({
      name: String(r.TRIGGER_NAME ?? ""),
      table: String(r.EVENT_OBJECT_TABLE ?? ""),
      timing: String(r.ACTION_TIMING ?? ""),
      event: String(r.EVENT_MANIPULATION ?? ""),
      body: r.ACTION_STATEMENT ? String(r.ACTION_STATEMENT) : "",
      enabled: true
    }));
  },
  async setTriggerEnabled() {
    return { ok: false, error: "MariaDB 不支持启用 / 禁用触发器，需重建该触发器" };
  },
  async dropTrigger(name, db, trigger) {
    try {
      await getPool$3(name).query(`DROP TRIGGER IF EXISTS ${ident(db)}.${ident(trigger)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 表分区 =====
  async listPartitions(name, db, table) {
    const [rows] = await getPool$3(name).query(
      `SELECT PARTITION_NAME, PARTITION_METHOD, SUBPARTITION_METHOD,
              PARTITION_EXPRESSION, PARTITION_DESCRIPTION,
              TABLE_ROWS, TABLESPACE_NAME
       FROM information_schema.PARTITIONS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         AND PARTITION_NAME IS NOT NULL
       ORDER BY PARTITION_ORDINAL_POSITION`,
      [db, table]
    );
    return rows.map((r) => ({
      name: String(r.PARTITION_NAME ?? ""),
      partitionType: String(r.PARTITION_METHOD ?? ""),
      highValue: r.PARTITION_DESCRIPTION ? String(r.PARTITION_DESCRIPTION) : "",
      rows: Number(r.TABLE_ROWS ?? 0),
      tablespace: r.TABLESPACE_NAME ? String(r.TABLESPACE_NAME) : ""
    }));
  },
  // ===== 序列（MariaDB 10.3+ 独有） =====
  async listSequences(name, db) {
    const pool = getPool$3(name);
    const [rows] = await pool.query(
      `SELECT TABLE_NAME, TABLE_COMMENT
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'SEQUENCE'
       ORDER BY TABLE_NAME`,
      [db]
    );
    if (rows.length === 0) return [];
    const result = [];
    for (const r of rows) {
      const seqName = String(r.TABLE_NAME);
      try {
        const [seqRows] = await pool.query(
          `SELECT * FROM ${ident(db)}.${ident(seqName)}`
        );
        const sr = seqRows[0] ?? {};
        result.push({
          name: seqName,
          lastValue: sr.next_not_cached_value !== void 0 ? Number(sr.next_not_cached_value) : null,
          minValue: sr.minimum_value !== void 0 ? Number(sr.minimum_value) : null,
          maxValue: sr.maximum_value !== void 0 ? Number(sr.maximum_value) : null,
          incrementBy: sr.increment !== void 0 ? Number(sr.increment) : 1,
          cycleFlag: !!sr.cycle_option && Number(sr.cycle_option) !== 0,
          cacheSize: sr.cache_size !== void 0 ? Number(sr.cache_size) : 0,
          comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : ""
        });
      } catch {
        result.push({ name: seqName, comment: r.TABLE_COMMENT ? String(r.TABLE_COMMENT) : "" });
      }
    }
    return result;
  },
  async createSequence(name, db, seq, opts = {}) {
    try {
      const pool = getPool$3(name);
      const parts = [`CREATE SEQUENCE ${ident(db)}.${ident(seq)}`];
      if (opts.startWith != null) parts.push(`START WITH ${Number(opts.startWith)}`);
      if (opts.incrementBy != null) parts.push(`INCREMENT BY ${Number(opts.incrementBy)}`);
      if (opts.minValue != null) parts.push(`MINVALUE ${Number(opts.minValue)}`);
      if (opts.maxValue != null) parts.push(`MAXVALUE ${Number(opts.maxValue)}`);
      if (opts.cache != null) parts.push(`CACHE ${Number(opts.cache)}`);
      if (opts.cycle != null) parts.push(opts.cycle ? "CYCLE" : "NOCYCLE");
      await pool.query(parts.join(" "));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropSequence(name, db, seq) {
    try {
      await getPool$3(name).query(`DROP SEQUENCE IF EXISTS ${ident(db)}.${ident(seq)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 通用对象 DDL 反查 =====
  async getObjectDDL(name, db, kind, objName) {
    const pool = getPool$3(name);
    switch (kind) {
      case "TABLE": {
        return this.getCreateTableDDL(name, db, objName);
      }
      case "VIEW": {
        const [rows] = await pool.query(
          `SHOW CREATE VIEW ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`视图 ${db}.${objName} 不存在`);
        return String(rows[0]["Create View"] ?? "") + ";";
      }
      case "TRIGGER": {
        const [rows] = await pool.query(
          `SHOW CREATE TRIGGER ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`触发器 ${db}.${objName} 不存在`);
        const k = Object.keys(rows[0]).find((k2) => /SQL Original Statement|Create Trigger|Statement/i.test(k2));
        return k ? String(rows[0][k] ?? "") + ";" : `-- 未能解析触发器 ${objName}`;
      }
      case "FUNCTION": {
        const [rows] = await pool.query(
          `SHOW CREATE FUNCTION ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`函数 ${db}.${objName} 不存在`);
        return String(rows[0]["Create Function"] ?? "") + ";";
      }
      case "PROCEDURE": {
        const [rows] = await pool.query(
          `SHOW CREATE PROCEDURE ${ident(db)}.${ident(objName)}`
        );
        if (!rows[0]) throw new Error(`存储过程 ${db}.${objName} 不存在`);
        return String(rows[0]["Create Procedure"] ?? "") + ";";
      }
      case "SEQUENCE": {
        try {
          const [rows] = await pool.query(
            `SHOW CREATE SEQUENCE ${ident(db)}.${ident(objName)}`
          );
          if (!rows[0]) return `-- 序列 ${objName} 不存在`;
          const k = Object.keys(rows[0]).find((k2) => /Create Table|Create Sequence/i.test(k2));
          return k ? String(rows[0][k] ?? "") + ";" : `-- 未能解析序列 ${objName}`;
        } catch (e) {
          return `-- 当前 MariaDB 版本不支持 SEQUENCE 对象（需要 10.3+）：${(e == null ? void 0 : e.message) ?? ""}`;
        }
      }
      case "PACKAGE":
      case "PACKAGE_BODY": {
        try {
          const verb = kind === "PACKAGE" ? "PACKAGE" : "PACKAGE BODY";
          const [rows] = await pool.query(
            `SHOW CREATE ${verb} ${ident(db)}.${ident(objName)}`
          );
          if (!rows[0]) return `-- ${kind} ${objName} 不存在`;
          const k = Object.keys(rows[0]).find((k2) => /Create Package/i.test(k2));
          return k ? String(rows[0][k] ?? "") + ";" : `-- 未能解析 ${kind} ${objName}`;
        } catch (e) {
          return `-- 当前 MariaDB 不支持 ${kind} 对象（需要 10.3+ 且开启 sql_mode=ORACLE）：${(e == null ? void 0 : e.message) ?? ""}`;
        }
      }
      case "MATERIALIZED_VIEW":
        return `-- MariaDB 不支持物化视图`;
      case "SYNONYM":
        return `-- MariaDB 不支持同义词`;
      default:
        return `-- 不识别的对象类型: ${kind}`;
    }
  }
};
async function closeAllMariaDb() {
  for (const [n, p] of pools$3.entries()) {
    try {
      await p.end();
    } catch {
    }
    pools$3.delete(n);
  }
}
const pools$2 = /* @__PURE__ */ new Map();
const runningQueries$6 = /* @__PURE__ */ new Map();
function getPool$2(name) {
  const p = pools$2.get(name);
  if (!p) throw new Error(`连接 "${name}" 未打开`);
  return p;
}
const dbPools$1 = /* @__PURE__ */ new Map();
function makePool(cfg, dbName) {
  const ssl = buildTlsOptions(cfg.ssl, cfg.host);
  return new pg.Pool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: dbName ?? cfg.database ?? "postgres",
    max: 5,
    connectionTimeoutMillis: 5e3,
    ssl: ssl ?? void 0
  });
}
const configs$4 = /* @__PURE__ */ new Map();
async function getDbPool$1(connName, dbName) {
  const key = `${connName}::${dbName}`;
  let p = dbPools$1.get(key);
  if (p) return p;
  const cfg = configs$4.get(connName);
  if (!cfg) throw new Error(`连接 "${connName}" 未打开`);
  p = makePool(cfg, dbName);
  const c = await p.connect();
  await c.query("SELECT 1");
  c.release();
  dbPools$1.set(key, p);
  return p;
}
function pgIdent(s) {
  if (typeof s !== "string" || s.length === 0) {
    throw new Error("PG 标识符不能为空");
  }
  if (s.length > 63) {
    throw new Error(`PG 标识符过长 (>63): ${s.slice(0, 60)}...`);
  }
  if (/[\x00-\x1F]/.test(s)) {
    throw new Error("PG 标识符包含控制字符");
  }
  return '"' + s.replace(/"/g, '""') + '"';
}
function pgQuote(s) {
  if (s === null || s === void 0) return "NULL";
  if (typeof s === "number" || typeof s === "boolean") return String(s);
  return `'${String(s).replace(/'/g, "''")}'`;
}
function splitFqn$1(table) {
  const idx = table.indexOf(".");
  if (idx > 0) return { schema: table.slice(0, idx), tname: table.slice(idx + 1) };
  return { schema: "public", tname: table };
}
function fqn(table) {
  const { schema, tname } = splitFqn$1(table);
  return `${pgIdent(schema)}.${pgIdent(tname)}`;
}
function displayName$1(schema, name) {
  return schema === "public" ? name : `${schema}.${name}`;
}
const PostgresDriver = {
  type: "PostgreSQL",
  async test(cfg) {
    const p = makePool(cfg);
    try {
      const c = await p.connect();
      await c.query("SELECT 1");
      c.release();
      await p.end();
      return { ok: true };
    } catch (e) {
      try {
        await p.end();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (pools$2.has(cfg.name)) return { ok: true };
    try {
      const p = makePool(cfg);
      const c = await p.connect();
      await c.query("SELECT 1");
      c.release();
      pools$2.set(cfg.name, p);
      configs$4.set(cfg.name, cfg);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const p = pools$2.get(name);
    if (p) {
      try {
        await p.end();
      } catch {
      }
      pools$2.delete(name);
    }
    for (const [k, dp] of Array.from(dbPools$1.entries())) {
      if (k.startsWith(`${name}::`)) {
        try {
          await dp.end();
        } catch {
        }
        dbPools$1.delete(k);
      }
    }
    configs$4.delete(name);
    for (const [qid, _info] of Array.from(runningQueries$6.entries())) {
      runningQueries$6.delete(qid);
    }
  },
  async listDatabases(name) {
    const r = await getPool$2(name).query(
      `SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`
    );
    return r.rows.map((row) => row.datname);
  },
  async listTables(name, db) {
    const p = await getDbPool$1(name, db);
    const r = await p.query(
      `SELECT t.tablename, t.schemaname,
              COALESCE(s.n_live_tup, 0)::bigint AS n_live_tup,
              obj_description((quote_ident(t.schemaname) || '.' || quote_ident(t.tablename))::regclass) AS comment,
              c.reltuples::bigint AS reltuples
       FROM pg_tables t
       LEFT JOIN pg_stat_user_tables s ON s.schemaname = t.schemaname AND s.relname = t.tablename
       LEFT JOIN pg_class c ON c.relname = t.tablename
                            AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = t.schemaname)
       WHERE t.schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY t.schemaname, t.tablename`
    );
    return r.rows.map((row) => ({
      name: displayName$1(row.schemaname, row.tablename),
      // 优先 n_live_tup（实际行数），回退 reltuples（估算）
      rows: Number(row.n_live_tup ?? row.reltuples ?? 0),
      engine: "",
      comment: row.comment ?? "",
      createdAt: ""
    }));
  },
  async listViews(name, db) {
    const p = await getDbPool$1(name, db);
    const r = await p.query(
      `SELECT viewname, schemaname FROM pg_views
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY schemaname, viewname`
    );
    return r.rows.map((row) => displayName$1(row.schemaname, row.viewname));
  },
  async listFunctions(name, db) {
    const p = await getDbPool$1(name, db);
    const r = await p.query(
      `SELECT p.proname, p.prokind, n.nspname
       FROM pg_proc p
       JOIN pg_namespace n ON p.pronamespace = n.oid
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY n.nspname, p.proname`
    );
    const functions = [];
    const procedures = [];
    r.rows.forEach((row) => {
      const n = displayName$1(row.nspname, row.proname);
      if (row.prokind === "p") procedures.push(n);
      else functions.push(n);
    });
    return { functions, procedures };
  },
  async getTableColumns(name, db, table) {
    const p = await getDbPool$1(name, db);
    const { schema, tname } = splitFqn$1(table);
    const r = await p.query(
      `WITH pk AS (
         SELECT a.attname AS column_name
         FROM pg_index i
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
         WHERE i.indrelid = (quote_ident($1) || '.' || quote_ident($2))::regclass
           AND i.indisprimary
       )
       SELECT c.column_name, c.data_type, c.character_maximum_length,
              c.numeric_precision, c.numeric_scale,
              c.is_nullable, c.column_default,
              CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_pk,
              col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) AS column_comment,
              c.udt_name,
              CASE WHEN c.column_default LIKE 'nextval%' THEN true ELSE false END AS is_serial,
              c.is_generated,
              c.collation_name
       FROM information_schema.columns c
       LEFT JOIN pk ON pk.column_name = c.column_name
       WHERE c.table_schema = $1 AND c.table_name = $2
       ORDER BY c.ordinal_position`,
      [schema, tname]
    );
    return r.rows.map((row) => {
      let typeStr = String(row.data_type ?? "");
      if (typeStr === "character varying" && row.character_maximum_length) {
        typeStr = `varchar(${row.character_maximum_length})`;
      } else if (typeStr === "character" && row.character_maximum_length) {
        typeStr = `char(${row.character_maximum_length})`;
      } else if (typeStr === "numeric" && row.numeric_precision) {
        typeStr = row.numeric_scale != null ? `numeric(${row.numeric_precision},${row.numeric_scale})` : `numeric(${row.numeric_precision})`;
      } else if (typeStr === "USER-DEFINED" && row.udt_name) {
        typeStr = String(row.udt_name);
      } else if (typeStr === "ARRAY" && row.udt_name) {
        const base = String(row.udt_name).replace(/^_/, "");
        typeStr = `${base}[]`;
      }
      return {
        name: row.column_name,
        type: typeStr,
        nullable: row.is_nullable === "YES",
        pk: !!row.is_pk,
        comment: row.column_comment ?? "",
        defaultValue: row.column_default,
        autoIncrement: !!row.is_serial,
        virtual: row.is_generated && row.is_generated !== "NEVER",
        collation: row.collation_name ?? null
      };
    });
  },
  async getTableIndexes(name, db, table) {
    const p = await getDbPool$1(name, db);
    const { schema, tname } = splitFqn$1(table);
    const r = await p.query(
      `SELECT i.relname AS index_name,
              am.amname AS method,
              ix.indisunique AS is_unique,
              ix.indisprimary AS is_primary,
              array_agg(a.attname ORDER BY array_position(ix.indkey::int[], a.attnum::int)) AS cols,
              obj_description(i.oid, 'pg_class') AS comment
       FROM pg_index ix
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_am am ON am.oid = i.relam
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
       WHERE n.nspname = $1 AND t.relname = $2
       GROUP BY i.relname, am.amname, ix.indisunique, ix.indisprimary, i.oid
       ORDER BY ix.indisprimary DESC, i.relname`,
      [schema, tname]
    );
    return r.rows.map((row) => ({
      name: row.index_name,
      type: row.is_primary ? "PRIMARY" : (row.method ?? "btree").toUpperCase(),
      method: row.method,
      unique: !!row.is_unique,
      columns: Array.isArray(row.cols) ? row.cols.map(String) : [],
      comment: row.comment ?? ""
    }));
  },
  async getTableForeignKeys(name, db, table) {
    const p = await getDbPool$1(name, db);
    const { schema, tname } = splitFqn$1(table);
    const r = await p.query(
      `SELECT con.conname AS name,
              array_agg(att.attname ORDER BY u.attposition) AS local_cols,
              ref_n.nspname AS ref_schema,
              ref_c.relname AS ref_table,
              array_agg(ref_att.attname ORDER BY u.attposition) AS ref_cols,
              CASE con.confupdtype
                WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                WHEN 'd' THEN 'SET DEFAULT' END AS on_update,
              CASE con.confdeltype
                WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT'
                WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL'
                WHEN 'd' THEN 'SET DEFAULT' END AS on_delete
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class ref_c ON ref_c.oid = con.confrelid
       JOIN pg_namespace ref_n ON ref_n.oid = ref_c.relnamespace
       JOIN unnest(con.conkey) WITH ORDINALITY AS u(attnum, attposition) ON true
       JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = u.attnum
       JOIN pg_attribute ref_att ON ref_att.attrelid = con.confrelid
                                AND ref_att.attnum = con.confkey[u.attposition]
       WHERE con.contype = 'f' AND n.nspname = $1 AND c.relname = $2
       GROUP BY con.conname, ref_n.nspname, ref_c.relname, con.confupdtype, con.confdeltype
       ORDER BY con.conname`,
      [schema, tname]
    );
    return r.rows.map((row) => ({
      name: row.name,
      columns: Array.isArray(row.local_cols) ? row.local_cols.map(String) : [],
      referencedSchema: row.ref_schema,
      referencedTable: row.ref_table,
      referencedColumns: Array.isArray(row.ref_cols) ? row.ref_cols.map(String) : [],
      onUpdate: row.on_update ?? void 0,
      onDelete: row.on_delete ?? void 0
    }));
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const p = await getDbPool$1(name, db);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await p.query(`SELECT COUNT(*)::text AS c FROM ${fqn(table)}`);
    const total = Number(((_a = cnt.rows[0]) == null ? void 0 : _a.c) ?? 0);
    const safePageSize = Math.min(Math.max(1, pageSize), 1e6);
    const data = await p.query(`SELECT * FROM ${fqn(table)} LIMIT $1 OFFSET $2`, [safePageSize, offset]);
    return { rows: data.rows.map(serializeRow), total };
  },
  async getAllTableData(name, db, table) {
    const p = await getDbPool$1(name, db);
    const r = await p.query(`SELECT * FROM ${fqn(table)}`);
    return r.rows.map(serializeRow);
  },
  async execute(name, sql2, db) {
    var _a, _b;
    const p = db ? await getDbPool$1(name, db) : getPool$2(name);
    try {
      const r = await p.query(sql2);
      const last = Array.isArray(r) ? r[r.length - 1] : r;
      if (Array.isArray(last.rows) && last.rows.length > 0) {
        return {
          rows: last.rows.map(serializeRow),
          columns: ((_a = last.fields) == null ? void 0 : _a.map((f) => f.name)) ?? []
        };
      }
      if (last.command === "SELECT") {
        return { rows: [], columns: ((_b = last.fields) == null ? void 0 : _b.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: last.rowCount ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeCancellable(name, sql2, db, queryId) {
    var _a, _b, _c;
    const p = db ? await getDbPool$1(name, db) : getPool$2(name);
    const client = await p.connect();
    try {
      const pidR = await client.query("SELECT pg_backend_pid() AS pid");
      const pid = Number(((_a = pidR.rows[0]) == null ? void 0 : _a.pid) ?? 0);
      runningQueries$6.set(queryId, { client, pid });
      const r = await client.query(sql2);
      if (Array.isArray(r.rows) && r.rows.length > 0) {
        return { rows: r.rows.map(serializeRow), columns: ((_b = r.fields) == null ? void 0 : _b.map((f) => f.name)) ?? [] };
      }
      if (r.command === "SELECT") {
        return { rows: [], columns: ((_c = r.fields) == null ? void 0 : _c.map((f) => f.name)) ?? [] };
      }
      return { affectedRows: r.rowCount ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    } finally {
      runningQueries$6.delete(queryId);
      try {
        client.release();
      } catch {
      }
    }
  },
  async cancelQuery(name, queryId) {
    var _a;
    const entry = runningQueries$6.get(queryId);
    if (!entry) return { ok: false, error: "没有匹配的运行中查询" };
    try {
      const p = getPool$2(name);
      const r = await p.query(`SELECT pg_cancel_backend($1) AS ok`, [entry.pid]);
      if (!((_a = r.rows[0]) == null ? void 0 : _a.ok)) {
        await p.query(`SELECT pg_terminate_backend($1)`, [entry.pid]);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    const p = db ? await getDbPool$1(name, db) : getPool$2(name);
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    const c = await p.connect();
    try {
      for (const stmt of stmts) {
        try {
          const r = await c.query(stmt);
          if (Array.isArray(r.rows) && r.rows.length > 0) {
            results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
          } else {
            results.push({ sql: stmt, ok: true, affectedRows: r.rowCount ?? 0 });
          }
          totalOk++;
        } catch (e) {
          results.push({ sql: stmt, ok: false, error: e == null ? void 0 : e.message });
          totalFail++;
        }
      }
    } finally {
      c.release();
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    var _a;
    const cols = await this.getTableColumns(name, db, table);
    const indexes = await this.getTableIndexes(name, db, table) ?? [];
    const fks = await this.getTableForeignKeys(name, db, table) ?? [];
    const { schema, tname } = splitFqn$1(table);
    const colDefs = cols.map((c) => {
      let line = `  ${pgIdent(c.name)} ${c.type}`;
      if (c.collation) line += ` COLLATE "${c.collation}"`;
      if (!c.nullable) line += " NOT NULL";
      if (c.defaultValue !== null && c.defaultValue !== void 0 && String(c.defaultValue) !== "") {
        line += ` DEFAULT ${c.defaultValue}`;
      }
      return line;
    });
    const pks = cols.filter((c) => c.pk).map((c) => pgIdent(c.name));
    if (pks.length > 0) {
      colDefs.push(`  PRIMARY KEY (${pks.join(", ")})`);
    }
    for (const fk of fks) {
      const refSchema = fk.referencedSchema ? `${pgIdent(fk.referencedSchema)}.` : "";
      colDefs.push(
        `  CONSTRAINT ${pgIdent(fk.name)} FOREIGN KEY (${fk.columns.map(pgIdent).join(", ")}) REFERENCES ${refSchema}${pgIdent(fk.referencedTable)} (${fk.referencedColumns.map(pgIdent).join(", ")})` + (fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : "") + (fk.onDelete ? ` ON DELETE ${fk.onDelete}` : "")
      );
    }
    let ddl = `CREATE TABLE ${pgIdent(schema)}.${pgIdent(tname)} (
${colDefs.join(",\n")}
);`;
    for (const c of cols) {
      if (c.comment) {
        ddl += `
COMMENT ON COLUMN ${pgIdent(schema)}.${pgIdent(tname)}.${pgIdent(c.name)} IS ${pgQuote(c.comment)};`;
      }
    }
    try {
      const p = await getDbPool$1(name, db);
      const cmt = await p.query(
        `SELECT obj_description((quote_ident($1) || '.' || quote_ident($2))::regclass) AS comment`,
        [schema, tname]
      );
      if ((_a = cmt.rows[0]) == null ? void 0 : _a.comment) {
        ddl += `
COMMENT ON TABLE ${pgIdent(schema)}.${pgIdent(tname)} IS ${pgQuote(cmt.rows[0].comment)};`;
      }
    } catch {
    }
    for (const idx of indexes) {
      if (idx.type === "PRIMARY") continue;
      const unique = idx.unique ? "UNIQUE " : "";
      const using = idx.method && idx.method.toLowerCase() !== "btree" ? ` USING ${idx.method}` : "";
      ddl += `
CREATE ${unique}INDEX ${pgIdent(idx.name)} ON ${pgIdent(schema)}.${pgIdent(tname)}${using} (${idx.columns.map(pgIdent).join(", ")});`;
    }
    return ddl;
  },
  async getObjectDDL(name, db, kind, objName) {
    var _a, _b, _c, _d, _e, _f;
    const p = await getDbPool$1(name, db);
    const { schema, tname } = splitFqn$1(objName);
    if (kind === "TABLE") {
      return this.getCreateTableDDL(name, db, objName);
    }
    if (kind === "VIEW") {
      const r = await p.query(
        `SELECT pg_get_viewdef(($1 || '.' || $2)::regclass, true) AS definition`,
        [pgIdent(schema), pgIdent(tname)]
      );
      const def = ((_b = (_a = r.rows[0]) == null ? void 0 : _a.definition) == null ? void 0 : _b.trim()) ?? "";
      return `CREATE OR REPLACE VIEW ${pgIdent(schema)}.${pgIdent(tname)} AS
${def};`;
    }
    if (kind === "MATERIALIZED_VIEW") {
      const r = await p.query(
        `SELECT pg_get_viewdef(($1 || '.' || $2)::regclass, true) AS definition`,
        [pgIdent(schema), pgIdent(tname)]
      );
      const def = ((_d = (_c = r.rows[0]) == null ? void 0 : _c.definition) == null ? void 0 : _d.trim()) ?? "";
      return `CREATE MATERIALIZED VIEW ${pgIdent(schema)}.${pgIdent(tname)} AS
${def};`;
    }
    if (kind === "FUNCTION" || kind === "PROCEDURE") {
      const r = await p.query(
        `SELECT pg_get_functiondef(p.oid) AS definition
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = $1 AND p.proname = $2 LIMIT 1`,
        [schema, tname]
      );
      return ((_e = r.rows[0]) == null ? void 0 : _e.definition) ?? `-- 找不到 ${kind} ${objName}`;
    }
    if (kind === "SEQUENCE") {
      const r = await p.query(
        `SELECT s.seqstart AS start_value, s.seqincrement AS increment_by,
                s.seqmin AS min_value, s.seqmax AS max_value,
                s.seqcache AS cache_size, s.seqcycle AS cycle
         FROM pg_sequence s
         JOIN pg_class c ON c.oid = s.seqrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, tname]
      );
      const seq = r.rows[0];
      if (!seq) return `-- 序列 ${objName} 不存在`;
      return [
        `CREATE SEQUENCE ${pgIdent(schema)}.${pgIdent(tname)}`,
        `  START WITH ${seq.start_value}`,
        `  INCREMENT BY ${seq.increment_by}`,
        `  MINVALUE ${seq.min_value}`,
        `  MAXVALUE ${seq.max_value}`,
        `  CACHE ${seq.cache_size}`,
        seq.cycle ? "  CYCLE" : "  NO CYCLE",
        ";"
      ].join("\n");
    }
    if (kind === "TRIGGER") {
      const r = await p.query(
        `SELECT pg_get_triggerdef(t.oid, true) AS definition
         FROM pg_trigger t
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [tname]
      );
      return ((_f = r.rows[0]) == null ? void 0 : _f.definition) ? r.rows[0].definition + ";" : `-- 触发器 ${objName} 不存在`;
    }
    return `-- 暂不支持 ${kind} 的 DDL 反查`;
  },
  async createDatabase(name, db, charset, collation) {
    try {
      const parts = [`CREATE DATABASE ${pgIdent(db)}`];
      if (charset) parts.push(`ENCODING ${pgQuote(charset)}`);
      if (collation) {
        parts.push(`LC_COLLATE ${pgQuote(collation)}`);
        parts.push(`LC_CTYPE ${pgQuote(collation)}`);
        parts.push(`TEMPLATE template0`);
      }
      await getPool$2(name).query(parts.join(" "));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      try {
        await getPool$2(name).query(
          `SELECT pg_terminate_backend(pid)
           FROM pg_stat_activity
           WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [db]
        );
      } catch {
      }
      const key = `${name}::${db}`;
      const p = dbPools$1.get(key);
      if (p) {
        try {
          await p.end();
        } catch {
        }
        dbPools$1.delete(key);
      }
      await getPool$2(name).query(`DROP DATABASE IF EXISTS ${pgIdent(db)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      const p = await getDbPool$1(name, db);
      await p.query(`DROP TABLE ${fqn(table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      const p = await getDbPool$1(name, db);
      await p.query(`TRUNCATE TABLE ${fqn(table)} RESTART IDENTITY CASCADE`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    const now = (/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19);
    lines.push(`-- Navicat PostgreSQL 导出`);
    lines.push(`-- Source: ${db}`);
    lines.push(`-- Generated: ${now}`);
    lines.push(``);
    lines.push(`SET statement_timeout = 0;`);
    lines.push(`SET client_encoding = 'UTF8';`);
    lines.push(`SET standard_conforming_strings = on;`);
    lines.push(``);
    if (opts.includeStructure) {
      try {
        const seqs = await this.listSequences(name, db);
        for (const s of seqs) {
          if (opts.addDropTable) lines.push(`DROP SEQUENCE IF EXISTS ${pgIdent(s.name)} CASCADE;`);
          const ddl = await this.getObjectDDL(name, db, "SEQUENCE", s.name);
          lines.push(ddl);
          lines.push(``);
        }
      } catch {
      }
    }
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${fqn(t.name)} CASCADE;`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl);
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map(pgIdent).join(", ");
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((c) => escapeSqlValue(r[c])).join(", ") + ")").join(",\n");
            lines.push(`INSERT INTO ${fqn(t.name)} (${colList}) VALUES
${values};`);
          }
          lines.push(``);
        }
      }
    }
    if (opts.includeStructure) {
      try {
        const views = await this.listViews(name, db);
        for (const v of views) {
          if (opts.addDropTable) lines.push(`DROP VIEW IF EXISTS ${fqn(v)} CASCADE;`);
          const ddl = await this.getObjectDDL(name, db, "VIEW", v);
          lines.push(ddl);
          lines.push(``);
        }
      } catch {
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const p = await getDbPool$1(name, db);
    const c = await p.connect();
    try {
      if (mode === "replace") await c.query(`TRUNCATE TABLE ${fqn(table)}`);
      const colList = columns.map(pgIdent).join(",");
      let conflictTarget = "";
      if (mode === "copy" || mode === "update") {
        const cols = await this.getTableColumns(name, db, table);
        const pkCols = cols.filter((c2) => c2.pk).map((c2) => pgIdent(c2.name));
        if (pkCols.length > 0) conflictTarget = `(${pkCols.join(",")})`;
      }
      const conflictClause = mode === "copy" && conflictTarget ? ` ON CONFLICT ${conflictTarget} DO NOTHING` : mode === "update" && conflictTarget ? ` ON CONFLICT ${conflictTarget} DO UPDATE SET ${columns.map((col) => `${pgIdent(col)} = EXCLUDED.${pgIdent(col)}`).join(",")}` : "";
      let total = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const placeholderRows = [];
        const params = [];
        let idx = 1;
        for (const row of chunk) {
          const phs = [];
          for (const col of columns) {
            phs.push(`$${idx++}`);
            params.push(row[col] === void 0 ? null : row[col]);
          }
          placeholderRows.push(`(${phs.join(",")})`);
        }
        const sql2 = `INSERT INTO ${fqn(table)} (${colList}) VALUES ${placeholderRows.join(",")}${conflictClause}`;
        const r = await c.query(sql2, params);
        total += r.rowCount ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    } finally {
      c.release();
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const p = await getDbPool$1(name, db);
      const setCols = Object.keys(changes);
      let idx = 1;
      const setPart = setCols.map((c) => `${pgIdent(c)} = $${idx++}`).join(", ");
      const wherePart = pkColumns.map((c) => `${pgIdent(c)} = $${idx++}`).join(" AND ");
      const sql2 = `UPDATE ${fqn(table)} SET ${setPart} WHERE ${wherePart}`;
      const params = [...setCols.map((c) => changes[c]), ...pkColumns.map((c) => pkValues[c])];
      const r = await p.query(sql2, params);
      return { ok: true, affectedRows: r.rowCount ?? 0 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const p = await getDbPool$1(name, db);
      let total = 0;
      if (pkColumns.length === 1) {
        const col = pkColumns[0];
        const vals = pkValuesList.map((v) => v[col]);
        const placeholders = vals.map((_, i) => `$${i + 1}`).join(",");
        const r = await p.query(`DELETE FROM ${fqn(table)} WHERE ${pgIdent(col)} IN (${placeholders})`, vals);
        total = r.rowCount ?? 0;
      } else {
        for (const pkv of pkValuesList) {
          let idx = 1;
          const wherePart = pkColumns.map((c) => `${pgIdent(c)} = $${idx++}`).join(" AND ");
          const r = await p.query(
            `DELETE FROM ${fqn(table)} WHERE ${wherePart}`,
            pkColumns.map((c) => pkv[c])
          );
          total += r.rowCount ?? 0;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const p = await getDbPool$1(name, db);
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const colList = cols.map(pgIdent).join(",");
      const placeholders = cols.map((_, i) => `$${i + 1}`).join(",");
      const sql2 = `INSERT INTO ${fqn(table)} (${colList}) VALUES (${placeholders}) RETURNING *`;
      const r = await p.query(sql2, cols.map((c) => row[c]));
      return {
        ok: true,
        affectedRows: r.rowCount ?? 0,
        // RETURNING * 拿到完整行，便于 UI 用主键回填
        insertedId: r.rows[0]
      };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase(_name, _db, _charset, _collation) {
    return { ok: false, error: "PostgreSQL 不支持修改库级字符集（需要重建库）" };
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const p = await getDbPool$1(name, db);
      const { schema } = splitFqn$1(srcTable);
      const dstFqn = `${pgIdent(schema)}.${pgIdent(newTable)}`;
      await p.query(`CREATE TABLE ${dstFqn} (LIKE ${fqn(srcTable)} INCLUDING ALL)`);
      if (includeData) {
        await p.query(`INSERT INTO ${dstFqn} SELECT * FROM ${fqn(srcTable)}`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      const p = await getDbPool$1(name, db);
      await p.query(`ALTER TABLE ${fqn(oldName)} RENAME TO ${pgIdent(newName)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    var _a;
    try {
      const p = await getDbPool$1(name, db);
      const t = fqn(table);
      const lines = [];
      if (op === "analyze") {
        await p.query(`ANALYZE ${t}`);
        lines.push(`ANALYZE ${t} 完成`);
        try {
          const r = await p.query(
            `SELECT n_live_tup, n_dead_tup, last_analyze, last_autoanalyze, last_vacuum, last_autovacuum
             FROM pg_stat_user_tables
             WHERE schemaname = $1 AND relname = $2`,
            [splitFqn$1(table).schema, splitFqn$1(table).tname]
          );
          const row = r.rows[0];
          if (row) {
            lines.push(`live tuples: ${row.n_live_tup ?? 0}, dead tuples: ${row.n_dead_tup ?? 0}`);
            if (row.last_analyze) lines.push(`last_analyze: ${row.last_analyze}`);
            if (row.last_vacuum) lines.push(`last_vacuum: ${row.last_vacuum}`);
          }
        } catch {
        }
      } else if (op === "optimize") {
        const c = await p.connect();
        try {
          await c.query("COMMIT");
          await c.query(`VACUUM (ANALYZE) ${t}`);
          lines.push(`VACUUM (ANALYZE) ${t} 完成`);
        } finally {
          c.release();
        }
      } else if (op === "check") {
        try {
          const idx = await p.query(
            `SELECT i.indexrelid::regclass AS idx
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = $1 AND c.relname = $2`,
            [splitFqn$1(table).schema, splitFqn$1(table).tname]
          );
          let checked = 0;
          for (const row of idx.rows) {
            try {
              await p.query(`SELECT bt_index_check($1::regclass)`, [String(row.idx)]);
              checked++;
            } catch (e) {
              if (/extension/i.test((e == null ? void 0 : e.message) ?? "")) {
                break;
              }
              lines.push(`index ${row.idx} 异常: ${(e == null ? void 0 : e.message) ?? e}`);
            }
          }
          if (checked > 0) lines.push(`已校验 ${checked} 个索引（amcheck.bt_index_check）`);
          else {
            const r = await p.query(`SELECT COUNT(*)::text AS c FROM ${t}`);
            lines.push(`SELECT COUNT(*) = ${((_a = r.rows[0]) == null ? void 0 : _a.c) ?? 0}（amcheck 未安装，做 sanity 检查）`);
          }
        } catch (e) {
          lines.push(`check 失败: ${(e == null ? void 0 : e.message) ?? e}`);
        }
      } else if (op === "repair") {
        await p.query(`REINDEX TABLE ${t}`);
        lines.push(`REINDEX TABLE ${t} 完成`);
      }
      return { ok: true, output: lines.join("\n") };
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    if (!keyword) return { objects, rows };
    const p = await getDbPool$1(name, db);
    const op = opts.caseSensitive ? "LIKE" : "ILIKE";
    const literal = `%${keyword}%`;
    if (opts.searchObjectNames) {
      try {
        const t = await p.query(
          `SELECT schemaname, tablename FROM pg_tables
           WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
             AND tablename ${op} $1`,
          [literal]
        );
        for (const r of t.rows) {
          objects.push({ type: "table", name: r.tablename, table: displayName$1(r.schemaname, r.tablename) });
        }
      } catch {
      }
      try {
        const c = await p.query(
          `SELECT c.table_schema, c.table_name, c.column_name
           FROM information_schema.columns c
           WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
             AND c.column_name ${op} $1`,
          [literal]
        );
        for (const r of c.rows) {
          objects.push({
            type: "column",
            name: r.column_name,
            table: displayName$1(r.table_schema, r.table_name),
            column: r.column_name
          });
        }
      } catch {
      }
      try {
        const v = await p.query(
          `SELECT schemaname, viewname FROM pg_views
           WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
             AND viewname ${op} $1`,
          [literal]
        );
        for (const r of v.rows) {
          objects.push({ type: "view", name: r.viewname, table: displayName$1(r.schemaname, r.viewname) });
        }
      } catch {
      }
      try {
        const f = await p.query(
          `SELECT n.nspname, p.proname FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
             AND p.proname ${op} $1`,
          [literal]
        );
        for (const r of f.rows) {
          objects.push({ type: "function", name: r.proname });
        }
      } catch {
      }
    }
    if (opts.searchData) {
      try {
        const cols = await p.query(
          `SELECT table_schema, table_name, column_name
           FROM information_schema.columns
           WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
             AND data_type IN ('character varying', 'character', 'text', 'json', 'jsonb', 'uuid', 'name')`
        );
        for (const c of cols.rows) {
          const t = `${pgIdent(c.table_schema)}.${pgIdent(c.table_name)}`;
          const col = pgIdent(c.column_name);
          const isJson = c.data_type === "json" || c.data_type === "jsonb";
          try {
            const r = await p.query(
              `SELECT ${col}::text AS v FROM ${t}
               WHERE ${isJson ? `${col}::text` : col} ${op} $1
               LIMIT 50`,
              [literal]
            );
            for (const row of r.rows) {
              rows.push({
                table: displayName$1(c.table_schema, c.table_name),
                column: c.column_name,
                value: String(row.v ?? "").slice(0, 200)
              });
            }
            if (rows.length >= 1e3) break;
          } catch {
          }
        }
      } catch {
      }
    }
    return { objects, rows };
  },
  // =========================================================================
  // 序列
  // =========================================================================
  async listSequences(name, db) {
    var _a;
    const p = await getDbPool$1(name, db);
    const r = await p.query(
      `SELECT n.nspname AS schema, c.relname AS name,
              s.seqstart AS start_value,
              s.seqincrement AS increment_by,
              s.seqmin AS min_value,
              s.seqmax AS max_value,
              s.seqcache AS cache_size,
              s.seqcycle AS cycle,
              obj_description(c.oid, 'pg_class') AS comment
       FROM pg_sequence s
       JOIN pg_class c ON c.oid = s.seqrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY n.nspname, c.relname`
    );
    const out = [];
    for (const row of r.rows) {
      let lastValue = null;
      try {
        const lv = await p.query(
          `SELECT last_value FROM ${pgIdent(row.schema)}.${pgIdent(row.name)}`
        );
        const v = (_a = lv.rows[0]) == null ? void 0 : _a.last_value;
        if (v != null) lastValue = Number(v);
      } catch {
      }
      out.push({
        name: displayName$1(row.schema, row.name),
        lastValue,
        minValue: row.min_value == null ? null : Number(row.min_value),
        maxValue: row.max_value == null ? null : Number(row.max_value),
        incrementBy: Number(row.increment_by ?? 1),
        cycleFlag: !!row.cycle,
        cacheSize: Number(row.cache_size ?? 1),
        comment: row.comment ?? ""
      });
    }
    return out;
  },
  async createSequence(name, db, seq, opts = {}) {
    try {
      const p = await getDbPool$1(name, db);
      const { schema, tname } = splitFqn$1(seq);
      const parts = [`CREATE SEQUENCE ${pgIdent(schema)}.${pgIdent(tname)}`];
      if (opts.startWith != null) parts.push(`START WITH ${opts.startWith}`);
      if (opts.incrementBy != null) parts.push(`INCREMENT BY ${opts.incrementBy}`);
      if (opts.minValue != null) parts.push(`MINVALUE ${opts.minValue}`);
      if (opts.maxValue != null) parts.push(`MAXVALUE ${opts.maxValue}`);
      if (opts.cache != null) parts.push(`CACHE ${opts.cache}`);
      if (opts.cycle) parts.push("CYCLE");
      await p.query(parts.join(" "));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropSequence(name, db, seq) {
    try {
      const p = await getDbPool$1(name, db);
      await p.query(`DROP SEQUENCE ${fqn(seq)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  // =========================================================================
  // 触发器
  // =========================================================================
  async listTriggers(name, db, table) {
    const p = await getDbPool$1(name, db);
    const params = [];
    let where = `NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog', 'information_schema')`;
    if (table) {
      const { schema, tname } = splitFqn$1(table);
      where += ` AND n.nspname = $1 AND c.relname = $2`;
      params.push(schema, tname);
    }
    const r = await p.query(
      `SELECT t.tgname AS name,
              n.nspname AS schema,
              c.relname AS table_name,
              CASE
                WHEN (t.tgtype & 2) = 2 THEN 'BEFORE'
                WHEN (t.tgtype & 64) = 64 THEN 'INSTEAD OF'
                ELSE 'AFTER' END AS timing,
              CASE
                WHEN (t.tgtype & 4) = 4 THEN 'INSERT'
                WHEN (t.tgtype & 8) = 8 THEN 'DELETE'
                WHEN (t.tgtype & 16) = 16 THEN 'UPDATE'
                WHEN (t.tgtype & 32) = 32 THEN 'TRUNCATE'
                ELSE 'OTHER' END AS event,
              pg_get_triggerdef(t.oid, true) AS body,
              t.tgenabled AS enabled
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE ${where}
       ORDER BY n.nspname, c.relname, t.tgname`,
      params
    );
    return r.rows.map((row) => ({
      name: row.name,
      table: displayName$1(row.schema, row.table_name),
      timing: row.timing,
      event: row.event,
      body: row.body,
      enabled: row.enabled === "O" || row.enabled === "A" || row.enabled === "R"
    }));
  },
  async setTriggerEnabled(name, db, trigger, enabled) {
    try {
      const p = await getDbPool$1(name, db);
      const r = await p.query(
        `SELECT n.nspname AS schema, c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [trigger]
      );
      if (!r.rows[0]) return { ok: false, error: `找不到触发器 ${trigger}` };
      const tbl = `${pgIdent(r.rows[0].schema)}.${pgIdent(r.rows[0].table_name)}`;
      await p.query(`ALTER TABLE ${tbl} ${enabled ? "ENABLE" : "DISABLE"} TRIGGER ${pgIdent(trigger)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTrigger(name, db, trigger) {
    try {
      const p = await getDbPool$1(name, db);
      const r = await p.query(
        `SELECT n.nspname AS schema, c.relname AS table_name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT t.tgisinternal AND t.tgname = $1
         LIMIT 1`,
        [trigger]
      );
      if (!r.rows[0]) return { ok: false, error: `找不到触发器 ${trigger}` };
      const tbl = `${pgIdent(r.rows[0].schema)}.${pgIdent(r.rows[0].table_name)}`;
      await p.query(`DROP TRIGGER ${pgIdent(trigger)} ON ${tbl}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  // =========================================================================
  // 物化视图
  // =========================================================================
  async listMaterializedViews(name, db) {
    const p = await getDbPool$1(name, db);
    const r = await p.query(
      `SELECT schemaname, matviewname AS name, definition,
              ispopulated,
              obj_description((quote_ident(schemaname) || '.' || quote_ident(matviewname))::regclass) AS comment
       FROM pg_matviews
       WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
       ORDER BY schemaname, matviewname`
    );
    return r.rows.map((row) => ({
      name: displayName$1(row.schemaname, row.name),
      refreshMode: "ON DEMAND",
      refreshMethod: row.ispopulated ? "COMPLETE" : "NOT POPULATED",
      query: row.definition ?? "",
      comment: row.comment ?? ""
    }));
  },
  async refreshMaterializedView(name, db, mv, method) {
    try {
      const p = await getDbPool$1(name, db);
      const concurrently = method === "FAST" ? "CONCURRENTLY " : "";
      await p.query(`REFRESH MATERIALIZED VIEW ${concurrently}${fqn(mv)}`);
      return { ok: true };
    } catch (e) {
      if (method === "FAST" && /unique index/i.test((e == null ? void 0 : e.message) ?? "")) {
        try {
          const p = await getDbPool$1(name, db);
          await p.query(`REFRESH MATERIALIZED VIEW ${fqn(mv)}`);
          return { ok: true };
        } catch (e2) {
          return { ok: false, error: e2 == null ? void 0 : e2.message };
        }
      }
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropMaterializedView(name, db, mv) {
    try {
      const p = await getDbPool$1(name, db);
      await p.query(`DROP MATERIALIZED VIEW ${fqn(mv)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  // =========================================================================
  // 分区表
  // =========================================================================
  async listPartitions(name, db, table) {
    var _a;
    const p = await getDbPool$1(name, db);
    const { schema, tname } = splitFqn$1(table);
    const isPart = await p.query(
      `SELECT pg_get_partkeydef((quote_ident($1) || '.' || quote_ident($2))::regclass) AS def`,
      [schema, tname]
    );
    const partDef = (_a = isPart.rows[0]) == null ? void 0 : _a.def;
    if (!partDef) return [];
    const partType = String(partDef).split(" ")[0];
    const r = await p.query(
      `SELECT child_n.nspname AS child_schema,
              child_c.relname AS child_name,
              pg_get_expr(child_c.relpartbound, child_c.oid) AS bound_expr,
              child_c.reltuples::bigint AS rows,
              ts.spcname AS tablespace
       FROM pg_inherits i
       JOIN pg_class child_c ON child_c.oid = i.inhrelid
       JOIN pg_namespace child_n ON child_n.oid = child_c.relnamespace
       JOIN pg_class parent_c ON parent_c.oid = i.inhparent
       JOIN pg_namespace parent_n ON parent_n.oid = parent_c.relnamespace
       LEFT JOIN pg_tablespace ts ON ts.oid = child_c.reltablespace
       WHERE parent_n.nspname = $1 AND parent_c.relname = $2
       ORDER BY child_c.relname`,
      [schema, tname]
    );
    return r.rows.map((row) => ({
      name: displayName$1(row.child_schema, row.child_name),
      partitionType: partType,
      highValue: row.bound_expr ?? "",
      rows: Number(row.rows ?? 0),
      tablespace: row.tablespace ?? void 0
    }));
  },
  // =========================================================================
  // 会话
  // =========================================================================
  async listSessions(name) {
    const p = getPool$2(name);
    const r = await p.query(
      `SELECT pid, usename, client_addr, datname, state, query,
              EXTRACT(EPOCH FROM (now() - backend_start))::int AS duration
       FROM pg_stat_activity
       WHERE pid <> pg_backend_pid()
       ORDER BY pid`
    );
    return r.rows.map((row) => ({
      id: row.pid,
      user: row.usename ?? "",
      host: row.client_addr ? String(row.client_addr) : "",
      db: row.datname ?? "",
      command: row.state ?? "",
      state: row.state ?? "",
      durationSec: Number(row.duration ?? 0),
      sql: row.query ?? ""
    }));
  },
  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: "无效的会话 PID" };
      const p = getPool$2(name);
      await p.query(`SELECT pg_terminate_backend($1)`, [id]);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // =========================================================================
  // 监控：变量 + 状态
  // =========================================================================
  async serverStats(name) {
    var _a, _b;
    const p = getPool$2(name);
    const settings = await p.query(
      `SELECT name, setting AS value, category FROM pg_settings ORDER BY category, name`
    );
    const variables = (settings.rows ?? []).map((r) => ({
      name: String(r.name ?? ""),
      value: r.value === null || r.value === void 0 ? "" : String(r.value),
      group: r.category ? String(r.category) : "General"
    }));
    const status = [];
    try {
      const dbStat = await p.query(
        `SELECT datname, numbackends, xact_commit, xact_rollback,
                blks_read, blks_hit, tup_returned, tup_fetched,
                tup_inserted, tup_updated, tup_deleted, conflicts, deadlocks
         FROM pg_stat_database WHERE datname IS NOT NULL
         ORDER BY datname`
      );
      for (const r of dbStat.rows ?? []) {
        const dbName = String(r.datname ?? "");
        for (const [k, v] of Object.entries(r)) {
          if (k === "datname") continue;
          status.push({ name: `${dbName}.${k}`, value: v == null ? "" : String(v), group: `Database: ${dbName}` });
        }
      }
    } catch {
    }
    try {
      const bg = await p.query(`SELECT * FROM pg_stat_bgwriter`);
      for (const r of bg.rows ?? []) {
        for (const [k, v] of Object.entries(r)) {
          status.push({ name: k, value: v == null ? "" : String(v), group: "BgWriter" });
        }
      }
    } catch {
    }
    try {
      const act = await p.query(
        `SELECT state, COUNT(*) AS c FROM pg_stat_activity GROUP BY state`
      );
      for (const r of act.rows ?? []) {
        status.push({ name: `activity.${r.state ?? "idle"}`, value: String(r.c ?? 0), group: "Activity" });
      }
    } catch {
    }
    try {
      const v = await p.query(`SELECT version() AS ver`);
      if ((_a = v.rows[0]) == null ? void 0 : _a.ver) status.push({ name: "version", value: v.rows[0].ver, group: "General" });
    } catch {
    }
    try {
      const u = await p.query(`SELECT to_char(now() - pg_postmaster_start_time(), 'DDDD" days "HH24:MI:SS') AS ts`);
      if ((_b = u.rows[0]) == null ? void 0 : _b.ts) status.push({ name: "uptime", value: String(u.rows[0].ts), group: "General" });
    } catch {
    }
    return { variables, status };
  },
  // =========================================================================
  // 用户 / 角色管理
  // =========================================================================
  async listUsers(name) {
    const p = getPool$2(name);
    const r = await p.query(
      `SELECT rolname AS user, rolcanlogin AS can_login, rolsuper AS superuser,
              rolvaliduntil AS expires, rolcreatedb AS createdb, rolcreaterole AS createrole
       FROM pg_roles ORDER BY rolname`
    );
    return (r.rows ?? []).map((row) => ({
      user: String(row.user ?? ""),
      plugin: row.can_login ? "LOGIN" : "NOLOGIN",
      expires: row.expires ? new Date(row.expires).toISOString() : "",
      superuser: !!row.superuser,
      // PostgreSQL 没有 host / locked 概念
      locked: false,
      comment: [
        row.superuser ? "SUPERUSER" : "",
        row.createdb ? "CREATEDB" : "",
        row.createrole ? "CREATEROLE" : ""
      ].filter(Boolean).join(", ")
    }));
  },
  async createUser(name, opts) {
    const p = getPool$2(name);
    try {
      const ident2 = pgIdent(opts.user);
      const parts = [];
      parts.push(`CREATE ROLE ${ident2}`);
      const attrs = ["LOGIN"];
      if (opts.superuser) attrs.push("SUPERUSER", "CREATEDB", "CREATEROLE");
      else attrs.push("CREATEDB");
      if (opts.password) attrs.push(`PASSWORD ${pgQuote(opts.password)}`);
      parts.push(attrs.join(" "));
      await p.query(parts.join(" "));
      if (opts.defaultDb) {
        await p.query(`GRANT ALL ON DATABASE ${pgIdent(opts.defaultDb)} TO ${ident2}`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      const p = getPool$2(name);
      try {
        await p.query(`REASSIGN OWNED BY ${pgIdent(user)} TO CURRENT_USER`);
      } catch {
      }
      try {
        await p.query(`DROP OWNED BY ${pgIdent(user)} CASCADE`);
      } catch {
      }
      await p.query(`DROP ROLE ${pgIdent(user)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      await getPool$2(name).query(`ALTER ROLE ${pgIdent(user)} PASSWORD ${pgQuote(password)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    try {
      await getPool$2(name).query(`ALTER ROLE ${pgIdent(user)} ${locked ? "NOLOGIN" : "LOGIN"}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    var _a;
    const p = getPool$2(name);
    const out = [];
    try {
      const r1 = await p.query(
        `SELECT datname FROM pg_database
         WHERE has_database_privilege($1, datname, 'CONNECT')
           AND NOT datistemplate
         ORDER BY datname`,
        [user]
      );
      for (const r of r1.rows ?? []) {
        out.push(`CONNECT ON DATABASE ${r.datname}`);
      }
    } catch {
    }
    try {
      const r2 = await p.query(
        `SELECT privilege_type, table_schema, table_name
         FROM information_schema.role_table_grants
         WHERE grantee = $1
           AND table_schema NOT IN ('pg_catalog', 'information_schema')
         ORDER BY table_schema, table_name, privilege_type`,
        [user]
      );
      for (const r of r2.rows ?? []) {
        const row = r;
        out.push(`${row.privilege_type} ON ${row.table_schema}.${row.table_name}`);
      }
    } catch {
    }
    try {
      const r3 = await p.query(
        `SELECT rolname FROM pg_roles
         WHERE oid IN (
           SELECT roleid FROM pg_auth_members
           WHERE member = (SELECT oid FROM pg_roles WHERE rolname = $1)
         )`,
        [user]
      );
      for (const r of r3.rows ?? []) {
        out.push(`MEMBER OF ROLE ${r.rolname}`);
      }
    } catch {
    }
    try {
      const r4 = await p.query(`SELECT rolsuper FROM pg_roles WHERE rolname = $1`, [user]);
      if ((_a = r4.rows[0]) == null ? void 0 : _a.rolsuper) out.push("SUPERUSER");
    } catch {
    }
    return out;
  },
  async grantPrivileges(name, change) {
    try {
      const sql2 = pgGrantStmt(change, "GRANT");
      await getPool$2(name).query(sql2);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const sql2 = pgGrantStmt(change, "REVOKE");
      await getPool$2(name).query(sql2);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function pgGrantStmt(change, op) {
  const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
  if (!privs) throw new Error("权限列表为空");
  let target;
  if (change.table) {
    const { schema, tname } = splitFqn$1(change.table);
    target = `TABLE ${pgIdent(schema)}.${pgIdent(tname)}`;
  } else if (change.db) {
    target = `DATABASE ${pgIdent(change.db)}`;
  } else {
    target = "DATABASE postgres";
  }
  const userIdent = pgIdent(change.user);
  if (op === "GRANT") {
    const grantOpt = change.withGrantOption ? " WITH GRANT OPTION" : "";
    return `GRANT ${privs} ON ${target} TO ${userIdent}${grantOpt}`;
  }
  return `REVOKE ${change.withGrantOption ? "GRANT OPTION FOR " : ""}${privs} ON ${target} FROM ${userIdent}`;
}
async function closeAllPostgres() {
  for (const [n, p] of pools$2.entries()) {
    try {
      await p.end();
    } catch {
    }
    pools$2.delete(n);
  }
  for (const [k, p] of dbPools$1.entries()) {
    try {
      await p.end();
    } catch {
    }
    dbPools$1.delete(k);
  }
  configs$4.clear();
  runningQueries$6.clear();
}
function buildSearchInDatabase(driver) {
  return async (name, db, keyword, options = {}) => {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    if (!keyword || typeof keyword !== "string") {
      return { objects, rows };
    }
    const kwLower = keyword.toLowerCase();
    if (opts.searchObjectNames) {
      try {
        const tables = await driver.listTables(name, db);
        for (const t of tables) {
          if (!(t == null ? void 0 : t.name)) continue;
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : kwLower;
          if (hay.includes(needle)) {
            objects.push({ type: "table", name: t.name, table: t.name });
          }
        }
      } catch {
      }
    }
    if (opts.searchData) {
      try {
        const tables = await driver.listTables(name, db);
        const literal = quoteStringLiteral(keyword);
        const likeOp = opts.caseSensitive ? "LIKE" : ilikeOp(driver.type);
        for (const t of tables) {
          if (!(t == null ? void 0 : t.name)) continue;
          try {
            const cols = await driver.getTableColumns(name, db, t.name);
            const stringCols = cols.filter(
              (c) => /char|text|string|varchar|clob/i.test(c.type ?? "")
            );
            for (const col of stringCols) {
              if (!isSafeIdentifier(t.name) || !isSafeIdentifier(col.name)) continue;
              const tableQ = quoteIdent$1(driver.type, t.name);
              const colQ = quoteIdent$1(driver.type, col.name);
              const sql2 = buildSearchSelect(driver.type, tableQ, colQ, likeOp, literal, 50);
              const r = await driver.execute(name, sql2, db);
              if (r.rows) {
                r.rows.forEach((row) => {
                  rows.push({
                    table: t.name,
                    column: col.name,
                    value: String(row.v ?? "").slice(0, 200)
                  });
                });
              }
            }
          } catch {
          }
        }
      } catch {
      }
    }
    return { objects, rows };
  };
}
function quoteIdent$1(type, name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("标识符不能为空");
  }
  if (!isSafeIdentifier(name)) {
    throw new Error(`非法标识符: ${truncate(name, 60)}`);
  }
  switch (type) {
    case "MySQL":
    case "MariaDB":
    case "ClickHouse":
      return "`" + name.replace(/`/g, "``") + "`";
    case "SQL Server":
      return "[" + name.replace(/]/g, "]]") + "]";
    case "PostgreSQL":
    case "SQLite":
    case "Oracle":
    case "Cassandra":
    default:
      return '"' + name.replace(/"/g, '""') + '"';
  }
}
function isSafeIdentifier(s) {
  if (typeof s !== "string") return false;
  if (s.length === 0 || s.length > 128) return false;
  if (/[\x00-\x1F`\"\[\]';]/.test(s)) return false;
  if (s.includes("--") || s.includes("/*") || s.includes("*/")) return false;
  return true;
}
function quoteStringLiteral(value) {
  const s = String(value ?? "");
  const escaped = s.replace(/\\/g, "\\\\").replace(/'/g, "''").replace(/\r?\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/\x00/g, "\\0");
  return `'%${escaped}%'`;
}
function ilikeOp(type) {
  switch (type) {
    case "PostgreSQL":
      return "ILIKE";
    case "MySQL":
    case "MariaDB":
      return "LIKE";
    case "SQL Server":
      return "LIKE";
    default:
      return "LIKE";
  }
}
function buildSearchSelect(type, tableQ, colQ, likeOp, literal, n) {
  const safeN = Math.max(1, Math.floor(Number.isFinite(n) ? n : 50));
  switch (type) {
    case "SQL Server":
      return `SELECT TOP ${safeN} ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal}`;
    case "Oracle":
      return `SELECT ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal} FETCH FIRST ${safeN} ROWS ONLY`;
    case "Cassandra":
    case "MySQL":
    case "MariaDB":
    case "PostgreSQL":
    case "SQLite":
    case "ClickHouse":
    default:
      return `SELECT ${colQ} AS v FROM ${tableQ} WHERE ${colQ} ${likeOp} ${literal} LIMIT ${safeN}`;
  }
}
function truncate(s, n) {
  if (s.length <= n) return s;
  return s.slice(0, n) + "...";
}
const conns$1 = /* @__PURE__ */ new Map();
const configs$3 = /* @__PURE__ */ new Map();
const runningQueries$5 = /* @__PURE__ */ new Map();
let SQL = null;
async function getSqlJs() {
  if (SQL) return SQL;
  SQL = await initSqlJs({
    locateFile: (file) => {
      const candidates = [];
      try {
        const distDir = path__namespace.dirname(require.resolve("sql.js/package.json"));
        candidates.push(path__namespace.join(distDir, "dist", file));
      } catch {
      }
      candidates.push(path__namespace.join(process.cwd(), "node_modules", "sql.js", "dist", file));
      let dir = __dirname;
      for (let i = 0; i < 6; i++) {
        const p = path__namespace.join(dir, "node_modules", "sql.js", "dist", file);
        candidates.push(p);
        const parent = path__namespace.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      try {
        const resourcesPath = process.resourcesPath;
        if (resourcesPath) {
          candidates.push(path__namespace.join(resourcesPath, "app.asar.unpacked", "node_modules", "sql.js", "dist", file));
        }
      } catch {
      }
      for (const c of candidates) {
        if (fs__namespace.existsSync(c)) return c;
      }
      return file;
    }
  });
  return SQL;
}
function getConn(name) {
  const c = conns$1.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}
function flush(c) {
  if (!c.dirty) return;
  const data = c.db.export();
  const tmp = c.filePath + ".tmp";
  fs__namespace.writeFileSync(tmp, Buffer.from(data));
  try {
    fs__namespace.renameSync(tmp, c.filePath);
  } catch {
    fs__namespace.writeFileSync(c.filePath, Buffer.from(data));
    try {
      fs__namespace.unlinkSync(tmp);
    } catch {
    }
  }
  c.dirty = false;
}
function isSafeIdent(s) {
  if (typeof s !== "string" || s.length === 0 || s.length > 256) return false;
  if (/[\x00-\x1F]/.test(s)) return false;
  if (/["\\;]/.test(s)) return false;
  if (s.includes("--") || s.includes("/*") || s.includes("*/")) return false;
  return true;
}
function quoteIdent(name) {
  if (!isSafeIdent(name)) {
    throw new Error(`非法 SQLite 标识符: ${String(name).slice(0, 60)}`);
  }
  return '"' + name.replace(/"/g, '""') + '"';
}
function quoteFqn(db, table) {
  if (table.includes(".")) {
    const [schema, t] = table.split(".", 2);
    return `${quoteIdent(schema)}.${quoteIdent(t)}`;
  }
  if (db && db !== "main" && db !== "" && db !== "_main") {
    return `${quoteIdent(db)}.${quoteIdent(table)}`;
  }
  return quoteIdent(table);
}
function strLit(s) {
  return "'" + String(s ?? "").replace(/'/g, "''") + "'";
}
function isReadOnlyStmt(sql2) {
  const u = sql2.trim().replace(/^\s*--[^\n]*\n/g, "").toUpperCase();
  return u.startsWith("SELECT") || u.startsWith("PRAGMA") || u.startsWith("WITH") || u.startsWith("EXPLAIN") || u.startsWith("VALUES");
}
function execOne(c, sql2) {
  const r = c.db.exec(sql2);
  if (r.length === 0) return null;
  return { columns: r[0].columns, values: r[0].values };
}
function rowsAsObjects(c, sql2) {
  const r = execOne(c, sql2);
  if (!r) return [];
  return r.values.map((row) => {
    const o = {};
    r.columns.forEach((cn, i) => {
      o[cn] = row[i];
    });
    return o;
  });
}
function pkColumnsOf(c, schema, table) {
  const sql2 = `PRAGMA "${schema}".table_info(${strLit(table)})`;
  const rows = rowsAsObjects(c, sql2);
  return rows.filter((r) => Number(r.pk ?? 0) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map((r) => String(r.name));
}
const SqliteDriver = {
  type: "SQLite",
  async test(cfg) {
    try {
      if (!cfg.host) return { ok: false, error: "SQLite 连接需要在主机字段填写数据库文件路径" };
      const sql2 = await getSqlJs();
      let db;
      if (fs__namespace.existsSync(cfg.host)) {
        const buf = fs__namespace.readFileSync(cfg.host);
        db = new sql2.Database(new Uint8Array(buf));
      } else {
        db = new sql2.Database();
      }
      try {
        db.exec("SELECT 1");
      } finally {
        db.close();
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (conns$1.has(cfg.name)) return { ok: true };
    try {
      if (!cfg.host) return { ok: false, error: "需要 SQLite 文件路径（写在主机字段）" };
      const dir = path__namespace.dirname(cfg.host);
      if (dir && !fs__namespace.existsSync(dir)) {
        try {
          fs__namespace.mkdirSync(dir, { recursive: true });
        } catch {
        }
      }
      const sql2 = await getSqlJs();
      const newlyCreated = !fs__namespace.existsSync(cfg.host);
      const db = newlyCreated ? new sql2.Database() : new sql2.Database(new Uint8Array(fs__namespace.readFileSync(cfg.host)));
      db.exec("SELECT 1");
      try {
        db.exec("PRAGMA foreign_keys = ON");
      } catch {
      }
      const conn = {
        db,
        filePath: cfg.host,
        dirty: newlyCreated,
        attached: /* @__PURE__ */ new Map([["main", cfg.host]])
      };
      conns$1.set(cfg.name, conn);
      configs$3.set(cfg.name, cfg);
      if (newlyCreated) flush(conn);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const c = conns$1.get(name);
    if (c) {
      try {
        flush(c);
        c.db.close();
      } catch {
      }
      conns$1.delete(name);
    }
    configs$3.delete(name);
    for (const [qid, info] of Array.from(runningQueries$5.entries())) {
      if (info.connName === name) runningQueries$5.delete(qid);
    }
  },
  // ===== 库 / 对象列举 =====
  async listDatabases(name) {
    const c = getConn(name);
    const r = execOne(c, "PRAGMA database_list");
    if (!r) return ["main"];
    const idxName = r.columns.indexOf("name");
    const idxFile = r.columns.indexOf("file");
    const out = [];
    for (const row of r.values) {
      const dbName = String(row[idxName] ?? "");
      if (dbName) out.push(dbName);
      if (idxFile >= 0) {
        c.attached.set(dbName, String(row[idxFile] ?? ""));
      }
    }
    return out.length > 0 ? out : ["main"];
  },
  async listTables(name, db) {
    var _a, _b;
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    const r = execOne(
      c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`
    );
    if (!r) return [];
    const result = [];
    for (const row of r.values) {
      const tname = String(row[0]);
      const ddl = String(row[1] ?? "");
      let count = 0;
      try {
        const cr = c.db.exec(`SELECT COUNT(*) FROM ${quoteFqn(schema, tname)}`);
        count = Number(((_b = (_a = cr[0]) == null ? void 0 : _a.values[0]) == null ? void 0 : _b[0]) ?? 0);
      } catch {
      }
      let engine = "SQLite · table";
      if (/\bVIRTUAL TABLE\b/i.test(ddl)) engine = "SQLite · virtual";
      else if (/WITHOUT\s+ROWID/i.test(ddl)) engine = "SQLite · without rowid";
      else if (/\bSTRICT\b/i.test(ddl)) engine = "SQLite · strict";
      result.push({
        name: tname,
        rows: count,
        engine,
        comment: "",
        createdAt: ""
      });
    }
    return result;
  },
  async listViews(name, db) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    const r = execOne(c, `SELECT name FROM "${schema}".sqlite_master WHERE type='view' ORDER BY name`);
    if (!r) return [];
    return r.values.map((row) => String(row[0]));
  },
  async listFunctions() {
    return { functions: [], procedures: [] };
  },
  async getTableColumns(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    if (!isSafeIdent(table)) throw new Error(`非法表名: ${table}`);
    let useXinfo = true;
    let r = execOne(c, `PRAGMA "${schema}".table_xinfo(${strLit(table)})`);
    if (!r) {
      useXinfo = false;
      r = execOne(c, `PRAGMA "${schema}".table_info(${strLit(table)})`);
    }
    if (!r) return [];
    const ix = (k) => r.columns.indexOf(k);
    const cols = [];
    for (const row of r.values) {
      const hidden = useXinfo ? Number(row[ix("hidden")] ?? 0) : 0;
      const virtual = hidden === 2 || hidden === 3;
      cols.push({
        name: String(row[ix("name")]),
        type: String(row[ix("type")] ?? ""),
        nullable: Number(row[ix("notnull")] ?? 0) === 0,
        pk: Number(row[ix("pk")] ?? 0) > 0,
        comment: hidden === 1 ? "隐藏列" : virtual ? "虚拟列" : "",
        defaultValue: row[ix("dflt_value")] === null ? null : String(row[ix("dflt_value")]),
        virtual
      });
    }
    return cols;
  },
  async getTableIndexes(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return [];
    const list = execOne(c, `PRAGMA "${schema}".index_list(${strLit(table)})`);
    if (!list) return [];
    const ix = (k) => list.columns.indexOf(k);
    const out = [];
    for (const row of list.values) {
      const idxName = String(row[ix("name")]);
      const unique = Number(row[ix("unique")] ?? 0) === 1;
      const origin = ix("origin") >= 0 ? String(row[ix("origin")] ?? "") : "c";
      const colsR = execOne(c, `PRAGMA "${schema}".index_info(${strLit(idxName)})`);
      const cols = [];
      if (colsR) {
        const ic = (k) => colsR.columns.indexOf(k);
        for (const r2 of colsR.values) {
          const cName = r2[ic("name")];
          if (cName != null) cols.push(String(cName));
        }
      }
      let comment = "";
      if (origin === "pk") comment = "PRIMARY KEY";
      else if (origin === "u") comment = "UNIQUE constraint";
      else if (origin === "c") comment = "CREATE INDEX";
      out.push({
        name: idxName,
        type: "BTREE",
        method: "BTREE",
        columns: cols,
        unique,
        comment
      });
    }
    return out;
  },
  async getTableForeignKeys(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return [];
    const r = execOne(c, `PRAGMA "${schema}".foreign_key_list(${strLit(table)})`);
    if (!r) return [];
    const ix = (k) => r.columns.indexOf(k);
    const grouped = /* @__PURE__ */ new Map();
    for (const row of r.values) {
      const id = Number(row[ix("id")] ?? 0);
      Number(row[ix("seq")] ?? 0);
      const cur = grouped.get(id) ?? {
        name: `fk_${table}_${id}`,
        columns: [],
        referencedTable: String(row[ix("table")] ?? ""),
        referencedColumns: [],
        onUpdate: String(row[ix("on_update")] ?? ""),
        onDelete: String(row[ix("on_delete")] ?? "")
      };
      cur.columns.push(String(row[ix("from")] ?? ""));
      cur.referencedColumns.push(String(row[ix("to")] ?? ""));
      grouped.set(id, cur);
    }
    return Array.from(grouped.values());
  },
  // ===== 数据查阅 =====
  async getTableData(name, db, table, page, pageSize) {
    var _a, _b;
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      throw new Error("非法标识符");
    }
    const offset = Math.max(0, (page - 1) * pageSize);
    const fqn2 = quoteFqn(schema, table);
    const cnt = c.db.exec(`SELECT COUNT(*) FROM ${fqn2}`);
    const total = Number(((_b = (_a = cnt[0]) == null ? void 0 : _a.values[0]) == null ? void 0 : _b[0]) ?? 0);
    const r = c.db.exec(`SELECT * FROM ${fqn2} LIMIT ${Math.max(1, pageSize | 0)} OFFSET ${offset | 0}`);
    if (r.length === 0) return { rows: [], total };
    const cols = r[0].columns;
    const rows = r[0].values.map((row) => {
      const o = {};
      cols.forEach((cn, i) => {
        o[cn] = row[i];
      });
      return serializeRow(o);
    });
    return { rows, total };
  },
  async getAllTableData(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      throw new Error("非法标识符");
    }
    const r = c.db.exec(`SELECT * FROM ${quoteFqn(schema, table)}`);
    if (r.length === 0) return [];
    const cols = r[0].columns;
    return r[0].values.map((row) => {
      const o = {};
      cols.forEach((cn, i) => {
        o[cn] = row[i];
      });
      return serializeRow(o);
    });
  },
  // ===== 执行 / 脚本 =====
  async execute(name, sql2, _db) {
    return runOne(getConn(name), sql2);
  },
  async executeScript(name, sql2, _db) {
    var _a;
    const c = getConn(name);
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    let needFlush = false;
    for (const stmt of stmts) {
      const r = runOne(c, stmt, false);
      if (r.error) {
        results.push({ sql: stmt, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({
          sql: stmt,
          ok: true,
          rowCount: (_a = r.rows) == null ? void 0 : _a.length,
          affectedRows: r.affectedRows
        });
        totalOk++;
        if (!isReadOnlyStmt(stmt)) needFlush = true;
      }
    }
    if (needFlush) {
      c.dirty = true;
      flush(c);
    }
    return { results, totalOk, totalFail };
  },
  async executeCancellable(name, sql2, db, queryId) {
    const slot = { connName: name, aborted: false };
    runningQueries$5.set(queryId, slot);
    try {
      const c = getConn(name);
      const stmts = splitSQLStatements(sql2);
      if (stmts.length <= 1) {
        return runOne(c, sql2);
      }
      const results = [];
      let needFlush = false;
      try {
        c.db.run("BEGIN");
        for (const stmt of stmts) {
          if (slot.aborted) {
            c.db.run("ROLLBACK");
            return { error: "查询已被取消", rows: [] };
          }
          const r = runOne(c, stmt, false);
          if (r.error) {
            c.db.run("ROLLBACK");
            return r;
          }
          results.push(r);
          if (!isReadOnlyStmt(stmt)) needFlush = true;
        }
        c.db.run("COMMIT");
        if (needFlush) {
          c.dirty = true;
          flush(c);
        }
      } catch (e) {
        try {
          c.db.run("ROLLBACK");
        } catch {
        }
        return { error: (e == null ? void 0 : e.message) ?? String(e) };
      }
      return results[results.length - 1] ?? { rows: [], affectedRows: 0 };
    } finally {
      runningQueries$5.delete(queryId);
    }
  },
  async cancelQuery(_name, queryId) {
    const slot = runningQueries$5.get(queryId);
    if (!slot) return { ok: false, error: "查询已结束或不存在" };
    slot.aborted = true;
    return { ok: true };
  },
  // ===== DDL =====
  async getCreateTableDDL(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) return "";
    const lines = [];
    const r = execOne(
      c,
      `SELECT type, sql FROM "${schema}".sqlite_master
       WHERE name = ${strLit(table)}
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END
       LIMIT 1`
    );
    if (r && r.values.length > 0) {
      const ddl = String(r.values[0][1] ?? "");
      if (ddl) lines.push(ddl + ";");
    }
    const idx = execOne(
      c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='index' AND tbl_name = ${strLit(table)} AND name NOT LIKE 'sqlite_autoindex_%'
       ORDER BY name`
    );
    if (idx && idx.values.length > 0) {
      lines.push("");
      lines.push(`-- ----- Indexes on ${table} -----`);
      for (const row of idx.values) {
        const sqlText = row[1];
        if (sqlText) lines.push(String(sqlText) + ";");
      }
    }
    const trg = execOne(
      c,
      `SELECT name, sql FROM "${schema}".sqlite_master
       WHERE type='trigger' AND tbl_name = ${strLit(table)}
       ORDER BY name`
    );
    if (trg && trg.values.length > 0) {
      lines.push("");
      lines.push(`-- ----- Triggers on ${table} -----`);
      for (const row of trg.values) {
        const sqlText = row[1];
        if (sqlText) lines.push(String(sqlText) + ";");
      }
    }
    return lines.join("\n");
  },
  async getObjectDDL(name, db, kind, objName) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(objName)) return "";
    const k = (kind || "").toUpperCase();
    if (k === "TABLE" || k === "VIEW" || k === "MATERIALIZED_VIEW") {
      return await SqliteDriver.getCreateTableDDL(name, schema, objName);
    }
    if (k === "TRIGGER") {
      const r2 = execOne(
        c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='trigger' AND name = ${strLit(objName)} LIMIT 1`
      );
      return r2 && r2.values.length > 0 ? String(r2.values[0][0] ?? "") + ";" : "";
    }
    if (k === "FUNCTION" || k === "PROCEDURE" || k === "PACKAGE" || k === "PACKAGE_BODY") {
      return `-- SQLite 不支持 ${kind} 对象`;
    }
    if (k === "SEQUENCE") {
      const r2 = execOne(
        c,
        `SELECT name, seq FROM "${schema}".sqlite_sequence WHERE name = ${strLit(objName)}`
      );
      if (!r2) return `-- 未找到序列 ${objName}`;
      return r2.values.length > 0 ? `-- AUTOINCREMENT 序列 ${objName} 当前值: ${r2.values[0][1]}` : `-- 未找到序列 ${objName}`;
    }
    if (k === "SYNONYM") return `-- SQLite 不支持同义词`;
    const r = execOne(
      c,
      `SELECT sql FROM "${schema}".sqlite_master
       WHERE type='index' AND name = ${strLit(objName)} LIMIT 1`
    );
    return r && r.values.length > 0 ? String(r.values[0][0] ?? "") + ";" : "";
  },
  async createDatabase(name, db, _charset, _collation) {
    if (!db || !isSafeIdent(db)) {
      return { ok: false, error: "ATTACH 别名非法" };
    }
    if (db === "main" || db === "temp") {
      return { ok: false, error: "main / temp 是保留 schema，请换一个别名" };
    }
    try {
      const c = getConn(name);
      const baseDir = path__namespace.dirname(c.filePath);
      const newFile = path__namespace.join(baseDir, `${db}.sqlite`);
      if (!fs__namespace.existsSync(newFile)) {
        const sql2 = await getSqlJs();
        const tmpDb = new sql2.Database();
        const data = tmpDb.export();
        fs__namespace.writeFileSync(newFile, Buffer.from(data));
        tmpDb.close();
      }
      c.db.run(`ATTACH DATABASE ${strLit(newFile)} AS "${db}"`);
      c.attached.set(db, newFile);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropDatabase(name, db) {
    if (!db || !isSafeIdent(db)) return { ok: false, error: "schema 别名非法" };
    if (db === "main" || db === "temp") {
      return { ok: false, error: "main / temp 不允许 detach" };
    }
    try {
      const c = getConn(name);
      c.db.run(`DETACH DATABASE "${db}"`);
      c.attached.delete(db);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropTable(name, db, table) {
    try {
      const c = getConn(name);
      c.db.run(`DROP TABLE IF EXISTS ${quoteFqn(db || "main", table)}`);
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      const c = getConn(name);
      const fqn2 = quoteFqn(db || "main", table);
      c.db.run("BEGIN");
      try {
        c.db.run(`DELETE FROM ${fqn2}`);
        try {
          c.db.run(`DELETE FROM "${db || "main"}".sqlite_sequence WHERE name = ${strLit(table)}`);
        } catch {
        }
        c.db.run("COMMIT");
      } catch (e) {
        c.db.run("ROLLBACK");
        throw e;
      }
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options) {
    var _a, _b, _c;
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options ?? {} };
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) throw new Error(`非法 schema: ${schema}`);
    const lines = [];
    lines.push(`-- Navicat SQLite 导出`);
    lines.push(`-- Source: ${((_a = configs$3.get(name)) == null ? void 0 : _a.host) ?? "(unknown)"}`);
    lines.push(`-- Schema: ${schema}`);
    lines.push(`-- Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push(``);
    lines.push(`PRAGMA foreign_keys = OFF;`);
    lines.push(`BEGIN TRANSACTION;`);
    lines.push(``);
    const tables = await SqliteDriver.listTables(name, schema);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) {
        lines.push(`DROP TABLE IF EXISTS ${quoteFqn(schema, t.name)};`);
      }
      if (opts.includeStructure) {
        const tblDdl = execOne(
          c,
          `SELECT sql FROM "${schema}".sqlite_master
           WHERE type='table' AND name = ${strLit(t.name)} LIMIT 1`
        );
        const ddl = (_c = (_b = tblDdl == null ? void 0 : tblDdl.values) == null ? void 0 : _b[0]) == null ? void 0 : _c[0];
        if (ddl) lines.push(String(ddl) + ";");
        lines.push("");
      }
      if (opts.includeData) {
        const rows = await SqliteDriver.getAllTableData(name, schema, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map(quoteIdent).join(",");
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((cl) => escapeSqlValue(r[cl])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO ${quoteFqn(schema, t.name)} (${colList}) VALUES
${values};`);
          }
          lines.push("");
        }
      }
    }
    if (opts.includeStructure) {
      const idx = execOne(
        c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='index' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_autoindex_%'
         ORDER BY name`
      );
      if (idx && idx.values.length > 0) {
        lines.push(`-- ----- Indexes -----`);
        for (const row of idx.values) {
          const ddl = String(row[0] ?? "");
          if (ddl) lines.push(ddl + ";");
        }
        lines.push("");
      }
      const views = execOne(
        c,
        `SELECT name, sql FROM "${schema}".sqlite_master
         WHERE type='view' ORDER BY name`
      );
      if (views && views.values.length > 0) {
        lines.push(`-- ----- Views -----`);
        for (const row of views.values) {
          if (opts.addDropTable) {
            lines.push(`DROP VIEW IF EXISTS ${quoteFqn(schema, String(row[0] ?? ""))};`);
          }
          const ddl = String(row[1] ?? "");
          if (ddl) lines.push(ddl + ";");
        }
        lines.push("");
      }
      const trg = execOne(
        c,
        `SELECT name, sql FROM "${schema}".sqlite_master
         WHERE type='trigger' ORDER BY name`
      );
      if (trg && trg.values.length > 0) {
        lines.push(`-- ----- Triggers -----`);
        for (const row of trg.values) {
          if (opts.addDropTable) {
            lines.push(`DROP TRIGGER IF EXISTS "${schema}"."${String(row[0] ?? "").replace(/"/g, '""')}";`);
          }
          const ddl = String(row[1] ?? "");
          if (ddl) lines.push(ddl + ";");
        }
        lines.push("");
      }
    }
    lines.push(`COMMIT;`);
    lines.push(`PRAGMA foreign_keys = ON;`);
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: "非法标识符" };
    }
    for (const col of columns) {
      if (!isSafeIdent(col)) return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
    }
    try {
      const fqn2 = quoteFqn(schema, table);
      if (mode === "replace") {
        c.db.run("BEGIN");
        try {
          c.db.run(`DELETE FROM ${fqn2}`);
          c.db.run("COMMIT");
        } catch (e) {
          c.db.run("ROLLBACK");
          throw e;
        }
      }
      const verb = mode === "copy" ? "INSERT OR IGNORE" : mode === "update" ? "INSERT OR REPLACE" : "INSERT";
      const colList = columns.map(quoteIdent).join(",");
      const placeholders = columns.map(() => "?").join(",");
      const sqlText = `${verb} INTO ${fqn2} (${colList}) VALUES (${placeholders})`;
      const stmt = c.db.prepare(sqlText);
      let total = 0;
      c.db.run("BEGIN");
      try {
        for (const r of rows) {
          stmt.run(columns.map((cn) => {
            const v = r[cn];
            return v === void 0 ? null : v;
          }));
          total += c.db.getRowsModified();
        }
        c.db.run("COMMIT");
      } catch (e) {
        c.db.run("ROLLBACK");
        throw e;
      } finally {
        stmt.free();
      }
      c.dirty = true;
      flush(c);
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: "非法标识符" };
    }
    let pkCols = pkColumns;
    let pkVals = pkValues;
    if (pkCols.length === 0) {
      const auto = pkColumnsOf(c, schema, table);
      if (auto.length > 0) {
        pkCols = auto;
      } else {
        const cr = pkValues.rowid ?? pkValues.ROWID ?? pkValues._rowid_;
        if (cr == null) {
          return { ok: false, affectedRows: 0, error: "表没有主键，且未提供 ROWID 定位行" };
        }
        pkCols = ["rowid"];
        pkVals = { rowid: cr };
      }
    }
    for (const col of [...pkCols, ...Object.keys(changes)]) {
      if (col !== "rowid" && !isSafeIdent(col)) {
        return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
    }
    try {
      const setCols = Object.keys(changes);
      const setPart = setCols.map((col) => `${quoteIdent(col)} = ?`).join(", ");
      const wherePart = pkCols.map((col) => col === "rowid" ? "ROWID = ?" : `${quoteIdent(col)} = ?`).join(" AND ");
      const sql2 = `UPDATE ${quoteFqn(schema, table)} SET ${setPart} WHERE ${wherePart}`;
      const stmt = c.db.prepare(sql2);
      const params = [
        ...setCols.map((col) => normVal$1(changes[col])),
        ...pkCols.map((col) => normVal$1(pkVals[col]))
      ];
      stmt.run(params);
      stmt.free();
      const affected = c.db.getRowsModified();
      if (affected > 0) {
        c.dirty = true;
        flush(c);
      }
      return { ok: true, affectedRows: affected };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: "非法标识符" };
    }
    let pkCols = pkColumns;
    if (pkCols.length === 0) {
      pkCols = pkColumnsOf(c, schema, table);
      if (pkCols.length === 0) {
        if (pkValuesList.every((v) => v.rowid != null || v.ROWID != null || v._rowid_ != null)) {
          pkCols = ["rowid"];
        } else {
          return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
        }
      }
    }
    for (const col of pkCols) {
      if (col !== "rowid" && !isSafeIdent(col)) {
        return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
    }
    try {
      const wherePart = pkCols.map((col) => col === "rowid" ? "ROWID = ?" : `${quoteIdent(col)} = ?`).join(" AND ");
      const sql2 = `DELETE FROM ${quoteFqn(schema, table)} WHERE ${wherePart}`;
      const stmt = c.db.prepare(sql2);
      let total = 0;
      c.db.run("BEGIN");
      try {
        for (const pkv of pkValuesList) {
          const params = pkCols.map((col) => {
            if (col === "rowid") return normVal$1(pkv.rowid ?? pkv.ROWID ?? pkv._rowid_);
            return normVal$1(pkv[col]);
          });
          stmt.run(params);
          total += c.db.getRowsModified();
        }
        c.db.run("COMMIT");
      } catch (e) {
        c.db.run("ROLLBACK");
        throw e;
      } finally {
        stmt.free();
      }
      if (total > 0) {
        c.dirty = true;
        flush(c);
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async insertRow(name, db, table, row) {
    var _a, _b, _c, _d;
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, affectedRows: 0, error: "非法标识符" };
    }
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) {
        const fqn2 = quoteFqn(schema, table);
        c.db.run(`INSERT INTO ${fqn2} DEFAULT VALUES`);
        const affected2 = c.db.getRowsModified();
        const ridR2 = c.db.exec("SELECT last_insert_rowid()");
        const rid2 = (_b = (_a = ridR2[0]) == null ? void 0 : _a.values[0]) == null ? void 0 : _b[0];
        c.dirty = true;
        flush(c);
        return { ok: true, affectedRows: affected2, insertedId: rid2 };
      }
      for (const col of cols) {
        if (!isSafeIdent(col)) return { ok: false, affectedRows: 0, error: `非法列名: ${col}` };
      }
      const colList = cols.map(quoteIdent).join(",");
      const placeholders = cols.map(() => "?").join(",");
      const sql2 = `INSERT INTO ${quoteFqn(schema, table)} (${colList}) VALUES (${placeholders})`;
      const stmt = c.db.prepare(sql2);
      stmt.run(cols.map((col) => normVal$1(row[col])));
      stmt.free();
      const affected = c.db.getRowsModified();
      const ridR = c.db.exec("SELECT last_insert_rowid()");
      const rid = (_d = (_c = ridR[0]) == null ? void 0 : _c.values[0]) == null ? void 0 : _d[0];
      c.dirty = true;
      flush(c);
      return { ok: true, affectedRows: affected, insertedId: rid };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "SQLite 没有库级字符集" };
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(srcTable) || !isSafeIdent(newTable)) {
      return { ok: false, error: "非法标识符" };
    }
    try {
      const ddlR = execOne(
        c,
        `SELECT sql FROM "${schema}".sqlite_master
         WHERE type='table' AND name = ${strLit(srcTable)} LIMIT 1`
      );
      let createSql = ddlR && ddlR.values.length > 0 ? String(ddlR.values[0][0] ?? "") : "";
      if (!createSql) {
        const fqnSrc = quoteFqn(schema, srcTable);
        const fqnDst = quoteFqn(schema, newTable);
        c.db.run(includeData ? `CREATE TABLE ${fqnDst} AS SELECT * FROM ${fqnSrc}` : `CREATE TABLE ${fqnDst} AS SELECT * FROM ${fqnSrc} WHERE 0`);
      } else {
        const re = new RegExp(
          `CREATE\\s+TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?("[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)`,
          "i"
        );
        createSql = createSql.replace(re, (_m, ifne, _orig) => {
          return `CREATE TABLE ${ifne ?? ""}${quoteIdent(newTable)}`;
        });
        c.db.run(createSql);
        if (includeData) {
          c.db.run(`INSERT INTO ${quoteIdent(newTable)} SELECT * FROM ${quoteFqn(schema, srcTable)}`);
        }
        const idxList = execOne(
          c,
          `SELECT name, sql FROM "${schema}".sqlite_master
           WHERE type='index' AND tbl_name = ${strLit(srcTable)}
             AND sql IS NOT NULL AND name NOT LIKE 'sqlite_autoindex_%'`
        );
        if (idxList && idxList.values.length > 0) {
          for (const row of idxList.values) {
            const oldName = String(row[0] ?? "");
            let idxDdl = String(row[1] ?? "");
            if (!idxDdl || !oldName) continue;
            const newIdxName = `${newTable}_${oldName}_copy`;
            idxDdl = idxDdl.replace(
              new RegExp(`CREATE\\s+(UNIQUE\\s+)?INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?("[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)\\s+ON\\s+("[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\]|\\w+)`, "i"),
              (_m, uniq, ifne, _idxName, _origTbl) => {
                return `CREATE ${uniq ?? ""}INDEX ${ifne ?? ""}${quoteIdent(newIdxName)} ON ${quoteIdent(newTable)}`;
              }
            );
            try {
              c.db.run(idxDdl);
            } catch {
            }
          }
        }
      }
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async renameTable(name, db, oldName, newName) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(oldName) || !isSafeIdent(newName)) {
      return { ok: false, error: "非法标识符" };
    }
    try {
      c.db.run(`ALTER TABLE ${quoteFqn(schema, oldName)} RENAME TO ${quoteIdent(newName)}`);
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(table)) {
      return { ok: false, output: "", error: "非法标识符" };
    }
    try {
      if (op === "analyze") {
        c.db.run(`ANALYZE ${quoteFqn(schema, table)}`);
        c.dirty = true;
        flush(c);
        let output = `ANALYZE ${schema}.${table} 完成`;
        try {
          const r = execOne(
            c,
            `SELECT idx, stat FROM "${schema}".sqlite_stat1 WHERE tbl = ${strLit(table)}`
          );
          if (r && r.values.length > 0) {
            output += "\n" + r.values.map((row) => `  ${row[0] ?? "<table>"}: ${row[1]}`).join("\n");
          }
        } catch {
        }
        return { ok: true, output };
      }
      if (op === "optimize") {
        c.db.run("PRAGMA optimize");
        c.db.run("VACUUM");
        c.dirty = true;
        flush(c);
        return { ok: true, output: "PRAGMA optimize + VACUUM 完成" };
      }
      if (op === "check") {
        const r = execOne(c, `PRAGMA "${schema}".integrity_check`);
        const lines = r ? r.values.map((row) => String(row[0] ?? "")) : [];
        const fk = execOne(c, `PRAGMA "${schema}".foreign_key_check`);
        if (fk && fk.values.length > 0) {
          lines.push("--- foreign_key_check ---");
          for (const row of fk.values) {
            lines.push(row.map((v) => String(v ?? "")).join(" | "));
          }
        }
        return { ok: true, output: lines.length > 0 ? lines.join("\n") : "ok" };
      }
      if (op === "repair") {
        c.db.run(`REINDEX ${quoteFqn(schema, table)}`);
        c.dirty = true;
        flush(c);
        return { ok: true, output: `REINDEX ${schema}.${table} 完成（SQLite 用 REINDEX 替代 REPAIR）` };
      }
      return { ok: false, output: "", error: "未知操作" };
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  async searchInDatabase(name, db, keyword, options) {
    return buildSearchInDatabase(SqliteDriver)(name, db, keyword, options);
  },
  // ===== 触发器 =====
  async listTriggers(name, db, table) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) return [];
    let where = `type='trigger'`;
    if (table) {
      if (!isSafeIdent(table)) return [];
      where += ` AND tbl_name = ${strLit(table)}`;
    }
    const r = execOne(
      c,
      `SELECT name, tbl_name, sql FROM "${schema}".sqlite_master
       WHERE ${where} ORDER BY name`
    );
    if (!r) return [];
    const ix = (k) => r.columns.indexOf(k);
    return r.values.map((row) => {
      const sqlText = String(row[ix("sql")] ?? "");
      const timing = /\bBEFORE\b/i.test(sqlText) ? "BEFORE" : /\bAFTER\b/i.test(sqlText) ? "AFTER" : /\bINSTEAD\s+OF\b/i.test(sqlText) ? "INSTEAD OF" : "";
      const event = /\bINSERT\b/i.test(sqlText) ? "INSERT" : /\bUPDATE\b/i.test(sqlText) ? "UPDATE" : /\bDELETE\b/i.test(sqlText) ? "DELETE" : "";
      return {
        name: String(row[ix("name")] ?? ""),
        table: String(row[ix("tbl_name")] ?? ""),
        timing,
        event,
        body: sqlText,
        enabled: true
      };
    });
  },
  async setTriggerEnabled() {
    return { ok: false, error: "SQLite 不支持禁用触发器，请改为 DROP / CREATE 重建" };
  },
  async dropTrigger(name, db, trigger) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema) || !isSafeIdent(trigger)) {
      return { ok: false, error: "非法标识符" };
    }
    try {
      c.db.run(`DROP TRIGGER IF EXISTS "${schema}"."${trigger.replace(/"/g, '""')}"`);
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  // ===== 序列（SQLite 用 sqlite_sequence 表跟踪 AUTOINCREMENT） =====
  async listSequences(name, db) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) return [];
    try {
      const r = execOne(c, `SELECT name, seq FROM "${schema}".sqlite_sequence ORDER BY name`);
      if (!r) return [];
      return r.values.map((row) => ({
        name: String(row[0] ?? ""),
        lastValue: row[1] == null ? null : Number(row[1]),
        minValue: 1,
        maxValue: null,
        incrementBy: 1,
        cycleFlag: false,
        cacheSize: 0,
        comment: "AUTOINCREMENT counter"
      }));
    } catch {
      return [];
    }
  },
  async createSequence() {
    return { ok: false, error: "SQLite 没有独立 SEQUENCE 对象。INTEGER PRIMARY KEY AUTOINCREMENT 列会自动维护 sqlite_sequence。" };
  },
  async dropSequence(name, db, seq) {
    const c = getConn(name);
    const schema = db || "main";
    if (!isSafeIdent(schema)) return { ok: false, error: "非法 schema" };
    try {
      c.db.run(`DELETE FROM "${schema}".sqlite_sequence WHERE name = ${strLit(seq)}`);
      c.dirty = true;
      flush(c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  // ===== 物化视图 / 同义词：SQLite 不支持 =====
  async listMaterializedViews() {
    return [];
  },
  async refreshMaterializedView() {
    return { ok: false, error: "SQLite 不支持物化视图" };
  },
  async dropMaterializedView() {
    return { ok: false, error: "SQLite 不支持物化视图" };
  },
  async listSynonyms() {
    return [];
  },
  // ===== 分区 =====
  async listPartitions() {
    return [];
  },
  // ===== 监控：SQLite 没有真正的"服务器"，但有 PRAGMA 元数据 =====
  async serverStats(name) {
    var _a;
    const c = getConn(name);
    const variables = [];
    const status = [];
    const pragmas = [
      "application_id",
      "auto_vacuum",
      "cache_size",
      "cell_size_check",
      "checkpoint_fullfsync",
      "collation_list",
      "compile_options",
      "foreign_keys",
      "fullfsync",
      "ignore_check_constraints",
      "journal_mode",
      "journal_size_limit",
      "legacy_alter_table",
      "locking_mode",
      "max_page_count",
      "mmap_size",
      "page_count",
      "page_size",
      "query_only",
      "read_uncommitted",
      "recursive_triggers",
      "reverse_unordered_selects",
      "secure_delete",
      "synchronous",
      "temp_store",
      "threads",
      "user_version",
      "wal_autocheckpoint"
    ];
    for (const k of pragmas) {
      try {
        const r = execOne(c, `PRAGMA ${k}`);
        if (!r || r.values.length === 0) continue;
        if (r.values.length === 1) {
          variables.push({ name: k, value: String(r.values[0][0] ?? ""), group: "Pragma" });
        } else {
          variables.push({
            name: k,
            value: r.values.map((row) => row.join(" | ")).join("\n"),
            group: "Pragma (multi-row)"
          });
        }
      } catch {
      }
    }
    try {
      const v = execOne(c, "SELECT sqlite_version() AS v, sqlite_source_id() AS s");
      if (v && v.values.length > 0) {
        variables.unshift({ name: "sqlite_version", value: String(v.values[0][0] ?? ""), group: "Engine" });
        variables.unshift({ name: "source_id", value: String(v.values[0][1] ?? ""), group: "Engine" });
      }
    } catch {
    }
    try {
      const file = (_a = configs$3.get(name)) == null ? void 0 : _a.host;
      if (file) {
        const stat = fs__namespace.statSync(file);
        status.push({ name: "file.path", value: file, group: "File" });
        status.push({ name: "file.size", value: String(stat.size), group: "File" });
        status.push({ name: "file.mtime", value: stat.mtime.toISOString(), group: "File" });
      }
    } catch {
    }
    try {
      const r = execOne(
        c,
        `SELECT type, COUNT(*) FROM sqlite_master GROUP BY type ORDER BY type`
      );
      if (r) {
        for (const row of r.values) {
          status.push({ name: `objects.${row[0]}`, value: String(row[1] ?? 0), group: "Objects" });
        }
      }
    } catch {
    }
    return { variables, status };
  },
  // SQLite 没有连接级"会话"概念；为了与 UI 一致，返回当前活跃的可取消查询。
  async listSessions(name) {
    var _a;
    const arr = [];
    for (const [qid, info] of runningQueries$5.entries()) {
      if (info.connName === name) {
        arr.push({
          id: qid,
          user: "",
          host: "",
          db: ((_a = configs$3.get(name)) == null ? void 0 : _a.host) ?? "",
          command: "query",
          state: info.aborted ? "aborted" : "running",
          durationSec: 0,
          sql: ""
        });
      }
    }
    return arr;
  },
  async killSession(_name, sessionId) {
    const slot = runningQueries$5.get(String(sessionId));
    if (!slot) return { ok: false, error: "查询不存在或已结束" };
    slot.aborted = true;
    return { ok: true };
  },
  // ===== 用户管理：SQLite 没有内建用户系统 =====
  async listUsers() {
    return [];
  },
  async createUser() {
    return { ok: false, error: "SQLite 没有用户系统，请使用文件系统权限或 SQLCipher 等加密扩展" };
  },
  async dropUser() {
    return { ok: false, error: "SQLite 没有用户系统" };
  },
  async setUserPassword() {
    return { ok: false, error: "SQLite 没有用户系统" };
  },
  async setUserLocked() {
    return { ok: false, error: "SQLite 没有用户系统" };
  },
  async listUserGrants() {
    return [];
  },
  async grantPrivileges() {
    return { ok: false, error: "SQLite 没有用户系统" };
  },
  async revokePrivileges() {
    return { ok: false, error: "SQLite 没有用户系统" };
  }
};
function runOne(c, sql2, flushAfter = true) {
  try {
    if (isReadOnlyStmt(sql2)) {
      const r = c.db.exec(sql2);
      if (r.length === 0) return { rows: [], columns: [] };
      const cols = r[0].columns;
      const rows = r[0].values.map((row) => {
        const o = {};
        cols.forEach((cn, i) => {
          o[cn] = row[i];
        });
        return serializeRow(o);
      });
      return { rows, columns: cols };
    }
    c.db.run(sql2);
    c.dirty = true;
    if (flushAfter) flush(c);
    const changes = c.db.getRowsModified();
    return { affectedRows: changes };
  } catch (e) {
    return { error: (e == null ? void 0 : e.message) ?? String(e) };
  }
}
function normVal$1(v) {
  if (v === void 0) return null;
  if (v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString().replace("T", " ").slice(0, 19);
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}
async function closeAllSqlite() {
  for (const [n, c] of conns$1.entries()) {
    try {
      flush(c);
      c.db.close();
    } catch {
    }
    conns$1.delete(n);
  }
  configs$3.clear();
  runningQueries$5.clear();
}
const pools$1 = /* @__PURE__ */ new Map();
const dbPools = /* @__PURE__ */ new Map();
const configs$2 = /* @__PURE__ */ new Map();
const runningRequests = /* @__PURE__ */ new Map();
function buildConfig$1(cfg, dbName) {
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  const tlsOpts = {
    trustServerCertificate: tls ? !tls.rejectUnauthorized : true,
    encrypt: !!tls
  };
  if (tls) {
    tlsOpts.cryptoCredentialsDetails = {
      key: tls.key,
      cert: tls.cert,
      ca: tls.ca,
      servername: tls.servername
    };
  }
  return {
    server: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: dbName ?? cfg.database ?? "master",
    options: tlsOpts,
    connectionTimeout: 5e3,
    pool: { max: 5, min: 0, idleTimeoutMillis: 3e4 }
  };
}
async function getDbPool(name, dbName) {
  const key = `${name}::${dbName}`;
  let p = dbPools.get(key);
  if (p) return p;
  const cfg = configs$2.get(name);
  if (!cfg) throw new Error(`连接 "${name}" 未打开`);
  p = await new sql__namespace.ConnectionPool(buildConfig$1(cfg, dbName)).connect();
  dbPools.set(key, p);
  return p;
}
function getPool$1(name) {
  const p = pools$1.get(name);
  if (!p) throw new Error(`连接 "${name}" 未打开`);
  return p;
}
const MssqlDriver = {
  type: "SQL Server",
  async test(cfg) {
    const pool = new sql__namespace.ConnectionPool(buildConfig$1(cfg));
    try {
      await pool.connect();
      await pool.request().query("SELECT 1");
      await pool.close();
      return { ok: true };
    } catch (e) {
      try {
        await pool.close();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (pools$1.has(cfg.name)) return { ok: true };
    try {
      const p = await new sql__namespace.ConnectionPool(buildConfig$1(cfg)).connect();
      await p.request().query("SELECT 1");
      pools$1.set(cfg.name, p);
      configs$2.set(cfg.name, cfg);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const p = pools$1.get(name);
    if (p) {
      try {
        await p.close();
      } catch {
      }
      pools$1.delete(name);
    }
    for (const [k, dp] of dbPools.entries()) {
      if (k.startsWith(`${name}::`)) {
        try {
          await dp.close();
        } catch {
        }
        dbPools.delete(k);
      }
    }
    configs$2.delete(name);
  },
  async listDatabases(name) {
    const r = await getPool$1(name).request().query(`SELECT name FROM sys.databases WHERE database_id > 4 ORDER BY name`);
    return r.recordset.map((row) => row.name);
  },
  async listTables(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`
      SELECT t.name AS table_name, p.rows AS row_count
      FROM sys.tables t
      LEFT JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
      ORDER BY t.name
    `);
    return r.recordset.map((row) => ({
      name: row.table_name,
      rows: Number(row.row_count ?? 0),
      engine: "MSSQL",
      comment: "",
      createdAt: ""
    }));
  },
  async listViews(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`SELECT name FROM sys.views ORDER BY name`);
    return r.recordset.map((row) => row.name);
  },
  async listFunctions(name, db) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`
      SELECT name, type FROM sys.objects WHERE type IN ('FN', 'IF', 'TF', 'P') ORDER BY name
    `);
    const functions = [];
    const procedures = [];
    r.recordset.forEach((row) => {
      if (row.type === "P") procedures.push(row.name);
      else functions.push(row.name);
    });
    return { functions, procedures };
  },
  async getTableColumns(name, db, table) {
    const p = await getDbPool(name, db);
    const r = await p.request().input("t", sql__namespace.NVarChar, table).query(`
      SELECT
        c.COLUMN_NAME, c.DATA_TYPE, c.CHARACTER_MAXIMUM_LENGTH, c.IS_NULLABLE,
        c.COLUMN_DEFAULT,
        CASE WHEN tc.CONSTRAINT_TYPE = 'PRIMARY KEY' THEN 1 ELSE 0 END AS is_pk
      FROM INFORMATION_SCHEMA.COLUMNS c
      LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
        ON kcu.COLUMN_NAME = c.COLUMN_NAME AND kcu.TABLE_NAME = c.TABLE_NAME
      LEFT JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
        ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
      WHERE c.TABLE_NAME = @t
      ORDER BY c.ORDINAL_POSITION
    `);
    return r.recordset.map((row) => ({
      name: row.COLUMN_NAME,
      type: row.CHARACTER_MAXIMUM_LENGTH ? `${row.DATA_TYPE}(${row.CHARACTER_MAXIMUM_LENGTH})` : row.DATA_TYPE,
      nullable: row.IS_NULLABLE === "YES",
      pk: row.is_pk === 1,
      comment: "",
      defaultValue: row.COLUMN_DEFAULT
    }));
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const p = await getDbPool(name, db);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await p.request().query(`SELECT COUNT(*) AS c FROM [${table}]`);
    const total = Number(((_a = cnt.recordset[0]) == null ? void 0 : _a.c) ?? 0);
    const r = await p.request().query(
      `SELECT * FROM [${table}] ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${pageSize} ROWS ONLY`
    );
    return { rows: r.recordset.map(serializeRow), total };
  },
  async getAllTableData(name, db, table) {
    const p = await getDbPool(name, db);
    const r = await p.request().query(`SELECT * FROM [${table}]`);
    return r.recordset.map(serializeRow);
  },
  async execute(name, sqlText, db) {
    try {
      const p = db ? await getDbPool(name, db) : getPool$1(name);
      const r = await p.request().query(sqlText);
      if (r.recordset && r.recordset.length > 0) {
        const cols = r.recordset.columns ? Object.keys(r.recordset.columns) : Object.keys(r.recordset[0] ?? {});
        return { rows: r.recordset.map(serializeRow), columns: cols };
      }
      return { affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeCancellable(name, sqlText, db, queryId) {
    try {
      const p = db ? await getDbPool(name, db) : getPool$1(name);
      const req = p.request();
      runningRequests.set(queryId, req);
      try {
        const r = await req.query(sqlText);
        if (r.recordset && r.recordset.length > 0) {
          const cols = r.recordset.columns ? Object.keys(r.recordset.columns) : Object.keys(r.recordset[0] ?? {});
          return { rows: r.recordset.map(serializeRow), columns: cols };
        }
        return { affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 };
      } finally {
        runningRequests.delete(queryId);
      }
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async cancelQuery(_name, queryId) {
    const req = runningRequests.get(queryId);
    if (!req) return { ok: false, error: "没有匹配的运行中查询" };
    try {
      req.cancel();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sqlText, db) {
    const p = db ? await getDbPool(name, db) : getPool$1(name);
    const stmts = splitSQLStatements(sqlText);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await p.request().query(stmt);
        if (r.recordset && r.recordset.length > 0) {
          results.push({ sql: stmt, ok: true, rowCount: r.recordset.length });
        } else {
          results.push({ sql: stmt, ok: true, affectedRows: Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0 });
        }
        totalOk++;
      } catch (e) {
        results.push({ sql: stmt, ok: false, error: e == null ? void 0 : e.message });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    const cols = await this.getTableColumns(name, db, table);
    const colDefs = cols.map((c) => {
      let line = `  [${c.name}] ${c.type}`;
      if (!c.nullable) line += " NOT NULL";
      if (c.defaultValue) line += ` DEFAULT ${c.defaultValue}`;
      return line;
    });
    const pks = cols.filter((c) => c.pk).map((c) => `[${c.name}]`);
    if (pks.length > 0) colDefs.push(`  PRIMARY KEY (${pks.join(", ")})`);
    return `CREATE TABLE [${table}] (
${colDefs.join(",\n")}
)`;
  },
  async createDatabase(name, db) {
    try {
      await getPool$1(name).request().query(`CREATE DATABASE [${db}]`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getPool$1(name).request().query(`DROP DATABASE [${db}]`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      const p = await getDbPool(name, db);
      await p.request().query(`DROP TABLE [${table}]`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      const p = await getDbPool(name, db);
      await p.request().query(`TRUNCATE TABLE [${table}]`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    lines.push(`-- Navicat SQL Server 导出`);
    lines.push(`-- Source: ${db}`);
    lines.push(`-- Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push(``);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`IF OBJECT_ID('[${t.name}]') IS NOT NULL DROP TABLE [${t.name}];`);
      if (opts.includeStructure) {
        const ddl = await this.getCreateTableDDL(name, db, t.name);
        lines.push(ddl + ";");
        lines.push(``);
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          const colList = cols.map((c) => `[${c}]`).join(",");
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((c) => escapeSqlValue(r[c])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO [${t.name}] (${colList}) VALUES
${values};`);
          }
          lines.push(``);
        }
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const p = await getDbPool(name, db);
    try {
      if (mode === "replace") await p.request().query(`TRUNCATE TABLE [${table}]`);
      const colList = columns.map((c) => `[${c}]`).join(",");
      let total = 0;
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const tx = p.transaction();
        await tx.begin();
        try {
          for (const row of chunk) {
            const req = tx.request();
            const placeholders = [];
            columns.forEach((c, idx) => {
              req.input(`p${idx}`, row[c] === void 0 ? null : row[c]);
              placeholders.push(`@p${idx}`);
            });
            const r = await req.query(`INSERT INTO [${table}] (${colList}) VALUES (${placeholders.join(",")})`);
            total += Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0;
          }
          await tx.commit();
        } catch (e) {
          await tx.rollback();
          throw e;
        }
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const p = await getDbPool(name, db);
      const setCols = Object.keys(changes);
      const req = p.request();
      const setPart = setCols.map((c, i) => {
        req.input(`s${i}`, changes[c] === void 0 ? null : changes[c]);
        return `[${c}] = @s${i}`;
      }).join(", ");
      const wherePart = pkColumns.map((c, i) => {
        req.input(`w${i}`, pkValues[c] === void 0 ? null : pkValues[c]);
        return `[${c}] = @w${i}`;
      }).join(" AND ");
      const r = await req.query(`UPDATE [${table}] SET ${setPart} WHERE ${wherePart}`);
      const total = Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0;
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const p = await getDbPool(name, db);
      let total = 0;
      for (const pkv of pkValuesList) {
        const req = p.request();
        const wherePart = pkColumns.map((c, i) => {
          req.input(`w${i}`, pkv[c] === void 0 ? null : pkv[c]);
          return `[${c}] = @w${i}`;
        }).join(" AND ");
        const r = await req.query(`DELETE FROM [${table}] WHERE ${wherePart}`);
        total += Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async insertRow(name, db, table, row) {
    var _a, _b;
    try {
      const p = await getDbPool(name, db);
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const req = p.request();
      const colList = cols.map((c) => `[${c}]`).join(",");
      const placeholders = [];
      cols.forEach((c, i) => {
        req.input(`v${i}`, row[c] === void 0 ? null : row[c]);
        placeholders.push(`@v${i}`);
      });
      const r = await req.query(`INSERT INTO [${table}] (${colList}) VALUES (${placeholders.join(",")}); SELECT SCOPE_IDENTITY() AS id;`);
      const total = Array.isArray(r.rowsAffected) ? r.rowsAffected.reduce((a, b) => a + b, 0) : 0;
      const insertedId = (_b = (_a = r.recordset) == null ? void 0 : _a[0]) == null ? void 0 : _b.id;
      return { ok: true, affectedRows: total, insertedId };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase(name, db, _charset, collation) {
    try {
      if (collation) await getPool$1(name).request().query(`ALTER DATABASE [${db}] COLLATE ${collation}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const p = await getDbPool(name, db);
      if (includeData) {
        await p.request().query(`SELECT * INTO [${newTable}] FROM [${srcTable}]`);
      } else {
        await p.request().query(`SELECT TOP 0 * INTO [${newTable}] FROM [${srcTable}]`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      const p = await getDbPool(name, db);
      await p.request().query(`EXEC sp_rename '${oldName}', '${newName}'`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    try {
      const p = await getDbPool(name, db);
      if (op === "analyze" || op === "optimize") {
        await p.request().query(`UPDATE STATISTICS [${table}]`);
        return { ok: true, output: "UPDATE STATISTICS 完成" };
      } else if (op === "check") {
        const r = await p.request().query(`DBCC CHECKTABLE('${table}')`);
        return { ok: true, output: JSON.stringify(r.recordset ?? []) };
      } else {
        return { ok: false, output: "", error: "SQL Server 不支持 REPAIR" };
      }
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  searchInDatabase: async function(name, db, keyword, options = {}) {
    return buildSearchInDatabase(MssqlDriver)(name, db, keyword, options);
  },
  // ===== 通用会话/进程接口 =====
  async listSessions(name) {
    const p = getPool$1(name);
    const r = await p.request().query(`
      SELECT s.session_id AS id, s.login_name AS [user], s.host_name AS host,
             DB_NAME(s.database_id) AS db, r.command AS command, s.status AS state,
             DATEDIFF(SECOND, s.login_time, GETDATE()) AS duration,
             CAST(t.text AS NVARCHAR(MAX)) AS sql_text
      FROM sys.dm_exec_sessions s
      LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
      OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
      WHERE s.is_user_process = 1
      ORDER BY s.session_id`);
    return (r.recordset ?? []).map((row) => ({
      id: row.id,
      user: row.user ?? "",
      host: row.host ?? "",
      db: row.db ?? "",
      command: row.command ?? "",
      state: row.state ?? "",
      durationSec: Number(row.duration ?? 0),
      sql: row.sql_text ?? ""
    }));
  },
  async killSession(name, sessionId) {
    try {
      const id = Number(sessionId);
      if (!Number.isFinite(id)) return { ok: false, error: "无效的会话 SPID" };
      await getPool$1(name).request().query(`KILL ${id}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 监控：变量 + 状态 =====
  async serverStats(name) {
    const p = getPool$1(name);
    const variables = [];
    const status = [];
    try {
      const cfg = await p.request().query(
        `SELECT name, value_in_use AS value, description FROM sys.configurations ORDER BY name`
      );
      for (const r of cfg.recordset ?? []) {
        variables.push({ name: String(r.name), value: String(r.value ?? ""), group: "Configuration" });
      }
    } catch {
    }
    try {
      const perf = await p.request().query(
        `SELECT object_name, counter_name, instance_name, cntr_value
         FROM sys.dm_os_performance_counters
         WHERE object_name LIKE '%:Buffer Manager%'
            OR object_name LIKE '%:SQL Statistics%'
            OR object_name LIKE '%:General Statistics%'
            OR object_name LIKE '%:Locks%'`
      );
      for (const r of perf.recordset ?? []) {
        const row = r;
        const obj = String(row.object_name ?? "").replace(/^.*?:\s*/, "").trim();
        const cn = String(row.counter_name ?? "").trim();
        const inst = row.instance_name ? String(row.instance_name).trim() : "";
        status.push({
          name: inst ? `${cn} [${inst}]` : cn,
          value: String(row.cntr_value ?? ""),
          group: obj
        });
      }
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户管理 =====
  async listUsers(name) {
    const p = getPool$1(name);
    const r = await p.request().query(
      `SELECT name AS user, type_desc AS plugin, is_disabled AS locked
       FROM sys.server_principals
       WHERE type IN ('S', 'U', 'G')
       ORDER BY name`
    );
    return (r.recordset ?? []).map((row) => ({
      user: String(row.user ?? ""),
      plugin: String(row.plugin ?? ""),
      locked: !!row.locked,
      // is_srvrolemember 拿不到时退化为 false；UI 不强依赖
      superuser: false
    }));
  },
  async createUser(name, opts) {
    try {
      const p = getPool$1(name);
      const u = msIdent(opts.user);
      if (opts.password) {
        await p.request().query(
          `CREATE LOGIN ${u} WITH PASSWORD = ${msQuote(opts.password)}, CHECK_POLICY = OFF`
        );
      } else {
        await p.request().query(`CREATE LOGIN ${u} FROM WINDOWS`);
      }
      if (opts.superuser) {
        await p.request().query(`ALTER SERVER ROLE sysadmin ADD MEMBER ${u}`);
      }
      if (opts.defaultDb) {
        const dbU = msIdent(opts.defaultDb);
        await p.request().query(`USE ${dbU}; CREATE USER ${u} FOR LOGIN ${u}; ALTER ROLE db_owner ADD MEMBER ${u};`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      const p = getPool$1(name);
      try {
        await p.request().query(`DROP LOGIN ${msIdent(user)}`);
      } catch (e) {
        return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      await getPool$1(name).request().query(
        `ALTER LOGIN ${msIdent(user)} WITH PASSWORD = ${msQuote(password)}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    try {
      await getPool$1(name).request().query(
        `ALTER LOGIN ${msIdent(user)} ${locked ? "DISABLE" : "ENABLE"}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    try {
      const r = await getPool$1(name).request().query(
        `SELECT name FROM sys.server_principals WHERE name = ${msQuote(user)}`
      );
      if ((r.recordset ?? []).length === 0) return [];
      const grants = [];
      const r2 = await getPool$1(name).request().query(
        `SELECT permission_name, state_desc
         FROM sys.server_permissions
         WHERE grantee_principal_id = SUSER_ID(${msQuote(user)})`
      );
      for (const row of r2.recordset ?? []) {
        const x = row;
        grants.push(`${x.state_desc} ${x.permission_name}`);
      }
      const r3 = await getPool$1(name).request().query(
        `SELECT r.name AS role
         FROM sys.server_role_members m
         JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
         JOIN sys.server_principals u ON u.principal_id = m.member_principal_id
         WHERE u.name = ${msQuote(user)}`
      );
      for (const row of r3.recordset ?? []) {
        grants.push(`MEMBER OF ${row.role}`);
      }
      return grants;
    } catch (e) {
      return [`-- 无法读取授权: ${(e == null ? void 0 : e.message) ?? e}`];
    }
  },
  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "CONTROL" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const u = msIdent(change.user);
      const target = change.table ? `OBJECT::${change.db ? msIdent(change.db) + ".dbo." : ""}${msIdent(change.table)}` : change.db ? `DATABASE::${msIdent(change.db)}` : "SERVER";
      await getPool$1(name).request().query(
        `GRANT ${privs} ON ${target} TO ${u}${change.withGrantOption ? " WITH GRANT OPTION" : ""}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "CONTROL" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const u = msIdent(change.user);
      const target = change.table ? `OBJECT::${change.db ? msIdent(change.db) + ".dbo." : ""}${msIdent(change.table)}` : change.db ? `DATABASE::${msIdent(change.db)}` : "SERVER";
      await getPool$1(name).request().query(`REVOKE ${privs} ON ${target} FROM ${u}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function msIdent(s) {
  return "[" + String(s).replace(/]/g, "]]") + "]";
}
function msQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}
async function closeAllMssql() {
  for (const [n, p] of pools$1.entries()) {
    try {
      await p.close();
    } catch {
    }
    pools$1.delete(n);
  }
  for (const [k, p] of dbPools.entries()) {
    try {
      await p.close();
    } catch {
    }
    dbPools.delete(k);
  }
  configs$2.clear();
}
const EJSON = mongodb.BSON.EJSON;
const clients$4 = /* @__PURE__ */ new Map();
const configs$1 = /* @__PURE__ */ new Map();
const runningQueries$4 = /* @__PURE__ */ new Map();
function buildUri(cfg) {
  const auth = cfg.user ? `${encodeURIComponent(cfg.user)}:${encodeURIComponent(cfg.password)}@` : "";
  const authSrc = cfg.user ? "?authSource=admin" : "";
  return `mongodb://${auth}${cfg.host}:${cfg.port}/${authSrc}`;
}
function mongoTlsOptions(cfg) {
  var _a, _b;
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  if (!tls) return {};
  const out = {
    tls: true,
    tlsAllowInvalidCertificates: !tls.rejectUnauthorized
  };
  if (typeof ((_a = cfg.ssl) == null ? void 0 : _a.ca) === "string" && cfg.ssl.ca.trim() && !/-----BEGIN/.test(cfg.ssl.ca)) {
    out.tlsCAFile = cfg.ssl.ca.trim();
  }
  if (typeof ((_b = cfg.ssl) == null ? void 0 : _b.cert) === "string" && cfg.ssl.cert.trim() && !/-----BEGIN/.test(cfg.ssl.cert)) {
    out.tlsCertificateKeyFile = cfg.ssl.cert.trim();
  }
  return out;
}
function getClient$5(name) {
  const c = clients$4.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}
function bsonToDisplay(v) {
  var _a;
  if (v === null || v === void 0) return null;
  if (v instanceof mongodb.ObjectId) return `ObjectId("${v.toHexString()}")`;
  if (v instanceof Date) return `ISODate("${v.toISOString()}")`;
  if (v instanceof mongodb.Decimal128) return `NumberDecimal("${v.toString()}")`;
  if (v instanceof mongodb.Long) return `NumberLong("${v.toString()}")`;
  if (v instanceof mongodb.Int32) return Number(v.valueOf());
  if (v instanceof mongodb.Double) return Number(v.valueOf());
  if (v instanceof mongodb.Timestamp) return `Timestamp(${v.t}, ${v.i})`;
  if (v instanceof mongodb.Binary) {
    const b = v.buffer ?? ((_a = v.value) == null ? void 0 : _a.call(v)) ?? Buffer.alloc(0);
    const hex = Buffer.isBuffer(b) ? b.toString("hex") : Buffer.from(b).toString("hex");
    return `BinData(${v.sub_type ?? 0}, "${hex}")`;
  }
  if (Buffer.isBuffer(v)) return `BinData(0, "${v.toString("hex")}")`;
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v) || typeof v === "object" && v !== null) {
    try {
      return EJSON.stringify(v, { relaxed: true });
    } catch {
      return JSON.stringify(v);
    }
  }
  return v;
}
function mongoDocToRow(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc)) out[k] = bsonToDisplay(v);
  return out;
}
function parseEjsonValue(v) {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (!s) return v;
  let m;
  if (m = /^ObjectId\(\s*['"]([0-9a-fA-F]{24})['"]\s*\)$/.exec(s)) {
    return new mongodb.ObjectId(m[1]);
  }
  if (m = /^ISODate\(\s*['"]([^'"]+)['"]\s*\)$/.exec(s)) {
    const d = new Date(m[1]);
    return Number.isNaN(d.getTime()) ? s : d;
  }
  if (m = /^NumberDecimal\(\s*['"]([^'"]+)['"]\s*\)$/.exec(s)) {
    try {
      return mongodb.Decimal128.fromString(m[1]);
    } catch {
      return s;
    }
  }
  if (m = /^NumberLong\(\s*['"]?(-?\d+)['"]?\s*\)$/.exec(s)) {
    try {
      return mongodb.Long.fromString(m[1]);
    } catch {
      return s;
    }
  }
  if (m = /^BinData\(\s*(\d+)\s*,\s*['"]([0-9a-fA-F]*)['"]\s*\)$/.exec(s)) {
    return new mongodb.Binary(Buffer.from(m[2], "hex"), Number(m[1]));
  }
  if (/^[0-9a-fA-F]{24}$/.test(s)) return new mongodb.ObjectId(s);
  if (/^[[{]/.test(s)) {
    try {
      return EJSON.parse(s, { relaxed: true });
    } catch {
    }
  }
  return v;
}
function reviveDocument(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (v === null || v === void 0) {
      out[k] = v;
      continue;
    }
    if (typeof v === "object") {
      out[k] = v;
      continue;
    }
    out[k] = parseEjsonValue(v);
  }
  return out;
}
function bsonTypeName(v) {
  if (v === null || v === void 0) return "null";
  if (v instanceof mongodb.ObjectId) return "objectId";
  if (v instanceof Date) return "date";
  if (v instanceof mongodb.Decimal128) return "decimal";
  if (v instanceof mongodb.Long) return "long";
  if (v instanceof mongodb.Int32) return "int";
  if (v instanceof mongodb.Double) return "double";
  if (v instanceof mongodb.Timestamp) return "timestamp";
  if (v instanceof mongodb.Binary || Buffer.isBuffer(v)) return "binary";
  if (Array.isArray(v)) return "array";
  if (typeof v === "string") return "string";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "double";
  if (typeof v === "bigint") return "long";
  if (typeof v === "object") return "object";
  return typeof v;
}
function parseShellCommand(input) {
  const s = input.trim().replace(/;\s*$/, "");
  if (!s.startsWith("db")) return null;
  if (s === "db" || s === "db.") return null;
  if (/^db\.(adminCommand|runCommand|getCollectionNames|stats|version)\b/.test(s)) {
    const m = /^db\.(\w+)\((.*)\)\s*$/s.exec(s);
    if (m) {
      return {
        collection: "__db__",
        chain: [{ method: m[1], argsText: m[2] }],
        isDbCommand: true
      };
    }
  }
  let i = 3;
  if (s[2] !== ".") return null;
  let collEnd = i;
  while (collEnd < s.length && s[collEnd] !== ".") collEnd++;
  if (collEnd >= s.length) return null;
  const collection = s.slice(i, collEnd);
  if (!collection) return null;
  i = collEnd;
  const chain = [];
  while (i < s.length) {
    if (s[i] !== ".") return null;
    i++;
    let me = i;
    while (me < s.length && /[A-Za-z0-9_$]/.test(s[me])) me++;
    if (me === i) return null;
    const method = s.slice(i, me);
    i = me;
    if (s[i] !== "(") return null;
    const start = i;
    let depth = 0;
    let inSingle = false, inDouble = false, inBack = false, escape = false;
    while (i < s.length) {
      const ch = s[i];
      if (escape) {
        escape = false;
        i++;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        i++;
        continue;
      }
      if (inSingle) {
        if (ch === "'") inSingle = false;
        i++;
        continue;
      }
      if (inDouble) {
        if (ch === '"') inDouble = false;
        i++;
        continue;
      }
      if (inBack) {
        if (ch === "`") inBack = false;
        i++;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        i++;
        continue;
      }
      if (ch === "`") {
        inBack = true;
        i++;
        continue;
      }
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        depth--;
        i++;
        if (depth === 0) break;
        continue;
      }
      i++;
    }
    if (depth !== 0) return null;
    const argsText = s.slice(start + 1, i - 1);
    chain.push({ method, argsText });
  }
  if (chain.length === 0) return null;
  return { collection, chain };
}
function parseShellArgs(argsText) {
  const t = argsText.trim();
  if (!t) return [];
  const normalized = relaxJsonKeys(t);
  try {
    const arr = EJSON.parse(`[${normalized}]`, { relaxed: true });
    return Array.isArray(arr) ? arr : [arr];
  } catch (e) {
    throw new Error(`参数解析失败: ${(e == null ? void 0 : e.message) ?? e}（应为 JSON / EJSON）`);
  }
}
function relaxJsonKeys(text) {
  let out = "";
  let inSingle = false, inDouble = false, inBack = false, escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      out += ch;
      escape = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escape = true;
      continue;
    }
    if (inSingle) {
      out += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBack) {
      out += ch;
      if (ch === "`") inBack = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += '"';
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === "`") {
      inBack = true;
      out += ch;
      continue;
    }
    if (ch === "{" || ch === ",") {
      out += ch;
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) {
        out += text[j];
        j++;
      }
      if (j < text.length && /[A-Za-z_$]/.test(text[j])) {
        let k = j;
        while (k < text.length && /[A-Za-z0-9_$]/.test(text[k])) k++;
        let p = k;
        while (p < text.length && /\s/.test(text[p])) p++;
        if (p < text.length && text[p] === ":") {
          const ident2 = text.slice(j, k);
          out += `"${ident2}"`;
          i = k - 1;
          continue;
        }
      }
      continue;
    }
    out += ch;
  }
  return out;
}
const MongoDriver = {
  type: "MongoDB",
  async test(cfg) {
    const c = new mongodb.MongoClient(buildUri(cfg), { serverSelectionTimeoutMS: 5e3, ...mongoTlsOptions(cfg) });
    try {
      await c.connect();
      await c.db().command({ ping: 1 });
      await c.close();
      return { ok: true };
    } catch (e) {
      try {
        await c.close();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (clients$4.has(cfg.name)) return { ok: true };
    try {
      const c = new mongodb.MongoClient(buildUri(cfg), { serverSelectionTimeoutMS: 5e3, ...mongoTlsOptions(cfg) });
      await c.connect();
      await c.db().command({ ping: 1 });
      clients$4.set(cfg.name, c);
      configs$1.set(cfg.name, cfg);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const c = clients$4.get(name);
    if (c) {
      try {
        await c.close();
      } catch {
      }
      clients$4.delete(name);
    }
    configs$1.delete(name);
    for (const [qid, info] of Array.from(runningQueries$4.entries())) {
      if (info.connName === name) runningQueries$4.delete(qid);
    }
  },
  async listDatabases(name) {
    const c = getClient$5(name);
    const r = await c.db().admin().listDatabases();
    return r.databases.map((d) => d.name).sort();
  },
  async listTables(name, db) {
    var _a;
    const c = getClient$5(name);
    const colls = await c.db(db).listCollections({}, { nameOnly: false }).toArray();
    const out = [];
    for (const col of colls) {
      if (col.type === "view") continue;
      let count = 0;
      let engineLabel = "collection";
      const opts = col.options ?? {};
      if (opts.capped) engineLabel = "capped";
      if (opts.timeseries) engineLabel = "timeseries";
      if (opts.viewOn) engineLabel = "view";
      try {
        count = await c.db(db).collection(col.name).estimatedDocumentCount();
      } catch {
      }
      const commentBits = [];
      if (opts.capped) commentBits.push(`capped: max=${opts.max ?? "-"} size=${opts.size ?? "-"}B`);
      if ((_a = opts.timeseries) == null ? void 0 : _a.timeField) commentBits.push(`timeseries(timeField=${opts.timeseries.timeField})`);
      if (opts.validator) commentBits.push("schema validator");
      out.push({
        name: col.name,
        rows: count,
        engine: `MongoDB · ${engineLabel}`,
        comment: commentBits.join(" · ")
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  },
  async listViews(name, db) {
    const c = getClient$5(name);
    const colls = await c.db(db).listCollections({ type: "view" }).toArray();
    return colls.map((col) => col.name).sort();
  },
  async listFunctions() {
    return { functions: [], procedures: [] };
  },
  async listSequences() {
    return [];
  },
  async listMaterializedViews() {
    return [];
  },
  async listSynonyms() {
    return [];
  },
  async listPartitions() {
    return [];
  },
  async listTriggers(name, db) {
    return [];
  },
  async getTableColumns(name, db, table) {
    const c = getClient$5(name);
    const coll = c.db(db).collection(table);
    let indexes = [];
    try {
      indexes = await coll.indexes();
    } catch {
    }
    const uniqueFields = /* @__PURE__ */ new Set();
    for (const idx of indexes) {
      if (idx.unique) for (const k of Object.keys(idx.key ?? {})) uniqueFields.add(k);
    }
    let docs = [];
    try {
      docs = await coll.find({}, { limit: 200 }).toArray();
    } catch {
    }
    const fields = /* @__PURE__ */ new Map();
    for (let i = 0; i < docs.length; i++) {
      for (const [k, v] of Object.entries(docs[i])) {
        const meta = fields.get(k) ?? { types: /* @__PURE__ */ new Set(), nullCount: 0, total: 0, firstSeen: i };
        meta.total++;
        if (v === null || v === void 0) meta.nullCount++;
        meta.types.add(bsonTypeName(v));
        fields.set(k, meta);
      }
    }
    const ordered = Array.from(fields.entries()).sort((a, b) => {
      if (a[0] === "_id") return -1;
      if (b[0] === "_id") return 1;
      return a[1].firstSeen - b[1].firstSeen;
    });
    return ordered.map(([n, meta]) => {
      const types = Array.from(meta.types).sort();
      const typeStr = types.length === 0 ? "mixed" : types.join("|");
      const inferredNullable = meta.total === 0 ? true : meta.nullCount > 0 || meta.total < docs.length;
      return {
        name: n,
        type: typeStr,
        nullable: n === "_id" ? false : inferredNullable,
        pk: n === "_id",
        comment: docs.length === 0 ? "(空集合，无样本)" : uniqueFields.has(n) ? `存在唯一索引 · 抽样 ${meta.total}/${docs.length}` : `抽样 ${meta.total}/${docs.length}`
      };
    });
  },
  async getTableIndexes(name, db, table) {
    const c = getClient$5(name);
    try {
      const indexes = await c.db(db).collection(table).indexes();
      return indexes.map((idx) => {
        const keyEntries = Object.entries(idx.key ?? {});
        const cols = keyEntries.map(([k, dir]) => `${k}${typeof dir === "number" ? `:${dir}` : `:${dir}`}`);
        const dirVals = keyEntries.map((e) => e[1]);
        let type = "BTREE";
        if (dirVals.includes("text")) type = "TEXT";
        else if (dirVals.includes("hashed")) type = "HASH";
        else if (dirVals.includes("2d") || dirVals.includes("2dsphere")) type = "GEO";
        return {
          name: String(idx.name ?? "?"),
          type,
          method: type,
          columns: cols,
          unique: !!idx.unique,
          comment: [
            idx.sparse ? "sparse" : "",
            idx.partialFilterExpression ? "partial" : "",
            idx.expireAfterSeconds !== void 0 ? `TTL=${idx.expireAfterSeconds}s` : "",
            idx.background ? "background" : ""
          ].filter(Boolean).join(" · ")
        };
      });
    } catch {
      return [];
    }
  },
  async getTableForeignKeys() {
    return [];
  },
  async getTableData(name, db, table, page, pageSize) {
    const c = getClient$5(name);
    const coll = c.db(db).collection(table);
    let total = 0;
    try {
      total = await coll.estimatedDocumentCount();
    } catch {
    }
    const offset = Math.max(0, (page - 1) * pageSize);
    const docs = await coll.find({}, { skip: offset, limit: pageSize, sort: { _id: 1 } }).toArray();
    return {
      rows: docs.map((d) => mongoDocToRow(d)),
      total
    };
  },
  async getAllTableData(name, db, table) {
    const c = getClient$5(name);
    const docs = await c.db(db).collection(table).find({}, { sort: { _id: 1 } }).toArray();
    return docs.map((d) => mongoDocToRow(d));
  },
  // ===== 命令 / 脚本 =====
  async execute(name, command, db) {
    return runMongoCommand(name, command, db);
  },
  async executeScript(name, sql2, db) {
    var _a;
    const stmts = splitMongoScript(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await runMongoCommand(name, stmt, db);
        if (r.error) {
          results.push({ sql: stmt, ok: false, error: r.error });
          totalFail++;
        } else {
          results.push({ sql: stmt, ok: true, rowCount: ((_a = r.rows) == null ? void 0 : _a.length) ?? 0, affectedRows: r.affectedRows });
          totalOk++;
        }
      } catch (e) {
        results.push({ sql: stmt, ok: false, error: (e == null ? void 0 : e.message) ?? String(e) });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async executeCancellable(name, sql2, db, queryId) {
    const c = getClient$5(name);
    const session = c.startSession();
    runningQueries$4.set(queryId, { connName: name, session });
    try {
      return await runMongoCommand(name, sql2, db, session);
    } finally {
      runningQueries$4.delete(queryId);
      try {
        await session.endSession();
      } catch {
      }
    }
  },
  async cancelQuery(_name, queryId) {
    const info = runningQueries$4.get(queryId);
    if (!info) return { ok: false, error: "查询已结束或不存在" };
    try {
      try {
        await info.session.abortTransaction();
      } catch {
      }
      try {
        await info.session.endSession();
      } catch {
      }
      runningQueries$4.delete(queryId);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async getCreateTableDDL(name, db, table) {
    return buildCollectionDDL(name, db, table);
  },
  async getObjectDDL(name, db, kind, objName) {
    if (kind === "TABLE" || kind === "VIEW" || kind === "MATERIALIZED_VIEW") {
      return buildCollectionDDL(name, db, objName);
    }
    return `// MongoDB 不支持对象类型: ${kind}`;
  },
  async createDatabase(name, db) {
    try {
      const c = getClient$5(name);
      await c.db(db).createCollection("__navicat_init__");
      await c.db(db).collection("__navicat_init__").drop();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getClient$5(name).db(db).dropDatabase();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropTable(name, db, table) {
    try {
      await getClient$5(name).db(db).collection(table).drop();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await getClient$5(name).db(db).collection(table).deleteMany({});
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options ?? {} };
    const c = getClient$5(name);
    const tables = await this.listTables(name, db);
    const lines = [];
    lines.push(`// Navicat MongoDB 导出 (mongosh 脚本)`);
    lines.push(`// Database: ${db}`);
    lines.push(`// Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push(`// 用法: mongosh "<connection>/${db}" --file dump.mongo.js`);
    lines.push(``);
    lines.push(`use("${jsString(db)}");`);
    lines.push(``);
    for (const t of tables) {
      lines.push(`// ===== Collection: ${t.name} =====`);
      if (opts.addDropTable) {
        lines.push(`db.${t.name}.drop();`);
      }
      if (opts.includeStructure) {
        const ddl = await buildCollectionDDL(name, db, t.name);
        lines.push(ddl.replace(/^\/\/ Navicat .*$/m, "").trim());
        lines.push("");
      }
      if (opts.includeData) {
        const docs = await c.db(db).collection(t.name).find().toArray();
        if (docs.length > 0) {
          for (let i = 0; i < docs.length; i += 500) {
            const slice = docs.slice(i, i + 500);
            lines.push(`db.${t.name}.insertMany(${EJSON.stringify(slice, { relaxed: true })});`);
          }
        } else {
          lines.push(`// (空集合 ${t.name})`);
        }
        lines.push("");
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$5(name);
      const coll = c.db(db).collection(table);
      if (mode === "replace") await coll.deleteMany({});
      const docs = rows.map((r2) => {
        const d = {};
        for (const col of columns) {
          if (r2[col] === void 0) continue;
          const v = parseEjsonValue(r2[col]);
          if (v === null && col === "_id") continue;
          d[col] = v;
        }
        return d;
      });
      if (mode === "update") {
        let modified = 0;
        for (const doc of docs) {
          const id = doc._id;
          if (id === void 0) {
            await coll.insertOne(doc);
            modified++;
          } else {
            const r2 = await coll.replaceOne({ _id: id }, doc, { upsert: true });
            modified += (r2.modifiedCount ?? 0) + (r2.upsertedCount ?? 0);
          }
        }
        return { ok: true, affectedRows: modified };
      }
      const r = await coll.insertMany(docs, { ordered: mode !== "copy" });
      return { ok: true, affectedRows: r.insertedCount };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$5(name);
      const coll = c.db(db).collection(table);
      const filter = buildPkFilter(pkColumns, pkValues);
      const safeChanges = { ...changes };
      delete safeChanges._id;
      const revived = reviveDocument(safeChanges);
      const r = await coll.updateOne(filter, { $set: revived });
      if (r.matchedCount === 0) {
        return { ok: false, affectedRows: 0, error: "没有文档与主键匹配（可能已被删除）" };
      }
      return { ok: true, affectedRows: r.modifiedCount };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$5(name);
      const coll = c.db(db).collection(table);
      const filters = pkValuesList.map((pkv) => buildPkFilter(pkColumns, pkv));
      const r = await coll.deleteMany({ $or: filters });
      return { ok: true, affectedRows: r.deletedCount };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const c = getClient$5(name);
      const coll = c.db(db).collection(table);
      const doc = {};
      for (const [k, v] of Object.entries(row)) {
        if (v === void 0) continue;
        if (k === "_id" && (v === null || v === "")) continue;
        doc[k] = parseEjsonValue(v);
      }
      const r = await coll.insertOne(doc);
      return {
        ok: true,
        affectedRows: r.acknowledged ? 1 : 0,
        insertedId: r.insertedId instanceof mongodb.ObjectId ? r.insertedId.toHexString() : String(r.insertedId)
      };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "MongoDB 不支持库级字符集修改" };
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    var _a;
    try {
      const c = getClient$5(name);
      const colls = await c.db(db).listCollections({ name: srcTable }, { nameOnly: false }).toArray();
      const opts = ((_a = colls[0]) == null ? void 0 : _a.options) ?? {};
      const safeOpts = {};
      for (const k of ["capped", "size", "max", "storageEngine", "validator", "validationLevel", "validationAction", "collation", "expireAfterSeconds", "timeseries"]) {
        if (opts[k] !== void 0) safeOpts[k] = opts[k];
      }
      await c.db(db).createCollection(newTable, safeOpts);
      try {
        const idx = await c.db(db).collection(srcTable).indexes();
        const toCreate = idx.filter((i) => i.name !== "_id_").map((i) => ({
          key: i.key,
          name: i.name,
          unique: i.unique,
          sparse: i.sparse,
          partialFilterExpression: i.partialFilterExpression,
          expireAfterSeconds: i.expireAfterSeconds,
          collation: i.collation
        }));
        if (toCreate.length > 0) {
          await c.db(db).collection(newTable).createIndexes(toCreate);
        }
      } catch {
      }
      if (includeData) {
        await c.db(db).collection(srcTable).aggregate([{ $merge: { into: newTable, whenMatched: "replace" } }]).toArray();
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      await getClient$5(name).db(db).collection(oldName).rename(newName);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async maintainTable(name, db, table, op) {
    try {
      const c = getClient$5(name);
      if (op === "analyze") {
        const r = await c.db(db).command({ collStats: table });
        return { ok: true, output: EJSON.stringify(r, { relaxed: true }) };
      } else if (op === "optimize") {
        try {
          const r = await c.db(db).command({ compact: table, force: true });
          return { ok: true, output: `compact ok
${EJSON.stringify(r, { relaxed: true })}` };
        } catch (e) {
          return { ok: false, output: "", error: `compact 失败: ${(e == null ? void 0 : e.message) ?? e}（副本集成员请在 secondary 上手动执行）` };
        }
      } else if (op === "repair") {
        const r = await c.db(db).command({ reIndex: table });
        return { ok: true, output: `reIndex ok
${EJSON.stringify(r, { relaxed: true })}` };
      } else if (op === "check") {
        const r = await c.db(db).command({ validate: table, full: false });
        return { ok: true, output: EJSON.stringify(r, { relaxed: true }) };
      }
      return { ok: false, output: "", error: "未知操作" };
    } catch (e) {
      return { ok: false, output: "", error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async searchInDatabase(name, db, keyword, options) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options ?? {} };
    const objects = [];
    const rows = [];
    if (!keyword) return { objects, rows };
    try {
      const c = getClient$5(name);
      const colls = await c.db(db).listCollections().toArray();
      if (opts.searchObjectNames) {
        for (const col of colls) {
          const hay = opts.caseSensitive ? col.name : col.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: "table", name: col.name, table: col.name });
          }
        }
      }
      if (opts.searchData) {
        const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const flag = opts.caseSensitive ? "" : "i";
        for (const col of colls) {
          if (col.type === "view") continue;
          try {
            const sample = await c.db(db).collection(col.name).find().limit(50).toArray();
            const stringFields = inferStringFields(sample);
            if (stringFields.length === 0) continue;
            const orClauses = stringFields.map((f) => ({ [f]: { $regex: escaped, $options: flag } }));
            const matches = await c.db(db).collection(col.name).find({ $or: orClauses }, { limit: 200 }).toArray();
            for (const m of matches) {
              for (const f of stringFields) {
                const v = m[f];
                if (typeof v === "string") {
                  const hay = opts.caseSensitive ? v : v.toLowerCase();
                  if (hay.includes(opts.caseSensitive ? keyword : keyword.toLowerCase())) {
                    rows.push({
                      table: col.name,
                      column: f,
                      value: v.slice(0, 200),
                      pk: { _id: m._id instanceof mongodb.ObjectId ? m._id.toHexString() : String(m._id) }
                    });
                  }
                }
              }
              if (rows.length >= 500) break;
            }
            if (rows.length >= 500) break;
          } catch {
          }
        }
      }
    } catch {
    }
    return { objects, rows };
  },
  // ===== 监控：会话 / 进程 =====
  async listSessions(name) {
    const c = getClient$5(name);
    try {
      const ops = await c.db("admin").command({ currentOp: 1, $all: true });
      const inprog = (ops == null ? void 0 : ops.inprog) ?? [];
      return inprog.map((o) => {
        var _a, _b;
        return {
          id: o.opid ?? o.client ?? o.connectionId ?? "unknown",
          user: ((_b = (_a = o.effectiveUsers) == null ? void 0 : _a[0]) == null ? void 0 : _b.user) ?? "",
          host: o.client ?? "",
          db: o.ns ?? "",
          command: typeof o.op === "string" ? o.op : "op",
          state: o.waitingForLock ? "waiting" : "running",
          durationSec: typeof o.secs_running === "number" ? o.secs_running : 0,
          sql: o.command ? EJSON.stringify(o.command, { relaxed: true }).slice(0, 500) : ""
        };
      });
    } catch {
      return [];
    }
  },
  async killSession(name, sessionId) {
    const c = getClient$5(name);
    try {
      const opid = Number(sessionId);
      if (!Number.isFinite(opid)) return { ok: false, error: "无效的 opid" };
      await c.db("admin").command({ killOp: 1, op: opid });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 服务器统计 =====
  async serverStats(name) {
    const c = getClient$5(name);
    const variables = [];
    const status = [];
    try {
      const buildInfo = await c.db("admin").command({ buildInfo: 1 });
      for (const k of ["version", "gitVersion", "sysInfo", "maxBsonObjectSize", "storageEngines", "modules", "allocator", "javascriptEngine", "bits", "debug", "openssl"]) {
        if (buildInfo[k] !== void 0) {
          variables.push({ name: k, value: jsonString(buildInfo[k]), group: "BuildInfo" });
        }
      }
    } catch {
    }
    try {
      const params = await c.db("admin").command({ getParameter: "*" }).catch(() => ({}));
      for (const [k, v] of Object.entries(params)) {
        if (k === "ok" || k === "$clusterTime" || k === "operationTime") continue;
        variables.push({ name: k, value: jsonString(v), group: "Parameter" });
      }
    } catch {
    }
    try {
      const hostInfo = await c.db("admin").command({ hostInfo: 1 });
      flattenInto$1(hostInfo.system ?? {}, "", "HostInfo.system", variables);
      flattenInto$1(hostInfo.os ?? {}, "", "HostInfo.os", variables);
      flattenInto$1(hostInfo.extra ?? {}, "", "HostInfo.extra", variables);
    } catch {
    }
    try {
      const ss = await c.db("admin").command({ serverStatus: 1 });
      for (const k of ["connections", "opcounters", "opcountersRepl", "network", "mem", "globalLock", "locks", "wiredTiger", "metrics", "transactions", "tcmalloc", "extra_info", "asserts", "flowControl"]) {
        if ((ss == null ? void 0 : ss[k]) && typeof ss[k] === "object") {
          flattenInto$1(ss[k], "", k, status);
        }
      }
      for (const k of ["host", "version", "process", "pid", "uptime", "uptimeMillis", "localTime"]) {
        if ((ss == null ? void 0 : ss[k]) !== void 0) status.push({ name: k, value: jsonString(ss[k]), group: "general" });
      }
    } catch {
    }
    try {
      const repl = await c.db("admin").command({ replSetGetStatus: 1 });
      flattenInto$1(repl, "", "ReplicaSet", status);
    } catch {
    }
    try {
      const sh = await c.db("admin").command({ getShardMap: 1 });
      flattenInto$1(sh, "", "Sharding", status);
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户管理 =====
  async listUsers(name, db) {
    const c = getClient$5(name);
    try {
      const targetDb = db ?? "admin";
      const r = await c.db(targetDb).command({ usersInfo: 1 });
      return (r.users ?? []).map((u) => ({
        user: String(u.user ?? ""),
        host: String(u.db ?? targetDb),
        plugin: Array.isArray(u.mechanisms) ? u.mechanisms.join(",") : "SCRAM",
        locked: false,
        superuser: Array.isArray(u.roles) && u.roles.some((rr) => rr.role === "root" || rr.role === "userAdminAnyDatabase" || rr.role === "dbOwner"),
        comment: Array.isArray(u.roles) ? u.roles.map((rr) => `${rr.role}@${rr.db}`).join(", ") : ""
      }));
    } catch {
      return [];
    }
  },
  async createUser(name, opts) {
    const c = getClient$5(name);
    try {
      const targetDb = opts.defaultDb ?? "admin";
      const roles = opts.superuser ? [{ role: "root", db: "admin" }] : [{ role: "readWrite", db: targetDb }];
      await c.db(targetDb).command({
        createUser: opts.user,
        pwd: opts.password ?? opts.user,
        roles
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user, host) {
    const c = getClient$5(name);
    try {
      await c.db(host || "admin").command({ dropUser: user });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password, host) {
    const c = getClient$5(name);
    try {
      await c.db(host || "admin").command({ updateUser: user, pwd: password });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked() {
    return { ok: false, error: "MongoDB 没有原生 LOCK 概念，请改密 / DROP 用户后重建" };
  },
  async listUserGrants(name, user, host) {
    const c = getClient$5(name);
    try {
      const r = await c.db(host || "admin").command({
        usersInfo: { user, db: host || "admin" },
        showPrivileges: true
      });
      const u = (r.users ?? [])[0];
      if (!u) return [];
      const grants = [];
      for (const role of u.roles ?? []) grants.push(`ROLE ${role.role} ON ${role.db}`);
      for (const p of u.inheritedPrivileges ?? []) {
        const res = p.resource ? jsonString(p.resource) : "?";
        const acts = (p.actions ?? []).join(",");
        grants.push(`PRIV ${acts} ON ${res}`);
      }
      return grants;
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    const c = getClient$5(name);
    try {
      const targetDb = change.db || "admin";
      const role = change.privileges === "ALL" ? "dbOwner" : change.privileges.every((p) => p.toUpperCase() === "SELECT") ? "read" : "readWrite";
      await c.db(targetDb).command({
        grantRolesToUser: change.user,
        roles: [{ role, db: targetDb }]
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    const c = getClient$5(name);
    try {
      const targetDb = change.db || "admin";
      const role = change.privileges === "ALL" ? "dbOwner" : change.privileges.every((p) => p.toUpperCase() === "SELECT") ? "read" : "readWrite";
      await c.db(targetDb).command({
        revokeRolesFromUser: change.user,
        roles: [{ role, db: targetDb }]
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function buildPkFilter(pkColumns, pkValues) {
  const filter = {};
  if (pkColumns.length === 0) {
    if (pkValues._id !== void 0) filter._id = parseEjsonValue(pkValues._id);
    return filter;
  }
  for (const col of pkColumns) {
    const v = pkValues[col];
    filter[col] = col === "_id" ? parseEjsonValue(v) : v;
  }
  return filter;
}
async function runMongoCommand(name, command, db, session) {
  const c = getClient$5(name);
  const text = (command ?? "").trim().replace(/;\s*$/, "");
  if (!text) return { rows: [] };
  if (text.startsWith("{")) {
    try {
      const parsed2 = EJSON.parse(relaxJsonKeys(text), { relaxed: true });
      const r = await c.db(db ?? "admin").command(parsed2, { session });
      return { rows: [mongoDocToRow(r)] };
    } catch (e) {
      return { error: `命令执行失败: ${(e == null ? void 0 : e.message) ?? e}` };
    }
  }
  const parsed = parseShellCommand(text);
  if (!parsed) {
    return { error: 'MongoDB 命令解析失败：请输入 JSON（如 {"ping":1}）或 mongosh 风格调用（如 db.coll.find({}).limit(10)）' };
  }
  try {
    return await execShellChain(c, db, parsed, session);
  } catch (e) {
    return { error: (e == null ? void 0 : e.message) ?? String(e) };
  }
}
async function execShellChain(c, db, parsed, session) {
  const dbName = db ?? "admin";
  if (parsed.isDbCommand) {
    const m = parsed.chain[0];
    const args = parseShellArgs(m.argsText);
    if (m.method === "adminCommand") {
      const r = await c.db("admin").command(args[0], { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === "runCommand") {
      const r = await c.db(dbName).command(args[0], { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === "getCollectionNames") {
      const list = await c.db(dbName).listCollections().toArray();
      return { rows: list.map((x) => ({ name: x.name, type: x.type })) };
    }
    if (m.method === "stats") {
      const r = await c.db(dbName).command({ dbStats: 1 }, { session });
      return { rows: [mongoDocToRow(r)] };
    }
    if (m.method === "version") {
      const r = await c.db("admin").command({ buildInfo: 1 }, { session });
      return { rows: [{ version: r.version }] };
    }
    return { error: `不支持的 db.${m.method}(...) 调用` };
  }
  const coll = c.db(dbName).collection(parsed.collection);
  const head = parsed.chain[0];
  const headArgs = parseShellArgs(head.argsText);
  const tail = parsed.chain.slice(1);
  let limit;
  let skip;
  let sort;
  let project;
  let returnAsCount = false;
  let returnAsExplain;
  for (const t of tail) {
    const a = parseShellArgs(t.argsText);
    if (t.method === "limit") limit = Number(a[0]);
    else if (t.method === "skip") skip = Number(a[0]);
    else if (t.method === "sort") sort = a[0];
    else if (t.method === "project" || t.method === "projection") project = a[0];
    else if (t.method === "count" || t.method === "size") returnAsCount = true;
    else if (t.method === "explain") returnAsExplain = a[0] === "executionStats" ? "executionStats" : "queryPlanner";
    else if (t.method === "toArray" || t.method === "forEach" || t.method === "pretty" || t.method === "next") ;
    else throw new Error(`不支持的 cursor 修饰符: ${t.method}`);
  }
  switch (head.method) {
    case "find": {
      const filter = headArgs[0] ?? {};
      const proj = headArgs[1] ?? project;
      let cursor = coll.find(filter, { projection: proj, session });
      if (sort) cursor = cursor.sort(sort);
      if (skip) cursor = cursor.skip(skip);
      if (limit) cursor = cursor.limit(limit);
      if (returnAsExplain) {
        const ex = await cursor.explain(returnAsExplain);
        return { rows: [mongoDocToRow(ex)] };
      }
      if (returnAsCount) {
        const n = await coll.countDocuments(filter, { session });
        return { rows: [{ count: n }] };
      }
      const docs = await cursor.toArray();
      return { rows: docs.map((d) => mongoDocToRow(d)) };
    }
    case "findOne": {
      const filter = headArgs[0] ?? {};
      const proj = headArgs[1] ?? project;
      const doc = await coll.findOne(filter, { projection: proj, session });
      return { rows: doc ? [mongoDocToRow(doc)] : [] };
    }
    case "count":
    case "countDocuments": {
      const filter = headArgs[0] ?? {};
      const n = await coll.countDocuments(filter, { session });
      return { rows: [{ count: n }] };
    }
    case "estimatedDocumentCount": {
      const n = await coll.estimatedDocumentCount();
      return { rows: [{ count: n }] };
    }
    case "distinct": {
      const field = String(headArgs[0]);
      const filter = headArgs[1] ?? {};
      const arr = await coll.distinct(field, filter, { session });
      return { rows: arr.map((v, i) => ({ "#": i + 1, value: bsonToDisplay(v) })) };
    }
    case "aggregate": {
      const pipeline = headArgs[0] ?? [];
      const docs = await coll.aggregate(pipeline, { session, allowDiskUse: true }).toArray();
      return { rows: docs.map((d) => mongoDocToRow(d)) };
    }
    case "insertOne": {
      const doc = headArgs[0];
      const r = await coll.insertOne(doc, { session });
      return { rows: [{ acknowledged: r.acknowledged, insertedId: bsonToDisplay(r.insertedId) }], affectedRows: 1 };
    }
    case "insertMany": {
      const docs = headArgs[0];
      const r = await coll.insertMany(docs, { session });
      return {
        rows: [{ acknowledged: r.acknowledged, insertedCount: r.insertedCount }],
        affectedRows: r.insertedCount
      };
    }
    case "updateOne": {
      const filter = headArgs[0];
      const update = headArgs[1];
      const opts = headArgs[2] ?? {};
      const r = await coll.updateOne(filter, update, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount, upsertedId: r.upsertedId ? bsonToDisplay(r.upsertedId) : null }],
        affectedRows: r.modifiedCount
      };
    }
    case "updateMany": {
      const filter = headArgs[0];
      const update = headArgs[1];
      const opts = headArgs[2] ?? {};
      const r = await coll.updateMany(filter, update, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount }],
        affectedRows: r.modifiedCount
      };
    }
    case "replaceOne": {
      const filter = headArgs[0];
      const replacement = headArgs[1];
      const opts = headArgs[2] ?? {};
      const r = await coll.replaceOne(filter, replacement, { ...opts, session });
      return {
        rows: [{ matchedCount: r.matchedCount, modifiedCount: r.modifiedCount, upsertedCount: r.upsertedCount }],
        affectedRows: r.modifiedCount
      };
    }
    case "deleteOne": {
      const filter = headArgs[0];
      const r = await coll.deleteOne(filter, { session });
      return { rows: [{ deletedCount: r.deletedCount }], affectedRows: r.deletedCount };
    }
    case "deleteMany":
    case "remove": {
      const filter = headArgs[0] ?? {};
      const r = await coll.deleteMany(filter, { session });
      return { rows: [{ deletedCount: r.deletedCount }], affectedRows: r.deletedCount };
    }
    case "createIndex": {
      const keys = headArgs[0];
      const opts = headArgs[1] ?? {};
      const idxName = await coll.createIndex(keys, opts);
      return { rows: [{ createdIndex: idxName }] };
    }
    case "createIndexes": {
      const idx = headArgs[0];
      const r = await coll.createIndexes(idx);
      return { rows: r.map((n, i) => ({ "#": i + 1, name: n })) };
    }
    case "dropIndex": {
      const r = await coll.dropIndex(String(headArgs[0]));
      return { rows: [mongoDocToRow(r)] };
    }
    case "dropIndexes": {
      const r = await coll.dropIndexes();
      return { rows: [mongoDocToRow(r)] };
    }
    case "getIndexes":
    case "indexes": {
      const idx = await coll.indexes();
      return { rows: idx.map((i) => mongoDocToRow(i)) };
    }
    case "stats": {
      const r = await c.db(dbName).command({ collStats: parsed.collection });
      return { rows: [mongoDocToRow(r)] };
    }
    case "drop": {
      const r = await coll.drop();
      return { rows: [{ dropped: r }] };
    }
    case "renameCollection": {
      const newName = String(headArgs[0]);
      await coll.rename(newName);
      return { rows: [{ ok: 1, renamedTo: newName }] };
    }
    case "bulkWrite": {
      const ops = headArgs[0];
      const r = await coll.bulkWrite(ops, { session });
      return { rows: [{
        insertedCount: r.insertedCount,
        matchedCount: r.matchedCount,
        modifiedCount: r.modifiedCount,
        deletedCount: r.deletedCount,
        upsertedCount: r.upsertedCount
      }], affectedRows: (r.modifiedCount ?? 0) + (r.insertedCount ?? 0) + (r.deletedCount ?? 0) + (r.upsertedCount ?? 0) };
    }
    default:
      throw new Error(`不支持的方法: ${head.method}`);
  }
}
function splitMongoScript(text) {
  const out = [];
  let buf = "";
  let inSingle = false, inDouble = false, inBack = false, escape = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      buf += ch;
      escape = false;
      continue;
    }
    if (ch === "\\") {
      buf += ch;
      escape = true;
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBack) {
      buf += ch;
      if (ch === "`") inBack = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === "`") {
      inBack = true;
      buf += ch;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
      buf += ch;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      buf += ch;
      continue;
    }
    if (ch === ";" && depth === 0) {
      const s = buf.trim();
      if (s) out.push(s);
      buf = "";
      continue;
    }
    buf += ch;
  }
  const last = buf.trim();
  if (last) {
    for (const piece of last.split(/\n(?=db\.|use\b|\{)/)) {
      const p = piece.trim();
      if (p) out.push(p);
    }
  }
  return out;
}
async function buildCollectionDDL(name, db, table) {
  try {
    const c = getClient$5(name);
    const colls = await c.db(db).listCollections({ name: table }, { nameOnly: false }).toArray();
    if (colls.length === 0) return `// 集合不存在: ${db}.${table}`;
    const meta = colls[0];
    const opts = meta.options ?? {};
    const lines = [];
    lines.push(`// Navicat MongoDB DDL`);
    lines.push(`// Database:   ${db}`);
    lines.push(`// Collection: ${table}`);
    lines.push(`// Type:       ${meta.type ?? "collection"}`);
    lines.push("");
    lines.push(`use("${jsString(db)}");`);
    lines.push("");
    if (meta.type === "view" && opts.viewOn) {
      lines.push(`db.createView(${EJSON.stringify({ name: table }, { relaxed: true })}, ${jsString(opts.viewOn)}, ${EJSON.stringify(opts.pipeline ?? [], { relaxed: true })});`);
    } else if (opts.timeseries) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ timeseries: opts.timeseries, expireAfterSeconds: opts.expireAfterSeconds }, { relaxed: true })});`);
    } else if (opts.capped) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ capped: true, size: opts.size, max: opts.max }, { relaxed: true })});`);
    } else if (opts.validator) {
      lines.push(`db.createCollection(${jsString(table)}, ${EJSON.stringify({ validator: opts.validator, validationLevel: opts.validationLevel, validationAction: opts.validationAction }, { relaxed: true })});`);
    } else {
      lines.push(`db.createCollection(${jsString(table)});`);
    }
    lines.push("");
    try {
      const idx = await c.db(db).collection(table).indexes();
      const non_id = idx.filter((i) => i.name !== "_id_");
      if (non_id.length > 0) {
        lines.push(`// ----- Indexes (${non_id.length}) -----`);
        for (const i of non_id) {
          const optsObj = {
            name: i.name,
            unique: i.unique,
            sparse: i.sparse,
            partialFilterExpression: i.partialFilterExpression,
            expireAfterSeconds: i.expireAfterSeconds,
            collation: i.collation
          };
          for (const k of Object.keys(optsObj)) if (optsObj[k] === void 0) delete optsObj[k];
          lines.push(`db.${table}.createIndex(${EJSON.stringify(i.key, { relaxed: true })}, ${EJSON.stringify(optsObj, { relaxed: true })});`);
        }
        lines.push("");
      }
    } catch {
    }
    try {
      const cols = await MongoDriver.getTableColumns(name, db, table);
      if (cols.length > 0) {
        lines.push(`// ----- Inferred fields (sampled) -----`);
        for (const c2 of cols) {
          lines.push(`//   ${c2.pk ? "*" : " "} ${c2.name.padEnd(24)} ${c2.type.padEnd(12)} ${c2.comment ?? ""}`);
        }
        lines.push("");
      }
      const sample = await c.db(db).collection(table).findOne();
      if (sample) {
        lines.push(`// ----- Sample document -----`);
        lines.push(`// ${EJSON.stringify(sample, { relaxed: true })}`);
      }
    } catch {
    }
    return lines.join("\n");
  } catch (e) {
    return `// 获取 DDL 失败: ${(e == null ? void 0 : e.message) ?? e}`;
  }
}
function inferStringFields(docs) {
  const fields = /* @__PURE__ */ new Set();
  for (const d of docs) {
    for (const [k, v] of Object.entries(d)) {
      if (typeof v === "string") fields.add(k);
    }
  }
  return Array.from(fields);
}
function jsString(s) {
  return JSON.stringify(String(s ?? ""));
}
function jsonString(v) {
  if (v === null || v === void 0) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return EJSON.stringify(v, { relaxed: true });
  } catch {
    return String(v);
  }
}
function flattenInto$1(obj, prefix, group, arr) {
  if (!obj || typeof obj !== "object") return;
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      flattenInto$1(v, full, group, arr);
    } else {
      arr.push({ name: full, value: jsonString(v), group });
    }
  }
}
async function closeAllMongo() {
  for (const [n, c] of clients$4.entries()) {
    try {
      await c.close();
    } catch {
    }
    clients$4.delete(n);
  }
  configs$1.clear();
  runningQueries$4.clear();
}
const clients$3 = /* @__PURE__ */ new Map();
const configs = /* @__PURE__ */ new Map();
const runningQueries$3 = /* @__PURE__ */ new Map();
function makeClient(cfg, dbIdx = 0) {
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  return new IORedis({
    host: cfg.host,
    port: cfg.port,
    username: cfg.user || void 0,
    password: cfg.password || void 0,
    db: dbIdx,
    connectTimeout: 5e3,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    tls: tls ? {
      ca: tls.ca,
      cert: tls.cert,
      key: tls.key,
      rejectUnauthorized: tls.rejectUnauthorized,
      servername: tls.servername
    } : void 0
  });
}
function getClient$4(name) {
  const c = clients$3.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}
async function selectDb(client, db) {
  const idx = Number(String(db).replace(/^db/i, "")) || 0;
  await client.select(idx);
}
async function scanAllKeys(client, pattern, hardLimit = 2e5) {
  const keys = [];
  let cursor = "0";
  do {
    const [next, batch] = await client.scan(cursor, "MATCH", pattern, "COUNT", 1e3);
    cursor = next;
    if (batch.length > 0) keys.push(...batch);
    if (keys.length >= hardLimit) break;
  } while (cursor !== "0");
  return keys;
}
function rowType(row) {
  const t = String(row.type ?? "string").toLowerCase();
  if (["string", "list", "set", "zset", "hash", "stream"].includes(t)) return t;
  return "string";
}
function parseValueForType(value, type) {
  if (value === null || value === void 0) return null;
  if (type === "string" || type === "stream") return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return type === "hash" ? {} : [];
    try {
      return JSON.parse(trimmed);
    } catch {
      if (type === "list" || type === "set") return [trimmed];
      throw new Error(`${type} 类型 value 必须是 JSON ${type === "hash" ? "对象" : "数组"}`);
    }
  }
  return value;
}
async function writeKey(c, key, type, parsed) {
  if (type === "string") {
    await c.set(key, String(parsed ?? ""));
    return;
  }
  if (type === "list") {
    if (!Array.isArray(parsed)) throw new Error("list 类型 value 必须是数组");
    await c.del(key);
    if (parsed.length > 0) await c.rpush(key, ...parsed.map(String));
    return;
  }
  if (type === "set") {
    if (!Array.isArray(parsed)) throw new Error("set 类型 value 必须是数组");
    await c.del(key);
    if (parsed.length > 0) await c.sadd(key, ...parsed.map(String));
    return;
  }
  if (type === "hash") {
    if (typeof parsed !== "object" || Array.isArray(parsed) || parsed === null) {
      throw new Error("hash 类型 value 必须是 JSON 对象");
    }
    await c.del(key);
    const flat = [];
    for (const [f, v] of Object.entries(parsed)) {
      flat.push(f, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    if (flat.length > 0) await c.hset(key, ...flat);
    return;
  }
  if (type === "zset") {
    let pairs = [];
    if (Array.isArray(parsed)) {
      pairs = parsed.map((it) => {
        if (it && typeof it === "object" && "member" in it) return [Number(it.score ?? 0), String(it.member)];
        if (Array.isArray(it) && it.length >= 2) return [Number(it[1] ?? 0), String(it[0])];
        return [0, String(it)];
      });
    } else if (parsed && typeof parsed === "object") {
      pairs = Object.entries(parsed).map(([m, s]) => [Number(s) || 0, String(m)]);
    }
    await c.del(key);
    if (pairs.length > 0) {
      const args = [];
      for (const [score, member] of pairs) args.push(score, member);
      await c.zadd(key, ...args);
    }
    return;
  }
  throw new Error(`不支持的 Redis 类型: ${type}`);
}
async function readValue(c, key, type) {
  try {
    if (type === "string") return await c.get(key);
    if (type === "list") return await c.lrange(key, 0, -1);
    if (type === "set") return await c.smembers(key);
    if (type === "hash") return await c.hgetall(key);
    if (type === "zset") {
      const arr = await c.zrange(key, 0, -1, "WITHSCORES");
      const out = [];
      for (let i = 0; i < arr.length; i += 2) out.push({ member: String(arr[i]), score: Number(arr[i + 1]) });
      return out;
    }
    if (type === "stream") {
      try {
        const r = await c.xrange(key, "-", "+", "COUNT", 100);
        return r;
      } catch {
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}
function quoteRedisLiteral(s) {
  return '"' + String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
}
function splitCommandLine(cmd) {
  const out = [];
  let cur = "";
  let inSingle = false, inDouble = false;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else cur += ch;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < cmd.length) {
        cur += cmd[++i];
        continue;
      }
      if (ch === '"') inDouble = false;
      else cur += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const RedisDriver = {
  type: "Redis",
  async test(cfg) {
    const c = makeClient(cfg);
    try {
      await c.connect();
      await c.ping();
      c.disconnect();
      return { ok: true };
    } catch (e) {
      try {
        c.disconnect();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (clients$3.has(cfg.name)) return { ok: true };
    try {
      const c = makeClient(cfg);
      await c.connect();
      await c.ping();
      clients$3.set(cfg.name, c);
      configs.set(cfg.name, cfg);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const c = clients$3.get(name);
    if (c) {
      try {
        c.disconnect();
      } catch {
      }
      clients$3.delete(name);
    }
    configs.delete(name);
    for (const [qid, info] of Array.from(runningQueries$3.entries())) {
      if (info.connName === name) runningQueries$3.delete(qid);
    }
  },
  async listDatabases(name) {
    const c = getClient$4(name);
    let dbCount = 16;
    try {
      const r = await c.config("GET", "databases");
      if (Array.isArray(r) && r[1]) dbCount = Number(r[1]);
    } catch {
    }
    return Array.from({ length: dbCount }).map((_, i) => `db${i}`);
  },
  async listTables(name, db) {
    const c = getClient$4(name);
    await selectDb(c, db);
    const groups = /* @__PURE__ */ new Map();
    let cursor = "0";
    do {
      const [next, batch] = await c.scan(cursor, "COUNT", 1e3);
      cursor = next;
      for (const k of batch) {
        const idx = k.indexOf(":");
        const seg = idx >= 0 ? k.slice(0, idx) : "(无前缀)";
        groups.set(seg, (groups.get(seg) ?? 0) + 1);
      }
    } while (cursor !== "0");
    return Array.from(groups).map(([prefix, count]) => ({
      name: prefix,
      rows: count,
      engine: "Redis",
      comment: prefix === "(无前缀)" ? "不带冒号前缀的 key" : `按 ${prefix}:* 模式分组的 keys`
    }));
  },
  async listViews() {
    return [];
  },
  async listFunctions() {
    return { functions: [], procedures: [] };
  },
  async listTriggers() {
    return [];
  },
  async listSequences() {
    return [];
  },
  async listMaterializedViews() {
    return [];
  },
  async listSynonyms() {
    return [];
  },
  async listPartitions() {
    return [];
  },
  async getTableIndexes() {
    return [];
  },
  async getTableForeignKeys() {
    return [];
  },
  async getTableColumns(_name, _db, _table) {
    return [
      { name: "key", type: "string", nullable: false, pk: true },
      { name: "type", type: "enum(string,list,set,hash,zset,stream)", nullable: false, pk: false },
      { name: "ttl", type: "integer", nullable: true, pk: false, comment: "剩余秒数；-1 = 永不过期；-2 = 已过期" },
      { name: "value", type: "json", nullable: true, pk: false, comment: "内容；list/set/hash/zset 自动 JSON 序列化" }
    ];
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const c = getClient$4(name);
    await selectDb(c, db);
    const isUngrouped = table === "(无前缀)";
    const pattern = isUngrouped ? "*" : `${table}:*`;
    const allKeys = [];
    let cursor = "0";
    do {
      const [next, batch] = await c.scan(cursor, "MATCH", pattern, "COUNT", 1e3);
      cursor = next;
      if (isUngrouped) {
        for (const k of batch) if (!k.includes(":")) allKeys.push(k);
      } else {
        allKeys.push(...batch);
      }
      if (allKeys.length >= 2e5) break;
    } while (cursor !== "0");
    allKeys.sort();
    const total = allKeys.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const slice = allKeys.slice(offset, offset + pageSize);
    if (slice.length === 0) return { rows: [], total };
    const pipe = c.pipeline();
    for (const k of slice) {
      pipe.type(k);
      pipe.ttl(k);
    }
    const ress = await pipe.exec();
    const types = [];
    const ttls = [];
    for (let i = 0; i < slice.length; i++) {
      const tRes = ress == null ? void 0 : ress[i * 2];
      const ttlRes = ress == null ? void 0 : ress[i * 2 + 1];
      types.push((tRes == null ? void 0 : tRes[1]) ?? "none");
      ttls.push(Number((ttlRes == null ? void 0 : ttlRes[1]) ?? -2));
    }
    const valuePipe = c.pipeline();
    for (let i = 0; i < slice.length; i++) {
      const t = types[i];
      const k = slice[i];
      if (t === "string") valuePipe.get(k);
      else if (t === "list") valuePipe.lrange(k, 0, 99);
      else if (t === "set") valuePipe.smembers(k);
      else if (t === "hash") valuePipe.hgetall(k);
      else if (t === "zset") valuePipe.zrange(k, 0, 99, "WITHSCORES");
      else valuePipe.exists(k);
    }
    const valRess = await valuePipe.exec();
    const rows = [];
    for (let i = 0; i < slice.length; i++) {
      const t = types[i];
      const raw = (_a = valRess == null ? void 0 : valRess[i]) == null ? void 0 : _a[1];
      let value;
      if (t === "zset" && Array.isArray(raw)) {
        const out = [];
        for (let j = 0; j < raw.length; j += 2) {
          out.push({ member: String(raw[j]), score: Number(raw[j + 1]) });
        }
        value = out;
      } else if (t === "string") {
        value = raw;
      } else {
        value = raw;
      }
      rows.push({
        key: slice[i],
        type: t,
        ttl: ttls[i],
        value: typeof value === "object" && value !== null ? JSON.stringify(value) : value
      });
    }
    return { rows, total };
  },
  async getAllTableData(name, db, table) {
    const r = await this.getTableData(name, db, table, 1, Number.MAX_SAFE_INTEGER);
    return r.rows;
  },
  async execute(name, cmd, db) {
    try {
      const c = getClient$4(name);
      if (db) await selectDb(c, db);
      const trimmed = (cmd ?? "").trim();
      if (!trimmed) return { rows: [] };
      const parts = splitCommandLine(trimmed);
      if (parts.length === 0) return { rows: [] };
      const op = parts[0].toUpperCase();
      const args = parts.slice(1);
      const r = await c.call(op, ...args);
      return { rows: redisResultToRows(op, r) };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    var _a;
    const lines = (sql2 ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const line of lines) {
      const r = await this.execute(name, line, db);
      if (r.error) {
        results.push({ sql: line, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({ sql: line, ok: true, rowCount: ((_a = r.rows) == null ? void 0 : _a.length) ?? 0 });
        totalOk++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async executeCancellable(name, sql2, db, queryId) {
    const c = getClient$4(name);
    runningQueries$3.set(queryId, { connName: name, client: c });
    try {
      return await this.execute(name, sql2, db);
    } finally {
      runningQueries$3.delete(queryId);
    }
  },
  async cancelQuery(_name, queryId) {
    const info = runningQueries$3.get(queryId);
    if (!info) return { ok: false, error: "查询已结束或不存在" };
    try {
      info.client.disconnect();
      runningQueries$3.delete(queryId);
      const cfg = configs.get(info.connName);
      if (cfg) {
        const fresh = makeClient(cfg);
        await fresh.connect();
        clients$3.set(info.connName, fresh);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async getCreateTableDDL(name, db, table) {
    var _a, _b;
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const isUngrouped = table === "(无前缀)";
      const pattern = isUngrouped ? "*" : `${table}:*`;
      const keys = await scanAllKeys(c, pattern, 5e4);
      const filtered = isUngrouped ? keys.filter((k) => !k.includes(":")) : keys;
      const sample = filtered.slice(0, 1e3);
      const typeCount = {};
      let totalMem = 0;
      const pipe = c.pipeline();
      for (const k of sample) {
        pipe.type(k);
        pipe.call("MEMORY", "USAGE", k);
      }
      const ress = await pipe.exec();
      for (let i = 0; i < sample.length; i++) {
        const t = String(((_a = ress == null ? void 0 : ress[i * 2]) == null ? void 0 : _a[1]) ?? "none");
        typeCount[t] = (typeCount[t] ?? 0) + 1;
        const m = Number(((_b = ress == null ? void 0 : ress[i * 2 + 1]) == null ? void 0 : _b[1]) ?? 0);
        if (Number.isFinite(m)) totalMem += m;
      }
      const avgMem = sample.length > 0 ? Math.round(totalMem / sample.length) : 0;
      const lines = [];
      lines.push(`-- Redis 分组概览: ${table}`);
      lines.push(`-- 数据库: ${db}`);
      lines.push(`-- 键模式: ${isUngrouped ? "(不含冒号)" : `${table}:*`}`);
      lines.push(`-- 键总数: ${filtered.length}${filtered.length >= 5e4 ? " (>= 上限，已截断)" : ""}`);
      lines.push(`-- 抽样: ${sample.length}`);
      lines.push(`-- 类型分布:`);
      for (const [t, n] of Object.entries(typeCount)) {
        lines.push(`--   ${t.padEnd(8)} ${n} (${(n / sample.length * 100).toFixed(1)}%)`);
      }
      lines.push(`-- 抽样平均内存: ${avgMem} bytes/key`);
      lines.push(`-- 估算分组内存: ${(avgMem * filtered.length / 1024).toFixed(1)} KB`);
      lines.push("");
      lines.push(`# 写入示例 (string):`);
      lines.push(`SET ${table}:<id> <value>`);
      lines.push(`# 写入示例 (hash):`);
      lines.push(`HSET ${table}:<id> field1 value1 field2 value2`);
      lines.push(`# 删除该分组所有 keys:`);
      lines.push(isUngrouped ? `# 不可用 (无前缀分组无法批量删除)` : `# 通过 SCAN + DEL，参考"清空表"操作`);
      return lines.join("\n");
    } catch (e) {
      return `-- 获取分组信息失败: ${(e == null ? void 0 : e.message) ?? e}`;
    }
  },
  async getObjectDDL(name, db, kind, objName) {
    if (kind === "TABLE") return this.getCreateTableDDL(name, db, objName);
    return `# Redis 不支持对象类型: ${kind}`;
  },
  async createDatabase(_name, _db) {
    return { ok: false, error: "Redis 数据库个数由 server 配置 databases 决定，不能动态创建" };
  },
  async dropDatabase(name, db) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      await c.flushdb();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropTable(name, db, table) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const isUngrouped = table === "(无前缀)";
      const pattern = isUngrouped ? "*" : `${table}:*`;
      let cursor = "0";
      let total = 0;
      do {
        const [next, batch] = await c.scan(cursor, "MATCH", pattern, "COUNT", 1e3);
        cursor = next;
        const targets = isUngrouped ? batch.filter((k) => !k.includes(":")) : batch;
        if (targets.length > 0) {
          for (let i = 0; i < targets.length; i += 500) {
            const chunk = targets.slice(i, i + 500);
            total += await c.del(...chunk);
          }
        }
      } while (cursor !== "0");
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async truncateTable(name, db, table) {
    return this.dropTable(name, db, table);
  },
  async dumpDatabase(name, db, options) {
    var _a, _b;
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options ?? {} };
    const c = getClient$4(name);
    await selectDb(c, db);
    const lines = [];
    lines.push(`# Redis 导出 - ${db}`);
    lines.push(`# Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push(`# 通过 redis-cli 直接执行：cat dump.txt | redis-cli`);
    lines.push("");
    if (opts.includeStructure) {
      const tables = await this.listTables(name, db);
      lines.push(`# 分组概览:`);
      for (const t of tables) {
        lines.push(`#   ${t.name.padEnd(20)} ${t.rows} keys`);
      }
      lines.push("");
    }
    if (opts.addDropTable) {
      lines.push(`# 清空目标库（执行前请确认）:`);
      lines.push(`# FLUSHDB`);
      lines.push("");
    }
    if (opts.includeData) {
      let cursor = "0";
      const seenKeys = [];
      do {
        const [next, batch] = await c.scan(cursor, "COUNT", 1e3);
        cursor = next;
        seenKeys.push(...batch);
      } while (cursor !== "0");
      const typePipe = c.pipeline();
      for (const k of seenKeys) {
        typePipe.type(k);
        typePipe.ttl(k);
      }
      const tres = await typePipe.exec();
      for (let i = 0; i < seenKeys.length; i++) {
        const k = seenKeys[i];
        const type = String(((_a = tres == null ? void 0 : tres[i * 2]) == null ? void 0 : _a[1]) ?? "none");
        const ttl = Number(((_b = tres == null ? void 0 : tres[i * 2 + 1]) == null ? void 0 : _b[1]) ?? -1);
        try {
          if (type === "string") {
            const v = await c.get(k);
            lines.push(`SET ${quoteRedisLiteral(k)} ${quoteRedisLiteral(String(v ?? ""))}`);
          } else if (type === "list") {
            const items = await c.lrange(k, 0, -1);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            for (const it of items) lines.push(`RPUSH ${quoteRedisLiteral(k)} ${quoteRedisLiteral(it)}`);
          } else if (type === "set") {
            const items = await c.smembers(k);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            if (items.length > 0) lines.push(`SADD ${quoteRedisLiteral(k)} ${items.map(quoteRedisLiteral).join(" ")}`);
          } else if (type === "hash") {
            const obj = await c.hgetall(k);
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            for (const [hk, hv] of Object.entries(obj)) {
              lines.push(`HSET ${quoteRedisLiteral(k)} ${quoteRedisLiteral(hk)} ${quoteRedisLiteral(hv)}`);
            }
          } else if (type === "zset") {
            const items = await c.zrange(k, 0, -1, "WITHSCORES");
            lines.push(`DEL ${quoteRedisLiteral(k)}`);
            const pairs = [];
            for (let j = 0; j < items.length; j += 2) {
              pairs.push(String(items[j + 1]), quoteRedisLiteral(items[j]));
            }
            if (pairs.length > 0) lines.push(`ZADD ${quoteRedisLiteral(k)} ${pairs.join(" ")}`);
          } else {
            lines.push(`# (skip ${type}) ${k}`);
            continue;
          }
          if (ttl > 0) lines.push(`EXPIRE ${quoteRedisLiteral(k)} ${ttl}`);
        } catch (e) {
          lines.push(`# ! 导出 ${k} 失败: ${(e == null ? void 0 : e.message) ?? e}`);
        }
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, _table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    if (!columns.includes("key")) {
      return { ok: false, affectedRows: 0, error: "Redis 批量插入需要 key 列" };
    }
    const c = getClient$4(name);
    await selectDb(c, db);
    if (mode === "replace") {
      const prefixes = /* @__PURE__ */ new Set();
      for (const r of rows) {
        const k = String(r.key ?? "");
        const idx = k.indexOf(":");
        if (idx >= 0) prefixes.add(k.slice(0, idx));
      }
      for (const p of prefixes) {
        try {
          await this.dropTable(name, db, p);
        } catch {
        }
      }
    }
    let total = 0;
    const errors = [];
    const batchSize = 500;
    for (let i = 0; i < rows.length; i += batchSize) {
      const slice = rows.slice(i, i + batchSize);
      const pipe = c.pipeline();
      const tasks = [];
      for (const r of slice) {
        const key = String(r.key ?? "");
        if (!key) {
          errors.push("空 key 行已跳过");
          continue;
        }
        const t = rowType(r);
        try {
          const parsed = parseValueForType(r.value, t);
          if (t === "string") {
            pipe.set(key, String(parsed ?? ""));
          } else if (t === "list") {
            if (!Array.isArray(parsed)) throw new Error("list value 必须是数组");
            pipe.del(key);
            if (parsed.length > 0) pipe.rpush(key, ...parsed.map(String));
          } else if (t === "set") {
            if (!Array.isArray(parsed)) throw new Error("set value 必须是数组");
            pipe.del(key);
            if (parsed.length > 0) pipe.sadd(key, ...parsed.map(String));
          } else if (t === "hash") {
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("hash value 必须是对象");
            pipe.del(key);
            const flat = [];
            for (const [f, v] of Object.entries(parsed)) {
              flat.push(f, typeof v === "object" ? JSON.stringify(v) : String(v));
            }
            if (flat.length > 0) pipe.hset(key, ...flat);
          } else if (t === "zset") {
            let pairs = [];
            if (Array.isArray(parsed)) {
              pairs = parsed.map((it) => [Number(it.score ?? 0), String(it.member ?? it[0] ?? it)]);
            } else if (parsed && typeof parsed === "object") {
              pairs = Object.entries(parsed).map(([m, s]) => [Number(s) || 0, String(m)]);
            }
            pipe.del(key);
            if (pairs.length > 0) {
              const args = [];
              for (const [score, member] of pairs) args.push(score, member);
              pipe.zadd(key, ...args);
            }
          }
          const ttl = Number(r.ttl);
          if (Number.isFinite(ttl) && ttl > 0) pipe.expire(key, ttl);
          tasks.push({ key, ttl: ttl > 0 ? ttl : void 0 });
        } catch (e) {
          errors.push(`[${key}] ${(e == null ? void 0 : e.message) ?? e}`);
        }
      }
      try {
        await pipe.exec();
        total += tasks.length;
      } catch (e) {
        errors.push(`pipeline exec 失败: ${(e == null ? void 0 : e.message) ?? e}`);
      }
    }
    if (errors.length > 0 && total === 0) {
      return { ok: false, affectedRows: 0, error: errors.slice(0, 5).join("；") };
    }
    return { ok: true, affectedRows: total, error: errors.length > 0 ? errors.slice(0, 5).join("；") : void 0 };
  },
  async updateRow(name, db, _table, _pkColumns, pkValues, changes) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const oldKey = String(pkValues.key ?? "");
      if (!oldKey) return { ok: false, affectedRows: 0, error: "没有指定 key" };
      let count = 0;
      if ("key" in changes && changes.key !== void 0 && changes.key !== null && String(changes.key) !== oldKey) {
        const newKey = String(changes.key);
        try {
          await c.rename(oldKey, newKey);
          count++;
        } catch (e) {
          return { ok: false, affectedRows: 0, error: `重命名 key 失败: ${(e == null ? void 0 : e.message) ?? e}` };
        }
        pkValues.key = newKey;
      }
      const key = String(pkValues.key);
      const newType = changes.type ? rowType(changes) : null;
      const valueChanged = "value" in changes;
      if (newType || valueChanged) {
        const targetType = newType ?? await c.type(key);
        const parsed = parseValueForType(valueChanged ? changes.value : await readValue(c, key, targetType), targetType);
        await writeKey(c, key, targetType, parsed);
        count++;
      }
      if ("ttl" in changes) {
        const ttl = Number(changes.ttl);
        if (Number.isFinite(ttl)) {
          if (ttl > 0) await c.expire(key, ttl);
          else if (ttl === -1) await c.persist(key);
          count++;
        }
      }
      return { ok: true, affectedRows: count };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async deleteRows(name, db, _table, _pkColumns, pkValuesList) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const keys = pkValuesList.map((v) => String(v.key ?? "")).filter(Boolean);
      if (keys.length === 0) return { ok: true, affectedRows: 0 };
      let total = 0;
      for (let i = 0; i < keys.length; i += 500) {
        const chunk = keys.slice(i, i + 500);
        total += await c.del(...chunk);
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async insertRow(name, db, _table, row) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const key = String(row.key ?? "");
      if (!key) return { ok: false, affectedRows: 0, error: "Redis 插入需要 key 字段" };
      const type = rowType(row);
      const parsed = parseValueForType(row.value ?? "", type);
      await writeKey(c, key, type, parsed);
      const ttl = Number(row.ttl);
      if (Number.isFinite(ttl) && ttl > 0) await c.expire(key, ttl);
      return { ok: true, affectedRows: 1, insertedId: key };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "Redis 不支持修改数据库字符集" };
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      if (srcTable === newTable) return { ok: false, error: "新分组名不能与源相同" };
      if (!includeData) {
        return { ok: true };
      }
      const srcPrefix = `${srcTable}:`;
      const dstPrefix = `${newTable}:`;
      let cursor = "0";
      let copied = 0;
      const errors = [];
      do {
        const [next, batch] = await c.scan(cursor, "MATCH", `${srcTable}:*`, "COUNT", 1e3);
        cursor = next;
        for (const k of batch) {
          const newKey = dstPrefix + k.slice(srcPrefix.length);
          try {
            const r = await c.call("COPY", k, newKey, "REPLACE");
            if (r) {
              copied++;
              continue;
            }
          } catch {
          }
          try {
            const t = await c.type(k);
            const v = await readValue(c, k, t);
            const ttl = await c.ttl(k);
            await writeKey(c, newKey, t, v);
            if (ttl > 0) await c.expire(newKey, ttl);
            copied++;
          } catch (e) {
            errors.push(`${k}: ${(e == null ? void 0 : e.message) ?? e}`);
          }
        }
      } while (cursor !== "0");
      if (errors.length > 0 && copied === 0) {
        return { ok: false, error: errors.slice(0, 3).join("; ") };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const srcPrefix = `${oldName}:`;
      const dstPrefix = `${newName}:`;
      let cursor = "0";
      const errors = [];
      do {
        const [next, batch] = await c.scan(cursor, "MATCH", `${oldName}:*`, "COUNT", 1e3);
        cursor = next;
        for (const k of batch) {
          const nk = dstPrefix + k.slice(srcPrefix.length);
          try {
            await c.rename(k, nk);
          } catch (e) {
            errors.push(`${k}: ${(e == null ? void 0 : e.message) ?? e}`);
          }
        }
      } while (cursor !== "0");
      if (errors.length > 0) return { ok: false, error: errors.slice(0, 3).join("; ") };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async maintainTable(name, db, table, op) {
    var _a, _b, _c;
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const isUngrouped = table === "(无前缀)";
      const pattern = isUngrouped ? "*" : `${table}:*`;
      const keys = await scanAllKeys(c, pattern, 5e4);
      const filtered = isUngrouped ? keys.filter((k) => !k.includes(":")) : keys;
      if (op === "analyze") {
        const sample = filtered.slice(0, 1e3);
        const typeCount = {};
        let totalMem = 0, ttlCount = 0;
        const pipe = c.pipeline();
        for (const k of sample) {
          pipe.type(k);
          pipe.call("MEMORY", "USAGE", k);
          pipe.ttl(k);
        }
        const ress = await pipe.exec();
        for (let i = 0; i < sample.length; i++) {
          const t = String(((_a = ress == null ? void 0 : ress[i * 3]) == null ? void 0 : _a[1]) ?? "none");
          typeCount[t] = (typeCount[t] ?? 0) + 1;
          totalMem += Number(((_b = ress == null ? void 0 : ress[i * 3 + 1]) == null ? void 0 : _b[1]) ?? 0) || 0;
          if (Number(((_c = ress == null ? void 0 : ress[i * 3 + 2]) == null ? void 0 : _c[1]) ?? -1) > 0) ttlCount++;
        }
        const out = [
          `分组: ${table}`,
          `键总数: ${filtered.length}`,
          `抽样: ${sample.length}`,
          `类型分布:`,
          ...Object.entries(typeCount).map(([t, n]) => `  ${t}: ${n} (${(n / sample.length * 100).toFixed(1)}%)`),
          `平均内存: ${sample.length > 0 ? Math.round(totalMem / sample.length) : 0} bytes/key`,
          `估算分组内存: ${(filtered.length * (sample.length > 0 ? totalMem / sample.length : 0) / 1024 / 1024).toFixed(2)} MB`,
          `带 TTL 比例: ${sample.length > 0 ? (ttlCount / sample.length * 100).toFixed(1) : "0.0"}%`
        ].join("\n");
        return { ok: true, output: out };
      }
      if (op === "check") {
        const sample = filtered.slice(0, 200);
        const issues = [];
        for (const k of sample) {
          try {
            const t = await c.type(k);
            if (t === "none") issues.push(`${k}: 已过期但仍在索引`);
          } catch (e) {
            issues.push(`${k}: ${(e == null ? void 0 : e.message) ?? e}`);
          }
        }
        return { ok: true, output: issues.length === 0 ? `检查 ${sample.length} 个 key 未发现异常` : issues.join("\n") };
      }
      if (op === "optimize" || op === "repair") {
        try {
          const r = await c.call("BGREWRITEAOF");
          return { ok: true, output: `已发送 BGREWRITEAOF 命令
服务端响应: ${String(r)}` };
        } catch (e) {
          return { ok: false, output: "", error: (e == null ? void 0 : e.message) ?? String(e) };
        }
      }
      return { ok: false, output: "", error: `未知操作: ${op}` };
    } catch (e) {
      return { ok: false, output: "", error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async searchInDatabase(name, db, keyword, options) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options ?? {} };
    const objects = [];
    const rows = [];
    if (!keyword) return { objects, rows };
    try {
      const c = getClient$4(name);
      await selectDb(c, db);
      const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
      if (opts.searchObjectNames) {
        const tables = await this.listTables(name, db);
        for (const t of tables) {
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: "table", name: t.name, table: t.name });
          }
        }
      }
      if (opts.searchData) {
        let cursor = "0";
        let scanned = 0;
        do {
          const [next, batch] = await c.scan(cursor, "MATCH", "*", "COUNT", 1e3);
          cursor = next;
          for (const k of batch) {
            scanned++;
            const hayK = opts.caseSensitive ? k : k.toLowerCase();
            const groupName = (() => {
              const idx = k.indexOf(":");
              return idx >= 0 ? k.slice(0, idx) : "(无前缀)";
            })();
            if (hayK.includes(needle)) {
              rows.push({ table: groupName, column: "key", value: k });
            }
            try {
              const t = await c.type(k);
              if (t === "string") {
                const v = await c.get(k);
                if (v != null) {
                  const hayV = opts.caseSensitive ? v : v.toLowerCase();
                  if (hayV.includes(needle)) {
                    rows.push({ table: groupName, column: "value", value: v.slice(0, 200), pk: { key: k } });
                  }
                }
              } else if (t === "hash") {
                const obj = await c.hgetall(k);
                for (const [f, v] of Object.entries(obj)) {
                  const hayV = opts.caseSensitive ? v : (v ?? "").toLowerCase();
                  if (hayV.includes(needle)) {
                    rows.push({ table: groupName, column: `hash[${f}]`, value: String(v).slice(0, 200), pk: { key: k } });
                  }
                }
              }
            } catch {
            }
            if (rows.length >= 500 || scanned >= 5e4) break;
          }
          if (rows.length >= 500 || scanned >= 5e4) break;
        } while (cursor !== "0");
      }
    } catch {
    }
    return { objects, rows };
  },
  // ===== 监控 =====
  async listSessions(name) {
    try {
      const c = getClient$4(name);
      const out = await c.client("LIST");
      const lines = String(out ?? "").split("\n").filter(Boolean);
      return lines.map((l) => {
        const kv = {};
        l.split(" ").forEach((p) => {
          const [k, v] = p.split("=");
          if (k) kv[k] = v ?? "";
        });
        return {
          id: kv.id ?? "?",
          user: kv.user ?? "",
          host: kv.addr ?? "",
          db: kv.db ?? "",
          command: kv.cmd ?? "",
          state: kv.flags ?? "",
          durationSec: Number(kv.age ?? 0),
          sql: kv.cmd ?? ""
        };
      });
    } catch {
      return [];
    }
  },
  async killSession(name, sessionId) {
    try {
      const c = getClient$4(name);
      await c.client("KILL", "ID", String(sessionId));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async serverStats(name) {
    const c = getClient$4(name);
    const variables = [];
    const status = [];
    try {
      const cfg = await c.config("GET", "*");
      for (let i = 0; i < cfg.length; i += 2) {
        variables.push({ name: cfg[i], value: cfg[i + 1] ?? "", group: "Config" });
      }
    } catch {
    }
    try {
      const info = String(await c.info());
      let curGroup = "General";
      for (const line of info.split("\n")) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith("#")) {
          curGroup = t.replace("#", "").trim() || "General";
          continue;
        }
        const idx = t.indexOf(":");
        if (idx < 0) continue;
        status.push({ name: t.slice(0, idx).trim(), value: t.slice(idx + 1).trim(), group: curGroup });
      }
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户管理（Redis 6+ ACL） =====
  async listUsers(name) {
    try {
      const c = getClient$4(name);
      const list = await c.acl("LIST");
      return list.map((line) => {
        const parts = line.split(" ");
        const user = parts[1] ?? "";
        const isOn = parts.includes("on");
        const isSuper = parts.includes("+@all") || parts.includes("allcommands");
        return {
          user,
          plugin: "ACL",
          locked: !isOn,
          superuser: isSuper,
          comment: line
        };
      });
    } catch {
      return [];
    }
  },
  async createUser(name, opts) {
    try {
      const c = getClient$4(name);
      const args = [opts.user, "on"];
      if (opts.password) args.push(`>${opts.password}`);
      else args.push("nopass");
      if (opts.superuser) args.push("+@all", "~*");
      else args.push("+@read", `~${opts.defaultDb ?? "*"}:*`);
      await c.acl("SETUSER", ...args);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      await getClient$4(name).acl("DELUSER", user);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      const c = getClient$4(name);
      await c.acl("SETUSER", user, "resetpass", `>${password}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    try {
      const c = getClient$4(name);
      await c.acl("SETUSER", user, locked ? "off" : "on");
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    try {
      const r = await getClient$4(name).acl("GETUSER", user);
      const out = [];
      for (let i = 0; i < r.length; i += 2) {
        const k = r[i];
        const v = r[i + 1];
        if (k === "commands") out.push(`COMMANDS ${v}`);
        else if (k === "keys" && Array.isArray(v)) out.push(`KEYS ${v.join(" ")}`);
        else if (k === "channels" && Array.isArray(v)) out.push(`CHANNELS ${v.join(" ")}`);
        else if (k === "flags" && Array.isArray(v)) out.push(`FLAGS ${v.join(" ")}`);
      }
      return out;
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    try {
      const c = getClient$4(name);
      const cmd = change.privileges === "ALL" ? "+@all" : change.privileges.map((p) => `+${p.toLowerCase()}`).join(" ");
      const keys = change.table ? `~${change.table}:*` : change.db ? `~${change.db}:*` : "~*";
      await c.acl("SETUSER", change.user, ...cmd.split(" "), keys);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const c = getClient$4(name);
      const cmd = change.privileges === "ALL" ? "-@all" : change.privileges.map((p) => `-${p.toLowerCase()}`).join(" ");
      await c.acl("SETUSER", change.user, ...cmd.split(" "));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function redisResultToRows(op, r) {
  if (r === null || r === void 0) return [{ result: null }];
  if (typeof r === "string" || typeof r === "number" || typeof r === "boolean") {
    return [{ result: r }];
  }
  if (Array.isArray(r)) {
    const upper = op.toUpperCase();
    if ((upper === "ZRANGE" || upper === "ZREVRANGE" || upper === "ZRANGEBYSCORE") && r.length % 2 === 0 && r.every((v) => typeof v === "string" || typeof v === "number")) {
      const looksLikeScore = r.some((v, i) => i % 2 === 1 && /^-?\d+(\.\d+)?$/.test(String(v)));
      if (looksLikeScore) {
        const out = [];
        for (let i = 0; i < r.length; i += 2) {
          out.push({ "#": i / 2 + 1, member: r[i], score: Number(r[i + 1]) });
        }
        return out;
      }
    }
    return r.map((v, i) => ({ "#": i + 1, value: typeof v === "object" ? JSON.stringify(v) : v }));
  }
  if (typeof r === "object") {
    return Object.entries(r).map(([k, v]) => ({
      key: k,
      value: typeof v === "object" ? JSON.stringify(v) : v
    }));
  }
  return [{ result: String(r) }];
}
async function closeAllRedis() {
  for (const [n, c] of clients$3.entries()) {
    try {
      c.disconnect();
    } catch {
    }
    clients$3.delete(n);
  }
  configs.clear();
  runningQueries$3.clear();
}
let oracledb = null;
function getOracledb() {
  if (!oracledb) {
    oracledb = require("oracledb");
    oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
    oracledb.fetchAsString = [oracledb.CLOB];
    oracledb.fetchAsBuffer = [oracledb.BLOB];
  }
  return oracledb;
}
const pools = /* @__PURE__ */ new Map();
const runningQueries$2 = /* @__PURE__ */ new Map();
function getPool(name) {
  const e = pools.get(name);
  if (!e) throw new Error(`连接 "${name}" 未打开`);
  return e;
}
function buildConfig(cfg) {
  const dbField = (cfg.database || "").trim();
  let connectString;
  if (!dbField) {
    connectString = `${cfg.host}:${cfg.port}/XEPDB1`;
  } else if (/[=()]/.test(dbField)) {
    connectString = dbField;
  } else if (dbField.startsWith(":")) {
    connectString = `${cfg.host}:${cfg.port}${dbField}`;
  } else {
    connectString = `${cfg.host}:${cfg.port}/${dbField}`;
  }
  return {
    user: cfg.user,
    password: cfg.password,
    connectString
  };
}
function fmtErr(e) {
  const m = (e == null ? void 0 : e.message) ?? String(e);
  const first = String(m).split("\n")[0].trim();
  return first || "Oracle error";
}
function quote$1(name) {
  return `"${name.replace(/"/g, '""')}"`;
}
async function withConn(name, fn) {
  const { pool } = getPool(name);
  const conn = await pool.getConnection();
  try {
    return await fn(conn);
  } finally {
    try {
      await conn.close();
    } catch {
    }
  }
}
function serializeOracleRow(row) {
  const out = {};
  for (const k of Object.keys(row)) {
    const v = row[k];
    if (v == null) {
      out[k] = null;
      continue;
    }
    if (typeof v === "object" && typeof v.getData === "function") {
      out[k] = "[LOB]";
      continue;
    }
    out[k] = serializeRow({ [k]: v })[k];
  }
  return out;
}
const OracleDriver = {
  type: "Oracle",
  async test(cfg) {
    try {
      const o = getOracledb();
      const conn = await o.getConnection(buildConfig(cfg));
      await conn.execute("SELECT 1 FROM DUAL");
      await conn.close();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: fmtErr(e) };
    }
  },
  async open(cfg) {
    if (pools.has(cfg.name)) return { ok: true };
    try {
      const o = getOracledb();
      const pool = await o.createPool({
        ...buildConfig(cfg),
        poolMin: 1,
        poolMax: 4,
        poolIncrement: 1,
        poolTimeout: 60
      });
      const c = await pool.getConnection();
      await c.execute("SELECT 1 FROM DUAL");
      await c.close();
      pools.set(cfg.name, { pool, defaultSchema: (cfg.user ?? "").toUpperCase() });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: fmtErr(e) };
    }
  },
  async close(name) {
    const e = pools.get(name);
    if (e) {
      try {
        await e.pool.close(0);
      } catch {
      }
      pools.delete(name);
    }
  },
  // ===================== 列出对象 =====================
  async listDatabases(name) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT USERNAME FROM ALL_USERS
         WHERE USERNAME NOT IN ('ANONYMOUS','APPQOSSYS','AUDSYS','CTXSYS','DBSFWUSER','DBSNMP',
                                'DIP','DVSYS','GGSYS','GSMADMIN_INTERNAL','GSMCATUSER','GSMUSER',
                                'LBACSYS','MDSYS','OJVMSYS','OLAPSYS','ORACLE_OCM','ORDDATA',
                                'ORDPLUGINS','ORDSYS','OUTLN','REMOTE_SCHEDULER_AGENT','SI_INFORMTN_SCHEMA',
                                'SYS','SYS$UMF','SYSBACKUP','SYSDG','SYSKM','SYSRAC','SYSTEM',
                                'WMSYS','XDB','XS$NULL')
         ORDER BY DECODE(USERNAME, :me, 0, 1), USERNAME`,
        { me: getPool(name).defaultSchema }
      );
      return r.rows.map((row) => row.USERNAME);
    });
  },
  async listTables(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT t.TABLE_NAME, t.NUM_ROWS, t.LAST_ANALYZED, tc.COMMENTS
         FROM ALL_TABLES t
         LEFT JOIN ALL_TAB_COMMENTS tc ON tc.OWNER = t.OWNER AND tc.TABLE_NAME = t.TABLE_NAME
         WHERE t.OWNER = :owner
         ORDER BY t.TABLE_NAME`,
        { owner: db.toUpperCase() }
      );
      return r.rows.map((row) => ({
        name: row.TABLE_NAME,
        rows: Number(row.NUM_ROWS ?? 0),
        engine: "Oracle",
        comment: row.COMMENTS ?? "",
        createdAt: row.LAST_ANALYZED ? String(row.LAST_ANALYZED) : ""
      }));
    });
  },
  async listViews(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT VIEW_NAME FROM ALL_VIEWS WHERE OWNER = :owner ORDER BY VIEW_NAME`,
        { owner: db.toUpperCase() }
      );
      return r.rows.map((row) => row.VIEW_NAME);
    });
  },
  async listFunctions(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT OBJECT_NAME, OBJECT_TYPE FROM ALL_OBJECTS
         WHERE OWNER = :owner AND OBJECT_TYPE IN ('FUNCTION', 'PROCEDURE')
           AND STATUS = 'VALID'
         ORDER BY OBJECT_NAME`,
        { owner: db.toUpperCase() }
      );
      const functions = [];
      const procedures = [];
      r.rows.forEach((row) => {
        if (row.OBJECT_TYPE === "FUNCTION") functions.push(row.OBJECT_NAME);
        else procedures.push(row.OBJECT_NAME);
      });
      return { functions, procedures };
    });
  },
  // ===================== 字段 / 索引 / 外键 =====================
  async getTableColumns(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT c.COLUMN_NAME, c.DATA_TYPE, c.DATA_LENGTH, c.DATA_PRECISION, c.DATA_SCALE,
                c.NULLABLE, c.DATA_DEFAULT, com.COMMENTS,
                CASE WHEN c.VIRTUAL_COLUMN = 'YES' THEN 1 ELSE 0 END AS IS_VIRTUAL,
                CASE WHEN c.IDENTITY_COLUMN = 'YES' THEN 1 ELSE 0 END AS IS_IDENTITY,
                (SELECT 1 FROM ALL_CONSTRAINTS cc
                 JOIN ALL_CONS_COLUMNS ccc ON ccc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME AND ccc.OWNER = cc.OWNER
                 WHERE cc.OWNER = c.OWNER AND cc.TABLE_NAME = c.TABLE_NAME
                   AND cc.CONSTRAINT_TYPE = 'P' AND ccc.COLUMN_NAME = c.COLUMN_NAME
                 FETCH FIRST 1 ROWS ONLY) AS IS_PK
         FROM ALL_TAB_COLUMNS c
         LEFT JOIN ALL_COL_COMMENTS com
           ON com.OWNER = c.OWNER AND com.TABLE_NAME = c.TABLE_NAME AND com.COLUMN_NAME = c.COLUMN_NAME
         WHERE c.OWNER = :owner AND c.TABLE_NAME = :tname
         ORDER BY c.COLUMN_ID`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      return r.rows.map((row) => {
        const t = String(row.DATA_TYPE);
        let typeStr = t;
        if (/CHAR|RAW/.test(t) && row.DATA_LENGTH) typeStr = `${t}(${row.DATA_LENGTH})`;
        else if (t === "NUMBER" && row.DATA_PRECISION) {
          typeStr = row.DATA_SCALE ? `NUMBER(${row.DATA_PRECISION},${row.DATA_SCALE})` : `NUMBER(${row.DATA_PRECISION})`;
        }
        return {
          name: row.COLUMN_NAME,
          type: typeStr,
          nullable: row.NULLABLE === "Y",
          pk: row.IS_PK === 1,
          comment: row.COMMENTS ?? "",
          defaultValue: row.DATA_DEFAULT == null ? null : String(row.DATA_DEFAULT).trim(),
          autoIncrement: row.IS_IDENTITY === 1,
          virtual: row.IS_VIRTUAL === 1
        };
      });
    });
  },
  async getTableIndexes(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT i.INDEX_NAME, i.INDEX_TYPE, i.UNIQUENESS, ic.COLUMN_NAME, ic.COLUMN_POSITION,
                cc.CONSTRAINT_TYPE
         FROM ALL_INDEXES i
         JOIN ALL_IND_COLUMNS ic
           ON ic.INDEX_NAME = i.INDEX_NAME AND ic.INDEX_OWNER = i.OWNER
         LEFT JOIN ALL_CONSTRAINTS cc
           ON cc.INDEX_NAME = i.INDEX_NAME AND cc.OWNER = i.OWNER AND cc.CONSTRAINT_TYPE = 'P'
         WHERE i.OWNER = :owner AND i.TABLE_NAME = :tname
         ORDER BY DECODE(cc.CONSTRAINT_TYPE,'P',0,1), i.INDEX_NAME, ic.COLUMN_POSITION`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      const grouped = /* @__PURE__ */ new Map();
      for (const row of r.rows) {
        const key = row.INDEX_NAME;
        const display = row.CONSTRAINT_TYPE === "P" ? "PRIMARY" : key;
        let g = grouped.get(display);
        if (!g) {
          g = {
            name: display,
            type: row.INDEX_TYPE ?? "NORMAL",
            method: row.INDEX_TYPE ?? "NORMAL",
            unique: row.UNIQUENESS === "UNIQUE",
            columns: [],
            comment: row.CONSTRAINT_TYPE === "P" ? `主键（实际索引名: ${key}）` : ""
          };
          grouped.set(display, g);
        }
        g.columns.push(row.COLUMN_NAME);
      }
      return Array.from(grouped.values());
    });
  },
  async getTableForeignKeys(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT c.CONSTRAINT_NAME, cc.COLUMN_NAME, cc.POSITION,
                rc.OWNER AS R_OWNER, rc.TABLE_NAME AS R_TABLE, rcc.COLUMN_NAME AS R_COLUMN,
                c.DELETE_RULE
         FROM ALL_CONSTRAINTS c
         JOIN ALL_CONS_COLUMNS cc ON cc.CONSTRAINT_NAME = c.CONSTRAINT_NAME AND cc.OWNER = c.OWNER
         JOIN ALL_CONSTRAINTS rc ON rc.CONSTRAINT_NAME = c.R_CONSTRAINT_NAME AND rc.OWNER = c.R_OWNER
         JOIN ALL_CONS_COLUMNS rcc ON rcc.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
                                   AND rcc.OWNER = rc.OWNER AND rcc.POSITION = cc.POSITION
         WHERE c.OWNER = :owner AND c.TABLE_NAME = :tname AND c.CONSTRAINT_TYPE = 'R'
         ORDER BY c.CONSTRAINT_NAME, cc.POSITION`,
        { owner: db.toUpperCase(), tname: table.toUpperCase() }
      );
      const grouped = /* @__PURE__ */ new Map();
      for (const row of r.rows) {
        const key = row.CONSTRAINT_NAME;
        let g = grouped.get(key);
        if (!g) {
          g = {
            name: key,
            columns: [],
            referencedSchema: row.R_OWNER,
            referencedTable: row.R_TABLE,
            referencedColumns: [],
            onUpdate: void 0,
            // Oracle 不支持 ON UPDATE
            onDelete: row.DELETE_RULE
          };
          grouped.set(key, g);
        }
        g.columns.push(row.COLUMN_NAME);
        g.referencedColumns.push(row.R_COLUMN);
      }
      return Array.from(grouped.values());
    });
  },
  // ===================== 数据 CRUD =====================
  async getTableData(name, db, table, page, pageSize) {
    return withConn(name, async (c) => {
      var _a;
      const offset = Math.max(0, (page - 1) * pageSize);
      const owner = db.toUpperCase();
      const tname = table.toUpperCase();
      const cnt = await c.execute(`SELECT COUNT(*) AS C FROM ${quote$1(owner)}.${quote$1(tname)}`);
      const total = Number(((_a = cnt.rows[0]) == null ? void 0 : _a.C) ?? 0);
      let rows = [];
      try {
        const r = await c.execute(
          `SELECT * FROM ${quote$1(owner)}.${quote$1(tname)} OFFSET :off ROWS FETCH NEXT :ps ROWS ONLY`,
          { off: offset, ps: pageSize }
        );
        rows = r.rows;
      } catch {
        const r = await c.execute(
          `SELECT * FROM (
             SELECT t.*, ROWNUM AS RN__ FROM ${quote$1(owner)}.${quote$1(tname)} t WHERE ROWNUM <= :end
           ) WHERE RN__ > :start`,
          { end: offset + pageSize, start: offset }
        );
        rows = r.rows.map((row) => {
          const { RN__, ...rest } = row;
          return rest;
        });
      }
      return { rows: rows.map(serializeOracleRow), total };
    });
  },
  async getAllTableData(name, db, table) {
    return withConn(name, async (c) => {
      const r = await c.execute(`SELECT * FROM ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())}`);
      return r.rows.map(serializeOracleRow);
    });
  },
  async execute(name, sql2) {
    return withConn(name, async (c) => {
      try {
        const trimmed = sql2.trim().replace(/;\s*$/, "");
        const r = await c.execute(trimmed, [], { autoCommit: true });
        if (r.rows && Array.isArray(r.rows)) {
          return {
            rows: r.rows.map(serializeOracleRow),
            columns: (r.metaData ?? []).map((m) => m.name)
          };
        }
        return { affectedRows: r.rowsAffected ?? 0 };
      } catch (e) {
        return { error: fmtErr(e) };
      }
    });
  },
  async executeCancellable(name, sql2, _db, queryId) {
    const { pool } = getPool(name);
    const conn = await pool.getConnection();
    try {
      runningQueries$2.set(queryId, conn);
      const trimmed = sql2.trim().replace(/;\s*$/, "");
      const r = await conn.execute(trimmed, [], { autoCommit: true });
      if (r.rows && Array.isArray(r.rows)) {
        return {
          rows: r.rows.map(serializeOracleRow),
          columns: (r.metaData ?? []).map((m) => m.name)
        };
      }
      return { affectedRows: r.rowsAffected ?? 0 };
    } catch (e) {
      return { error: fmtErr(e) };
    } finally {
      runningQueries$2.delete(queryId);
      try {
        await conn.close();
      } catch {
      }
    }
  },
  async cancelQuery(_name, queryId) {
    const conn = runningQueries$2.get(queryId);
    if (!conn) return { ok: false, error: "没有匹配的运行中查询" };
    try {
      if (typeof conn.break === "function") {
        await conn.break();
      } else {
        return { ok: false, error: "当前 oracledb 版本不支持 break()" };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: fmtErr(e) };
    }
  },
  async executeScript(name, sql2) {
    const stmts = splitSQLStatements(sql2);
    return withConn(name, async (c) => {
      const results = [];
      let totalOk = 0, totalFail = 0;
      for (const stmt of stmts) {
        try {
          const r = await c.execute(stmt, [], { autoCommit: true });
          if (Array.isArray(r.rows)) {
            results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
          } else {
            results.push({ sql: stmt, ok: true, affectedRows: r.rowsAffected ?? 0 });
          }
          totalOk++;
        } catch (e) {
          results.push({ sql: stmt, ok: false, error: fmtErr(e) });
          totalFail++;
        }
      }
      return { results, totalOk, totalFail };
    });
  },
  async getCreateTableDDL(name, db, table) {
    return withConn(name, async (c) => {
      var _a;
      try {
        await c.execute(`BEGIN
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'STORAGE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'TABLESPACE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SEGMENT_ATTRIBUTES',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SQLTERMINATOR',TRUE);
        END;`);
        const r = await c.execute(
          `SELECT DBMS_METADATA.GET_DDL('TABLE', :tname, :owner) AS DDL FROM DUAL`,
          { tname: table.toUpperCase(), owner: db.toUpperCase() }
        );
        const lob = (_a = r.rows[0]) == null ? void 0 : _a.DDL;
        if (lob && typeof lob === "object" && typeof lob.getData === "function") {
          return String(await lob.getData());
        }
        return String(lob ?? "").trim();
      } catch {
        const cols = await this.getTableColumns(name, db, table);
        const lines = cols.map((co) => `  ${quote$1(co.name)} ${co.type}${co.nullable ? "" : " NOT NULL"}`);
        return `CREATE TABLE ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())} (
${lines.join(",\n")}
)`;
      }
    });
  },
  async createDatabase(name, db, _charset, _collation) {
    return withConn(name, async (c) => {
      try {
        const u = quote$1(db.toUpperCase());
        const pwd = db.toUpperCase().replace(/[^A-Z0-9_]/g, "");
        await c.execute(
          `CREATE USER ${u} IDENTIFIED BY ${pwd || '"changeme"'}`
        );
        await c.execute(`GRANT CONNECT, RESOURCE, UNLIMITED TABLESPACE TO ${u}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropDatabase(name, db) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP USER ${quote$1(db.toUpperCase())} CASCADE`, [], { autoCommit: true });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropTable(name, db, table) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP TABLE ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())} CASCADE CONSTRAINTS`, [], { autoCommit: true });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async truncateTable(name, db, table) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`TRUNCATE TABLE ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (Oracle)`);
    lines.push(`-- Generated: ${(/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19)}`);
    lines.push("");
    lines.push(`SET DEFINE OFF;`);
    lines.push("");
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE ${quote$1(db.toUpperCase())}.${quote$1(t.name)} CASCADE CONSTRAINTS;`);
      if (opts.includeStructure) {
        try {
          lines.push(await this.getCreateTableDDL(name, db, t.name));
        } catch {
        }
      }
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (const r of rows) {
            const values = cols.map((c) => escapeSqlValue(r[c])).join(",");
            lines.push(`INSERT INTO ${quote$1(db.toUpperCase())}.${quote$1(t.name)} (${cols.map(quote$1).join(",")}) VALUES (${values});`);
          }
        }
      }
      lines.push("");
    }
    lines.push(`COMMIT;`);
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    return withConn(name, async (c) => {
      try {
        const tn = `${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())}`;
        const placeholders = "(" + columns.map((_, i) => `:${i + 1}`).join(",") + ")";
        const sql2 = `INSERT INTO ${tn} (${columns.map(quote$1).join(",")}) VALUES ${placeholders}`;
        const binds = rows.map((r) => columns.map((col) => r[col] === void 0 ? null : r[col]));
        const res = await c.executeMany(sql2, binds, { autoCommit: true });
        return { ok: true, affectedRows: res.rowsAffected ?? rows.length };
      } catch (e) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },
  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键" };
    return withConn(name, async (c) => {
      try {
        const setCols = Object.keys(changes);
        const set = setCols.map((co, i) => `${quote$1(co)} = :v${i}`).join(", ");
        const where = pkCols.map((co, i) => `${quote$1(co)} = :w${i}`).join(" AND ");
        const params = {};
        setCols.forEach((co, i) => {
          params[`v${i}`] = changes[co];
        });
        pkCols.forEach((co, i) => {
          params[`w${i}`] = pkVals[co];
        });
        const r = await c.execute(
          `UPDATE ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())} SET ${set} WHERE ${where}`,
          params,
          { autoCommit: true }
        );
        return { ok: true, affectedRows: r.rowsAffected ?? 0 };
      } catch (e) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },
  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键" };
    return withConn(name, async (c) => {
      try {
        const where = pkCols.map((co, i) => `${quote$1(co)} = :w${i}`).join(" AND ");
        const sql2 = `DELETE FROM ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())} WHERE ${where}`;
        const binds = pkValsList.map((pkv) => {
          const o = {};
          pkCols.forEach((co, i) => {
            o[`w${i}`] = pkv[co];
          });
          return o;
        });
        const r = await c.executeMany(sql2, binds, { autoCommit: true });
        return { ok: true, affectedRows: r.rowsAffected ?? pkValsList.length };
      } catch (e) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },
  async insertRow(name, db, table, row) {
    return withConn(name, async (c) => {
      try {
        const cols = Object.keys(row).filter((k) => row[k] !== void 0);
        if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
        const placeholders = cols.map((_, i) => `:${i + 1}`).join(",");
        const sql2 = `INSERT INTO ${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())} (${cols.map(quote$1).join(",")}) VALUES (${placeholders})`;
        const r = await c.execute(sql2, cols.map((co) => row[co]), { autoCommit: true });
        return { ok: true, affectedRows: r.rowsAffected ?? 0 };
      } catch (e) {
        return { ok: false, affectedRows: 0, error: fmtErr(e) };
      }
    });
  },
  async alterDatabase() {
    return { ok: false, error: "Oracle 不支持以这种方式修改 schema 字符集" };
  },
  async duplicateTable(name, db, src, dst, includeData) {
    return withConn(name, async (c) => {
      try {
        const o = quote$1(db.toUpperCase());
        await c.execute(`CREATE TABLE ${o}.${quote$1(dst)} AS SELECT * FROM ${o}.${quote$1(src)} WHERE 1=0`);
        if (includeData) {
          await c.execute(`INSERT INTO ${o}.${quote$1(dst)} SELECT * FROM ${o}.${quote$1(src)}`, [], { autoCommit: true });
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async renameTable(name, db, oldName, newName) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`ALTER TABLE ${quote$1(db.toUpperCase())}.${quote$1(oldName)} RENAME TO ${quote$1(newName)}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async maintainTable(name, db, table, op) {
    return withConn(name, async (c) => {
      try {
        const fqn2 = `${quote$1(db.toUpperCase())}.${quote$1(table.toUpperCase())}`;
        const stmt = op === "analyze" ? `ANALYZE TABLE ${fqn2} COMPUTE STATISTICS` : op === "optimize" ? `ALTER TABLE ${fqn2} SHRINK SPACE` : op === "check" ? `ANALYZE TABLE ${fqn2} VALIDATE STRUCTURE` : `ANALYZE TABLE ${fqn2} VALIDATE STRUCTURE CASCADE`;
        await c.execute(stmt);
        return { ok: true, output: `${op} 完成` };
      } catch (e) {
        return { ok: false, output: "", error: fmtErr(e) };
      }
    });
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    return withConn(name, async (c) => {
      const owner = db.toUpperCase();
      if (opts.searchObjectNames) {
        const t = await c.execute(
          `SELECT TABLE_NAME FROM ALL_TABLES WHERE OWNER = :o AND TABLE_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        t.rows.forEach((r) => objects.push({ type: "table", name: r.TABLE_NAME, table: r.TABLE_NAME }));
        const cols = await c.execute(
          `SELECT TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE OWNER = :o AND COLUMN_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        cols.rows.forEach((r) => objects.push({ type: "column", name: r.COLUMN_NAME, table: r.TABLE_NAME, column: r.COLUMN_NAME }));
        const v = await c.execute(
          `SELECT VIEW_NAME FROM ALL_VIEWS WHERE OWNER = :o AND VIEW_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        v.rows.forEach((r) => objects.push({ type: "view", name: r.VIEW_NAME }));
        const fn = await c.execute(
          `SELECT OBJECT_NAME FROM ALL_OBJECTS WHERE OWNER = :o AND OBJECT_TYPE IN ('FUNCTION','PROCEDURE') AND OBJECT_NAME LIKE :p`,
          { o: owner, p: `%${keyword.toUpperCase()}%` }
        );
        fn.rows.forEach((r) => objects.push({ type: "function", name: r.OBJECT_NAME }));
      }
      if (opts.searchData) {
        const colsR = await c.execute(
          `SELECT TABLE_NAME, COLUMN_NAME FROM ALL_TAB_COLUMNS
           WHERE OWNER = :o AND DATA_TYPE IN ('VARCHAR2','CHAR','NVARCHAR2','NCHAR','CLOB')`,
          { o: owner }
        );
        for (const co of colsR.rows) {
          try {
            const r = await c.execute(
              `SELECT ${quote$1(co.COLUMN_NAME)} AS V FROM ${quote$1(owner)}.${quote$1(co.TABLE_NAME)}
               WHERE ${opts.caseSensitive ? `${quote$1(co.COLUMN_NAME)} LIKE :p` : `UPPER(${quote$1(co.COLUMN_NAME)}) LIKE :p`}
               FETCH FIRST 50 ROWS ONLY`,
              { p: `%${opts.caseSensitive ? keyword : keyword.toUpperCase()}%` }
            );
            r.rows.forEach((row) => rows.push({ table: co.TABLE_NAME, column: co.COLUMN_NAME, value: String(row.V ?? "").slice(0, 200) }));
          } catch {
          }
        }
      }
      return { objects, rows };
    });
  },
  // =========================================================================
  // 扩展能力：序列 / 触发器 / 物化视图 / 同义词 / 分区 / 会话 / 通用 DDL
  // =========================================================================
  async listSequences(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT SEQUENCE_NAME, MIN_VALUE, MAX_VALUE, INCREMENT_BY, CYCLE_FLAG,
                CACHE_SIZE, LAST_NUMBER
         FROM ALL_SEQUENCES WHERE SEQUENCE_OWNER = :o ORDER BY SEQUENCE_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row) => ({
        name: row.SEQUENCE_NAME,
        lastValue: row.LAST_NUMBER == null ? null : Number(row.LAST_NUMBER),
        minValue: row.MIN_VALUE == null ? null : Number(row.MIN_VALUE),
        maxValue: row.MAX_VALUE == null ? null : Number(row.MAX_VALUE),
        incrementBy: Number(row.INCREMENT_BY ?? 1),
        cycleFlag: row.CYCLE_FLAG === "Y",
        cacheSize: Number(row.CACHE_SIZE ?? 0)
      }));
    });
  },
  async createSequence(name, db, seq, opts = {}) {
    return withConn(name, async (c) => {
      try {
        const parts = [`CREATE SEQUENCE ${quote$1(db.toUpperCase())}.${quote$1(seq)}`];
        if (opts.startWith != null) parts.push(`START WITH ${opts.startWith}`);
        if (opts.incrementBy != null) parts.push(`INCREMENT BY ${opts.incrementBy}`);
        if (opts.minValue != null) parts.push(`MINVALUE ${opts.minValue}`);
        if (opts.maxValue != null) parts.push(`MAXVALUE ${opts.maxValue}`);
        if (opts.cache != null) parts.push(`CACHE ${opts.cache}`);
        if (opts.cycle) parts.push("CYCLE");
        await c.execute(parts.join(" "));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropSequence(name, db, seq) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP SEQUENCE ${quote$1(db.toUpperCase())}.${quote$1(seq)}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async listTriggers(name, db, table) {
    return withConn(name, async (c) => {
      const params = { o: db.toUpperCase() };
      let where = `OWNER = :o`;
      if (table) {
        where += ` AND TABLE_NAME = :t`;
        params.t = table.toUpperCase();
      }
      const r = await c.execute(
        `SELECT TRIGGER_NAME, TRIGGER_TYPE, TRIGGERING_EVENT, TABLE_OWNER, TABLE_NAME,
                STATUS, TRIGGER_BODY
         FROM ALL_TRIGGERS WHERE ${where} ORDER BY TRIGGER_NAME`,
        params
      );
      return r.rows.map((row) => ({
        name: row.TRIGGER_NAME,
        table: row.TABLE_OWNER ? `${row.TABLE_OWNER}.${row.TABLE_NAME}` : row.TABLE_NAME,
        timing: String(row.TRIGGER_TYPE ?? "").split(" ")[0],
        event: String(row.TRIGGERING_EVENT ?? ""),
        body: typeof row.TRIGGER_BODY === "string" ? row.TRIGGER_BODY : void 0,
        enabled: row.STATUS === "ENABLED"
      }));
    });
  },
  async setTriggerEnabled(name, db, trigger, enabled) {
    return withConn(name, async (c) => {
      try {
        await c.execute(
          `ALTER TRIGGER ${quote$1(db.toUpperCase())}.${quote$1(trigger)} ${enabled ? "ENABLE" : "DISABLE"}`
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropTrigger(name, db, trigger) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP TRIGGER ${quote$1(db.toUpperCase())}.${quote$1(trigger)}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async listMaterializedViews(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT MVIEW_NAME, REFRESH_MODE, REFRESH_METHOD, LAST_REFRESH_DATE, QUERY
         FROM ALL_MVIEWS WHERE OWNER = :o ORDER BY MVIEW_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row) => ({
        name: row.MVIEW_NAME,
        refreshMode: row.REFRESH_MODE,
        refreshMethod: row.REFRESH_METHOD,
        lastRefresh: row.LAST_REFRESH_DATE ? String(row.LAST_REFRESH_DATE) : "",
        query: typeof row.QUERY === "string" ? row.QUERY : ""
      }));
    });
  },
  async refreshMaterializedView(name, db, mv, method) {
    return withConn(name, async (c) => {
      try {
        const m = method === "COMPLETE" ? "C" : method === "FAST" ? "F" : "?";
        await c.execute(
          `BEGIN DBMS_MVIEW.REFRESH(:n, :m); END;`,
          { n: `${db.toUpperCase()}.${mv.toUpperCase()}`, m }
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropMaterializedView(name, db, mv) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP MATERIALIZED VIEW ${quote$1(db.toUpperCase())}.${quote$1(mv)}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async listSynonyms(name, db) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT SYNONYM_NAME, TABLE_OWNER, TABLE_NAME, OWNER
         FROM ALL_SYNONYMS WHERE OWNER IN (:o,'PUBLIC') ORDER BY SYNONYM_NAME`,
        { o: db.toUpperCase() }
      );
      return r.rows.map((row) => ({
        name: row.SYNONYM_NAME,
        targetSchema: row.TABLE_OWNER,
        targetObject: row.TABLE_NAME,
        isPublic: row.OWNER === "PUBLIC"
      }));
    });
  },
  async listPartitions(name, db, table) {
    return withConn(name, async (c) => {
      var _a;
      const meta = await c.execute(
        `SELECT PARTITIONING_TYPE FROM ALL_PART_TABLES
         WHERE OWNER = :o AND TABLE_NAME = :t`,
        { o: db.toUpperCase(), t: table.toUpperCase() }
      );
      const ptype = (_a = meta.rows[0]) == null ? void 0 : _a.PARTITIONING_TYPE;
      if (!ptype) return [];
      const r = await c.execute(
        `SELECT PARTITION_NAME, HIGH_VALUE, NUM_ROWS, TABLESPACE_NAME
         FROM ALL_TAB_PARTITIONS WHERE TABLE_OWNER = :o AND TABLE_NAME = :t
         ORDER BY PARTITION_POSITION`,
        { o: db.toUpperCase(), t: table.toUpperCase() }
      );
      return r.rows.map((row) => ({
        name: row.PARTITION_NAME,
        partitionType: ptype,
        highValue: row.HIGH_VALUE == null ? "" : String(row.HIGH_VALUE),
        rows: Number(row.NUM_ROWS ?? 0),
        tablespace: row.TABLESPACE_NAME
      }));
    });
  },
  async listSessions(name) {
    return withConn(name, async (c) => {
      try {
        const r = await c.execute(
          `SELECT SID, SERIAL#, USERNAME, MACHINE, PROGRAM, STATUS,
                  ROUND((SYSDATE - LOGON_TIME) * 86400) AS DURATION_SEC,
                  SQL_ID
           FROM V$SESSION
           WHERE TYPE != 'BACKGROUND'
           ORDER BY SID`
        );
        return r.rows.map((row) => ({
          id: `${row.SID},${row["SERIAL#"]}`,
          user: row.USERNAME,
          host: row.MACHINE,
          command: row.PROGRAM,
          state: row.STATUS,
          durationSec: Number(row.DURATION_SEC ?? 0),
          sql: row.SQL_ID
        }));
      } catch (e) {
        throw new Error(`无法读取 V$SESSION（需要 SELECT_CATALOG_ROLE 等权限）: ${fmtErr(e)}`);
      }
    });
  },
  async killSession(name, sessionId) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`ALTER SYSTEM KILL SESSION '${String(sessionId).replace(/'/g, "''")}' IMMEDIATE`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async getObjectDDL(name, db, kind, objName) {
    const map = {
      TABLE: "TABLE",
      VIEW: "VIEW",
      TRIGGER: "TRIGGER",
      SEQUENCE: "SEQUENCE",
      FUNCTION: "FUNCTION",
      PROCEDURE: "PROCEDURE",
      PACKAGE: "PACKAGE",
      PACKAGE_BODY: "PACKAGE_BODY",
      MATERIALIZED_VIEW: "MATERIALIZED_VIEW",
      SYNONYM: "SYNONYM"
    };
    const oraKind = map[kind];
    if (!oraKind) throw new Error(`不支持的对象类型: ${kind}`);
    return withConn(name, async (c) => {
      var _a;
      try {
        await c.execute(`BEGIN
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'STORAGE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'TABLESPACE',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SEGMENT_ATTRIBUTES',FALSE);
          DBMS_METADATA.SET_TRANSFORM_PARAM(DBMS_METADATA.SESSION_TRANSFORM,'SQLTERMINATOR',TRUE);
        END;`);
        const r = await c.execute(
          `SELECT DBMS_METADATA.GET_DDL(:k, :n, :o) AS DDL FROM DUAL`,
          { k: oraKind, n: objName.toUpperCase(), o: db.toUpperCase() }
        );
        const lob = (_a = r.rows[0]) == null ? void 0 : _a.DDL;
        if (lob && typeof lob === "object" && typeof lob.getData === "function") {
          return String(await lob.getData());
        }
        return String(lob ?? "").trim();
      } catch (e) {
        throw new Error(`获取 DDL 失败: ${fmtErr(e)}`);
      }
    });
  },
  // ===== 监控：参数 + 状态 =====
  async serverStats(name) {
    return withConn(name, async (c) => {
      const variables = [];
      const status = [];
      try {
        const r = await c.execute(
          `SELECT NAME, VALUE FROM V$PARAMETER ORDER BY NAME`
        );
        for (const row of r.rows ?? []) {
          variables.push({
            name: String(row.NAME ?? ""),
            value: String(row.VALUE ?? ""),
            group: "Parameter"
          });
        }
      } catch {
      }
      try {
        const r = await c.execute(
          `SELECT NAME, VALUE FROM V$SYSSTAT ORDER BY NAME`
        );
        for (const row of r.rows ?? []) {
          status.push({
            name: String(row.NAME ?? ""),
            value: String(row.VALUE ?? ""),
            group: "SysStat"
          });
        }
      } catch {
      }
      return { variables, status };
    });
  },
  // ===== 用户管理 =====
  async listUsers(name) {
    return withConn(name, async (c) => {
      const r = await c.execute(
        `SELECT USERNAME, ACCOUNT_STATUS, EXPIRY_DATE, AUTHENTICATION_TYPE
         FROM DBA_USERS ORDER BY USERNAME`
      );
      return (r.rows ?? []).map((row) => ({
        user: String(row.USERNAME ?? ""),
        plugin: String(row.AUTHENTICATION_TYPE ?? ""),
        expires: row.EXPIRY_DATE ? new Date(row.EXPIRY_DATE).toISOString() : "",
        locked: String(row.ACCOUNT_STATUS ?? "").includes("LOCKED"),
        superuser: false
      }));
    });
  },
  async createUser(name, opts) {
    return withConn(name, async (c) => {
      try {
        const u = quote$1(opts.user.toUpperCase());
        const pwd = opts.password ?? opts.user;
        await c.execute(`CREATE USER ${u} IDENTIFIED BY "${String(pwd).replace(/"/g, "")}"`);
        await c.execute(`GRANT CONNECT, RESOURCE${opts.superuser ? ", DBA" : ""} TO ${u}`);
        await c.execute(`GRANT UNLIMITED TABLESPACE TO ${u}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async dropUser(name, user) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`DROP USER ${quote$1(user.toUpperCase())} CASCADE`, [], { autoCommit: true });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async setUserPassword(name, user, password) {
    return withConn(name, async (c) => {
      try {
        await c.execute(
          `ALTER USER ${quote$1(user.toUpperCase())} IDENTIFIED BY "${String(password).replace(/"/g, "")}"`
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async setUserLocked(name, user, locked) {
    return withConn(name, async (c) => {
      try {
        await c.execute(`ALTER USER ${quote$1(user.toUpperCase())} ACCOUNT ${locked ? "LOCK" : "UNLOCK"}`);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async listUserGrants(name, user) {
    return withConn(name, async (c) => {
      const out = [];
      try {
        const r1 = await c.execute(
          `SELECT GRANTED_ROLE, ADMIN_OPTION FROM DBA_ROLE_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r1.rows ?? []) {
          const x = row;
          out.push(`ROLE ${x.GRANTED_ROLE}${x.ADMIN_OPTION === "YES" ? " WITH ADMIN OPTION" : ""}`);
        }
        const r2 = await c.execute(
          `SELECT PRIVILEGE, ADMIN_OPTION FROM DBA_SYS_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r2.rows ?? []) {
          const x = row;
          out.push(`${x.PRIVILEGE}${x.ADMIN_OPTION === "YES" ? " WITH ADMIN OPTION" : ""}`);
        }
        const r3 = await c.execute(
          `SELECT PRIVILEGE, OWNER, TABLE_NAME FROM DBA_TAB_PRIVS WHERE GRANTEE = :u`,
          { u: user.toUpperCase() }
        );
        for (const row of r3.rows ?? []) {
          const x = row;
          out.push(`${x.PRIVILEGE} ON ${x.OWNER}.${x.TABLE_NAME}`);
        }
      } catch (e) {
        out.push(`-- 无法读取授权（需要 SELECT_CATALOG_ROLE）: ${fmtErr(e)}`);
      }
      return out;
    });
  },
  async grantPrivileges(name, change) {
    return withConn(name, async (c) => {
      try {
        const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
        if (!privs) throw new Error("权限列表为空");
        const u = quote$1(change.user.toUpperCase());
        const target = change.table ? `${change.db ? quote$1(change.db.toUpperCase()) + "." : ""}${quote$1(change.table.toUpperCase())}` : "";
        await c.execute(
          target ? `GRANT ${privs} ON ${target} TO ${u}${change.withGrantOption ? " WITH GRANT OPTION" : ""}` : `GRANT ${privs} TO ${u}${change.withGrantOption ? " WITH ADMIN OPTION" : ""}`
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  },
  async revokePrivileges(name, change) {
    return withConn(name, async (c) => {
      try {
        const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
        if (!privs) throw new Error("权限列表为空");
        const u = quote$1(change.user.toUpperCase());
        const target = change.table ? `${change.db ? quote$1(change.db.toUpperCase()) + "." : ""}${quote$1(change.table.toUpperCase())}` : "";
        await c.execute(
          target ? `REVOKE ${privs} ON ${target} FROM ${u}` : `REVOKE ${privs} FROM ${u}`
        );
        return { ok: true };
      } catch (e) {
        return { ok: false, error: fmtErr(e) };
      }
    });
  }
};
async function closeAllOracle() {
  for (const [n, e] of pools.entries()) {
    try {
      await e.pool.close(0);
    } catch {
    }
    pools.delete(n);
  }
}
let chClient = null;
function getCh() {
  if (!chClient) {
    chClient = require("@clickhouse/client");
  }
  return chClient;
}
const clients$2 = /* @__PURE__ */ new Map();
function getClient$3(name) {
  const c = clients$2.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}
function buildClient$2(cfg) {
  var _a, _b, _c, _d, _e;
  const { createClient } = getCh();
  const useHttps = !!(((_a = cfg.ssl) == null ? void 0 : _a.enabled) || ((_b = cfg.http) == null ? void 0 : _b.https));
  const port = cfg.port || (useHttps ? 8443 : 8123);
  const protocol = useHttps ? "https" : "http";
  const prefix = ((_c = cfg.http) == null ? void 0 : _c.pathPrefix) ?? "";
  const url = `${protocol}://${cfg.host}:${port}${prefix}`;
  const tls = useHttps && ((_d = cfg.ssl) == null ? void 0 : _d.enabled) ? {
    ca_cert: typeof cfg.ssl.ca === "string" && /-----BEGIN/.test(cfg.ssl.ca) ? cfg.ssl.ca : void 0,
    cert: typeof cfg.ssl.cert === "string" && /-----BEGIN/.test(cfg.ssl.cert) ? cfg.ssl.cert : void 0,
    key: typeof cfg.ssl.key === "string" && /-----BEGIN/.test(cfg.ssl.key) ? cfg.ssl.key : void 0,
    rejectUnauthorized: cfg.ssl.rejectUnauthorized !== false
  } : void 0;
  return createClient({
    url,
    username: cfg.user || "default",
    password: cfg.password || "",
    database: cfg.database || "default",
    request_timeout: 1e4,
    tls,
    http_headers: (_e = cfg.http) == null ? void 0 : _e.headers
  });
}
function chType(t) {
  return t;
}
async function queryRows(client, sql2) {
  const rs = await client.query({ query: sql2, format: "JSONEachRow" });
  const arr = await rs.json();
  return Array.isArray(arr) ? arr : [];
}
function bt(name) {
  return "`" + name.replace(/`/g, "``") + "`";
}
const ClickHouseDriver = {
  // 复用 SQL Server 字段位以避开 ConnectionConfig 字面量限制？— 不行。
  // 我们直接用 'ClickHouse' 类型，但要在 types.ts 的联合类型里加它。
  type: "ClickHouse",
  async test(cfg) {
    const c = buildClient$2(cfg);
    try {
      await c.ping();
      await c.close();
      return { ok: true };
    } catch (e) {
      try {
        await c.close();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    var _a;
    if (clients$2.has(cfg.name)) return { ok: true };
    try {
      const c = buildClient$2(cfg);
      const r = await c.ping();
      if (!r.success) {
        return { ok: false, error: ((_a = r.error) == null ? void 0 : _a.message) ?? "ping failed" };
      }
      clients$2.set(cfg.name, c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const c = clients$2.get(name);
    if (c) {
      try {
        await c.close();
      } catch {
      }
      clients$2.delete(name);
    }
  },
  async listDatabases(name) {
    const rows = await queryRows(getClient$3(name), `SHOW DATABASES`);
    return rows.map((r) => r.name);
  },
  async listTables(name, db) {
    const rows = await queryRows(
      getClient$3(name),
      `SELECT name, total_rows, engine, comment FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' ORDER BY name`
    );
    return rows.map((r) => ({
      name: r.name,
      rows: Number(r.total_rows ?? 0),
      engine: r.engine ?? "",
      comment: r.comment ?? ""
    }));
  },
  async listViews(name, db) {
    const rows = await queryRows(
      getClient$3(name),
      `SELECT name FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND engine LIKE '%View%' ORDER BY name`
    );
    return rows.map((r) => r.name);
  },
  async listFunctions(_name, _db) {
    return { functions: [], procedures: [] };
  },
  async getTableColumns(name, db, table) {
    const rows = await queryRows(
      getClient$3(name),
      `SELECT name, type, comment, default_expression, is_in_primary_key
       FROM system.columns
       WHERE database = '${db.replace(/'/g, "''")}' AND table = '${table.replace(/'/g, "''")}'
       ORDER BY position`
    );
    return rows.map((r) => ({
      name: r.name,
      type: chType(r.type),
      nullable: /^Nullable\(/.test(r.type),
      pk: !!r.is_in_primary_key,
      comment: r.comment ?? "",
      defaultValue: r.default_expression || null
    }));
  },
  async getTableIndexes(name, db, table) {
    var _a;
    const rows = await queryRows(
      getClient$3(name),
      `SELECT name, type_full, expr FROM system.data_skipping_indices
       WHERE database = '${db.replace(/'/g, "''")}' AND table = '${table.replace(/'/g, "''")}'`
    );
    const out = rows.map((r) => ({
      name: r.name,
      type: r.type_full ?? "",
      method: r.type_full ?? "",
      columns: [r.expr ?? ""],
      unique: false,
      comment: ""
    }));
    const pkRows = await queryRows(
      getClient$3(name),
      `SELECT primary_key FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND name = '${table.replace(/'/g, "''")}'`
    );
    const pk = (_a = pkRows[0]) == null ? void 0 : _a.primary_key;
    if (pk) {
      out.unshift({
        name: "PRIMARY",
        type: "MergeTree PK",
        method: "BTREE",
        columns: String(pk).split(",").map((c) => c.trim()),
        unique: false,
        comment: "主键（排序键）"
      });
    }
    return out;
  },
  async getTableForeignKeys() {
    return [];
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const c = getClient$3(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const cnt = await queryRows(c, `SELECT count(*) AS c FROM ${bt(db)}.${bt(table)}`);
    const total = Number(((_a = cnt[0]) == null ? void 0 : _a.c) ?? 0);
    const data = await queryRows(c, `SELECT * FROM ${bt(db)}.${bt(table)} LIMIT ${pageSize} OFFSET ${offset}`);
    return { rows: data.map(serializeRow), total };
  },
  async getAllTableData(name, db, table) {
    const data = await queryRows(getClient$3(name), `SELECT * FROM ${bt(db)}.${bt(table)}`);
    return data.map(serializeRow);
  },
  async execute(name, sql2, db) {
    const c = getClient$3(name);
    try {
      const trimmed = sql2.trim().replace(/;$/, "");
      const isSelect = /^\s*(SELECT|SHOW|DESC|DESCRIBE|EXPLAIN|WITH)/i.test(trimmed);
      if (isSelect) {
        const rs = await c.query({ query: trimmed, format: "JSON" });
        const j = await rs.json();
        const cols = (j.meta ?? []).map((m) => m.name);
        return { rows: (j.data ?? []).map(serializeRow), columns: cols };
      } else {
        await c.command({ query: trimmed });
        return { affectedRows: 0 };
      }
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2) {
    var _a;
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      const r = await this.execute(name, stmt);
      if (r.error) {
        results.push({ sql: stmt, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({ sql: stmt, ok: true, rowCount: (_a = r.rows) == null ? void 0 : _a.length, affectedRows: r.affectedRows });
        totalOk++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    var _a;
    const r = await queryRows(getClient$3(name), `SHOW CREATE TABLE ${bt(db)}.${bt(table)}`);
    return String(((_a = r[0]) == null ? void 0 : _a.statement) ?? "");
  },
  async createDatabase(name, db) {
    try {
      await getClient$3(name).command({ query: `CREATE DATABASE IF NOT EXISTS ${bt(db)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getClient$3(name).command({ query: `DROP DATABASE ${bt(db)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      await getClient$3(name).command({ query: `DROP TABLE ${bt(db)}.${bt(table)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await getClient$3(name).command({ query: `TRUNCATE TABLE ${bt(db)}.${bt(table)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    lines.push(`-- Navicat 数据库导出`);
    lines.push(`-- Source: ${db} (ClickHouse)`);
    lines.push(`-- Generated: ${(/* @__PURE__ */ new Date()).toISOString().replace("T", " ").slice(0, 19)}`);
    lines.push("");
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${bt(db)}.${bt(t.name)};`);
      if (opts.includeStructure) lines.push(await this.getCreateTableDDL(name, db, t.name) + ";");
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (let i = 0; i < rows.length; i += 500) {
            const chunk = rows.slice(i, i + 500);
            const values = chunk.map((r) => "(" + cols.map((c) => escapeSqlValue(r[c])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO ${bt(db)}.${bt(t.name)} (${cols.map(bt).join(",")}) VALUES
${values};`);
          }
        }
      }
      lines.push("");
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      await getClient$3(name).insert({
        table: `${db}.${table}`,
        values: rows,
        format: "JSONEachRow"
      });
      return { ok: true, affectedRows: rows.length };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键" };
    try {
      const setCols = Object.keys(changes);
      const set = setCols.map((c) => `${bt(c)} = ${escapeSqlValue(changes[c])}`).join(", ");
      const where = pkCols.map((c) => `${bt(c)} = ${escapeSqlValue(pkVals[c])}`).join(" AND ");
      await getClient$3(name).command({
        query: `ALTER TABLE ${bt(db)}.${bt(table)} UPDATE ${set} WHERE ${where}`
      });
      return { ok: true, affectedRows: 1 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键" };
    try {
      let total = 0;
      for (const pkv of pkValsList) {
        const where = pkCols.map((c) => `${bt(c)} = ${escapeSqlValue(pkv[c])}`).join(" AND ");
        await getClient$3(name).command({
          query: `ALTER TABLE ${bt(db)}.${bt(table)} DELETE WHERE ${where}`
        });
        total += 1;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      await getClient$3(name).insert({
        table: `${db}.${table}`,
        values: [Object.fromEntries(cols.map((c) => [c, row[c]]))],
        format: "JSONEachRow"
      });
      return { ok: true, affectedRows: 1 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "ClickHouse 不支持 ALTER DATABASE 修改字符集" };
  },
  async duplicateTable(name, db, src, dst, includeData) {
    try {
      const c = getClient$3(name);
      await c.command({ query: `CREATE TABLE ${bt(db)}.${bt(dst)} AS ${bt(db)}.${bt(src)}` });
      if (includeData) {
        await c.command({ query: `INSERT INTO ${bt(db)}.${bt(dst)} SELECT * FROM ${bt(db)}.${bt(src)}` });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      await getClient$3(name).command({ query: `RENAME TABLE ${bt(db)}.${bt(oldName)} TO ${bt(db)}.${bt(newName)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async maintainTable(name, db, table, op) {
    try {
      const fqn2 = `${bt(db)}.${bt(table)}`;
      const stmt = op === "optimize" ? `OPTIMIZE TABLE ${fqn2} FINAL` : op === "analyze" ? `OPTIMIZE TABLE ${fqn2} DEDUPLICATE` : `CHECK TABLE ${fqn2}`;
      await getClient$3(name).command({ query: stmt });
      return { ok: true, output: `${op} 完成` };
    } catch (e) {
      return { ok: false, output: "", error: e == null ? void 0 : e.message };
    }
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    const c = getClient$3(name);
    if (opts.searchObjectNames) {
      const t = await queryRows(
        c,
        `SELECT name FROM system.tables WHERE database = '${db.replace(/'/g, "''")}' AND name LIKE '%${keyword.replace(/'/g, "''")}%'`
      );
      t.forEach((r) => objects.push({ type: "table", name: r.name, table: r.name }));
      const cols = await queryRows(
        c,
        `SELECT table, name FROM system.columns WHERE database = '${db.replace(/'/g, "''")}' AND name LIKE '%${keyword.replace(/'/g, "''")}%'`
      );
      cols.forEach((r) => objects.push({ type: "column", name: r.name, table: r.table, column: r.name }));
    }
    if (opts.searchData) {
      const cols = await queryRows(
        c,
        `SELECT table, name FROM system.columns WHERE database = '${db.replace(/'/g, "''")}' AND type LIKE '%String%'`
      );
      const op = opts.caseSensitive ? "LIKE" : "ILIKE";
      for (const co of cols) {
        try {
          const r = await queryRows(
            c,
            `SELECT ${bt(co.name)} AS v FROM ${bt(db)}.${bt(co.table)} WHERE ${bt(co.name)} ${op} '%${keyword.replace(/'/g, "''")}%' LIMIT 50`
          );
          r.forEach((row) => rows.push({ table: co.table, column: co.name, value: String(row.v ?? "").slice(0, 200) }));
        } catch {
        }
      }
    }
    return { objects, rows };
  },
  // ===== 监控：会话 =====
  async listSessions(name) {
    try {
      const rows = await queryRows(
        getClient$3(name),
        `SELECT query_id AS id, user, address AS host, current_database AS db,
                'query' AS command, query_kind AS state,
                elapsed AS durationSec, query AS sql
         FROM system.processes
         ORDER BY elapsed DESC`
      );
      return rows.map((r) => ({
        id: String(r.id ?? ""),
        user: String(r.user ?? ""),
        host: String(r.host ?? ""),
        db: String(r.db ?? ""),
        command: String(r.command ?? ""),
        state: String(r.state ?? ""),
        durationSec: Number(r.durationSec ?? 0),
        sql: String(r.sql ?? "")
      }));
    } catch {
      return [];
    }
  },
  async killSession(name, sessionId) {
    try {
      const id = String(sessionId).replace(/'/g, "\\'");
      await getClient$3(name).command({ query: `KILL QUERY WHERE query_id = '${id}' SYNC` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async serverStats(name) {
    const variables = [];
    const status = [];
    try {
      const rows = await queryRows(
        getClient$3(name),
        `SELECT name, value FROM system.settings ORDER BY name`
      );
      for (const r of rows) {
        variables.push({ name: String(r.name ?? ""), value: String(r.value ?? ""), group: "Settings" });
      }
    } catch {
    }
    try {
      const rows = await queryRows(
        getClient$3(name),
        `SELECT metric AS name, value FROM system.metrics ORDER BY metric`
      );
      for (const r of rows) {
        status.push({ name: String(r.name ?? ""), value: String(r.value ?? ""), group: "Metrics" });
      }
      const rows2 = await queryRows(
        getClient$3(name),
        `SELECT event AS name, value FROM system.events ORDER BY event`
      );
      for (const r of rows2) {
        status.push({ name: String(r.name ?? ""), value: String(r.value ?? ""), group: "Events" });
      }
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户管理 =====
  async listUsers(name) {
    try {
      const rows = await queryRows(
        getClient$3(name),
        `SELECT name, auth_type FROM system.users ORDER BY name`
      );
      return rows.map((r) => ({
        user: String(r.name ?? ""),
        plugin: String(r.auth_type ?? ""),
        locked: false,
        superuser: false
      }));
    } catch {
      return [];
    }
  },
  async createUser(name, opts) {
    try {
      const c = getClient$3(name);
      const u = bt(opts.user);
      const pwd = opts.password ? ` IDENTIFIED WITH plaintext_password BY '${opts.password.replace(/'/g, "\\'")}'` : "";
      await c.command({ query: `CREATE USER ${u}${pwd}` });
      if (opts.superuser) {
        await c.command({ query: `GRANT ALL ON *.* TO ${u} WITH GRANT OPTION` });
      } else if (opts.defaultDb) {
        await c.command({ query: `GRANT SELECT, INSERT, ALTER ON ${bt(opts.defaultDb)}.* TO ${u}` });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      await getClient$3(name).command({ query: `DROP USER ${bt(user)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      const u = bt(user);
      await getClient$3(name).command({
        query: `ALTER USER ${u} IDENTIFIED WITH plaintext_password BY '${password.replace(/'/g, "\\'")}'`
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked() {
    return { ok: false, error: "ClickHouse 不支持账号锁定，请改密或撤权" };
  },
  async listUserGrants(name, user) {
    try {
      const rows = await queryRows(
        getClient$3(name),
        `SELECT access_type, database, table FROM system.grants WHERE user_name = '${user.replace(/'/g, "''")}'`
      );
      return rows.map((r) => {
        const tgt = r.table ? `${r.database}.${r.table}` : r.database ? `${r.database}.*` : "*.*";
        return `${r.access_type ?? ""} ON ${tgt}`;
      });
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "ALL" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const target = change.table ? `${bt(change.db || "default")}.${bt(change.table)}` : change.db ? `${bt(change.db)}.*` : "*.*";
      const wgo = change.withGrantOption ? " WITH GRANT OPTION" : "";
      await getClient$3(name).command({ query: `GRANT ${privs} ON ${target} TO ${bt(change.user)}${wgo}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "ALL" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const target = change.table ? `${bt(change.db || "default")}.${bt(change.table)}` : change.db ? `${bt(change.db)}.*` : "*.*";
      await getClient$3(name).command({ query: `REVOKE ${privs} ON ${target} FROM ${bt(change.user)}` });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
async function closeAllClickHouse() {
  for (const [n, c] of clients$2.entries()) {
    try {
      await c.close();
    } catch {
    }
    clients$2.delete(n);
  }
}
let cas = null;
function getCas() {
  if (!cas) {
    cas = require("cassandra-driver");
  }
  return cas;
}
const clients$1 = /* @__PURE__ */ new Map();
function getClient$2(name) {
  const c = clients$1.get(name);
  if (!c) throw new Error(`连接 "${name}" 未打开`);
  return c;
}
function buildClient$1(cfg) {
  const { Client, auth } = getCas();
  const tls = buildTlsOptions(cfg.ssl, cfg.host);
  return new Client({
    contactPoints: [cfg.host],
    protocolOptions: { port: cfg.port || 9042 },
    localDataCenter: "datacenter1",
    credentials: cfg.user ? { username: cfg.user, password: cfg.password } : void 0,
    authProvider: cfg.user ? new auth.PlainTextAuthProvider(cfg.user, cfg.password) : void 0,
    keyspace: cfg.database || void 0,
    socketOptions: { connectTimeout: 5e3, readTimeout: 12e3 },
    sslOptions: tls ? {
      ca: tls.ca,
      cert: tls.cert,
      key: tls.key,
      rejectUnauthorized: tls.rejectUnauthorized,
      servername: tls.servername
    } : void 0
  });
}
function quote(name) {
  return '"' + name.replace(/"/g, '""') + '"';
}
async function rowsOf(client, cql, params = []) {
  const r = await client.execute(cql, params, { prepare: false });
  return r.rows ?? [];
}
const CassandraDriver = {
  type: "Cassandra",
  async test(cfg) {
    const c = buildClient$1(cfg);
    try {
      await c.connect();
      await c.execute("SELECT release_version FROM system.local");
      await c.shutdown();
      return { ok: true };
    } catch (e) {
      try {
        await c.shutdown();
      } catch {
      }
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (clients$1.has(cfg.name)) return { ok: true };
    try {
      const c = buildClient$1({ ...cfg, database: void 0 });
      await c.connect();
      clients$1.set(cfg.name, c);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const c = clients$1.get(name);
    if (c) {
      try {
        await c.shutdown();
      } catch {
      }
      clients$1.delete(name);
    }
  },
  async listDatabases(name) {
    const rows = await rowsOf(getClient$2(name), `SELECT keyspace_name FROM system_schema.keyspaces`);
    return rows.map((r) => r.keyspace_name).filter((k) => !k.startsWith("system"));
  },
  async listTables(name, db) {
    const rows = await rowsOf(
      getClient$2(name),
      `SELECT table_name, comment FROM system_schema.tables WHERE keyspace_name = ?`,
      [db]
    );
    return rows.map((r) => ({
      name: r.table_name,
      rows: 0,
      // Cassandra 没有 row count 元数据
      engine: "Cassandra",
      comment: r.comment ?? ""
    }));
  },
  async listViews(name, db) {
    try {
      const rows = await rowsOf(
        getClient$2(name),
        `SELECT view_name FROM system_schema.views WHERE keyspace_name = ?`,
        [db]
      );
      return rows.map((r) => r.view_name);
    } catch {
      return [];
    }
  },
  async listFunctions(name, db) {
    const fnRows = await rowsOf(
      getClient$2(name),
      `SELECT function_name FROM system_schema.functions WHERE keyspace_name = ?`,
      [db]
    ).catch(() => []);
    return { functions: fnRows.map((r) => r.function_name), procedures: [] };
  },
  async getTableColumns(name, db, table) {
    const rows = await rowsOf(
      getClient$2(name),
      `SELECT column_name, type, kind, position FROM system_schema.columns
       WHERE keyspace_name = ? AND table_name = ?`,
      [db, table]
    );
    rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return rows.map((r) => ({
      name: r.column_name,
      type: r.type,
      nullable: r.kind !== "partition_key",
      // partition_key 不允许 null
      pk: r.kind === "partition_key" || r.kind === "clustering",
      comment: r.kind === "partition_key" ? "分区键" : r.kind === "clustering" ? "聚簇键" : "",
      defaultValue: null
    }));
  },
  async getTableIndexes(name, db, table) {
    var _a;
    const cols = await this.getTableColumns(name, db, table);
    const pkCols = cols.filter((c) => c.pk).map((c) => c.name);
    const out = [];
    if (pkCols.length > 0) {
      out.push({ name: "PRIMARY", type: "BTREE", method: "BTREE", columns: pkCols, unique: true, comment: "主键（partition+clustering）" });
    }
    try {
      const rows = await rowsOf(
        getClient$2(name),
        `SELECT index_name, kind, options FROM system_schema.indexes
         WHERE keyspace_name = ? AND table_name = ?`,
        [db, table]
      );
      for (const r of rows) {
        const target = ((_a = r.options) == null ? void 0 : _a.target) ?? "";
        out.push({
          name: r.index_name,
          type: r.kind ?? "COMPOSITES",
          method: r.kind ?? "COMPOSITES",
          columns: target ? [target] : [],
          unique: false,
          comment: ""
        });
      }
    } catch {
    }
    return out;
  },
  async getTableForeignKeys() {
    return [];
  },
  async getTableData(name, db, table, page, pageSize) {
    var _a;
    const c = getClient$2(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    let total = 0;
    try {
      const cnt = await rowsOf(c, `SELECT count(*) AS c FROM ${quote(db)}.${quote(table)}`);
      total = Number(((_a = cnt[0]) == null ? void 0 : _a.c) ?? 0);
    } catch {
      total = -1;
    }
    const all = await rowsOf(c, `SELECT * FROM ${quote(db)}.${quote(table)} LIMIT ${offset + pageSize}`);
    const rows = all.slice(offset, offset + pageSize);
    return { rows: rows.map(serializeRow), total: total < 0 ? rows.length + offset : total };
  },
  async getAllTableData(name, db, table) {
    const r = await rowsOf(getClient$2(name), `SELECT * FROM ${quote(db)}.${quote(table)}`);
    return r.map(serializeRow);
  },
  async execute(name, sql2, db) {
    const c = getClient$2(name);
    try {
      if (db) try {
        await c.execute(`USE ${quote(db)}`);
      } catch {
      }
      const trimmed = sql2.trim().replace(/;$/, "");
      const r = await c.execute(trimmed);
      if (r.rows && Array.isArray(r.rows) && r.rows.length >= 0) {
        const cols = (r.columns ?? []).map((co) => co.name);
        return { rows: r.rows.map(serializeRow), columns: cols };
      }
      return { affectedRows: 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    var _a;
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      const r = await this.execute(name, stmt, db);
      if (r.error) {
        results.push({ sql: stmt, ok: false, error: r.error });
        totalFail++;
      } else {
        results.push({ sql: stmt, ok: true, rowCount: (_a = r.rows) == null ? void 0 : _a.length, affectedRows: r.affectedRows });
        totalOk++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async getCreateTableDDL(name, db, table) {
    const cols = await this.getTableColumns(name, db, table);
    const partitionKeys = cols.filter((c) => c.comment === "分区键").map((c) => c.name);
    const clustering = cols.filter((c) => c.comment === "聚簇键").map((c) => c.name);
    const colDefs = cols.map((c) => `  ${quote(c.name)} ${c.type}`);
    const pk = partitionKeys.length > 0 ? `
  PRIMARY KEY ((${partitionKeys.map(quote).join(", ")})${clustering.length ? ", " + clustering.map(quote).join(", ") : ""})` : "";
    return `CREATE TABLE ${quote(db)}.${quote(table)} (
${colDefs.join(",\n")}${pk ? "," + pk : ""}
)`;
  },
  async createDatabase(name, db) {
    try {
      await getClient$2(name).execute(
        `CREATE KEYSPACE IF NOT EXISTS ${quote(db)} WITH replication = {'class':'SimpleStrategy','replication_factor':1}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropDatabase(name, db) {
    try {
      await getClient$2(name).execute(`DROP KEYSPACE ${quote(db)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dropTable(name, db, table) {
    try {
      await getClient$2(name).execute(`DROP TABLE ${quote(db)}.${quote(table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await getClient$2(name).execute(`TRUNCATE ${quote(db)}.${quote(table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async dumpDatabase(name, db, options = {}) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options };
    const lines = [];
    lines.push(`-- Cassandra Keyspace: ${db}`);
    const tables = await this.listTables(name, db);
    for (const t of tables) {
      lines.push(`-- ----- Table: ${t.name} -----`);
      if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${quote(db)}.${quote(t.name)};`);
      if (opts.includeStructure) lines.push(await this.getCreateTableDDL(name, db, t.name) + ";");
      if (opts.includeData) {
        const rows = await this.getAllTableData(name, db, t.name);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          for (const r of rows) {
            const values = cols.map((c) => escapeSqlValue(r[c])).join(",");
            lines.push(`INSERT INTO ${quote(db)}.${quote(t.name)} (${cols.map(quote).join(",")}) VALUES (${values});`);
          }
        }
      }
      lines.push("");
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    const c = getClient$2(name);
    try {
      let total = 0;
      const placeholders = "(" + columns.map(() => "?").join(",") + ")";
      const sql2 = `INSERT INTO ${quote(db)}.${quote(table)} (${columns.map(quote).join(",")}) VALUES ${placeholders}`;
      for (const r of rows) {
        await c.execute(sql2, columns.map((co) => r[co] ?? null), { prepare: true });
        total++;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async updateRow(name, db, table, pkCols, pkVals, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkCols.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键" };
    try {
      const setCols = Object.keys(changes);
      const set = setCols.map((c) => `${quote(c)} = ?`).join(", ");
      const where = pkCols.map((c) => `${quote(c)} = ?`).join(" AND ");
      await getClient$2(name).execute(
        `UPDATE ${quote(db)}.${quote(table)} SET ${set} WHERE ${where}`,
        [...setCols.map((c) => changes[c]), ...pkCols.map((c) => pkVals[c])],
        { prepare: true }
      );
      return { ok: true, affectedRows: 1 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async deleteRows(name, db, table, pkCols, pkValsList) {
    if (pkValsList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      let total = 0;
      const where = pkCols.map((c) => `${quote(c)} = ?`).join(" AND ");
      const sql2 = `DELETE FROM ${quote(db)}.${quote(table)} WHERE ${where}`;
      for (const pkv of pkValsList) {
        await getClient$2(name).execute(sql2, pkCols.map((c) => pkv[c]), { prepare: true });
        total++;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const placeholders = cols.map(() => "?").join(",");
      await getClient$2(name).execute(
        `INSERT INTO ${quote(db)}.${quote(table)} (${cols.map(quote).join(",")}) VALUES (${placeholders})`,
        cols.map((c) => row[c]),
        { prepare: true }
      );
      return { ok: true, affectedRows: 1 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: e == null ? void 0 : e.message };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "Cassandra 不支持以这种方式修改 keyspace" };
  },
  async duplicateTable(name, db, src, dst, includeData) {
    try {
      const ddl = (await this.getCreateTableDDL(name, db, src)).replace(
        new RegExp(`CREATE TABLE ${quote(db)}\\.${quote(src)}`),
        `CREATE TABLE ${quote(db)}.${quote(dst)}`
      );
      await getClient$2(name).execute(ddl);
      if (includeData) {
        const rows = await this.getAllTableData(name, db, src);
        if (rows.length > 0) {
          const cols = Object.keys(rows[0]);
          await this.bulkInsert(name, db, dst, cols, rows, "append");
        }
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e == null ? void 0 : e.message };
    }
  },
  async renameTable() {
    return { ok: false, error: "Cassandra 不支持表重命名（需要重建）" };
  },
  async maintainTable() {
    return { ok: true, output: "Cassandra 维护操作 (compact / repair) 需要 nodetool，控制台未集成" };
  },
  async searchInDatabase(name, db, keyword, options = {}) {
    const opts = { searchObjectNames: true, caseSensitive: false, ...options };
    const objects = [];
    const rows = [];
    if (opts.searchObjectNames) {
      const t = await rowsOf(
        getClient$2(name),
        `SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?`,
        [db]
      );
      const kw = opts.caseSensitive ? keyword : keyword.toLowerCase();
      t.filter((r) => (opts.caseSensitive ? r.table_name : r.table_name.toLowerCase()).includes(kw)).forEach((r) => objects.push({ type: "table", name: r.table_name, table: r.table_name }));
      const cols = await rowsOf(
        getClient$2(name),
        `SELECT table_name, column_name FROM system_schema.columns WHERE keyspace_name = ?`,
        [db]
      );
      cols.filter((r) => (opts.caseSensitive ? r.column_name : r.column_name.toLowerCase()).includes(kw)).forEach((r) => objects.push({ type: "column", name: r.column_name, table: r.table_name, column: r.column_name }));
    }
    return { objects, rows };
  },
  // ===== 监控：会话（system_views.sessions / clients） =====
  async listSessions(name) {
    try {
      const rows = await rowsOf(
        getClient$2(name),
        `SELECT address, port, hostname, username, connection_stage FROM system_views.clients`
      );
      return rows.map((r, i) => ({
        id: `${r.address}:${r.port ?? i}`,
        user: r.username ?? "",
        host: r.hostname ?? r.address ?? "",
        state: r.connection_stage ?? "",
        durationSec: 0,
        sql: ""
      }));
    } catch {
      return [];
    }
  },
  async killSession() {
    return { ok: false, error: "Cassandra 不支持运行时杀会话；客户端断连或服务端 disconnect 处理" };
  },
  async serverStats(name) {
    const variables = [];
    const status = [];
    try {
      const rows = await rowsOf(getClient$2(name), `SELECT * FROM system_views.settings`);
      for (const r of rows) {
        const o = r;
        variables.push({ name: String(o.name ?? ""), value: String(o.value ?? ""), group: "Settings" });
      }
    } catch {
    }
    try {
      const r = await rowsOf(
        getClient$2(name),
        `SELECT cluster_name, listen_address, broadcast_address, native_transport_port, release_version FROM system.local`
      );
      const o = r[0] ?? {};
      for (const k of Object.keys(o)) {
        status.push({ name: k, value: String(o[k] ?? ""), group: "Local" });
      }
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户管理（CQL ROLES） =====
  async listUsers(name) {
    try {
      const rows = await rowsOf(
        getClient$2(name),
        `SELECT role, can_login, is_superuser FROM system_auth.roles`
      );
      return rows.map((r) => ({
        user: String(r.role ?? ""),
        plugin: r.can_login ? "LOGIN" : "NOLOGIN",
        locked: !r.can_login,
        superuser: !!r.is_superuser
      }));
    } catch {
      return [];
    }
  },
  async createUser(name, opts) {
    try {
      const u = quote(opts.user);
      const pwd = opts.password ?? opts.user;
      const su = opts.superuser ? " SUPERUSER" : "";
      await getClient$2(name).execute(
        `CREATE ROLE IF NOT EXISTS ${u} WITH PASSWORD = '${pwd.replace(/'/g, "''")}' AND LOGIN = true${su}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      await getClient$2(name).execute(`DROP ROLE IF EXISTS ${quote(user)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      await getClient$2(name).execute(
        `ALTER ROLE ${quote(user)} WITH PASSWORD = '${password.replace(/'/g, "''")}'`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    try {
      await getClient$2(name).execute(
        `ALTER ROLE ${quote(user)} WITH LOGIN = ${locked ? "false" : "true"}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    try {
      const rows = await rowsOf(
        getClient$2(name),
        `LIST ALL PERMISSIONS OF ${quote(user)}`
      );
      return rows.map((r) => `${r.permission ?? ""} ON ${r.resource ?? ""}`);
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "ALL PERMISSIONS" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const target = change.table ? `TABLE ${quote(change.db || "system")}.${quote(change.table)}` : change.db ? `KEYSPACE ${quote(change.db)}` : "ALL KEYSPACES";
      await getClient$2(name).execute(`GRANT ${privs} ON ${target} TO ${quote(change.user)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const privs = change.privileges === "ALL" ? "ALL PERMISSIONS" : change.privileges.map((p) => p.toUpperCase().replace(/[^A-Z _,]/g, "")).join(", ");
      if (!privs) throw new Error("权限列表为空");
      const target = change.table ? `TABLE ${quote(change.db || "system")}.${quote(change.table)}` : change.db ? `KEYSPACE ${quote(change.db)}` : "ALL KEYSPACES";
      await getClient$2(name).execute(`REVOKE ${privs} ON ${target} FROM ${quote(change.user)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
async function closeAllCassandra() {
  for (const [n, c] of clients$1.entries()) {
    try {
      await c.shutdown();
    } catch {
    }
    clients$1.delete(n);
  }
}
let esLib = null;
function getEs() {
  if (!esLib) {
    esLib = require("@elastic/elasticsearch");
  }
  return esLib;
}
const clients = /* @__PURE__ */ new Map();
const runningQueries$1 = /* @__PURE__ */ new Map();
const VIRTUAL_DBS = ["default", "system"];
const isSystemBucket = (db) => db === "system" || db === "_system";
function getHandle$1(name) {
  const h = clients.get(name);
  if (!h) throw new Error(`连接 "${name}" 未打开`);
  return h;
}
function getClient$1(name) {
  return getHandle$1(name).client;
}
function buildClientOptions(cfg) {
  var _a, _b, _c, _d;
  const useHttps = !!(((_a = cfg.ssl) == null ? void 0 : _a.enabled) || ((_b = cfg.http) == null ? void 0 : _b.https));
  const port = cfg.port || 9200;
  const protocol = useHttps ? "https" : "http";
  const prefix = ((_c = cfg.http) == null ? void 0 : _c.pathPrefix) ?? "";
  const node = `${protocol}://${cfg.host}:${port}${prefix}`;
  const opts = {
    node,
    requestTimeout: 3e4,
    sniffOnStart: false,
    headers: { ...((_d = cfg.http) == null ? void 0 : _d.headers) ?? {} }
  };
  if (cfg.user) {
    opts.auth = { username: cfg.user, password: cfg.password ?? "" };
  } else if (cfg.password) {
    opts.auth = { apiKey: cfg.password };
  }
  if (useHttps) {
    const tls = {};
    if (cfg.ssl) {
      if (typeof cfg.ssl.ca === "string" && cfg.ssl.ca.trim()) {
        tls.ca = /-----BEGIN/.test(cfg.ssl.ca) ? cfg.ssl.ca : void 0;
      }
      if (typeof cfg.ssl.cert === "string" && cfg.ssl.cert.trim()) {
        tls.cert = /-----BEGIN/.test(cfg.ssl.cert) ? cfg.ssl.cert : void 0;
      }
      if (typeof cfg.ssl.key === "string" && cfg.ssl.key.trim()) {
        tls.key = /-----BEGIN/.test(cfg.ssl.key) ? cfg.ssl.key : void 0;
      }
      tls.rejectUnauthorized = cfg.ssl.rejectUnauthorized !== false;
      if (cfg.ssl.servername) tls.servername = cfg.ssl.servername;
    } else {
      tls.rejectUnauthorized = true;
    }
    opts.tls = tls;
  }
  return opts;
}
function buildClient(cfg) {
  const { Client } = getEs();
  return new Client(buildClientOptions(cfg));
}
function parseRestCommand(cmd) {
  const trimmed = cmd.trim();
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length === 0) return null;
  const m = /^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+(\/[^\s]*)\s*$/i.exec(lines[0]);
  if (!m) return null;
  const method = m[1].toUpperCase();
  const path2 = m[2];
  const rest = lines.slice(1).join("\n").trim();
  let body = void 0;
  if (rest) {
    try {
      body = JSON.parse(rest);
    } catch (e) {
      throw new Error(`REST body 不是合法 JSON: ${(e == null ? void 0 : e.message) ?? e}`);
    }
  }
  return { method, path: path2, body };
}
function looksLikeSql(cmd) {
  return /^\s*(SELECT|SHOW\s+TABLES|SHOW\s+COLUMNS|SHOW\s+FUNCTIONS|DESCRIBE|DESC)\b/i.test(cmd);
}
function looksLikeJsonDsl(cmd) {
  const t = cmd.trim();
  return t.startsWith("{") || t.startsWith("[");
}
function splitEsScript(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let buf = [];
  const flush2 = () => {
    const piece = buf.join("\n").trim();
    if (piece) out.push(piece);
    buf = [];
  };
  for (const line of lines) {
    if (/^\s*$/.test(line) && buf.length > 0) {
      flush2();
      continue;
    }
    if (/^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i.test(line) && buf.length > 0) {
      flush2();
    }
    buf.push(line);
  }
  flush2();
  return out;
}
function hitToRow(hit) {
  const out = {};
  out._id = (hit == null ? void 0 : hit._id) ?? null;
  out._index = (hit == null ? void 0 : hit._index) ?? null;
  out._score = (hit == null ? void 0 : hit._score) ?? null;
  const src = (hit == null ? void 0 : hit._source) ?? {};
  if (src && typeof src === "object") {
    for (const [k, v] of Object.entries(src)) {
      if (k === "_id" || k === "_index" || k === "_score") continue;
      out[k] = serializeEsValue(v);
    }
  }
  return out;
}
function serializeEsValue(v) {
  if (v === null || v === void 0) return null;
  if (Buffer.isBuffer(v)) return `0x${v.toString("hex").toUpperCase()}`;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v) || typeof v === "object" && v !== null) {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}
function flattenMapping(properties, prefix = "") {
  const out = [];
  if (!properties || typeof properties !== "object") return out;
  for (const [name, def] of Object.entries(properties)) {
    const full = prefix ? `${prefix}.${name}` : name;
    const d = def;
    if (d == null ? void 0 : d.properties) {
      out.push(...flattenMapping(d.properties, full));
    } else if (d == null ? void 0 : d.fields) {
      out.push({ name: full, type: d.type || "object", nullable: true });
      out.push(...flattenMapping(d.fields, full));
    } else {
      out.push({ name: full, type: (d == null ? void 0 : d.type) || "object", nullable: true });
    }
  }
  return out;
}
function reviveValue(v, fieldType) {
  if (v === null || v === void 0) return v;
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (s === "") return null;
  if (fieldType) {
    const ft = fieldType.toLowerCase();
    if (["integer", "long", "short", "byte", "unsigned_long"].includes(ft)) {
      const n = Number(s);
      return Number.isFinite(n) ? n : v;
    }
    if (["float", "double", "half_float", "scaled_float"].includes(ft)) {
      const n = Number(s);
      return Number.isFinite(n) ? n : v;
    }
    if (ft === "boolean") {
      if (/^(true|1|yes)$/i.test(s)) return true;
      if (/^(false|0|no)$/i.test(s)) return false;
      return v;
    }
    if (ft === "date") {
      const d = new Date(s);
      return Number.isNaN(d.getTime()) ? s : d.toISOString();
    }
  }
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === "true";
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if (/^-?\d+\.\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      return JSON.parse(s);
    } catch {
    }
  }
  return v;
}
function reviveRow(row, fieldTypes) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "_id" || k === "_index" || k === "_score") continue;
    out[k] = reviveValue(v, fieldTypes == null ? void 0 : fieldTypes[k]);
  }
  return out;
}
function inBucket(indexName, db) {
  const isSys = indexName.startsWith(".");
  return isSystemBucket(db) ? isSys : !isSys;
}
const ElasticsearchDriver = {
  type: "Elasticsearch",
  async test(cfg) {
    let c = null;
    try {
      c = buildClient(cfg);
      await c.ping();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    } finally {
      if (c) {
        try {
          await c.close();
        } catch {
        }
      }
    }
  },
  async open(cfg) {
    if (clients.has(cfg.name)) return { ok: true };
    try {
      const client = buildClient(cfg);
      await client.ping();
      clients.set(cfg.name, { client, cfg });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const h = clients.get(name);
    if (h) {
      try {
        await h.client.close();
      } catch {
      }
      clients.delete(name);
    }
    for (const [qid, info] of Array.from(runningQueries$1.entries())) {
      if (info.connName === name) {
        try {
          info.abort.abort();
        } catch {
        }
        runningQueries$1.delete(qid);
      }
    }
  },
  async listDatabases(_name) {
    return [...VIRTUAL_DBS];
  },
  async listTables(name, db) {
    const c = getClient$1(name);
    try {
      const r = await c.cat.indices({ format: "json", expand_wildcards: "all", bytes: "b", h: "index,docs.count,store.size,health,status,pri,rep,creation.date.string" });
      const arr = Array.isArray(r) ? r : (r == null ? void 0 : r.body) ?? [];
      const out = [];
      for (const it of arr) {
        const indexName = String(it.index ?? "");
        if (!indexName) continue;
        if (!inBucket(indexName, db)) continue;
        out.push({
          name: indexName,
          rows: Number(it["docs.count"] ?? 0),
          engine: `Elasticsearch · ${it.health ?? "?"}/${it.status ?? "?"}`,
          comment: `pri=${it.pri ?? "?"} rep=${it.rep ?? "?"} size=${formatBytes(Number(it["store.size"] ?? 0))}`,
          createdAt: it["creation.date.string"] ?? void 0
        });
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      throw new Error(`列出索引失败: ${(e == null ? void 0 : e.message) ?? e}`);
    }
  },
  async listViews(name, db) {
    const c = getClient$1(name);
    try {
      const r = await c.cat.aliases({ format: "json", expand_wildcards: "all", h: "alias,index" });
      const arr = Array.isArray(r) ? r : (r == null ? void 0 : r.body) ?? [];
      const aliases = /* @__PURE__ */ new Set();
      for (const it of arr) {
        const alias = String(it.alias ?? "");
        const target = String(it.index ?? "");
        if (!alias) continue;
        if (!target) continue;
        if (!inBucket(target, db)) continue;
        aliases.add(alias);
      }
      return Array.from(aliases).sort();
    } catch {
      return [];
    }
  },
  async listFunctions() {
    return { functions: [], procedures: [] };
  },
  async listSequences() {
    return [];
  },
  async listMaterializedViews() {
    return [];
  },
  async listSynonyms() {
    return [];
  },
  async listPartitions(name, _db, table) {
    const c = getClient$1(name);
    try {
      const r = await c.cat.shards({ index: table, format: "json", bytes: "b", h: "shard,prirep,state,docs,store,node" });
      const arr = Array.isArray(r) ? r : (r == null ? void 0 : r.body) ?? [];
      return arr.map((s) => ({
        name: `shard-${s.shard}-${s.prirep}`,
        partitionType: "SHARD",
        highValue: `${s.prirep === "p" ? "主" : "副"} @ ${s.node ?? ""}`,
        rows: Number(s.docs ?? 0),
        tablespace: s.state
      }));
    } catch {
      return [];
    }
  },
  async listTriggers() {
    return [];
  },
  async setTriggerEnabled() {
    return { ok: false, error: "Elasticsearch 不支持触发器" };
  },
  async dropTrigger() {
    return { ok: false, error: "Elasticsearch 不支持触发器" };
  },
  async refreshMaterializedView() {
    return { ok: false, error: "Elasticsearch 不支持物化视图" };
  },
  async dropMaterializedView() {
    return { ok: false, error: "Elasticsearch 不支持物化视图" };
  },
  async createSequence() {
    return { ok: false, error: "Elasticsearch 不支持序列" };
  },
  async dropSequence() {
    return { ok: false, error: "Elasticsearch 不支持序列" };
  },
  async getTableColumns(name, _db, table) {
    var _a, _b;
    const c = getClient$1(name);
    try {
      const r = await c.indices.getMapping({ index: table });
      const body = (r == null ? void 0 : r.body) ?? r;
      const idxKey = Object.keys(body)[0];
      const props = ((_b = (_a = body == null ? void 0 : body[idxKey]) == null ? void 0 : _a.mappings) == null ? void 0 : _b.properties) ?? {};
      const flat = flattenMapping(props);
      const cols = [
        { name: "_id", type: "keyword", nullable: false, pk: true, comment: "文档主键（_id 元字段）" },
        { name: "_index", type: "keyword", nullable: false, pk: false, comment: "索引名（元字段，只读）" },
        { name: "_score", type: "float", nullable: true, pk: false, comment: "检索得分（只读）" }
      ];
      for (const f of flat) {
        cols.push({
          name: f.name,
          type: f.type,
          nullable: true,
          pk: false,
          comment: f.name.includes(".") ? "嵌套字段" : ""
        });
      }
      return cols;
    } catch (e) {
      throw new Error(`读取 mapping 失败: ${(e == null ? void 0 : e.message) ?? e}`);
    }
  },
  async getTableIndexes(name, _db, table) {
    var _a, _b;
    const c = getClient$1(name);
    try {
      const out = [];
      out.push({ name: "_id", type: "BTREE", method: "BTREE", columns: ["_id"], unique: true, comment: "Elasticsearch 主键（_id）" });
      const r = await c.indices.getMapping({ index: table });
      const body = (r == null ? void 0 : r.body) ?? r;
      const idxKey = Object.keys(body)[0];
      const props = ((_b = (_a = body == null ? void 0 : body[idxKey]) == null ? void 0 : _a.mappings) == null ? void 0 : _b.properties) ?? {};
      const flat = flattenMapping(props);
      for (const f of flat) {
        const t = f.type.toLowerCase();
        let kind = "INVERTED";
        if (t === "keyword" || t === "numeric" || t === "long" || t === "integer" || t === "date") kind = "BTREE";
        if (t === "text") kind = "INVERTED";
        if (t === "geo_point" || t === "geo_shape") kind = "GEO";
        if (t === "dense_vector" || t === "sparse_vector") kind = "VECTOR";
        out.push({
          name: `idx_${f.name.replace(/\./g, "_")}`,
          type: kind,
          method: kind,
          columns: [f.name],
          unique: false,
          comment: `field type=${f.type}`
        });
      }
      return out;
    } catch {
      return [];
    }
  },
  async getTableForeignKeys() {
    return [];
  },
  async getTableData(name, _db, table, page, pageSize) {
    var _a, _b, _c, _d;
    const c = getClient$1(name);
    const offset = Math.max(0, (page - 1) * pageSize);
    const safeFrom = Math.min(offset, 1e4 - pageSize);
    if (offset > 1e4 - pageSize) {
      return await pagedWithSearchAfter(c, table, offset, pageSize);
    }
    try {
      const r = await c.search({
        index: table,
        from: safeFrom,
        size: pageSize,
        track_total_hits: true,
        sort: [{ _doc: "asc" }]
      });
      const body = (r == null ? void 0 : r.body) ?? r;
      const total = typeof ((_a = body.hits) == null ? void 0 : _a.total) === "number" ? body.hits.total : ((_c = (_b = body.hits) == null ? void 0 : _b.total) == null ? void 0 : _c.value) ?? 0;
      const rows = (((_d = body.hits) == null ? void 0 : _d.hits) ?? []).map(hitToRow);
      return { rows, total };
    } catch (e) {
      throw new Error(`检索失败: ${(e == null ? void 0 : e.message) ?? e}`);
    }
  },
  async getAllTableData(name, _db, table) {
    const c = getClient$1(name);
    return await scanAllDocs(c, table, 5e3);
  },
  // ===== 命令 / 脚本 =====
  async execute(name, command, db) {
    return await runEsCommand(name, command, db);
  },
  async executeScript(name, sql2, db) {
    var _a;
    const stmts = splitEsScript(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await runEsCommand(name, stmt, db);
        if (r.error) {
          results.push({ sql: stmt, ok: false, error: r.error });
          totalFail++;
        } else {
          results.push({ sql: stmt, ok: true, rowCount: ((_a = r.rows) == null ? void 0 : _a.length) ?? 0, affectedRows: r.affectedRows });
          totalOk++;
        }
      } catch (e) {
        results.push({ sql: stmt, ok: false, error: (e == null ? void 0 : e.message) ?? String(e) });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async executeCancellable(name, sql2, db, queryId) {
    const abort = new AbortController();
    runningQueries$1.set(queryId, { connName: name, abort });
    try {
      return await runEsCommand(name, sql2, db, abort.signal);
    } finally {
      runningQueries$1.delete(queryId);
    }
  },
  async cancelQuery(name, queryId) {
    const info = runningQueries$1.get(queryId);
    if (!info) return { ok: false, error: "查询已结束或不存在" };
    try {
      info.abort.abort();
      if (info.taskId) {
        try {
          await getClient$1(name).tasks.cancel({ task_id: info.taskId });
        } catch {
        }
      }
      runningQueries$1.delete(queryId);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async getCreateTableDDL(name, _db, table) {
    return await buildIndexDDL(name, table);
  },
  async getObjectDDL(name, _db, kind, objName) {
    if (kind === "TABLE" || kind === "VIEW" || kind === "MATERIALIZED_VIEW") {
      return await buildIndexDDL(name, objName);
    }
    return `// Elasticsearch 不支持对象类型: ${kind}`;
  },
  async createDatabase(_name, _db) {
    return { ok: false, error: 'Elasticsearch 没有"数据库"概念。请通过 PUT /<index> 或 CREATE TABLE 来创建索引。' };
  },
  async dropDatabase(_name, _db) {
    return { ok: false, error: 'Elasticsearch 没有"数据库"概念，无法删除虚拟分组。请逐个删除索引。' };
  },
  async dropTable(name, _db, table) {
    try {
      await getClient$1(name).indices.delete({ index: table });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async truncateTable(name, _db, table) {
    try {
      await getClient$1(name).deleteByQuery({
        index: table,
        refresh: true,
        wait_for_completion: true,
        body: { query: { match_all: {} } }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dumpDatabase(name, db, options) {
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options ?? {} };
    const c = getClient$1(name);
    const tables = await ElasticsearchDriver.listTables(name, db);
    const lines = [];
    lines.push(`// Navicat Elasticsearch 导出 (REST/NDJSON 风格脚本)`);
    lines.push(`// Bucket: ${db}`);
    lines.push(`// Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push(`// 用法: 把 GET/PUT/POST 行直接粘进 Kibana DevTools，或用 curl/_bulk 重放`);
    lines.push("");
    for (const t of tables) {
      lines.push(`// ===== Index: ${t.name} =====`);
      if (opts.addDropTable) {
        lines.push(`DELETE /${t.name}`);
        lines.push("");
      }
      if (opts.includeStructure) {
        const ddl = await buildIndexDDL(name, t.name);
        lines.push(ddl);
        lines.push("");
      }
      if (opts.includeData) {
        try {
          const docs = await scanAllDocs(c, t.name, 5e3);
          if (docs.length > 0) {
            lines.push(`// ----- Bulk insert (${docs.length} docs) -----`);
            lines.push(`POST /${t.name}/_bulk`);
            for (const d of docs) {
              const id = d._id;
              const body = { ...d };
              delete body._id;
              delete body._index;
              delete body._score;
              const meta = id ? { index: { _id: id } } : { index: {} };
              lines.push(JSON.stringify(meta));
              lines.push(JSON.stringify(body));
            }
            lines.push("");
          } else {
            lines.push(`// (空索引 ${t.name})`);
            lines.push("");
          }
        } catch (e) {
          lines.push(`// 导出数据失败: ${(e == null ? void 0 : e.message) ?? e}`);
          lines.push("");
        }
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, _db, table, columns, rows, mode) {
    var _a, _b, _c, _d;
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$1(name);
      if (mode === "replace") {
        await c.deleteByQuery({ index: table, refresh: true, body: { query: { match_all: {} } } });
      }
      let fieldTypes = {};
      try {
        const m = await c.indices.getMapping({ index: table });
        const body2 = (m == null ? void 0 : m.body) ?? m;
        const props = ((_b = (_a = body2 == null ? void 0 : body2[Object.keys(body2)[0]]) == null ? void 0 : _a.mappings) == null ? void 0 : _b.properties) ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch {
      }
      const operations = [];
      for (const r2 of rows) {
        const id = r2._id;
        const doc = {};
        for (const col of columns) {
          if (col === "_id" || col === "_index" || col === "_score") continue;
          if (r2[col] === void 0) continue;
          doc[col] = reviveValue(r2[col], fieldTypes[col]);
        }
        if (mode === "update" && id != null && id !== "") {
          operations.push({ update: { _index: table, _id: String(id) } });
          operations.push({ doc, doc_as_upsert: true });
        } else if (id != null && id !== "") {
          operations.push({ index: { _index: table, _id: String(id) } });
          operations.push(doc);
        } else {
          operations.push({ index: { _index: table } });
          operations.push(doc);
        }
      }
      const r = await c.bulk({ refresh: "wait_for", operations });
      const body = (r == null ? void 0 : r.body) ?? r;
      const items = (body == null ? void 0 : body.items) ?? [];
      let affected = 0;
      let firstError;
      for (const it of items) {
        const op = it.index || it.update || it.create || it.delete;
        if (op == null ? void 0 : op.error) {
          firstError || (firstError = `${((_c = op.error) == null ? void 0 : _c.type) ?? "error"}: ${((_d = op.error) == null ? void 0 : _d.reason) ?? ""}`);
        } else if (op == null ? void 0 : op.result) {
          affected++;
        }
      }
      if (firstError && affected === 0) {
        return { ok: false, affectedRows: 0, error: firstError };
      }
      return { ok: true, affectedRows: affected };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async updateRow(name, _db, table, pkColumns, pkValues, changes) {
    var _a, _b, _c, _d, _e;
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$1(name);
      const id = resolveId(pkColumns, pkValues);
      if (id == null || id === "") {
        return { ok: false, affectedRows: 0, error: "缺少 _id（主键），无法定位文档" };
      }
      let fieldTypes = {};
      try {
        const m = await c.indices.getMapping({ index: table });
        const body2 = (m == null ? void 0 : m.body) ?? m;
        const props = ((_b = (_a = body2 == null ? void 0 : body2[Object.keys(body2)[0]]) == null ? void 0 : _a.mappings) == null ? void 0 : _b.properties) ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch {
      }
      const safeChanges = { ...changes };
      delete safeChanges._id;
      delete safeChanges._index;
      delete safeChanges._score;
      const revived = reviveRow(safeChanges, fieldTypes);
      const r = await c.update({
        index: table,
        id: String(id),
        refresh: "wait_for",
        body: { doc: revived }
      });
      const body = (r == null ? void 0 : r.body) ?? r;
      if ((body == null ? void 0 : body.result) === "updated" || (body == null ? void 0 : body.result) === "noop") {
        return { ok: true, affectedRows: body.result === "updated" ? 1 : 0 };
      }
      return { ok: true, affectedRows: 1 };
    } catch (e) {
      const msg = ((_e = (_d = (_c = e == null ? void 0 : e.meta) == null ? void 0 : _c.body) == null ? void 0 : _d.error) == null ? void 0 : _e.reason) || (e == null ? void 0 : e.message) || String(e);
      if (/document_missing/i.test(msg)) {
        return { ok: false, affectedRows: 0, error: "没有匹配的文档（_id 可能已被删除）" };
      }
      return { ok: false, affectedRows: 0, error: msg };
    }
  },
  async deleteRows(name, _db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    try {
      const c = getClient$1(name);
      const operations = [];
      for (const pkv of pkValuesList) {
        const id = resolveId(pkColumns, pkv);
        if (id == null || id === "") continue;
        operations.push({ delete: { _index: table, _id: String(id) } });
      }
      if (operations.length === 0) return { ok: false, affectedRows: 0, error: "所有行都缺少 _id" };
      const r = await c.bulk({ refresh: "wait_for", operations });
      const body = (r == null ? void 0 : r.body) ?? r;
      const items = (body == null ? void 0 : body.items) ?? [];
      let affected = 0;
      for (const it of items) {
        const op = it.delete;
        if ((op == null ? void 0 : op.result) === "deleted") affected++;
      }
      return { ok: true, affectedRows: affected };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async insertRow(name, _db, table, row) {
    var _a, _b;
    try {
      const c = getClient$1(name);
      let fieldTypes = {};
      try {
        const m = await c.indices.getMapping({ index: table });
        const body2 = (m == null ? void 0 : m.body) ?? m;
        const props = ((_b = (_a = body2 == null ? void 0 : body2[Object.keys(body2)[0]]) == null ? void 0 : _a.mappings) == null ? void 0 : _b.properties) ?? {};
        for (const f of flattenMapping(props)) fieldTypes[f.name] = f.type;
      } catch {
      }
      const id = row._id;
      const doc = {};
      for (const [k, v] of Object.entries(row)) {
        if (k === "_id" || k === "_index" || k === "_score") continue;
        if (v === void 0) continue;
        doc[k] = reviveValue(v, fieldTypes[k]);
      }
      const params = {
        index: table,
        refresh: "wait_for",
        body: doc
      };
      if (id != null && id !== "") params.id = String(id);
      const r = await c.index(params);
      const body = (r == null ? void 0 : r.body) ?? r;
      return {
        ok: true,
        affectedRows: 1,
        insertedId: (body == null ? void 0 : body._id) ?? null
      };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "Elasticsearch 没有数据库级字符集/排序规则" };
  },
  async duplicateTable(name, _db, srcTable, newTable, includeData) {
    var _a;
    try {
      const c = getClient$1(name);
      const m = await c.indices.get({ index: srcTable });
      const body = (m == null ? void 0 : m.body) ?? m;
      const meta = (body == null ? void 0 : body[srcTable]) ?? (body == null ? void 0 : body[Object.keys(body)[0]]) ?? {};
      const settings = sanitizeSettings(((_a = meta.settings) == null ? void 0 : _a.index) ?? meta.settings ?? {});
      const mappings = meta.mappings ?? {};
      const aliases = {};
      await c.indices.create({
        index: newTable,
        body: { settings, mappings, aliases }
      });
      if (includeData) {
        await c.reindex({
          refresh: true,
          wait_for_completion: true,
          body: { source: { index: srcTable }, dest: { index: newTable } }
        });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async renameTable(name, _db, oldName, newName) {
    try {
      const c = getClient$1(name);
      const dup = await ElasticsearchDriver.duplicateTable(name, "", oldName, newName, true);
      if (!dup.ok) return dup;
      await c.indices.delete({ index: oldName });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async maintainTable(name, _db, table, op) {
    const c = getClient$1(name);
    try {
      if (op === "analyze") {
        const r = await c.indices.stats({ index: table, metric: "docs,store,indexing,search,merges,refresh,flush" });
        return { ok: true, output: JSON.stringify((r == null ? void 0 : r.body) ?? r, null, 2) };
      }
      if (op === "optimize") {
        const r = await c.indices.forcemerge({ index: table, only_expunge_deletes: false, wait_for_completion: true });
        return { ok: true, output: `forcemerge ok
${JSON.stringify((r == null ? void 0 : r.body) ?? r, null, 2)}` };
      }
      if (op === "check") {
        const r = await c.cat.shards({ index: table, format: "json" });
        return { ok: true, output: JSON.stringify((r == null ? void 0 : r.body) ?? r, null, 2) };
      }
      if (op === "repair") {
        await c.indices.refresh({ index: table });
        try {
          await c.indices.putSettings({
            index: table,
            body: { "index.blocks.read_only_allow_delete": null }
          });
        } catch {
        }
        return { ok: true, output: "refresh + 释放只读锁完成" };
      }
      return { ok: false, output: "", error: "未知操作" };
    } catch (e) {
      return { ok: false, output: "", error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async searchInDatabase(name, db, keyword, options) {
    var _a;
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options ?? {} };
    const objects = [];
    const rows = [];
    if (!keyword) return { objects, rows };
    try {
      const c = getClient$1(name);
      const tables = await ElasticsearchDriver.listTables(name, db);
      if (opts.searchObjectNames) {
        for (const t of tables) {
          const hay = opts.caseSensitive ? t.name : t.name.toLowerCase();
          const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
          if (hay.includes(needle)) {
            objects.push({ type: "table", name: t.name, table: t.name });
          }
        }
      }
      if (opts.searchData) {
        for (const t of tables) {
          try {
            const r = await c.search({
              index: t.name,
              size: 50,
              body: { query: { query_string: { query: keyword, default_operator: "AND" } } }
            });
            const body = (r == null ? void 0 : r.body) ?? r;
            const hits = ((_a = body == null ? void 0 : body.hits) == null ? void 0 : _a.hits) ?? [];
            for (const h of hits) {
              const src = (h == null ? void 0 : h._source) ?? {};
              for (const [field, val] of Object.entries(src)) {
                const v = String(val ?? "");
                const hayV = opts.caseSensitive ? v : v.toLowerCase();
                const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
                if (hayV.includes(needle)) {
                  rows.push({
                    table: t.name,
                    column: field,
                    value: v.slice(0, 200),
                    pk: { _id: h._id }
                  });
                  if (rows.length >= 500) break;
                }
              }
              if (rows.length >= 500) break;
            }
            if (rows.length >= 500) break;
          } catch {
          }
        }
      }
    } catch {
    }
    return { objects, rows };
  },
  // ===== 监控：会话 / 进程 =====
  async listSessions(name) {
    const c = getClient$1(name);
    try {
      const r = await c.tasks.list({ detailed: true });
      const body = (r == null ? void 0 : r.body) ?? r;
      const out = [];
      for (const node of Object.values((body == null ? void 0 : body.nodes) ?? {})) {
        for (const [taskId, task] of Object.entries((node == null ? void 0 : node.tasks) ?? {})) {
          out.push({
            id: taskId,
            user: (node == null ? void 0 : node.name) ?? "",
            host: (node == null ? void 0 : node.host) ?? "",
            db: "",
            command: (task == null ? void 0 : task.action) ?? "",
            state: (task == null ? void 0 : task.cancellable) ? "cancellable" : "running",
            durationSec: Math.round(((task == null ? void 0 : task.running_time_in_nanos) ?? 0) / 1e9),
            sql: (task == null ? void 0 : task.description) ?? ""
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  },
  async killSession(name, sessionId) {
    const c = getClient$1(name);
    try {
      await c.tasks.cancel({ task_id: String(sessionId) });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 服务端统计 =====
  async serverStats(name) {
    var _a, _b, _c, _d;
    const c = getClient$1(name);
    const variables = [];
    const status = [];
    try {
      const info = ((_a = await c.info()) == null ? void 0 : _a.body) ?? await c.info();
      variables.push({ name: "cluster_name", value: String((info == null ? void 0 : info.cluster_name) ?? ""), group: "Cluster" });
      variables.push({ name: "cluster_uuid", value: String((info == null ? void 0 : info.cluster_uuid) ?? ""), group: "Cluster" });
      variables.push({ name: "name", value: String((info == null ? void 0 : info.name) ?? ""), group: "Cluster" });
      if (info == null ? void 0 : info.version) {
        for (const [k, v] of Object.entries(info.version)) {
          variables.push({ name: `version.${k}`, value: String(v ?? ""), group: "Version" });
        }
      }
    } catch {
    }
    try {
      const health = ((_b = await c.cluster.health()) == null ? void 0 : _b.body) ?? await c.cluster.health();
      flattenInto(health, "", "Health", status);
    } catch {
    }
    try {
      const stats = ((_c = await c.cluster.stats()) == null ? void 0 : _c.body) ?? await c.cluster.stats();
      flattenInto((stats == null ? void 0 : stats.indices) ?? {}, "", "ClusterStats.indices", status);
      flattenInto((stats == null ? void 0 : stats.nodes) ?? {}, "", "ClusterStats.nodes", status);
    } catch {
    }
    try {
      const settings = ((_d = await c.cluster.getSettings({ include_defaults: true })) == null ? void 0 : _d.body) ?? await c.cluster.getSettings({ include_defaults: true });
      flattenInto((settings == null ? void 0 : settings.persistent) ?? {}, "", "Settings.persistent", variables);
      flattenInto((settings == null ? void 0 : settings.transient) ?? {}, "", "Settings.transient", variables);
      flattenInto((settings == null ? void 0 : settings.defaults) ?? {}, "", "Settings.defaults", variables);
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户 / 角色管理（依赖 X-Pack security 插件，未启用时给出降级提示） =====
  async listUsers(name) {
    var _a;
    const c = getClient$1(name);
    try {
      const r = ((_a = await c.security.getUser()) == null ? void 0 : _a.body) ?? await c.security.getUser();
      return Object.values(r ?? {}).map((u) => ({
        user: String(u.username ?? ""),
        host: "",
        plugin: "native",
        locked: !u.enabled,
        superuser: Array.isArray(u.roles) && u.roles.includes("superuser"),
        comment: Array.isArray(u.roles) ? u.roles.join(", ") : ""
      }));
    } catch (e) {
      if (/security_exception|disabled/i.test((e == null ? void 0 : e.message) ?? "")) return [];
      return [];
    }
  },
  async createUser(name, opts) {
    const c = getClient$1(name);
    try {
      const roles = opts.superuser ? ["superuser"] : opts.defaultDb ? ["kibana_user"] : [];
      await c.security.putUser({
        username: opts.user,
        body: {
          password: opts.password ?? opts.user,
          roles,
          full_name: opts.user,
          email: "",
          enabled: true
        }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      await getClient$1(name).security.deleteUser({ username: user });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      await getClient$1(name).security.changePassword({
        username: user,
        body: { password }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    const c = getClient$1(name);
    try {
      if (locked) {
        await c.security.disableUser({ username: user });
      } else {
        await c.security.enableUser({ username: user });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    var _a, _b;
    const c = getClient$1(name);
    try {
      const r = ((_a = await c.security.getUser({ username: user })) == null ? void 0 : _a.body) ?? await c.security.getUser({ username: user });
      const u = r == null ? void 0 : r[user];
      if (!u) return [];
      const grants = [];
      for (const role of u.roles ?? []) grants.push(`ROLE ${role}`);
      for (const role of u.roles ?? []) {
        try {
          const rr = ((_b = await c.security.getRole({ name: role })) == null ? void 0 : _b.body) ?? await c.security.getRole({ name: role });
          const def = rr == null ? void 0 : rr[role];
          if (!def) continue;
          for (const cluster of def.cluster ?? []) grants.push(`CLUSTER ${cluster} (via ${role})`);
          for (const idx of def.indices ?? []) {
            const targets = (idx.names ?? []).join(",");
            const privs = (idx.privileges ?? []).join(",");
            grants.push(`INDEX ${privs} ON ${targets} (via ${role})`);
          }
        } catch {
        }
      }
      return grants;
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    var _a;
    const c = getClient$1(name);
    try {
      const roleName = `nv_${change.user}`;
      const indexNames = change.table ? [change.table] : change.db ? [`${normalizeWildcard(change.db)}*`] : ["*"];
      const indexPrivs = [];
      if (change.privileges === "ALL") {
        indexPrivs.push("all");
      } else {
        for (const p of change.privileges) {
          const lower = p.toLowerCase();
          if (lower === "select" || lower === "read") indexPrivs.push("read");
          else if (lower === "insert" || lower === "write" || lower === "create") indexPrivs.push("write", "create_index");
          else if (lower === "delete" || lower === "drop") indexPrivs.push("delete", "delete_index");
          else if (lower === "view_index_metadata") indexPrivs.push("view_index_metadata");
          else if (lower === "monitor") indexPrivs.push("monitor");
          else if (lower === "manage") indexPrivs.push("manage");
          else if (lower === "all") indexPrivs.push("all");
        }
      }
      const uniqPrivs = Array.from(new Set(indexPrivs));
      if (uniqPrivs.length === 0) return { ok: false, error: "没有可识别的权限" };
      const cluster = change.withGrantOption ? ["manage_security"] : [];
      await c.security.putRole({
        name: roleName,
        body: {
          cluster,
          indices: [{ names: indexNames, privileges: uniqPrivs }]
        }
      });
      const ru = ((_a = await c.security.getUser({ username: change.user })) == null ? void 0 : _a.body) ?? await c.security.getUser({ username: change.user });
      const u = ru == null ? void 0 : ru[change.user];
      const existingRoles = (u == null ? void 0 : u.roles) ?? [];
      const allRoles = Array.from(/* @__PURE__ */ new Set([...existingRoles, roleName]));
      await c.security.putUser({
        username: change.user,
        body: { roles: allRoles }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    var _a;
    const c = getClient$1(name);
    try {
      const roleName = `nv_${change.user}`;
      try {
        await c.security.deleteRole({ name: roleName });
      } catch {
      }
      const ru = ((_a = await c.security.getUser({ username: change.user })) == null ? void 0 : _a.body) ?? await c.security.getUser({ username: change.user });
      const u = ru == null ? void 0 : ru[change.user];
      const existingRoles = (u == null ? void 0 : u.roles) ?? [];
      const remain = existingRoles.filter((r) => r !== roleName);
      await c.security.putUser({
        username: change.user,
        body: { roles: remain }
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function resolveId(pkColumns, pkValues) {
  if (pkColumns.includes("_id") && pkValues._id != null) return String(pkValues._id);
  if (pkValues._id != null) return String(pkValues._id);
  if (pkColumns.length > 0) {
    const v = pkValues[pkColumns[0]];
    return v == null ? null : String(v);
  }
  return null;
}
async function buildIndexDDL(name, table) {
  var _a, _b;
  try {
    const c = getClient$1(name);
    const r = ((_a = await c.indices.get({ index: table })) == null ? void 0 : _a.body) ?? await c.indices.get({ index: table });
    const body = r;
    const meta = (body == null ? void 0 : body[table]) ?? (body == null ? void 0 : body[Object.keys(body)[0]]) ?? {};
    const settings = sanitizeSettings(((_b = meta == null ? void 0 : meta.settings) == null ? void 0 : _b.index) ?? (meta == null ? void 0 : meta.settings) ?? {});
    const mappings = (meta == null ? void 0 : meta.mappings) ?? {};
    const aliases = (meta == null ? void 0 : meta.aliases) ?? {};
    const lines = [];
    lines.push(`// Navicat Elasticsearch DDL`);
    lines.push(`// Index: ${table}`);
    lines.push(`// Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push("");
    lines.push(`PUT /${table}`);
    lines.push(JSON.stringify({
      settings: { index: settings },
      mappings,
      aliases
    }, null, 2));
    return lines.join("\n");
  } catch (e) {
    return `// 获取索引 DDL 失败: ${(e == null ? void 0 : e.message) ?? e}`;
  }
}
function sanitizeSettings(s) {
  if (!s || typeof s !== "object") return {};
  const banned = /* @__PURE__ */ new Set([
    "creation_date",
    "uuid",
    "provided_name",
    "version",
    "history",
    "routing",
    "verified_before_close",
    "mapping.single_type"
  ]);
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (banned.has(k)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const nested = sanitizeSettings(v);
      if (Object.keys(nested).length > 0) out[k] = nested;
    } else {
      out[k] = v;
    }
  }
  return out;
}
async function scanAllDocs(c, table, hardLimit = 5e3) {
  var _a, _b;
  const out = [];
  let pitId = null;
  try {
    const pit = await c.openPointInTime({ index: table, keep_alive: "1m" });
    pitId = ((_a = (pit == null ? void 0 : pit.body) ?? pit) == null ? void 0 : _a.id) ?? null;
    let searchAfter;
    while (out.length < hardLimit) {
      const params = {
        body: {
          size: Math.min(1e3, hardLimit - out.length),
          pit: pitId ? { id: pitId, keep_alive: "1m" } : void 0,
          sort: [{ _shard_doc: "asc" }],
          search_after: searchAfter
        }
      };
      if (!pitId) {
        delete params.body.pit;
        params.index = table;
        params.body.from = out.length;
        delete params.body.search_after;
      }
      const r = await c.search(params);
      const body = (r == null ? void 0 : r.body) ?? r;
      const hits = ((_b = body == null ? void 0 : body.hits) == null ? void 0 : _b.hits) ?? [];
      if (hits.length === 0) break;
      for (const h of hits) out.push(hitToRow(h));
      if (!pitId) break;
      searchAfter = hits[hits.length - 1].sort;
      if (hits.length < (params.body.size ?? 0)) break;
    }
  } finally {
    if (pitId) {
      try {
        await c.closePointInTime({ body: { id: pitId } });
      } catch {
      }
    }
  }
  return out;
}
async function pagedWithSearchAfter(c, table, offset, pageSize) {
  var _a, _b, _c, _d, _e, _f;
  let pitId = null;
  try {
    const pit = await c.openPointInTime({ index: table, keep_alive: "1m" });
    pitId = ((_a = (pit == null ? void 0 : pit.body) ?? pit) == null ? void 0 : _a.id) ?? null;
    const head = await c.search({ body: {
      size: 0,
      track_total_hits: true,
      pit: pitId ? { id: pitId, keep_alive: "1m" } : void 0
    } });
    const headBody = (head == null ? void 0 : head.body) ?? head;
    const total = typeof ((_b = headBody.hits) == null ? void 0 : _b.total) === "number" ? headBody.hits.total : ((_d = (_c = headBody.hits) == null ? void 0 : _c.total) == null ? void 0 : _d.value) ?? 0;
    let scanned = 0;
    let searchAfter;
    while (scanned < offset) {
      const want = Math.min(1e3, offset - scanned);
      const r2 = await c.search({ body: {
        size: want,
        pit: pitId ? { id: pitId, keep_alive: "1m" } : void 0,
        sort: [{ _shard_doc: "asc" }],
        search_after: searchAfter,
        _source: false
      } });
      const body2 = (r2 == null ? void 0 : r2.body) ?? r2;
      const hits = ((_e = body2 == null ? void 0 : body2.hits) == null ? void 0 : _e.hits) ?? [];
      if (hits.length === 0) {
        return { rows: [], total };
      }
      scanned += hits.length;
      searchAfter = hits[hits.length - 1].sort;
      if (hits.length < want) {
        return { rows: [], total };
      }
    }
    const r = await c.search({ body: {
      size: pageSize,
      pit: pitId ? { id: pitId, keep_alive: "1m" } : void 0,
      sort: [{ _shard_doc: "asc" }],
      search_after: searchAfter
    } });
    const body = (r == null ? void 0 : r.body) ?? r;
    const rows = (((_f = body.hits) == null ? void 0 : _f.hits) ?? []).map(hitToRow);
    return { rows, total };
  } finally {
    if (pitId) {
      try {
        await c.closePointInTime({ body: { id: pitId } });
      } catch {
      }
    }
  }
}
async function runEsCommand(name, command, db, signal) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i;
  const c = getClient$1(name);
  const text = (command ?? "").trim();
  if (!text) return { rows: [] };
  if (/^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i.test(text)) {
    try {
      const parsed = parseRestCommand(text);
      if (!parsed) return { error: "REST 命令解析失败" };
      const r = await c.transport.request({
        method: parsed.method,
        path: parsed.path,
        body: parsed.body,
        querystring: void 0
      }, { signal });
      const body = (r == null ? void 0 : r.body) ?? r;
      return formatResult(body, parsed.path);
    } catch (e) {
      return { error: extractError(e) };
    }
  }
  if (looksLikeJsonDsl(text)) {
    try {
      const parsed = JSON.parse(text);
      const idx = pickIndexFromBody(parsed) || (db && !VIRTUAL_DBS.includes(db) ? db : "_all");
      const r = await c.search({ index: idx, body: parsed }, { signal });
      const body = (r == null ? void 0 : r.body) ?? r;
      const hits = ((_a = body == null ? void 0 : body.hits) == null ? void 0 : _a.hits) ?? [];
      const total = typeof ((_b = body == null ? void 0 : body.hits) == null ? void 0 : _b.total) === "number" ? body.hits.total : ((_d = (_c = body == null ? void 0 : body.hits) == null ? void 0 : _c.total) == null ? void 0 : _d.value) ?? 0;
      const rows = hits.map(hitToRow);
      return { rows, columns: rows.length > 0 ? Object.keys(rows[0]) : ["_id", "_index", "_score"], affectedRows: void 0 };
    } catch (e) {
      return { error: extractError(e) };
    }
  }
  if (looksLikeSql(text)) {
    try {
      const r = await c.sql.query({
        body: { query: text.replace(/;$/, ""), fetch_size: 1e3 }
      }, { signal });
      const body = (r == null ? void 0 : r.body) ?? r;
      const cols = ((body == null ? void 0 : body.columns) ?? []).map((c2) => String(c2.name));
      const rows = ((body == null ? void 0 : body.rows) ?? []).map((arr) => {
        const o = {};
        for (let i = 0; i < cols.length; i++) o[cols[i]] = arr[i];
        return o;
      });
      let cursor = body == null ? void 0 : body.cursor;
      while (cursor && rows.length < 5e3) {
        const r2 = await c.sql.query({ body: { cursor } }, { signal });
        const body2 = (r2 == null ? void 0 : r2.body) ?? r2;
        for (const arr of (body2 == null ? void 0 : body2.rows) ?? []) {
          const o = {};
          for (let i = 0; i < cols.length; i++) o[cols[i]] = arr[i];
          rows.push(o);
        }
        cursor = body2 == null ? void 0 : body2.cursor;
      }
      if (cursor) {
        try {
          await c.sql.clearCursor({ body: { cursor } });
        } catch {
        }
      }
      return { rows, columns: cols };
    } catch (e) {
      return { error: extractError(e) };
    }
  }
  const single = text.replace(/;$/, "").trim().toUpperCase();
  try {
    if (single === "PING") {
      const r = await c.ping();
      return { rows: [{ pong: !!r }] };
    }
    if (single === "CLUSTER HEALTH" || single === "HEALTH") {
      const r = ((_e = await c.cluster.health()) == null ? void 0 : _e.body) ?? await c.cluster.health();
      return { rows: [r] };
    }
    if (single === "NODES" || single === "CAT NODES") {
      const r = ((_f = await c.cat.nodes({ format: "json" })) == null ? void 0 : _f.body) ?? await c.cat.nodes({ format: "json" });
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === "INDICES" || single === "CAT INDICES") {
      const r = ((_g = await c.cat.indices({ format: "json" })) == null ? void 0 : _g.body) ?? await c.cat.indices({ format: "json" });
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === "ALIASES" || single === "CAT ALIASES") {
      const r = ((_h = await c.cat.aliases({ format: "json" })) == null ? void 0 : _h.body) ?? await c.cat.aliases({ format: "json" });
      return { rows: Array.isArray(r) ? r : [] };
    }
    if (single === "INFO" || single === "VERSION") {
      const r = ((_i = await c.info()) == null ? void 0 : _i.body) ?? await c.info();
      return { rows: [r] };
    }
    return { error: `Elasticsearch 命令解析失败：请使用 REST（如 GET /_cat/indices?format=json）、JSON DSL（如 {"query":{"match_all":{}}}）、ES SQL 或单行命令（PING / CLUSTER HEALTH / INDICES / NODES / ALIASES / INFO）` };
  } catch (e) {
    return { error: extractError(e) };
  }
}
function pickIndexFromBody(body) {
  if (!body || typeof body !== "object") return void 0;
  if (typeof body.index === "string") return body.index;
  if (Array.isArray(body.indices)) return body.indices.join(",");
  return void 0;
}
function formatResult(body, path2) {
  var _a;
  if ((_a = body == null ? void 0 : body.hits) == null ? void 0 : _a.hits) {
    const hits = body.hits.hits;
    const rows = hits.map(hitToRow);
    return {
      rows,
      columns: rows.length > 0 ? Object.keys(rows[0]) : ["_id", "_index", "_score"]
    };
  }
  if ((body == null ? void 0 : body.items) && Array.isArray(body.items)) {
    return {
      rows: body.items.map((it, i) => ({
        "#": i + 1,
        op: Object.keys(it)[0],
        result: JSON.stringify(it[Object.keys(it)[0]])
      })),
      affectedRows: body.items.length
    };
  }
  if (Array.isArray(body)) {
    return { rows: body, columns: body.length > 0 ? Object.keys(body[0]) : [] };
  }
  if (body && typeof body === "object") {
    return { rows: [serializeRowFlat(body)] };
  }
  return { rows: [{ result: String(body ?? "") }] };
}
function serializeRowFlat(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = serializeEsValue(v);
  }
  return out;
}
function extractError(e) {
  var _a, _b;
  if (!e) return "未知错误";
  if ((_b = (_a = e.meta) == null ? void 0 : _a.body) == null ? void 0 : _b.error) {
    const err = e.meta.body.error;
    if (typeof err === "string") return err;
    return `${err.type ?? "error"}: ${err.reason ?? ""}${err.caused_by ? ` (${err.caused_by.type}: ${err.caused_by.reason})` : ""}`;
  }
  return e.message ?? String(e);
}
function normalizeWildcard(db) {
  if (db === "default" || db === "system" || db === "*") return "";
  if (db.endsWith("*")) return db;
  return db;
}
function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}
function flattenInto(obj, prefix, group, arr) {
  if (!obj || typeof obj !== "object") return;
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
      flattenInto(v, full, group, arr);
    } else {
      arr.push({ name: full, value: v == null ? "" : typeof v === "string" ? v : JSON.stringify(v), group });
    }
  }
}
async function closeAllElasticsearch() {
  for (const [n, h] of Array.from(clients.entries())) {
    try {
      await h.client.close();
    } catch {
    }
    clients.delete(n);
  }
  for (const [qid, info] of Array.from(runningQueries$1.entries())) {
    try {
      info.abort.abort();
    } catch {
    }
    runningQueries$1.delete(qid);
  }
}
let snowflake = null;
function getSnowflake() {
  var _a;
  if (!snowflake) {
    snowflake = require("snowflake-sdk");
    try {
      (_a = snowflake.configure) == null ? void 0 : _a.call(snowflake, { logLevel: "OFF", additionalLogToConsole: false });
    } catch {
    }
  }
  return snowflake;
}
const conns = /* @__PURE__ */ new Map();
const runningQueries = /* @__PURE__ */ new Map();
function getHandle(name) {
  const h = conns.get(name);
  if (!h) throw new Error(`连接 "${name}" 未打开`);
  return h;
}
function getClient(name) {
  return getHandle(name).client;
}
function buildSnowflakeOptions(cfg) {
  var _a, _b, _c;
  if (!cfg.host) throw new Error("Snowflake 需要在主机字段填 account 标识 (例如 myorg-myacct)");
  let account = String(cfg.host).trim();
  account = account.replace(/^https?:\/\//, "").replace(/\.snowflakecomputing\.com\/?$/i, "").replace(/\/$/, "");
  if (!account) throw new Error("Snowflake account 解析为空");
  const opts = {
    account,
    application: "NavicatClone",
    clientSessionKeepAlive: true,
    rowMode: "object"
  };
  if (cfg.user) opts.username = cfg.user;
  if (cfg.password) opts.password = cfg.password;
  if (cfg.database) {
    const parts = String(cfg.database).split(".");
    if (parts.length >= 1 && parts[0]) opts.database = parts[0];
    if (parts.length >= 2 && parts[1]) opts.schema = parts[1];
  }
  const extra = ((_a = cfg.http) == null ? void 0 : _a.headers) ?? {};
  for (const [k, v] of Object.entries(extra)) {
    const lower = String(k).toLowerCase();
    if (lower === "warehouse" && v) opts.warehouse = String(v);
    else if (lower === "role" && v) opts.role = String(v);
    else if (lower === "schema" && v) opts.schema = String(v);
    else if (lower === "authenticator" && v) opts.authenticator = String(v);
    else if (lower === "token" && v) opts.token = String(v);
  }
  if (((_b = cfg.http) == null ? void 0 : _b.pathPrefix) && /^https?:\/\//i.test(cfg.http.pathPrefix)) {
    opts.accessUrl = cfg.http.pathPrefix;
  }
  if (((_c = cfg.ssl) == null ? void 0 : _c.enabled) && cfg.ssl.rejectUnauthorized === false) {
    opts.disableOCSPChecks = true;
  }
  if (cfg.port && cfg.port !== 443) opts.port = cfg.port;
  return opts;
}
function connectAsync(client) {
  return new Promise((resolve, reject) => {
    client.connect((err) => err ? reject(err) : resolve());
  });
}
function destroyAsync(client) {
  return new Promise((resolve) => {
    try {
      client.destroy((err) => {
        if (err) {
          console.warn("[snowflake] destroy:", err.message ?? err);
        }
        resolve();
      });
    } catch {
      resolve();
    }
  });
}
function execSql(client, sql2, binds) {
  return new Promise((resolve, reject) => {
    client.execute({
      sqlText: sql2,
      binds: binds && binds.length > 0 ? binds : void 0,
      complete: (err, _stmt, rows) => {
        var _a, _b, _c, _d;
        if (err) {
          reject(err);
          return;
        }
        const cols = [];
        try {
          for (const c of ((_a = _stmt.getColumns) == null ? void 0 : _a.call(_stmt)) ?? []) cols.push(String(((_b = c.getName) == null ? void 0 : _b.call(c)) ?? c.name ?? ""));
        } catch {
        }
        resolve({
          rows: Array.isArray(rows) ? rows.map((r) => serializeRow(r)) : [],
          columns: cols,
          affectedRows: typeof _stmt.getNumUpdatedRows === "function" ? Number(_stmt.getNumUpdatedRows() ?? 0) : void 0,
          statementId: ((_c = _stmt.getStatementId) == null ? void 0 : _c.call(_stmt)) ?? ((_d = _stmt.getQueryId) == null ? void 0 : _d.call(_stmt)) ?? void 0
        });
      }
    });
  });
}
async function show(client, sql2) {
  const r = await execSql(client, sql2);
  return r.rows;
}
function sfIdent(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("Snowflake 标识符不能为空");
  }
  if (/[\x00-\x1F]/.test(name)) {
    throw new Error("Snowflake 标识符含控制字符");
  }
  if (name.length > 255) {
    throw new Error(`Snowflake 标识符过长: ${name.slice(0, 60)}...`);
  }
  return '"' + name.replace(/"/g, '""') + '"';
}
function sfLit(v) {
  if (v === null || v === void 0) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return "'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "''") + "'";
}
function sfMetaName(name) {
  if (typeof name !== "string" || name.length === 0) return name;
  if (name.startsWith('"') && name.endsWith('"')) {
    return name.slice(1, -1).replace(/""/g, '"');
  }
  return name.toUpperCase();
}
function splitFqn(table) {
  const m = /^"((?:[^"]|"")+)"\."((?:[^"]|"")+)"$/.exec(table);
  if (m) return { schema: m[1].replace(/""/g, '"'), tname: m[2].replace(/""/g, '"') };
  const idx = table.indexOf(".");
  if (idx > 0) return { schema: table.slice(0, idx), tname: table.slice(idx + 1) };
  return { schema: "PUBLIC", tname: table };
}
function sfFqn(db, table) {
  const { schema, tname } = splitFqn(table);
  return `${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`;
}
function displayName(schema, name) {
  return schema.toUpperCase() === "PUBLIC" ? name : `${schema}.${name}`;
}
const SnowflakeDriver = {
  type: "Snowflake",
  async test(cfg) {
    let client = null;
    try {
      const sf = getSnowflake();
      client = sf.createConnection(buildSnowflakeOptions(cfg));
      await connectAsync(client);
      await execSql(client, "SELECT 1");
      await destroyAsync(client);
      return { ok: true };
    } catch (e) {
      if (client) await destroyAsync(client).catch(() => {
      });
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async open(cfg) {
    if (conns.has(cfg.name)) return { ok: true };
    try {
      const sf = getSnowflake();
      const client = sf.createConnection(buildSnowflakeOptions(cfg));
      await connectAsync(client);
      conns.set(cfg.name, { client, cfg });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async close(name) {
    const h = conns.get(name);
    if (h) {
      try {
        await destroyAsync(h.client);
      } catch {
      }
      conns.delete(name);
    }
    for (const [qid, info] of Array.from(runningQueries.entries())) {
      if (info.connName === name) runningQueries.delete(qid);
    }
  },
  // ===== 库 / 对象列举 =====
  async listDatabases(name) {
    const c = getClient(name);
    const rows = await show(
      c,
      `SELECT DATABASE_NAME FROM SNOWFLAKE.INFORMATION_SCHEMA.DATABASES
       WHERE DATABASE_NAME NOT IN ('SNOWFLAKE','SNOWFLAKE_SAMPLE_DATA','UTIL_DB')
          OR (DATABASE_NAME = 'SNOWFLAKE_SAMPLE_DATA' AND IS_CURRENT = 'YES')
       ORDER BY DATABASE_NAME`
    );
    if (rows.length > 0) return rows.map((r) => String(r.DATABASE_NAME ?? r.database_name ?? ""));
    const showRows = await show(c, "SHOW DATABASES");
    return showRows.map((r) => String(r.name ?? r.NAME ?? "")).filter(Boolean);
  },
  async listTables(name, db) {
    const c = getClient(name);
    if (!db) return [];
    const rows = await show(
      c,
      `SELECT TABLE_SCHEMA, TABLE_NAME, ROW_COUNT, COMMENT
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
         AND TABLE_TYPE IN ('BASE TABLE','EXTERNAL TABLE','TEMPORARY TABLE','TRANSIENT')
       ORDER BY TABLE_SCHEMA, TABLE_NAME`
    );
    return rows.map((r) => ({
      name: displayName(String(r.TABLE_SCHEMA ?? ""), String(r.TABLE_NAME ?? "")),
      rows: Number(r.ROW_COUNT ?? 0),
      engine: "Snowflake",
      comment: r.COMMENT ? String(r.COMMENT) : "",
      createdAt: ""
    }));
  },
  async listViews(name, db) {
    const c = getClient(name);
    if (!db) return [];
    const rows = await show(
      c,
      `SELECT TABLE_SCHEMA, TABLE_NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.VIEWS
       WHERE TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY TABLE_SCHEMA, TABLE_NAME`
    );
    return rows.map((r) => displayName(String(r.TABLE_SCHEMA ?? ""), String(r.TABLE_NAME ?? "")));
  },
  async listFunctions(name, db) {
    const c = getClient(name);
    if (!db) return { functions: [], procedures: [] };
    const fns = await show(
      c,
      `SELECT FUNCTION_SCHEMA AS SCHEMA, FUNCTION_NAME AS NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.FUNCTIONS
       WHERE FUNCTION_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY SCHEMA, NAME`
    );
    const procs = await show(
      c,
      `SELECT PROCEDURE_SCHEMA AS SCHEMA, PROCEDURE_NAME AS NAME
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.PROCEDURES
       WHERE PROCEDURE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
       ORDER BY SCHEMA, NAME`
    );
    return {
      functions: fns.map((r) => displayName(String(r.SCHEMA ?? ""), String(r.NAME ?? ""))),
      procedures: procs.map((r) => displayName(String(r.SCHEMA ?? ""), String(r.NAME ?? "")))
    };
  },
  async getTableColumns(name, db, table) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    const rows = await show(
      c,
      `SELECT C.COLUMN_NAME, C.DATA_TYPE, C.CHARACTER_MAXIMUM_LENGTH,
              C.NUMERIC_PRECISION, C.NUMERIC_SCALE,
              C.IS_NULLABLE, C.COLUMN_DEFAULT, C.COMMENT,
              C.IS_IDENTITY,
              C.COLLATION_NAME,
              CASE WHEN PK.COLUMN_NAME IS NOT NULL THEN 'YES' ELSE 'NO' END AS IS_PK
       FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS C
       LEFT JOIN (
         SELECT KCU.COLUMN_NAME, KCU.TABLE_NAME, KCU.TABLE_SCHEMA
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON TC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND TC.TABLE_SCHEMA = KCU.TABLE_SCHEMA
          AND TC.TABLE_NAME = KCU.TABLE_NAME
         WHERE TC.CONSTRAINT_TYPE = 'PRIMARY KEY'
           AND TC.TABLE_NAME = ${sfLit(metaTable)}
           AND TC.TABLE_SCHEMA = ${sfLit(metaSchema)}
       ) PK ON PK.COLUMN_NAME = C.COLUMN_NAME
       WHERE C.TABLE_SCHEMA = ${sfLit(metaSchema)} AND C.TABLE_NAME = ${sfLit(metaTable)}
       ORDER BY C.ORDINAL_POSITION`
    );
    return rows.map((row) => {
      const dt = String(row.DATA_TYPE ?? "");
      let typeStr = dt;
      const cmlen = row.CHARACTER_MAXIMUM_LENGTH;
      const np = row.NUMERIC_PRECISION;
      const ns = row.NUMERIC_SCALE;
      if (/^TEXT|VARCHAR|CHAR|STRING/i.test(dt) && cmlen) {
        typeStr = `${dt}(${cmlen})`;
      } else if (/^NUMBER|DECIMAL|NUMERIC/i.test(dt) && np != null) {
        typeStr = ns != null ? `${dt}(${np},${ns})` : `${dt}(${np})`;
      }
      return {
        name: String(row.COLUMN_NAME ?? ""),
        type: typeStr,
        nullable: String(row.IS_NULLABLE ?? "").toUpperCase() === "YES",
        pk: String(row.IS_PK ?? "").toUpperCase() === "YES",
        comment: row.COMMENT ? String(row.COMMENT) : "",
        defaultValue: row.COLUMN_DEFAULT == null ? null : String(row.COLUMN_DEFAULT),
        autoIncrement: String(row.IS_IDENTITY ?? "").toUpperCase() === "YES",
        collation: row.COLLATION_NAME ? String(row.COLLATION_NAME) : null
      };
    });
  },
  async getTableIndexes(name, db, table) {
    var _a, _b;
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    const out = [];
    try {
      const rows = await show(
        c,
        `SELECT TC.CONSTRAINT_NAME, TC.CONSTRAINT_TYPE,
                LISTAGG(KCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS COLS
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLE_CONSTRAINTS TC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON TC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND TC.TABLE_SCHEMA = KCU.TABLE_SCHEMA
          AND TC.TABLE_NAME = KCU.TABLE_NAME
         WHERE TC.TABLE_SCHEMA = ${sfLit(metaSchema)} AND TC.TABLE_NAME = ${sfLit(metaTable)}
           AND TC.CONSTRAINT_TYPE IN ('PRIMARY KEY','UNIQUE')
         GROUP BY TC.CONSTRAINT_NAME, TC.CONSTRAINT_TYPE`
      );
      for (const r of rows) {
        const cols = String(r.COLS ?? "").split(",").filter(Boolean);
        out.push({
          name: String(r.CONSTRAINT_NAME ?? ""),
          type: String(r.CONSTRAINT_TYPE ?? "") === "PRIMARY KEY" ? "PRIMARY" : "UNIQUE",
          method: "CONSTRAINT",
          columns: cols,
          unique: true,
          comment: "约束（Snowflake 不强制实现）"
        });
      }
    } catch {
    }
    try {
      const rows = await show(
        c,
        `SELECT CLUSTERING_KEY
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = ${sfLit(metaSchema)} AND TABLE_NAME = ${sfLit(metaTable)}
           AND CLUSTERING_KEY IS NOT NULL`
      );
      const ck = ((_a = rows[0]) == null ? void 0 : _a.CLUSTERING_KEY) ?? ((_b = rows[0]) == null ? void 0 : _b.clustering_key);
      if (ck) {
        const m = /\(([^)]+)\)/.exec(String(ck));
        const cols = m ? m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")) : [];
        out.push({
          name: "CLUSTERING_KEY",
          type: "CLUSTERING",
          method: "LINEAR",
          columns: cols,
          unique: false,
          comment: String(ck)
        });
      }
    } catch {
    }
    return out;
  },
  async getTableForeignKeys(name, db, table) {
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    try {
      const rows = await show(
        c,
        `SELECT RC.CONSTRAINT_NAME AS NAME,
                LISTAGG(KCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS LOCAL_COLS,
                RKCU.TABLE_SCHEMA AS REF_SCHEMA,
                RKCU.TABLE_NAME AS REF_TABLE,
                LISTAGG(RKCU.COLUMN_NAME, ',') WITHIN GROUP (ORDER BY KCU.ORDINAL_POSITION) AS REF_COLS,
                RC.UPDATE_RULE,
                RC.DELETE_RULE
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS RC
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE KCU
           ON RC.CONSTRAINT_NAME = KCU.CONSTRAINT_NAME
          AND RC.CONSTRAINT_SCHEMA = KCU.CONSTRAINT_SCHEMA
         JOIN ${sfIdent(db)}.INFORMATION_SCHEMA.KEY_COLUMN_USAGE RKCU
           ON RC.UNIQUE_CONSTRAINT_NAME = RKCU.CONSTRAINT_NAME
          AND RC.UNIQUE_CONSTRAINT_SCHEMA = RKCU.CONSTRAINT_SCHEMA
          AND KCU.ORDINAL_POSITION = RKCU.ORDINAL_POSITION
         WHERE KCU.TABLE_SCHEMA = ${sfLit(metaSchema)} AND KCU.TABLE_NAME = ${sfLit(metaTable)}
         GROUP BY RC.CONSTRAINT_NAME, RKCU.TABLE_SCHEMA, RKCU.TABLE_NAME, RC.UPDATE_RULE, RC.DELETE_RULE`
      );
      return rows.map((r) => ({
        name: String(r.NAME ?? ""),
        columns: String(r.LOCAL_COLS ?? "").split(",").filter(Boolean),
        referencedSchema: r.REF_SCHEMA ? String(r.REF_SCHEMA) : void 0,
        referencedTable: String(r.REF_TABLE ?? ""),
        referencedColumns: String(r.REF_COLS ?? "").split(",").filter(Boolean),
        onUpdate: r.UPDATE_RULE ? String(r.UPDATE_RULE) : void 0,
        onDelete: r.DELETE_RULE ? String(r.DELETE_RULE) : void 0
      }));
    } catch {
      return [];
    }
  },
  // ===== 数据查阅 =====
  async getTableData(name, db, table, page, pageSize) {
    var _a, _b;
    const c = getClient(name);
    const safe = Math.min(Math.max(1, pageSize | 0), 1e6);
    const offset = Math.max(0, (page - 1) * safe);
    const cnt = await execSql(c, `SELECT COUNT(*) AS C FROM ${sfFqn(db, table)}`);
    const total = Number(((_a = cnt.rows[0]) == null ? void 0 : _a.C) ?? ((_b = cnt.rows[0]) == null ? void 0 : _b.c) ?? 0);
    const data = await execSql(c, `SELECT * FROM ${sfFqn(db, table)} LIMIT ${safe} OFFSET ${offset}`);
    return { rows: data.rows, total };
  },
  async getAllTableData(name, db, table) {
    const c = getClient(name);
    const r = await execSql(c, `SELECT * FROM ${sfFqn(db, table)}`);
    return r.rows;
  },
  // ===== 执行 / 脚本 / 取消 =====
  async execute(name, sql2, db) {
    const c = getClient(name);
    try {
      if (db) {
        try {
          await execSql(c, `USE DATABASE ${sfIdent(db)}`);
        } catch {
        }
      }
      const r = await execSql(c, sql2);
      if (r.columns.length > 0 || r.rows.length > 0) {
        return { rows: r.rows, columns: r.columns };
      }
      return { affectedRows: r.affectedRows ?? 0 };
    } catch (e) {
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async executeScript(name, sql2, db) {
    const c = getClient(name);
    if (db) {
      try {
        await execSql(c, `USE DATABASE ${sfIdent(db)}`);
      } catch {
      }
    }
    const stmts = splitSQLStatements(sql2);
    const results = [];
    let totalOk = 0, totalFail = 0;
    for (const stmt of stmts) {
      try {
        const r = await execSql(c, stmt);
        if (r.columns.length > 0 || r.rows.length > 0) {
          results.push({ sql: stmt, ok: true, rowCount: r.rows.length });
        } else {
          results.push({ sql: stmt, ok: true, affectedRows: r.affectedRows ?? 0 });
        }
        totalOk++;
      } catch (e) {
        results.push({ sql: stmt, ok: false, error: e == null ? void 0 : e.message });
        totalFail++;
      }
    }
    return { results, totalOk, totalFail };
  },
  async executeCancellable(name, sql2, db, queryId) {
    const c = getClient(name);
    const slot = { connName: name, statementId: null, aborted: false };
    runningQueries.set(queryId, slot);
    try {
      if (db) {
        try {
          await execSql(c, `USE DATABASE ${sfIdent(db)}`);
        } catch {
        }
      }
      const r = await new Promise((resolve, reject) => {
        var _a, _b;
        const stmt = c.execute({
          sqlText: sql2,
          complete: (err, _stmt, rows) => {
            var _a2, _b2, _c, _d;
            if (err) {
              reject(err);
              return;
            }
            const cols = [];
            try {
              for (const cc of ((_a2 = _stmt.getColumns) == null ? void 0 : _a2.call(_stmt)) ?? []) cols.push(String(((_b2 = cc.getName) == null ? void 0 : _b2.call(cc)) ?? cc.name ?? ""));
            } catch {
            }
            resolve({
              rows: Array.isArray(rows) ? rows.map((r2) => serializeRow(r2)) : [],
              columns: cols,
              affectedRows: typeof _stmt.getNumUpdatedRows === "function" ? Number(_stmt.getNumUpdatedRows() ?? 0) : void 0,
              statementId: ((_c = _stmt.getStatementId) == null ? void 0 : _c.call(_stmt)) ?? ((_d = _stmt.getQueryId) == null ? void 0 : _d.call(_stmt)) ?? void 0
            });
          }
        });
        try {
          slot.statementId = ((_a = stmt.getStatementId) == null ? void 0 : _a.call(stmt)) ?? ((_b = stmt.getQueryId) == null ? void 0 : _b.call(stmt)) ?? null;
        } catch {
        }
      });
      slot.statementId = slot.statementId ?? r.statementId ?? null;
      if (slot.aborted) {
        return { error: "查询已被取消" };
      }
      if (r.columns.length > 0 || r.rows.length > 0) {
        return { rows: r.rows, columns: r.columns };
      }
      return { affectedRows: r.affectedRows ?? 0 };
    } catch (e) {
      if (slot.aborted) return { error: "查询已被取消" };
      return { error: (e == null ? void 0 : e.message) ?? String(e) };
    } finally {
      runningQueries.delete(queryId);
    }
  },
  async cancelQuery(name, queryId) {
    const slot = runningQueries.get(queryId);
    if (!slot) return { ok: false, error: "查询已结束或不存在" };
    slot.aborted = true;
    if (!slot.statementId) {
      return { ok: true };
    }
    try {
      const c = getClient(name);
      await execSql(c, `SELECT SYSTEM$CANCEL_QUERY(${sfLit(slot.statementId)})`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== DDL =====
  async getCreateTableDDL(name, db, table) {
    var _a, _b;
    const c = getClient(name);
    const { schema, tname } = splitFqn(table);
    try {
      const r = await execSql(
        c,
        `SELECT GET_DDL('TABLE', ${sfLit(`${db}.${schema}.${tname}`)}, TRUE) AS DDL`
      );
      return String(((_a = r.rows[0]) == null ? void 0 : _a.DDL) ?? ((_b = r.rows[0]) == null ? void 0 : _b.ddl) ?? "");
    } catch (e) {
      throw new Error(`GET_DDL 失败: ${(e == null ? void 0 : e.message) ?? e}`);
    }
  },
  async getObjectDDL(name, db, kind, objName) {
    var _a, _b;
    const c = getClient(name);
    const { schema, tname } = splitFqn(objName);
    const k = (kind || "").toUpperCase();
    const sfKind = k === "TABLE" ? "TABLE" : k === "VIEW" ? "VIEW" : k === "MATERIALIZED_VIEW" ? "MATERIALIZED VIEW" : k === "TRIGGER" ? "STREAM" : k === "SEQUENCE" ? "SEQUENCE" : k === "FUNCTION" ? "FUNCTION" : k === "PROCEDURE" ? "PROCEDURE" : k === "SYNONYM" ? "SYNONYM" : "";
    if (!sfKind) return `-- Snowflake 不支持对象类型: ${kind}`;
    try {
      const r = await execSql(
        c,
        `SELECT GET_DDL('${sfKind}', ${sfLit(`${db}.${schema}.${tname}`)}) AS DDL`
      );
      return String(((_a = r.rows[0]) == null ? void 0 : _a.DDL) ?? ((_b = r.rows[0]) == null ? void 0 : _b.ddl) ?? "");
    } catch (e) {
      return `-- 获取 DDL 失败: ${(e == null ? void 0 : e.message) ?? e}`;
    }
  },
  // ===== 库 / 表 / 数据 修改 =====
  async createDatabase(name, db, _charset, _collation) {
    try {
      await execSql(getClient(name), `CREATE DATABASE ${sfIdent(db)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropDatabase(name, db) {
    try {
      await execSql(getClient(name), `DROP DATABASE ${sfIdent(db)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropTable(name, db, table) {
    try {
      await execSql(getClient(name), `DROP TABLE ${sfFqn(db, table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async truncateTable(name, db, table) {
    try {
      await execSql(getClient(name), `TRUNCATE TABLE ${sfFqn(db, table)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dumpDatabase(name, db, options) {
    var _a, _b;
    const opts = { includeStructure: true, includeData: true, addDropTable: false, ...options ?? {} };
    const c = getClient(name);
    const lines = [];
    lines.push(`-- Navicat Snowflake 导出`);
    lines.push(`-- Database: ${db}`);
    lines.push(`-- Generated: ${(/* @__PURE__ */ new Date()).toISOString()}`);
    lines.push("");
    lines.push(`USE DATABASE ${sfIdent(db)};`);
    lines.push("");
    if (opts.includeStructure) {
      try {
        const r = await execSql(c, `SELECT GET_DDL('DATABASE', ${sfLit(db)}, TRUE) AS DDL`);
        const ddl = String(((_a = r.rows[0]) == null ? void 0 : _a.DDL) ?? ((_b = r.rows[0]) == null ? void 0 : _b.ddl) ?? "");
        if (ddl) {
          lines.push(`-- ===== 整库 DDL（GET_DDL） =====`);
          lines.push(ddl);
          lines.push("");
        }
      } catch {
        const tables = await SnowflakeDriver.listTables(name, db);
        for (const t of tables) {
          try {
            const ddl = await SnowflakeDriver.getCreateTableDDL(name, db, t.name);
            if (opts.addDropTable) lines.push(`DROP TABLE IF EXISTS ${sfFqn(db, t.name)};`);
            lines.push(ddl + (ddl.trim().endsWith(";") ? "" : ";"));
            lines.push("");
          } catch (e) {
            lines.push(`-- ! 获取 ${t.name} DDL 失败: ${(e == null ? void 0 : e.message) ?? e}`);
          }
        }
      }
    }
    if (opts.includeData) {
      const tables = await SnowflakeDriver.listTables(name, db);
      for (const t of tables) {
        try {
          const rows = await SnowflakeDriver.getAllTableData(name, db, t.name);
          if (rows.length === 0) {
            lines.push(`-- (空表 ${t.name})`);
            lines.push("");
            continue;
          }
          const cols = Object.keys(rows[0]);
          const fqn2 = sfFqn(db, t.name);
          const colList = cols.map(sfIdent).join(",");
          for (let i = 0; i < rows.length; i += 200) {
            const chunk = rows.slice(i, i + 200);
            const values = chunk.map((r) => "(" + cols.map((cl) => escapeSqlValue(r[cl])).join(",") + ")").join(",\n");
            lines.push(`INSERT INTO ${fqn2} (${colList}) VALUES
${values};`);
          }
          lines.push("");
        } catch (e) {
          lines.push(`-- ! 导出 ${t.name} 数据失败: ${(e == null ? void 0 : e.message) ?? e}`);
        }
      }
    }
    return lines.join("\n");
  },
  async bulkInsert(name, db, table, columns, rows, mode) {
    if (rows.length === 0) return { ok: true, affectedRows: 0 };
    if (columns.length === 0) return { ok: false, affectedRows: 0, error: "列名为空" };
    try {
      const c = getClient(name);
      const fqn2 = sfFqn(db, table);
      if (mode === "replace") {
        try {
          await execSql(c, `TRUNCATE TABLE ${fqn2}`);
        } catch (e) {
          return { ok: false, affectedRows: 0, error: `TRUNCATE 失败: ${(e == null ? void 0 : e.message) ?? e}` };
        }
      }
      const colList = columns.map(sfIdent).join(",");
      if (mode === "update") {
        const cols = await SnowflakeDriver.getTableColumns(name, db, table);
        const pkCols = cols.filter((cm) => cm.pk).map((cm) => cm.name);
        if (pkCols.length === 0) {
          return { ok: false, affectedRows: 0, error: "update 模式需要表有 PRIMARY KEY；请在表上声明主键或改用 append / replace" };
        }
        const updateSets = columns.filter((cn) => !pkCols.includes(cn)).map((cn) => `${sfIdent(cn)} = src.${sfIdent(cn)}`).join(", ");
        const onClause = pkCols.map((cn) => `tgt.${sfIdent(cn)} = src.${sfIdent(cn)}`).join(" AND ");
        const insertCols = colList;
        const insertValues = columns.map((cn) => `src.${sfIdent(cn)}`).join(", ");
        let total2 = 0;
        const chunkSize2 = 200;
        for (let i = 0; i < rows.length; i += chunkSize2) {
          const chunk = rows.slice(i, i + chunkSize2);
          const srcSelects = chunk.map(
            () => `SELECT ${columns.map(() => "?").join(", ")}`
          ).join(" UNION ALL ");
          const flatBinds = chunk.flatMap((r2) => columns.map((cn) => normVal(r2[cn])));
          const sql2 = `MERGE INTO ${fqn2} tgt
             USING (${srcSelects}) AS src(${columns.map(sfIdent).join(", ")})
             ON ${onClause}
             ${updateSets ? `WHEN MATCHED THEN UPDATE SET ${updateSets}` : ""}
             WHEN NOT MATCHED THEN INSERT (${insertCols}) VALUES (${insertValues})`;
          const r = await execSql(c, sql2, flatBinds);
          total2 += r.affectedRows ?? chunk.length;
        }
        return { ok: true, affectedRows: total2 };
      }
      if (mode === "copy") {
        const cols = await SnowflakeDriver.getTableColumns(name, db, table);
        const pkCols = cols.filter((cm) => cm.pk).map((cm) => cm.name);
        if (pkCols.length > 0) {
          const onClause = pkCols.map((cn) => `tgt.${sfIdent(cn)} = src.${sfIdent(cn)}`).join(" AND ");
          let total2 = 0;
          const chunkSize2 = 200;
          for (let i = 0; i < rows.length; i += chunkSize2) {
            const chunk = rows.slice(i, i + chunkSize2);
            const srcSelects = chunk.map(
              () => `SELECT ${columns.map(() => "?").join(", ")}`
            ).join(" UNION ALL ");
            const flatBinds = chunk.flatMap((r2) => columns.map((cn) => normVal(r2[cn])));
            const sql2 = `MERGE INTO ${fqn2} tgt
               USING (${srcSelects}) AS src(${columns.map(sfIdent).join(", ")})
               ON ${onClause}
               WHEN NOT MATCHED THEN INSERT (${colList}) VALUES (${columns.map((cn) => `src.${sfIdent(cn)}`).join(", ")})`;
            const r = await execSql(c, sql2, flatBinds);
            total2 += r.affectedRows ?? chunk.length;
          }
          return { ok: true, affectedRows: total2 };
        }
      }
      let total = 0;
      const chunkSize = 200;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        const placeholderRow = "(" + columns.map(() => "?").join(",") + ")";
        const placeholders = chunk.map(() => placeholderRow).join(",");
        const sql2 = `INSERT INTO ${fqn2} (${colList}) VALUES ${placeholders}`;
        const flatBinds = chunk.flatMap((r2) => columns.map((cn) => normVal(r2[cn])));
        const r = await execSql(c, sql2, flatBinds);
        total += r.affectedRows ?? chunk.length;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async updateRow(name, db, table, pkColumns, pkValues, changes) {
    if (Object.keys(changes).length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const c = getClient(name);
      const setCols = Object.keys(changes);
      const setPart = setCols.map((col) => `${sfIdent(col)} = ?`).join(", ");
      const wherePart = pkColumns.map((col) => `${sfIdent(col)} = ?`).join(" AND ");
      const sql2 = `UPDATE ${sfFqn(db, table)} SET ${setPart} WHERE ${wherePart}`;
      const binds = [
        ...setCols.map((col) => normVal(changes[col])),
        ...pkColumns.map((col) => normVal(pkValues[col]))
      ];
      const r = await execSql(c, sql2, binds);
      return { ok: true, affectedRows: r.affectedRows ?? 0 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async deleteRows(name, db, table, pkColumns, pkValuesList) {
    if (pkValuesList.length === 0) return { ok: true, affectedRows: 0 };
    if (pkColumns.length === 0) return { ok: false, affectedRows: 0, error: "表没有主键，无法精确定位行" };
    try {
      const c = getClient(name);
      const wherePart = pkColumns.map((col) => `${sfIdent(col)} = ?`).join(" AND ");
      const sql2 = `DELETE FROM ${sfFqn(db, table)} WHERE ${wherePart}`;
      let total = 0;
      for (const pkv of pkValuesList) {
        const binds = pkColumns.map((col) => normVal(pkv[col]));
        const r = await execSql(c, sql2, binds);
        total += r.affectedRows ?? 0;
      }
      return { ok: true, affectedRows: total };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async insertRow(name, db, table, row) {
    try {
      const c = getClient(name);
      const cols = Object.keys(row).filter((k) => row[k] !== void 0);
      if (cols.length === 0) return { ok: false, affectedRows: 0, error: "没有要插入的字段" };
      const colList = cols.map(sfIdent).join(",");
      const placeholders = cols.map(() => "?").join(",");
      const sql2 = `INSERT INTO ${sfFqn(db, table)} (${colList}) VALUES (${placeholders})`;
      const binds = cols.map((col) => normVal(row[col]));
      const r = await execSql(c, sql2, binds);
      return { ok: true, affectedRows: r.affectedRows ?? 1 };
    } catch (e) {
      return { ok: false, affectedRows: 0, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async alterDatabase() {
    return { ok: false, error: "Snowflake 没有库级字符集 / 排序规则修改" };
  },
  async duplicateTable(name, db, srcTable, newTable, includeData) {
    const c = getClient(name);
    try {
      const fqnSrc = sfFqn(db, srcTable);
      const fqnDst = sfFqn(db, newTable);
      if (includeData) {
        await execSql(c, `CREATE TABLE ${fqnDst} CLONE ${fqnSrc}`);
      } else {
        await execSql(c, `CREATE TABLE ${fqnDst} LIKE ${fqnSrc}`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async renameTable(name, db, oldName, newName) {
    try {
      const oldP = splitFqn(oldName);
      const newP = newName.includes(".") ? splitFqn(newName) : { schema: oldP.schema, tname: newName };
      await execSql(
        getClient(name),
        `ALTER TABLE ${sfFqn(db, oldName)} RENAME TO ${sfIdent(db)}.${sfIdent(newP.schema)}.${sfIdent(newP.tname)}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async maintainTable(name, db, table, op) {
    var _a, _b;
    const c = getClient(name);
    const fqn2 = sfFqn(db, table);
    const { schema, tname } = splitFqn(table);
    const metaSchema = sfMetaName(schema);
    const metaTable = sfMetaName(tname);
    try {
      if (op === "analyze") {
        const stats = await execSql(c, `SELECT * FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
                                          WHERE TABLE_SCHEMA = ${sfLit(metaSchema)}
                                            AND TABLE_NAME = ${sfLit(metaTable)}`);
        return { ok: true, output: JSON.stringify(stats.rows, null, 2) };
      }
      if (op === "optimize") {
        try {
          await execSql(c, `ALTER TABLE ${fqn2} RECLUSTER`);
          return { ok: true, output: `RECLUSTER 已发起（异步执行）` };
        } catch {
          return { ok: true, output: "Snowflake 自动优化存储；该表无聚簇键，跳过" };
        }
      }
      if (op === "check") {
        try {
          const r = await execSql(c, `SELECT SYSTEM$CLUSTERING_INFORMATION(${sfLit(`${db}.${schema}.${tname}`)}) AS INFO`);
          return { ok: true, output: String(((_a = r.rows[0]) == null ? void 0 : _a.INFO) ?? ((_b = r.rows[0]) == null ? void 0 : _b.info) ?? "{}") };
        } catch (e) {
          return { ok: true, output: `无聚簇信息: ${(e == null ? void 0 : e.message) ?? e}` };
        }
      }
      if (op === "repair") {
        return { ok: false, output: "", error: "Snowflake 是托管服务，不需要 REPAIR" };
      }
      return { ok: false, output: "", error: "未知操作" };
    } catch (e) {
      return { ok: false, output: "", error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async searchInDatabase(name, db, keyword, options) {
    const opts = { searchObjectNames: true, searchData: true, caseSensitive: false, ...options ?? {} };
    const objects = [];
    const rows = [];
    if (!keyword) return { objects, rows };
    const c = getClient(name);
    const op = opts.caseSensitive ? "LIKE" : "ILIKE";
    const literal = `'%${keyword.replace(/'/g, "''")}%'`;
    if (opts.searchObjectNames) {
      try {
        const t = await show(
          c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.TABLES
           WHERE TABLE_NAME ${op} ${literal}`
        );
        for (const r of t) {
          const nm = displayName(String(r.TABLE_SCHEMA ?? ""), String(r.TABLE_NAME ?? ""));
          const type = String(r.TABLE_TYPE ?? "").toUpperCase().includes("VIEW") ? "view" : "table";
          objects.push({ type, name: nm, table: nm });
        }
        const cols = await show(
          c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS
           WHERE COLUMN_NAME ${op} ${literal}`
        );
        for (const r of cols) {
          const nm = displayName(String(r.TABLE_SCHEMA ?? ""), String(r.TABLE_NAME ?? ""));
          objects.push({ type: "column", name: String(r.COLUMN_NAME ?? ""), table: nm, column: String(r.COLUMN_NAME ?? "") });
        }
      } catch {
      }
    }
    if (opts.searchData) {
      try {
        const colInfo = await show(
          c,
          `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME
           FROM ${sfIdent(db)}.INFORMATION_SCHEMA.COLUMNS
           WHERE DATA_TYPE IN ('TEXT','VARCHAR','CHAR','STRING')
             AND TABLE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
           ORDER BY TABLE_SCHEMA, TABLE_NAME`
        );
        const byTable = /* @__PURE__ */ new Map();
        for (const r of colInfo) {
          const key = `${r.TABLE_SCHEMA}.${r.TABLE_NAME}`;
          const arr = byTable.get(key) ?? [];
          arr.push(String(r.COLUMN_NAME ?? ""));
          byTable.set(key, arr);
        }
        for (const [key, cols] of byTable) {
          if (rows.length >= 500) break;
          const [schema, tname] = key.split(".");
          const fqn2 = `${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`;
          const orCols = cols.map((cn) => `${sfIdent(cn)} ${op} ${literal}`).join(" OR ");
          try {
            const r = await execSql(c, `SELECT * FROM ${fqn2} WHERE ${orCols} LIMIT 50`);
            for (const data of r.rows) {
              for (const cn of cols) {
                const v = data[cn] ?? data[cn.toUpperCase()];
                if (typeof v === "string") {
                  const hay = opts.caseSensitive ? v : v.toLowerCase();
                  const needle = opts.caseSensitive ? keyword : keyword.toLowerCase();
                  if (hay.includes(needle)) {
                    rows.push({
                      table: displayName(schema, tname),
                      column: cn,
                      value: v.slice(0, 200)
                    });
                    if (rows.length >= 500) break;
                  }
                }
              }
              if (rows.length >= 500) break;
            }
          } catch {
          }
        }
      } catch {
      }
    }
    return { objects, rows };
  },
  // ===== 序列 =====
  async listSequences(name, db) {
    const c = getClient(name);
    if (!db) return [];
    try {
      const rows = await show(
        c,
        `SELECT SEQUENCE_SCHEMA, SEQUENCE_NAME, MINIMUM_VALUE, MAXIMUM_VALUE, INCREMENT, CYCLE_OPTION, NEXT_VALUE, COMMENT
         FROM ${sfIdent(db)}.INFORMATION_SCHEMA.SEQUENCES
         WHERE SEQUENCE_SCHEMA NOT IN ('INFORMATION_SCHEMA')
         ORDER BY SEQUENCE_SCHEMA, SEQUENCE_NAME`
      );
      return rows.map((r) => ({
        name: displayName(String(r.SEQUENCE_SCHEMA ?? ""), String(r.SEQUENCE_NAME ?? "")),
        lastValue: r.NEXT_VALUE != null ? Number(r.NEXT_VALUE) : null,
        minValue: r.MINIMUM_VALUE != null ? Number(r.MINIMUM_VALUE) : null,
        maxValue: r.MAXIMUM_VALUE != null ? Number(r.MAXIMUM_VALUE) : null,
        incrementBy: r.INCREMENT != null ? Number(r.INCREMENT) : 1,
        cycleFlag: String(r.CYCLE_OPTION ?? "").toUpperCase() === "YES",
        cacheSize: 0,
        comment: r.COMMENT ? String(r.COMMENT) : ""
      }));
    } catch {
      return [];
    }
  },
  async createSequence(name, db, seq, opts) {
    try {
      const parts = [`CREATE SEQUENCE ${sfIdent(db)}.${sfIdent(splitFqn(seq).schema)}.${sfIdent(splitFqn(seq).tname)}`];
      if ((opts == null ? void 0 : opts.startWith) != null) parts.push(`START = ${Number(opts.startWith)}`);
      if ((opts == null ? void 0 : opts.incrementBy) != null) parts.push(`INCREMENT = ${Number(opts.incrementBy)}`);
      await execSql(getClient(name), parts.join(" "));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropSequence(name, db, seq) {
    try {
      await execSql(
        getClient(name),
        `DROP SEQUENCE ${sfIdent(db)}.${sfIdent(splitFqn(seq).schema)}.${sfIdent(splitFqn(seq).tname)}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 触发器（Snowflake 没有传统触发器；Stream + Task 是替代品） =====
  async listTriggers(name, db, _table) {
    if (!db) return [];
    try {
      const rows = await show(getClient(name), `SHOW STREAMS IN DATABASE ${sfIdent(db)}`);
      return rows.map((r) => ({
        name: String(r.name ?? r.NAME ?? ""),
        table: String(r.table_name ?? r.TABLE_NAME ?? ""),
        timing: "AFTER",
        event: String(r.mode ?? r.MODE ?? "CHANGES"),
        body: String(r.comment ?? r.COMMENT ?? ""),
        enabled: true
      }));
    } catch {
      return [];
    }
  },
  async setTriggerEnabled() {
    return { ok: false, error: "Snowflake STREAM 不支持启用 / 禁用；DROP 后重建即可" };
  },
  async dropTrigger(name, db, trigger) {
    try {
      const { schema, tname } = splitFqn(trigger);
      await execSql(
        getClient(name),
        `DROP STREAM ${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 物化视图 =====
  async listMaterializedViews(name, db) {
    if (!db) return [];
    const c = getClient(name);
    try {
      const rows = await show(c, `SHOW MATERIALIZED VIEWS IN DATABASE ${sfIdent(db)}`);
      return rows.map((r) => ({
        name: displayName(String(r.schema_name ?? r.SCHEMA_NAME ?? ""), String(r.name ?? r.NAME ?? "")),
        refreshMode: String(r.refresh_mode ?? r.REFRESH_MODE ?? "AUTO"),
        refreshMethod: "AUTO",
        lastRefresh: String(r.refreshed_on ?? r.REFRESHED_ON ?? ""),
        query: String(r.text ?? r.TEXT ?? ""),
        comment: String(r.comment ?? r.COMMENT ?? "")
      }));
    } catch {
      return [];
    }
  },
  async refreshMaterializedView() {
    return { ok: false, error: "Snowflake 物化视图为后台自动刷新，不支持手动 REFRESH" };
  },
  async dropMaterializedView(name, db, mv) {
    try {
      const { schema, tname } = splitFqn(mv);
      await execSql(
        getClient(name),
        `DROP MATERIALIZED VIEW ${sfIdent(db)}.${sfIdent(schema)}.${sfIdent(tname)}`
      );
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listSynonyms() {
    return [];
  },
  async listPartitions(_name, _db, _table) {
    return [];
  },
  // ===== 监控：会话 / 查询 =====
  async listSessions(name) {
    const c = getClient(name);
    try {
      const rows = await show(
        c,
        `SELECT QUERY_ID, USER_NAME, SESSION_ID, WAREHOUSE_NAME, EXECUTION_STATUS,
                START_TIME, TOTAL_ELAPSED_TIME, QUERY_TEXT
         FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY(RESULT_LIMIT => 200))
         WHERE EXECUTION_STATUS IN ('RUNNING','QUEUED','RESUMING_WAREHOUSE','BLOCKED')
         ORDER BY START_TIME DESC`
      );
      return rows.map((r) => ({
        id: String(r.QUERY_ID ?? r.query_id ?? ""),
        user: String(r.USER_NAME ?? r.user_name ?? ""),
        host: String(r.WAREHOUSE_NAME ?? r.warehouse_name ?? ""),
        db: "",
        command: "query",
        state: String(r.EXECUTION_STATUS ?? r.execution_status ?? ""),
        durationSec: Math.round(Number(r.TOTAL_ELAPSED_TIME ?? r.total_elapsed_time ?? 0) / 1e3),
        sql: String(r.QUERY_TEXT ?? r.query_text ?? "").slice(0, 500)
      }));
    } catch {
      return [];
    }
  },
  async killSession(name, sessionId) {
    try {
      await execSql(getClient(name), `SELECT SYSTEM$CANCEL_QUERY(${sfLit(sessionId)})`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  // ===== 服务端统计 =====
  async serverStats(name) {
    const c = getClient(name);
    const variables = [];
    const status = [];
    try {
      const ctx = await execSql(
        c,
        `SELECT CURRENT_ACCOUNT() AS ACCOUNT,
                CURRENT_USER() AS USER,
                CURRENT_ROLE() AS ROLE,
                CURRENT_WAREHOUSE() AS WAREHOUSE,
                CURRENT_DATABASE() AS DATABASE,
                CURRENT_SCHEMA() AS SCHEMA,
                CURRENT_REGION() AS REGION,
                CURRENT_VERSION() AS VERSION`
      );
      const row = ctx.rows[0] ?? {};
      for (const k of ["ACCOUNT", "USER", "ROLE", "WAREHOUSE", "DATABASE", "SCHEMA", "REGION", "VERSION"]) {
        variables.push({ name: k, value: String(row[k] ?? row[k.toLowerCase()] ?? ""), group: "Context" });
      }
    } catch {
    }
    try {
      const params = await show(c, `SHOW PARAMETERS IN ACCOUNT`);
      for (const r of params) {
        const k = String(r.key ?? r.KEY ?? "");
        const v = String(r.value ?? r.VALUE ?? "");
        if (k) variables.push({ name: k, value: v, group: "Parameter" });
      }
    } catch {
    }
    try {
      const wh = await show(c, `SHOW WAREHOUSES`);
      for (const r of wh) {
        const n = String(r.name ?? r.NAME ?? "");
        const st = String(r.state ?? r.STATE ?? "");
        const sz = String(r.size ?? r.SIZE ?? "");
        const running = String(r.running ?? r.RUNNING ?? "0");
        const queued = String(r.queued ?? r.QUEUED ?? "0");
        status.push({ name: `warehouse.${n}.state`, value: st, group: "Warehouse" });
        status.push({ name: `warehouse.${n}.size`, value: sz, group: "Warehouse" });
        status.push({ name: `warehouse.${n}.running`, value: running, group: "Warehouse" });
        status.push({ name: `warehouse.${n}.queued`, value: queued, group: "Warehouse" });
      }
    } catch {
    }
    return { variables, status };
  },
  // ===== 用户 / 角色管理 =====
  async listUsers(name) {
    const c = getClient(name);
    try {
      const rows = await show(c, `SHOW USERS`);
      return rows.map((r) => ({
        user: String(r.name ?? r.NAME ?? ""),
        host: "",
        plugin: String(r.default_role ?? r.DEFAULT_ROLE ?? ""),
        expires: String(r.expires_at_time ?? r.EXPIRES_AT_TIME ?? ""),
        locked: String(r.disabled ?? r.DISABLED ?? "false").toLowerCase() === "true",
        superuser: String(r.default_role ?? r.DEFAULT_ROLE ?? "").toUpperCase() === "ACCOUNTADMIN",
        comment: String(r.comment ?? r.COMMENT ?? "")
      }));
    } catch {
      return [];
    }
  },
  async createUser(name, opts) {
    try {
      const parts = [`CREATE USER ${sfIdent(opts.user)}`];
      if (opts.password) parts.push(`PASSWORD = ${sfLit(opts.password)}`);
      if (opts.defaultDb) parts.push(`DEFAULT_NAMESPACE = ${sfLit(opts.defaultDb)}`);
      if (opts.superuser) parts.push(`DEFAULT_ROLE = ACCOUNTADMIN`);
      else if (opts.plugin) parts.push(`DEFAULT_ROLE = ${sfIdent(opts.plugin)}`);
      await execSql(getClient(name), parts.join(" "));
      if (opts.superuser) {
        try {
          await execSql(getClient(name), `GRANT ROLE ACCOUNTADMIN TO USER ${sfIdent(opts.user)}`);
        } catch {
        }
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async dropUser(name, user) {
    try {
      await execSql(getClient(name), `DROP USER ${sfIdent(user)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserPassword(name, user, password) {
    try {
      await execSql(getClient(name), `ALTER USER ${sfIdent(user)} SET PASSWORD = ${sfLit(password)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async setUserLocked(name, user, locked) {
    try {
      await execSql(getClient(name), `ALTER USER ${sfIdent(user)} SET DISABLED = ${locked ? "TRUE" : "FALSE"}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async listUserGrants(name, user) {
    const c = getClient(name);
    try {
      const grants = [];
      const userRoles = await show(c, `SHOW GRANTS TO USER ${sfIdent(user)}`);
      for (const r of userRoles) {
        const role = String(r.role ?? r.ROLE ?? "");
        if (role) grants.push(`ROLE ${role}`);
      }
      for (const role of userRoles.map((r) => String(r.role ?? r.ROLE ?? "")).filter(Boolean)) {
        try {
          const roleGrants = await show(c, `SHOW GRANTS TO ROLE ${sfIdent(role)}`);
          for (const g of roleGrants) {
            const priv = String(g.privilege ?? g.PRIVILEGE ?? "");
            const objType = String(g.granted_on ?? g.GRANTED_ON ?? "");
            const objName = String(g.name ?? g.NAME ?? "");
            if (priv) grants.push(`${priv} ON ${objType} ${objName} (via ${role})`);
          }
        } catch {
        }
      }
      return grants;
    } catch {
      return [];
    }
  },
  async grantPrivileges(name, change) {
    try {
      const c = getClient(name);
      const roleName = `nv_${change.user}`;
      try {
        await execSql(c, `CREATE ROLE IF NOT EXISTS ${sfIdent(roleName)}`);
      } catch {
      }
      const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase()).join(", ");
      let target;
      if (change.table) {
        const { schema, tname } = splitFqn(change.table);
        target = `TABLE ${sfIdent(change.db || "PUBLIC")}.${sfIdent(schema)}.${sfIdent(tname)}`;
      } else if (change.db) {
        target = `DATABASE ${sfIdent(change.db)}`;
      } else {
        target = "ACCOUNT";
      }
      const wgo = change.withGrantOption ? " WITH GRANT OPTION" : "";
      await execSql(c, `GRANT ${privs} ON ${target} TO ROLE ${sfIdent(roleName)}${wgo}`);
      try {
        await execSql(c, `GRANT ROLE ${sfIdent(roleName)} TO USER ${sfIdent(change.user)}`);
      } catch {
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  },
  async revokePrivileges(name, change) {
    try {
      const c = getClient(name);
      const roleName = `nv_${change.user}`;
      const privs = change.privileges === "ALL" ? "ALL PRIVILEGES" : change.privileges.map((p) => p.toUpperCase()).join(", ");
      let target;
      if (change.table) {
        const { schema, tname } = splitFqn(change.table);
        target = `TABLE ${sfIdent(change.db || "PUBLIC")}.${sfIdent(schema)}.${sfIdent(tname)}`;
      } else if (change.db) {
        target = `DATABASE ${sfIdent(change.db)}`;
      } else {
        target = "ACCOUNT";
      }
      await execSql(c, `REVOKE ${privs} ON ${target} FROM ROLE ${sfIdent(roleName)}`);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e == null ? void 0 : e.message) ?? String(e) };
    }
  }
};
function normVal(v) {
  if (v === void 0) return null;
  if (v === null) return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v.toString();
  }
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return v;
}
async function closeAllSnowflake() {
  for (const [n, h] of Array.from(conns.entries())) {
    try {
      await destroyAsync(h.client);
    } catch {
    }
    conns.delete(n);
  }
  runningQueries.clear();
}
const connDriver = /* @__PURE__ */ new Map();
function pickDriver(type) {
  switch (type) {
    case "MySQL":
      return MysqlDriver;
    case "MariaDB":
      return MariaDbDriver;
    case "PostgreSQL":
      return PostgresDriver;
    case "SQLite":
      return SqliteDriver;
    case "SQL Server":
      return MssqlDriver;
    case "MongoDB":
      return MongoDriver;
    case "Redis":
      return RedisDriver;
    case "Oracle":
      return OracleDriver;
    case "ClickHouse":
      return ClickHouseDriver;
    case "Cassandra":
      return CassandraDriver;
    case "Elasticsearch":
      return ElasticsearchDriver;
    case "Snowflake":
      return SnowflakeDriver;
    default:
      throw new Error(`不支持的数据库类型: ${type}`);
  }
}
function driverOf(name) {
  const d = connDriver.get(name);
  if (!d) throw new Error(`连接 "${name}" 未打开`);
  return d;
}
async function applyTunnel(cfg) {
  if (!cfg.ssh || !cfg.ssh.enabled) return cfg;
  if (cfg.type === "SQLite" || cfg.type === "Snowflake") return cfg;
  const local = await ensureTunnel(cfg.name, cfg.ssh, cfg.host, cfg.port);
  return { ...cfg, host: local.host, port: local.port };
}
async function testConnection(cfg) {
  var _a;
  const drv = pickDriver(cfg.type);
  let effective = cfg;
  let usedTunnel = false;
  try {
    if (((_a = cfg.ssh) == null ? void 0 : _a.enabled) && cfg.type !== "SQLite" && cfg.type !== "Snowflake") {
      const local = await ensureTunnel(`__test__:${cfg.name || cfg.host}`, cfg.ssh, cfg.host, cfg.port);
      effective = { ...cfg, host: local.host, port: local.port };
      usedTunnel = true;
    }
    return await drv.test(effective);
  } finally {
    if (usedTunnel) {
      try {
        await closeTunnel(`__test__:${cfg.name || cfg.host}`);
      } catch {
      }
    }
  }
}
async function openConnection(cfg) {
  const drv = pickDriver(cfg.type);
  let effective;
  try {
    effective = await applyTunnel(cfg);
  } catch (e) {
    return { ok: false, error: `SSH 隧道建立失败: ${(e == null ? void 0 : e.message) ?? e}` };
  }
  const r = await drv.open(effective);
  if (r.ok) connDriver.set(cfg.name, drv);
  else {
    try {
      await closeTunnel(cfg.name);
    } catch {
    }
  }
  return r;
}
async function closeConnection(name) {
  const drv = connDriver.get(name);
  if (drv) {
    await drv.close(name);
    connDriver.delete(name);
  }
  try {
    await closeTunnel(name);
  } catch {
  }
}
const listDatabases = (n) => driverOf(n).listDatabases(n);
const listTables = (n, db) => driverOf(n).listTables(n, db);
const listViews = (n, db) => driverOf(n).listViews(n, db);
const listFunctions = (n, db) => driverOf(n).listFunctions(n, db);
const getTableColumns = (n, db, t) => driverOf(n).getTableColumns(n, db, t);
const getTableIndexes = (n, db, t) => {
  const drv = driverOf(n);
  return drv.getTableIndexes ? drv.getTableIndexes(n, db, t) : Promise.resolve([]);
};
const getTableForeignKeys = (n, db, t) => {
  const drv = driverOf(n);
  return drv.getTableForeignKeys ? drv.getTableForeignKeys(n, db, t) : Promise.resolve([]);
};
const getTableData = (n, db, t, page, pageSize) => driverOf(n).getTableData(n, db, t, page, pageSize);
const getAllTableData = (n, db, t) => driverOf(n).getAllTableData(n, db, t);
const executeSQL = (n, sql2, db) => driverOf(n).execute(n, sql2, db);
const executeSqlScript = (n, sql2, db) => driverOf(n).executeScript(n, sql2, db);
const executeCancellable = (n, sql2, db, queryId) => {
  const d = driverOf(n);
  if (d.executeCancellable) return d.executeCancellable(n, sql2, db, queryId);
  return d.execute(n, sql2, db);
};
const cancelQuery = (n, queryId) => {
  const d = driverOf(n);
  if (d.cancelQuery) return d.cancelQuery(n, queryId);
  return Promise.resolve({ ok: false, error: "当前驱动不支持服务端取消查询" });
};
const getCreateTableDDL = (n, db, t) => driverOf(n).getCreateTableDDL(n, db, t);
const createDatabase = (n, db, charset, collation) => driverOf(n).createDatabase(n, db, charset, collation);
const dropDatabase = (n, db) => driverOf(n).dropDatabase(n, db);
const dropTable = (n, db, t) => driverOf(n).dropTable(n, db, t);
const truncateTable = (n, db, t) => driverOf(n).truncateTable(n, db, t);
const dumpDatabase = (n, db, options) => driverOf(n).dumpDatabase(n, db, options);
const bulkInsert = (n, db, t, cols, rows, mode = "append") => driverOf(n).bulkInsert(n, db, t, cols, rows, mode);
const updateRow = (n, db, t, pkCols, pkVals, changes) => driverOf(n).updateRow(n, db, t, pkCols, pkVals, changes);
const deleteRows = (n, db, t, pkCols, pkValsList) => driverOf(n).deleteRows(n, db, t, pkCols, pkValsList);
const insertRow = (n, db, t, row) => driverOf(n).insertRow(n, db, t, row);
const alterDatabase = (n, db, charset, collation) => driverOf(n).alterDatabase(n, db, charset, collation);
const duplicateTable = (n, db, src, dst, withData) => driverOf(n).duplicateTable(n, db, src, dst, withData);
const renameTable = (n, db, oldName, newName) => driverOf(n).renameTable(n, db, oldName, newName);
const maintainTable = (n, db, t, op) => driverOf(n).maintainTable(n, db, t, op);
const searchInDatabase = (n, db, keyword, options) => driverOf(n).searchInDatabase(n, db, keyword, options);
function maybe(m, fallback) {
  return (n, ...args) => {
    const d = driverOf(n);
    const fn = d[m];
    if (typeof fn !== "function") return fallback();
    return fn.call(d, n, ...args);
  };
}
const listSequences = maybe("listSequences", () => Promise.resolve([]));
const createSequence = maybe("createSequence", () => Promise.resolve({ ok: false, error: "当前驱动不支持序列" }));
const dropSequence = maybe("dropSequence", () => Promise.resolve({ ok: false, error: "当前驱动不支持序列" }));
const listTriggers = maybe("listTriggers", () => Promise.resolve([]));
const setTriggerEnabled = maybe("setTriggerEnabled", () => Promise.resolve({ ok: false, error: "当前驱动不支持触发器开关" }));
const dropTrigger = maybe("dropTrigger", () => Promise.resolve({ ok: false, error: "当前驱动不支持删除触发器" }));
const listMaterializedViews = maybe("listMaterializedViews", () => Promise.resolve([]));
const refreshMaterializedView = maybe("refreshMaterializedView", () => Promise.resolve({ ok: false, error: "当前驱动不支持物化视图刷新" }));
const dropMaterializedView = maybe("dropMaterializedView", () => Promise.resolve({ ok: false, error: "当前驱动不支持删除物化视图" }));
const listSynonyms = maybe("listSynonyms", () => Promise.resolve([]));
const listPartitions = maybe("listPartitions", () => Promise.resolve([]));
const listSessions = (n) => {
  const d = driverOf(n);
  return d.listSessions ? d.listSessions(n) : Promise.resolve([]);
};
const killSession = (n, sessionId) => {
  const d = driverOf(n);
  return d.killSession ? d.killSession(n, sessionId) : Promise.resolve({ ok: false, error: "当前驱动不支持杀会话" });
};
const NOT_IMPLEMENTED = (op) => Promise.resolve({ ok: false, error: `当前驱动不支持${op}` });
const serverStats = (n) => {
  const d = driverOf(n);
  return d.serverStats ? d.serverStats(n) : Promise.resolve({ variables: [], status: [] });
};
const listUsers = (n, db) => {
  const d = driverOf(n);
  return d.listUsers ? d.listUsers(n, db) : Promise.resolve([]);
};
const createUser = (n, opts) => {
  const d = driverOf(n);
  return d.createUser ? d.createUser(n, opts) : NOT_IMPLEMENTED("创建账号");
};
const dropUser = (n, user, host) => {
  const d = driverOf(n);
  return d.dropUser ? d.dropUser(n, user, host) : NOT_IMPLEMENTED("删除账号");
};
const setUserPassword = (n, user, password, host) => {
  const d = driverOf(n);
  return d.setUserPassword ? d.setUserPassword(n, user, password, host) : NOT_IMPLEMENTED("修改密码");
};
const setUserLocked = (n, user, locked, host) => {
  const d = driverOf(n);
  return d.setUserLocked ? d.setUserLocked(n, user, locked, host) : NOT_IMPLEMENTED("锁定 / 解锁账号");
};
const listUserGrants = (n, user, host) => {
  const d = driverOf(n);
  return d.listUserGrants ? d.listUserGrants(n, user, host) : Promise.resolve([]);
};
const grantPrivileges = (n, change) => {
  const d = driverOf(n);
  return d.grantPrivileges ? d.grantPrivileges(n, change) : NOT_IMPLEMENTED("授权");
};
const revokePrivileges = (n, change) => {
  const d = driverOf(n);
  return d.revokePrivileges ? d.revokePrivileges(n, change) : NOT_IMPLEMENTED("撤权");
};
const getObjectDDL = (n, db, kind, objName) => {
  const d = driverOf(n);
  if (!d.getObjectDDL) throw new Error("当前驱动不支持通用 DDL 反查");
  return d.getObjectDDL(n, db, kind, objName);
};
async function closeAll() {
  await Promise.all([
    closeAllMysql(),
    closeAllMariaDb(),
    closeAllPostgres(),
    closeAllSqlite(),
    closeAllMssql(),
    closeAllMongo(),
    closeAllRedis(),
    closeAllOracle(),
    closeAllClickHouse(),
    closeAllCassandra(),
    closeAllElasticsearch(),
    closeAllSnowflake(),
    closeAllTunnels()
  ]);
  connDriver.clear();
}
const DIRNAME = "userdata";
const SECRET_FILE = ".secret";
function userDataDir() {
  let root;
  if (electron.app.isPackaged) {
    root = electron.app.getPath("userData");
  } else {
    root = process.cwd();
  }
  const dir = path.join(root, DIRNAME);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}
async function readJSON(filename, fallback) {
  const file = path.join(userDataDir(), filename);
  try {
    const text = await fs$1.readFile(file, "utf-8");
    if (!text.trim()) return fallback;
    return JSON.parse(text);
  } catch (e) {
    if ((e == null ? void 0 : e.code) === "ENOENT") return fallback;
    console.error(`[storage] read ${filename} failed:`, (e == null ? void 0 : e.message) ?? e);
    return fallback;
  }
}
async function writeJSON(filename, data) {
  const file = path.join(userDataDir(), filename);
  const tmp = file + ".tmp";
  await fs$1.writeFile(tmp, JSON.stringify(data, null, 2), "utf-8");
  await fs$1.rename(tmp, file);
}
let cachedKey = null;
function loadOrCreateLocalKey() {
  if (cachedKey) return cachedKey;
  const file = path.join(userDataDir(), SECRET_FILE);
  let saltAndKey;
  if (fs.existsSync(file)) {
    try {
      saltAndKey = fs.readFileSync(file);
      if (saltAndKey.length < 64) throw new Error("密钥文件长度不足");
    } catch (e) {
      try {
        fs.renameSync(file, file + ".broken");
      } catch {
      }
      saltAndKey = generateAndPersistSecret(file);
    }
  } else {
    saltAndKey = generateAndPersistSecret(file);
  }
  const salt = saltAndKey.subarray(0, 32);
  const raw = saltAndKey.subarray(32, 64);
  const id = `${os.hostname()}|${os.userInfo().username}`;
  cachedKey = crypto.createHmac("sha256", salt).update(id).update(raw).digest();
  return cachedKey;
}
function generateAndPersistSecret(file) {
  const buf = Buffer.concat([crypto.randomBytes(32), crypto.randomBytes(32)]);
  fs.writeFileSync(file, buf, { mode: 384 });
  try {
    fs.chmodSync(file, 384);
  } catch {
  }
  return buf;
}
function aesEncrypt(plaintext) {
  const key = loadOrCreateLocalKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return "aes:" + Buffer.concat([iv, tag, enc]).toString("base64");
}
function aesDecrypt(stored) {
  try {
    const key = loadOrCreateLocalKey();
    const buf = Buffer.from(stored.slice(4), "base64");
    if (buf.length < 12 + 16 + 1) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ct = buf.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
    return dec.toString("utf-8");
  } catch {
    return null;
  }
}
function encryptText(text) {
  if (!text) return "";
  try {
    if (electron.safeStorage.isEncryptionAvailable()) {
      return "enc:" + electron.safeStorage.encryptString(text).toString("base64");
    }
  } catch {
  }
  return aesEncrypt(text);
}
function decryptText(stored) {
  if (!stored) return "";
  if (stored.startsWith("enc:")) {
    try {
      if (!electron.safeStorage.isEncryptionAvailable()) return "";
      return electron.safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
    } catch {
      return "";
    }
  }
  if (stored.startsWith("aes:")) {
    return aesDecrypt(stored) ?? "";
  }
  if (stored.startsWith("b64:")) {
    try {
      return Buffer.from(stored.slice(4), "base64").toString("utf-8");
    } catch {
      return "";
    }
  }
  return stored;
}
function transformList(list, direction, fields) {
  const fn = direction === "encrypt" ? encryptText : decryptText;
  return list.map((item) => {
    const next = JSON.parse(JSON.stringify(item ?? {}));
    for (const path2 of fields) {
      const parts = path2.split(".");
      let cur = next;
      for (let i = 0; i < parts.length - 1; i++) {
        if (cur == null || typeof cur !== "object") {
          cur = null;
          break;
        }
        cur = cur[parts[i]];
      }
      const last = parts[parts.length - 1];
      if (cur && typeof cur === "object" && typeof cur[last] === "string" && cur[last]) {
        cur[last] = fn(cur[last]);
      }
    }
    return next;
  });
}
function getUserDataDir() {
  return userDataDir();
}
const isDev = !!process.env.VITE_DEV_SERVER_URL;
const allowedExportDirs = /* @__PURE__ */ new Set();
const exportStreams = /* @__PURE__ */ new Map();
function sanitizeExportFilename(filename) {
  const cleaned = String(filename || "export").replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").replace(/[. ]+$/g, "").slice(0, 180);
  const safe = cleaned || "export";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe) ? `_${safe}` : safe;
}
function resolveExportTarget(directory, filename) {
  const dir = path.resolve(directory);
  if (!allowedExportDirs.has(dir)) {
    throw new Error("导出目录未经过用户选择授权");
  }
  const safeName = sanitizeExportFilename(filename);
  const filePath = path.resolve(dir, safeName);
  const rel = path.relative(dir, filePath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("导出文件路径越界");
  }
  return { dir, filePath };
}
function writeStreamChunk(stream, chunk) {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (err) => err ? reject(err) : resolve());
  });
}
function toFileBuffer(data) {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.from(data);
  if (data && typeof data === "object" && Array.isArray(data.data)) {
    return Buffer.from(data.data);
  }
  throw new Error("不支持的写入数据类型");
}
function registerIpc() {
  electron.ipcMain.handle("db:test", async (_e, cfg) => testConnection(cfg));
  electron.ipcMain.handle("db:open", async (_e, cfg) => openConnection(cfg));
  electron.ipcMain.handle("db:close", async (_e, name) => {
    await closeConnection(name);
    return { ok: true };
  });
  electron.ipcMain.handle("db:listDatabases", async (_e, name) => listDatabases(name));
  electron.ipcMain.handle("db:listTables", async (_e, name, dbName) => listTables(name, dbName));
  electron.ipcMain.handle("db:listViews", async (_e, name, dbName) => listViews(name, dbName));
  electron.ipcMain.handle("db:listFunctions", async (_e, name, dbName) => listFunctions(name, dbName));
  electron.ipcMain.handle("db:getTableColumns", async (_e, name, dbName, table) => getTableColumns(name, dbName, table));
  electron.ipcMain.handle("db:getTableIndexes", async (_e, name, dbName, table) => getTableIndexes(name, dbName, table));
  electron.ipcMain.handle("db:getTableForeignKeys", async (_e, name, dbName, table) => getTableForeignKeys(name, dbName, table));
  electron.ipcMain.handle("db:getTableData", async (_e, name, dbName, table, page, pageSize) => getTableData(name, dbName, table, page, pageSize));
  electron.ipcMain.handle("db:getAllTableData", async (_e, name, dbName, table) => getAllTableData(name, dbName, table));
  electron.ipcMain.handle("db:execute", async (_e, name, sql2, dbName) => executeSQL(name, sql2, dbName));
  electron.ipcMain.handle("db:executeScript", async (_e, name, sql2, dbName) => executeSqlScript(name, sql2, dbName));
  electron.ipcMain.handle("db:executeCancellable", async (_e, name, sql2, dbName, queryId) => executeCancellable(name, sql2, dbName, queryId));
  electron.ipcMain.handle("db:cancelQuery", async (_e, name, queryId) => cancelQuery(name, queryId));
  electron.ipcMain.handle("db:getCreateTableDDL", async (_e, name, dbName, table) => getCreateTableDDL(name, dbName, table));
  electron.ipcMain.handle("db:createDatabase", async (_e, name, dbName, charset, collation) => createDatabase(name, dbName, charset, collation));
  electron.ipcMain.handle("db:dropDatabase", async (_e, name, dbName) => dropDatabase(name, dbName));
  electron.ipcMain.handle("db:dropTable", async (_e, name, dbName, table) => dropTable(name, dbName, table));
  electron.ipcMain.handle("db:truncateTable", async (_e, name, dbName, table) => truncateTable(name, dbName, table));
  electron.ipcMain.handle("db:dumpDatabase", async (_e, name, dbName, options) => dumpDatabase(name, dbName, options));
  electron.ipcMain.handle("db:bulkInsert", async (_e, name, dbName, table, columns, rows, mode) => bulkInsert(name, dbName, table, columns, rows, mode));
  electron.ipcMain.handle("db:updateRow", async (_e, name, dbName, table, pkCols, pkVals, changes) => updateRow(name, dbName, table, pkCols, pkVals, changes));
  electron.ipcMain.handle("db:deleteRows", async (_e, name, dbName, table, pkCols, pkValsList) => deleteRows(name, dbName, table, pkCols, pkValsList));
  electron.ipcMain.handle("db:insertRow", async (_e, name, dbName, table, row) => insertRow(name, dbName, table, row));
  electron.ipcMain.handle("db:alterDatabase", async (_e, name, dbName, charset, collation) => alterDatabase(name, dbName, charset, collation));
  electron.ipcMain.handle("db:duplicateTable", async (_e, name, dbName, src, dst, withData) => duplicateTable(name, dbName, src, dst, withData));
  electron.ipcMain.handle("db:renameTable", async (_e, name, dbName, oldName, newName) => renameTable(name, dbName, oldName, newName));
  electron.ipcMain.handle("db:maintainTable", async (_e, name, dbName, table, op) => maintainTable(name, dbName, table, op));
  electron.ipcMain.handle("db:searchInDatabase", async (_e, name, dbName, keyword, options) => searchInDatabase(name, dbName, keyword, options));
  electron.ipcMain.handle("db:listSequences", async (_e, name, dbName) => listSequences(name, dbName));
  electron.ipcMain.handle("db:createSequence", async (_e, name, dbName, seq, opts) => createSequence(name, dbName, seq, opts));
  electron.ipcMain.handle("db:dropSequence", async (_e, name, dbName, seq) => dropSequence(name, dbName, seq));
  electron.ipcMain.handle("db:listTriggers", async (_e, name, dbName, table) => listTriggers(name, dbName, table));
  electron.ipcMain.handle("db:setTriggerEnabled", async (_e, name, dbName, trg, enabled) => setTriggerEnabled(name, dbName, trg, enabled));
  electron.ipcMain.handle("db:dropTrigger", async (_e, name, dbName, trg) => dropTrigger(name, dbName, trg));
  electron.ipcMain.handle("db:listMaterializedViews", async (_e, name, dbName) => listMaterializedViews(name, dbName));
  electron.ipcMain.handle("db:refreshMaterializedView", async (_e, name, dbName, mv, method) => refreshMaterializedView(name, dbName, mv, method));
  electron.ipcMain.handle("db:dropMaterializedView", async (_e, name, dbName, mv) => dropMaterializedView(name, dbName, mv));
  electron.ipcMain.handle("db:listSynonyms", async (_e, name, dbName) => listSynonyms(name, dbName));
  electron.ipcMain.handle("db:listPartitions", async (_e, name, dbName, table) => listPartitions(name, dbName, table));
  electron.ipcMain.handle("db:listSessions", async (_e, name) => listSessions(name));
  electron.ipcMain.handle("db:killSession", async (_e, name, sessionId) => killSession(name, sessionId));
  electron.ipcMain.handle("db:getObjectDDL", async (_e, name, dbName, kind, objName) => getObjectDDL(name, dbName, kind, objName));
  electron.ipcMain.handle("db:serverStats", async (_e, name) => serverStats(name));
  electron.ipcMain.handle("db:listUsers", async (_e, name, dbName) => listUsers(name, dbName));
  electron.ipcMain.handle("db:createUser", async (_e, name, opts) => createUser(name, opts));
  electron.ipcMain.handle("db:dropUser", async (_e, name, user, host) => dropUser(name, user, host));
  electron.ipcMain.handle("db:setUserPassword", async (_e, name, user, password, host) => setUserPassword(name, user, password, host));
  electron.ipcMain.handle("db:setUserLocked", async (_e, name, user, locked, host) => setUserLocked(name, user, locked, host));
  electron.ipcMain.handle("db:listUserGrants", async (_e, name, user, host) => listUserGrants(name, user, host));
  electron.ipcMain.handle("db:grantPrivileges", async (_e, name, change) => grantPrivileges(name, change));
  electron.ipcMain.handle("db:revokePrivileges", async (_e, name, change) => revokePrivileges(name, change));
  const FILES = {
    settings: { file: "settings.json" },
    queries: { file: "queries.json" },
    preferences: { file: "preferences.json" }
  };
  electron.ipcMain.handle("storage:read", async (_e, key) => {
    const conf = FILES[key];
    if (!conf) throw new Error(`unknown storage key: ${key}`);
    return readJSON(conf.file, null);
  });
  electron.ipcMain.handle("storage:write", async (_e, key, data) => {
    const conf = FILES[key];
    if (!conf) throw new Error(`unknown storage key: ${key}`);
    await writeJSON(conf.file, data);
    return { ok: true };
  });
  electron.ipcMain.handle("storage:readConnections", async () => {
    const list = await readJSON("connections.json", []);
    return transformList(
      list ?? [],
      "decrypt",
      ["password", "ssh.password", "ssh.privateKey", "ssh.passphrase", "ssl.key"]
    );
  });
  electron.ipcMain.handle("storage:writeConnections", async (_e, list) => {
    const safe = transformList(
      list ?? [],
      "encrypt",
      ["password", "ssh.password", "ssh.privateKey", "ssh.passphrase", "ssl.key"]
    );
    await writeJSON("connections.json", safe);
    return { ok: true };
  });
  electron.ipcMain.handle("storage:userDataPath", async () => getUserDataDir());
  electron.ipcMain.handle("file:chooseExportDirectory", async (event) => {
    const win = electron.BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: "选择导出文件夹",
      properties: ["openDirectory", "createDirectory"]
    };
    const r = win ? await electron.dialog.showOpenDialog(win, options) : await electron.dialog.showOpenDialog(options);
    if (r.canceled || r.filePaths.length === 0) return null;
    const dir = path.resolve(r.filePaths[0]);
    allowedExportDirs.add(dir);
    return dir;
  });
  electron.ipcMain.handle("file:writeExportFile", async (_event, directory, filename, data) => {
    const { dir, filePath } = resolveExportTarget(directory, filename);
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(filePath, toFileBuffer(data));
    return { ok: true, path: filePath };
  });
  electron.ipcMain.handle("file:startExportFile", async (_event, directory, filename) => {
    const { dir, filePath } = resolveExportTarget(directory, filename);
    await fs.promises.mkdir(dir, { recursive: true });
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const stream = fs.createWriteStream(filePath, { flags: "w" });
    exportStreams.set(id, { stream, filePath });
    return { id, path: filePath };
  });
  electron.ipcMain.handle("file:appendExportFile", async (_event, id, chunk) => {
    const entry = exportStreams.get(id);
    if (!entry) throw new Error("导出文件流不存在或已关闭");
    await writeStreamChunk(entry.stream, toFileBuffer(chunk));
    return { ok: true };
  });
  electron.ipcMain.handle("file:finishExportFile", async (_event, id) => {
    const entry = exportStreams.get(id);
    if (!entry) return { ok: true };
    exportStreams.delete(id);
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      entry.stream.once("error", onError);
      entry.stream.end(() => {
        entry.stream.off("error", onError);
        resolve();
      });
    });
    return { ok: true, path: entry.filePath };
  });
  electron.ipcMain.handle("file:abortExportFile", async (_event, id) => {
    const entry = exportStreams.get(id);
    if (!entry) return { ok: true };
    exportStreams.delete(id);
    entry.stream.destroy();
    try {
      await fs.promises.unlink(entry.filePath);
    } catch {
    }
    return { ok: true };
  });
}
function createWindow() {
  const win = new electron.BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: "Navicat Premium 16",
    backgroundColor: "#f3f5f8",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  electron.Menu.setApplicationMenu(null);
  win.once("ready-to-show", () => win.show());
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
    win.webContents.openDevTools({ mode: "detach" });
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}
electron.app.whenReady().then(() => {
  registerIpc();
  createWindow();
  electron.app.on("activate", () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
electron.app.on("window-all-closed", async () => {
  await closeAll();
  if (process.platform !== "darwin") electron.app.quit();
});
electron.app.on("before-quit", async () => {
  await closeAll();
});
