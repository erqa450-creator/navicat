/**
 * 各种格式的导出器。
 * 浏览器端可生成的：CSV / TXT / HTML / SQL / XML / JSON / XLSX (SheetJS)
 * 简易支持：XLS（退化为 XLSX）、DBF（简化 dBase III 写入）
 * 不支持：MDB / ACCDB / Paradox（需要原生驱动）
 */

import * as XLSX from 'xlsx';
import type { MockColumn, MockTable, MockDatabase } from '../data/mockConnections';

export type ExportFormat =
  | 'dbf' | 'txt' | 'csv' | 'html' | 'xls' | 'xlsx'
  | 'sql' | 'xml' | 'json' | 'accdb';

export interface ExportFormatInfo {
  key: ExportFormat;
  label: string;
  ext: string;
  /** 是否可在浏览器端生成 */
  supported: boolean;
  note?: string;
}

export const EXPORT_FORMATS: ExportFormatInfo[] = [
  { key: 'dbf', label: 'DBase 文件 (*.dbf)', ext: 'dbf', supported: true, note: 'dBase III 兼容（基础类型）' },
  { key: 'txt', label: '文本文件 (*.txt)', ext: 'txt', supported: true, note: '制表符分隔' },
  { key: 'csv', label: 'CSV 文件 (*.csv)', ext: 'csv', supported: true, note: '带 BOM 的 UTF-8' },
  { key: 'html', label: 'HTML 文件 (*.htm; *.html)', ext: 'html', supported: true },
  { key: 'xls', label: 'Excel 数据表 (*.xls)', ext: 'xls', supported: true, note: '由 SheetJS 写为兼容格式' },
  { key: 'xlsx', label: 'Excel 文件 (2007 或更高版本) (*.xlsx)', ext: 'xlsx', supported: true },
  { key: 'sql', label: 'SQL 脚本文件 (*.sql)', ext: 'sql', supported: true },
  { key: 'xml', label: 'XML 文件 (*.xml)', ext: 'xml', supported: true },
  { key: 'json', label: 'JSON 文件 (*.json)', ext: 'json', supported: true },
  { key: 'accdb', label: 'MS Access 2007 数据库 (*.accdb)', ext: 'accdb', supported: false, note: '需要 ACE 驱动，浏览器端无法生成' }
];

export const IMPORT_FORMATS: ExportFormatInfo[] = [
  { key: 'dbf', label: 'DBase 文件 (*.dbf)', ext: 'dbf', supported: true },
  { key: 'paradox' as ExportFormat, label: 'Paradox 文件 (*.db)', ext: 'db', supported: false, note: '需要 BDE 驱动' },
  { key: 'txt', label: '文本文件 (*.txt)', ext: 'txt', supported: true },
  { key: 'csv', label: 'CSV 文件 (*.csv)', ext: 'csv', supported: true },
  { key: 'xlsx', label: 'Excel 文件 (*.xls; *.xlsx)', ext: 'xlsx', supported: true },
  { key: 'xml', label: 'XML 文件 (*.xml)', ext: 'xml', supported: true },
  { key: 'json', label: 'JSON 文件 (*.json)', ext: 'json', supported: true },
  { key: 'accdb', label: 'MS Access 数据库 (*.mdb; *.accdb)', ext: 'accdb', supported: false, note: '需要 ACE 驱动' },
  { key: 'odbc' as ExportFormat, label: 'ODBC', ext: '', supported: false, note: '需要配置 DSN' }
];

// ============ 通用工具 ============

export function downloadBlob(content: BlobPart, filename: string, mime: string) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const csvEscape = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
};

const xmlEscape = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
};

const sqlEscape = (v: unknown): string => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
};

const htmlEscape = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
};

// ============ 单表导出 ============

export interface ExportOptions {
  /** 是否包含列标题（CSV/TXT/HTML） */
  includeHeader?: boolean;
  /** 文本分隔符 (TXT) */
  textDelimiter?: string;
  /** 是否包含 BOM */
  includeBOM?: boolean;
  /** SQL 是否包含建表语句 */
  sqlIncludeStructure?: boolean;
  /** SQL 是否包含数据 */
  sqlIncludeData?: boolean;
}

export function exportTableData(
  table: MockTable,
  format: ExportFormat,
  opts: ExportOptions = {},
  databaseName = ''
): { filename: string; mime: string } {
  const filename = `${table.name}.${EXPORT_FORMATS.find((f) => f.key === format)?.ext ?? format}`;
  const includeHeader = opts.includeHeader !== false;
  const includeBOM = opts.includeBOM !== false;
  const cols = table.columns.map((c) => c.name);
  const rows = table.data;

  switch (format) {
    case 'csv': {
      const lines: string[] = [];
      if (includeHeader) lines.push(cols.map(csvEscape).join(','));
      rows.forEach((r) => lines.push(cols.map((c) => csvEscape(r[c])).join(',')));
      const out = (includeBOM ? '\ufeff' : '') + lines.join('\r\n');
      downloadBlob(out, filename, 'text/csv;charset=utf-8');
      return { filename, mime: 'text/csv' };
    }
    case 'txt': {
      const sep = opts.textDelimiter ?? '\t';
      const lines: string[] = [];
      if (includeHeader) lines.push(cols.join(sep));
      rows.forEach((r) => lines.push(cols.map((c) => String(r[c] ?? '')).join(sep)));
      const out = (includeBOM ? '\ufeff' : '') + lines.join('\r\n');
      downloadBlob(out, filename, 'text/plain;charset=utf-8');
      return { filename, mime: 'text/plain' };
    }
    case 'json': {
      const data = rows.map((r) => {
        const o: Record<string, unknown> = {};
        cols.forEach((c) => (o[c] = r[c] ?? null));
        return o;
      });
      downloadBlob(JSON.stringify(data, null, 2), filename, 'application/json');
      return { filename, mime: 'application/json' };
    }
    case 'xml': {
      const lines: string[] = [];
      lines.push('<?xml version="1.0" encoding="UTF-8"?>');
      lines.push(`<RECORDS>`);
      rows.forEach((r) => {
        lines.push(`  <RECORD>`);
        cols.forEach((c) => lines.push(`    <${c}>${xmlEscape(r[c])}</${c}>`));
        lines.push(`  </RECORD>`);
      });
      lines.push(`</RECORDS>`);
      downloadBlob(lines.join('\n'), filename, 'application/xml');
      return { filename, mime: 'application/xml' };
    }
    case 'html': {
      const lines: string[] = [];
      lines.push('<!DOCTYPE html>');
      lines.push(`<html><head><meta charset="UTF-8"><title>${table.name}</title>`);
      lines.push(`<style>body{font-family:sans-serif;font-size:12px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 8px;text-align:left}th{background:#eef}</style>`);
      lines.push(`</head><body><h2>${htmlEscape(databaseName ? `${databaseName}.` : '')}${htmlEscape(table.name)}</h2>`);
      lines.push('<table>');
      if (includeHeader) {
        lines.push('<thead><tr>' + cols.map((c) => `<th>${htmlEscape(c)}</th>`).join('') + '</tr></thead>');
      }
      lines.push('<tbody>');
      rows.forEach((r) => {
        lines.push('<tr>' + cols.map((c) => `<td>${htmlEscape(r[c])}</td>`).join('') + '</tr>');
      });
      lines.push('</tbody></table></body></html>');
      downloadBlob(lines.join('\n'), filename, 'text/html;charset=utf-8');
      return { filename, mime: 'text/html' };
    }
    case 'sql': {
      const incStruct = opts.sqlIncludeStructure !== false;
      const incData = opts.sqlIncludeData !== false;
      const out = generateTableSQL(table, { includeStructure: incStruct, includeData: incData, databaseName });
      downloadBlob(out, filename, 'text/plain;charset=utf-8');
      return { filename, mime: 'text/plain' };
    }
    case 'xlsx':
    case 'xls': {
      const wb = XLSX.utils.book_new();
      const aoa: unknown[][] = [];
      if (includeHeader) aoa.push(cols);
      rows.forEach((r) => aoa.push(cols.map((c) => r[c] ?? null)));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      XLSX.utils.book_append_sheet(wb, ws, table.name.slice(0, 31));
      const buf = XLSX.write(wb, { bookType: format, type: 'array' });
      downloadBlob(new Blob([buf]), filename,
        format === 'xlsx'
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/vnd.ms-excel');
      return { filename, mime: 'application/octet-stream' };
    }
    case 'dbf': {
      const buf = writeDBF(table.columns, rows);
      downloadBlob(new Blob([buf as BlobPart]), filename, 'application/x-dbf');
      return { filename, mime: 'application/x-dbf' };
    }
    case 'accdb': {
      throw new Error('MS Access 格式需要 ACE 驱动，浏览器端无法生成');
    }
    default:
      throw new Error(`不支持的格式: ${format}`);
  }
}

// ============ 生成单表 SQL ============

export function generateTableDDL(table: MockTable, databaseName = ''): string {
  const lines: string[] = [];
  const fqn = databaseName ? `\`${databaseName}\`.\`${table.name}\`` : `\`${table.name}\``;
  lines.push(`-- ----------------------------`);
  lines.push(`-- Table structure for ${table.name}`);
  lines.push(`-- ----------------------------`);
  lines.push(`DROP TABLE IF EXISTS ${fqn};`);
  lines.push(`CREATE TABLE ${fqn} (`);
  const colLines = table.columns.map((c) => {
    const parts: string[] = [`  \`${c.name}\``, c.type.toUpperCase()];
    if (!c.nullable) parts.push('NOT NULL');
    if (c.comment) parts.push(`COMMENT '${c.comment.replace(/'/g, "''")}'`);
    return parts.join(' ');
  });
  const pks = table.columns.filter((c) => c.pk).map((c) => `\`${c.name}\``);
  if (pks.length) colLines.push(`  PRIMARY KEY (${pks.join(', ')})`);
  lines.push(colLines.join(',\n'));
  lines.push(`) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`);
  return lines.join('\n');
}

export function generateTableSQL(
  table: MockTable,
  opts: { includeStructure?: boolean; includeData?: boolean; databaseName?: string }
): string {
  const lines: string[] = [];
  const fqn = opts.databaseName ? `\`${opts.databaseName}\`.\`${table.name}\`` : `\`${table.name}\``;
  if (opts.includeStructure !== false) {
    lines.push(generateTableDDL(table, opts.databaseName));
    lines.push('');
  }
  if (opts.includeData !== false && table.data.length) {
    lines.push(`-- ----------------------------`);
    lines.push(`-- Records of ${table.name}`);
    lines.push(`-- ----------------------------`);
    lines.push(`BEGIN;`);
    const cols = table.columns.map((c) => `\`${c.name}\``).join(', ');
    table.data.forEach((row) => {
      const vals = table.columns.map((c) => sqlEscape(row[c.name]));
      lines.push(`INSERT INTO ${fqn} (${cols}) VALUES (${vals.join(', ')});`);
    });
    lines.push(`COMMIT;`);
  }
  return lines.join('\n');
}

// ============ 整库 DDL ============

export function generateDatabaseDDL(db: MockDatabase): string {
  const lines: string[] = [];
  lines.push(`/*`);
  lines.push(` * Database DDL Export`);
  lines.push(` * Database: ${db.name}`);
  lines.push(` * Generated: ${new Date().toISOString()}`);
  lines.push(` */`);
  lines.push('');
  lines.push(`SET NAMES utf8mb4;`);
  lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
  lines.push('');
  lines.push(`CREATE DATABASE IF NOT EXISTS \`${db.name}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  lines.push(`USE \`${db.name}\`;`);
  lines.push('');

  db.tables.forEach((t) => {
    lines.push(generateTableDDL(t));
    lines.push('');
  });

  if (db.views.length) {
    db.views.forEach((v) => {
      lines.push(`-- ----------------------------`);
      lines.push(`-- View structure for ${v}`);
      lines.push(`-- ----------------------------`);
      lines.push(`DROP VIEW IF EXISTS \`${v}\`;`);
      lines.push(`CREATE VIEW \`${v}\` AS SELECT 1 AS placeholder;`);
      lines.push('');
    });
  }

  if (db.functions.length || db.procedures.length) {
    [...db.functions.map((n) => ({ n, kind: 'FUNCTION' })), ...db.procedures.map((n) => ({ n, kind: 'PROCEDURE' }))].forEach((f) => {
      lines.push(`-- ----------------------------`);
      lines.push(`-- ${f.kind} structure for ${f.n}`);
      lines.push(`-- ----------------------------`);
      lines.push(`DROP ${f.kind} IF EXISTS \`${f.n}\`;`);
      lines.push(`DELIMITER //`);
      lines.push(`CREATE ${f.kind} \`${f.n}\`() ${f.kind === 'FUNCTION' ? 'RETURNS INT ' : ''}BEGIN\n  -- body\nEND //`);
      lines.push(`DELIMITER ;`);
      lines.push('');
    });
  }

  lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
  return lines.join('\n');
}

export function generateDatabaseFullDump(db: MockDatabase): string {
  const lines: string[] = [];
  lines.push(`/*`);
  lines.push(` * Full Database Dump`);
  lines.push(` * Database: ${db.name}`);
  lines.push(` * Generated: ${new Date().toISOString()}`);
  lines.push(` */`);
  lines.push('');
  lines.push(`SET NAMES utf8mb4;`);
  lines.push(`SET FOREIGN_KEY_CHECKS = 0;`);
  lines.push('');
  lines.push(`CREATE DATABASE IF NOT EXISTS \`${db.name}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  lines.push(`USE \`${db.name}\`;`);
  lines.push('');

  db.tables.forEach((t) => {
    lines.push(generateTableSQL(t, { includeStructure: true, includeData: true }));
    lines.push('');
  });

  lines.push(`SET FOREIGN_KEY_CHECKS = 1;`);
  return lines.join('\n');
}

// ============ DBF (dBase III) 简易写入 ============
// 仅支持 C (Character) / N (Numeric) / D (Date) / L (Logical) 字段
function writeDBF(columns: MockColumn[], rows: Record<string, unknown>[]): Uint8Array {
  // 字段定义
  const fields = columns.map((c) => {
    const upperType = c.type.toUpperCase();
    let dbType = 'C';
    let length = 50;
    let decimals = 0;
    if (/INT|BIGINT|TINYINT|SMALLINT|MEDIUMINT/.test(upperType)) {
      dbType = 'N'; length = 18; decimals = 0;
    } else if (/DECIMAL|FLOAT|DOUBLE|NUMERIC/.test(upperType)) {
      dbType = 'N'; length = 18; decimals = 4;
    } else if (/DATE/.test(upperType) && !/DATETIME/.test(upperType)) {
      dbType = 'D'; length = 8; decimals = 0;
    } else if (/BOOL/.test(upperType)) {
      dbType = 'L'; length = 1; decimals = 0;
    } else {
      const m = upperType.match(/\((\d+)\)/);
      length = m ? Math.min(254, Math.max(1, Number(m[1]))) : 100;
    }
    // 字段名最长 10 字节
    return { name: c.name.slice(0, 10), type: dbType, length, decimals };
  });

  const headerLen = 32 + fields.length * 32 + 1;
  const recordLen = 1 + fields.reduce((s, f) => s + f.length, 0);
  const totalLen = headerLen + rows.length * recordLen + 1;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // 文件头
  buf[0] = 0x03; // dBase III without memo
  const now = new Date();
  buf[1] = now.getFullYear() - 1900;
  buf[2] = now.getMonth() + 1;
  buf[3] = now.getDate();
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLen, true);
  view.setUint16(10, recordLen, true);

  // 字段描述
  let offset = 32;
  fields.forEach((f) => {
    const nameBytes = new TextEncoder().encode(f.name);
    for (let i = 0; i < 11; i++) buf[offset + i] = i < nameBytes.length ? nameBytes[i] : 0;
    buf[offset + 11] = f.type.charCodeAt(0);
    buf[offset + 16] = f.length;
    buf[offset + 17] = f.decimals;
    offset += 32;
  });
  buf[offset] = 0x0d; // header terminator

  // 记录
  offset = headerLen;
  rows.forEach((row) => {
    buf[offset] = 0x20; // not deleted
    let p = offset + 1;
    fields.forEach((f, idx) => {
      const v = row[columns[idx].name];
      let str = '';
      if (v === null || v === undefined) {
        str = '';
      } else if (f.type === 'L') {
        str = v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true' ? 'T' : 'F';
      } else if (f.type === 'D') {
        const d = new Date(v as string | number);
        if (!isNaN(d.getTime())) {
          str = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        }
      } else if (f.type === 'N') {
        const n = Number(v);
        str = (isNaN(n) ? '' : n.toFixed(f.decimals)).padStart(f.length, ' ');
      } else {
        str = String(v).replace(/\r?\n/g, ' ').slice(0, f.length).padEnd(f.length, ' ');
      }
      const bytes = new TextEncoder().encode(str.slice(0, f.length));
      for (let i = 0; i < f.length; i++) buf[p + i] = i < bytes.length ? bytes[i] : 0x20;
      p += f.length;
    });
    offset += recordLen;
  });
  buf[totalLen - 1] = 0x1a; // EOF
  return buf;
}

// ============ 导入解析 ============

export async function parseImportFile(file: File, format: string): Promise<{ headers: string[]; rows: Record<string, unknown>[] }> {
  if (format === 'json') {
    const text = await file.text();
    const json = JSON.parse(text);
    if (Array.isArray(json) && json.length) {
      const headers = Array.from(new Set(json.flatMap((r) => (typeof r === 'object' && r ? Object.keys(r) : []))));
      return { headers, rows: json };
    }
    return { headers: [], rows: [] };
  }
  if (format === 'csv' || format === 'txt') {
    const text = await file.text();
    const sep = format === 'txt' ? '\t' : ',';
    return parseDelimited(text, sep);
  }
  if (format === 'xml') {
    const text = await file.text();
    return parseXml(text);
  }
  if (format === 'xlsx' || format === 'xls') {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws);
    const headers = rows.length ? Object.keys(rows[0]) : [];
    return { headers, rows };
  }
  if (format === 'dbf') {
    const buf = new Uint8Array(await file.arrayBuffer());
    return readDBF(buf);
  }
  throw new Error(`不支持的导入格式: ${format}`);
}

function parseDelimited(text: string, sep: string): { headers: string[]; rows: Record<string, unknown>[] } {
  const cleaned = text.replace(/^\ufeff/, '');
  const lines = cleaned.split(/\r?\n/).filter((l) => l.length > 0);
  if (!lines.length) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    if (sep === '\t') return line.split('\t');
    const out: string[] = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === sep) { out.push(cur); cur = ''; }
        else cur += ch;
      }
    }
    out.push(cur);
    return out;
  };

  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const vals = parseLine(l);
    const r: Record<string, unknown> = {};
    headers.forEach((h, i) => (r[h] = vals[i] ?? ''));
    return r;
  });
  return { headers, rows };
}

function parseXml(text: string): { headers: string[]; rows: Record<string, unknown>[] } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const records = Array.from(doc.querySelectorAll('RECORD, record, row, ROW'));
  const rows: Record<string, unknown>[] = records.map((rec) => {
    const r: Record<string, unknown> = {};
    Array.from(rec.children).forEach((child) => (r[child.tagName] = child.textContent ?? ''));
    return r;
  });
  const headers = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  return { headers, rows };
}

function readDBF(buf: Uint8Array): { headers: string[]; rows: Record<string, unknown>[] } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const numRecords = view.getUint32(4, true);
  const headerLen = view.getUint16(8, true);
  const recordLen = view.getUint16(10, true);
  const fields: { name: string; type: string; length: number; decimals: number; offset: number }[] = [];
  let off = 32;
  let dataOff = 1;
  while (off < headerLen - 1 && buf[off] !== 0x0d) {
    const nameBytes = buf.slice(off, off + 11);
    let nameLen = 0;
    while (nameLen < 11 && nameBytes[nameLen] !== 0) nameLen++;
    const name = new TextDecoder().decode(nameBytes.slice(0, nameLen));
    const type = String.fromCharCode(buf[off + 11]);
    const length = buf[off + 16];
    const decimals = buf[off + 17];
    fields.push({ name, type, length, decimals, offset: dataOff });
    dataOff += length;
    off += 32;
  }
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < numRecords; i++) {
    const rOff = headerLen + i * recordLen;
    if (buf[rOff] === 0x2a) continue; // deleted
    const r: Record<string, unknown> = {};
    fields.forEach((f) => {
      const slice = buf.slice(rOff + f.offset, rOff + f.offset + f.length);
      const s = new TextDecoder().decode(slice).trim();
      if (f.type === 'N') r[f.name] = s === '' ? null : Number(s);
      else if (f.type === 'L') r[f.name] = s === 'T' || s === 'Y';
      else r[f.name] = s;
    });
    rows.push(r);
  }
  return { headers: fields.map((f) => f.name), rows };
}
