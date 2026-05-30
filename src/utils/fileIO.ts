/**
 * 浏览器端文件 IO 工具：
 *   - 上传：input[type=file] + FileReader
 *   - 下载：Blob + a[download]
 *   - 解析：CSV / TXT / JSON / XML / Excel (xlsx, xls) / SQL
 *   - 序列化：CSV / TXT / JSON / XML / HTML / SQL INSERT / DBase / Excel
 */

import * as XLSX from 'xlsx';

// ==================== 下载 ====================
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename: string, mime = 'text/plain'): void {
  const needsBom = mime === 'text/csv' || mime === 'text/plain';
  const parts = needsBom ? ['\uFEFF', text] : [text];
  downloadBlob(new Blob(parts, { type: `${mime};charset=utf-8` }), filename);
}

/**
 * 流式下载：把多个文本片段（不连接成一个超长字符串）作为同一个 Blob 写出。
 * 当导出可能上百 MB / GB 时，避免触发字符串长度上限或一次性 GC。
 *
 * @param parts  字符串片段（按顺序拼接）
 * @param filename 下载文件名
 * @param mime  MIME 类型
 * @param withBom 是否前置 UTF-8 BOM（CSV 推荐 true）
 */
export function downloadStreamedText(
  parts: ReadonlyArray<string>,
  filename: string,
  mime = 'text/plain',
  withBom = false
): void {
  const all: BlobPart[] = withBom ? ['\uFEFF', ...parts] : [...parts];
  downloadBlob(new Blob(all, { type: `${mime};charset=utf-8` }), filename);
}

/**
 * 把流式片段累积到一个 Blob：调用方只需 push 字符串，
 * 累积器在内存里持有 BlobPart[]（每个 part 是独立分配的），
 * 比把所有内容拼成一个超大字符串更友好（V8 字符串有 ~512MB 上限，且全量字符串容易触发长 GC pause）。
 */
export interface BlobAccumulator {
  push(part: string): void;
  size(): number;
  /** 直接触发下载并清空 */
  download(filename: string, mime?: string, withBom?: boolean): void;
  /** 转成单个 Blob（不下载，调用方自行处理） */
  toBlob(mime?: string, withBom?: boolean): Blob;
}

export function createBlobAccumulator(): BlobAccumulator {
  const parts: string[] = [];
  let approxSize = 0;
  return {
    push(part) {
      approxSize += part.length;
      parts.push(part);
    },
    size() { return approxSize; },
    download(filename, mime = 'text/plain', withBom = false) {
      const final: BlobPart[] = withBom ? ['\uFEFF', ...parts] : parts.slice();
      downloadBlob(new Blob(final, { type: `${mime};charset=utf-8` }), filename);
      parts.length = 0;
      approxSize = 0;
    },
    toBlob(mime = 'text/plain', withBom = false) {
      const final: BlobPart[] = withBom ? ['\uFEFF', ...parts] : parts.slice();
      return new Blob(final, { type: `${mime};charset=utf-8` });
    }
  };
}

// ==================== 上传 ====================
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export function readFileAsText(file: File, encoding = 'utf-8'): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file, encoding);
  });
}

export function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as ArrayBuffer);
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}

// ==================== CSV 解析 / 序列化 ====================
export function parseCSV(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [];
  let buf = '';
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuote) {
      if (ch === '"' && next === '"') { buf += '"'; i++; continue; }
      if (ch === '"') { inQuote = false; continue; }
      buf += ch;
      continue;
    }
    if (ch === '"') { inQuote = true; continue; }
    if (ch === delimiter) { cur.push(buf); buf = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { cur.push(buf); rows.push(cur); cur = []; buf = ''; continue; }
    buf += ch;
  }
  if (buf.length > 0 || cur.length > 0) {
    cur.push(buf);
    rows.push(cur);
  }
  return rows;
}

export function toCSV(rows: Record<string, unknown>[], options: { includeHeader?: boolean; delimiter?: string } = {}): string {
  const opts = { includeHeader: true, delimiter: ',', ...options };
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const escape = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    if (s.includes(opts.delimiter) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  };
  const lines: string[] = [];
  if (opts.includeHeader) lines.push(cols.map(escape).join(opts.delimiter));
  for (const r of rows) {
    lines.push(cols.map((c) => escape(r[c])).join(opts.delimiter));
  }
  return lines.join('\n');
}

// ============ 流式 CSV 序列化 ============

const CSV_ESCAPE_NEEDED = /[",\n\r\t]/;

function csvEscape(v: unknown, delimiter: string): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // 通过分隔符快速判定，避免每次都走全集合检查
  if (s.includes(delimiter) || CSV_ESCAPE_NEEDED.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/** 一段 CSV 文本写出（仅头），用于流式开头。 */
export function csvHeaderLine(columns: string[], delimiter = ','): string {
  return columns.map((c) => csvEscape(c, delimiter)).join(delimiter) + '\n';
}

/** 一批行序列化成 CSV 文本（不含表头）。 */
export function csvRowsChunk(columns: string[], rows: Record<string, unknown>[], delimiter = ','): string {
  if (rows.length === 0) return '';
  const out: string[] = [];
  for (const r of rows) {
    out.push(columns.map((c) => csvEscape(r[c], delimiter)).join(delimiter));
  }
  return out.join('\n') + '\n';
}

// ==================== Excel (xlsx / xls) ====================

export interface ExcelSheetInfo {
  name: string;
  rowCount: number;
}

export function parseExcelSheets(buffer: ArrayBuffer): ExcelSheetInfo[] {
  const wb = XLSX.read(buffer, { type: 'array' });
  return wb.SheetNames.map((name) => {
    const sheet = wb.Sheets[name];
    const ref = sheet?.['!ref'];
    if (!ref) return { name, rowCount: 0 };
    const range = XLSX.utils.decode_range(ref);
    return { name, rowCount: range.e.r - range.s.r };
  });
}

/**
 * 把 Excel 某个 sheet 解析成行数组。
 * 空单元格变 null；日期保留为 ISO 字符串。
 *
 * @param hasHeader true 时第一行作为列头；false 时自动生成 col_1..col_N，所有行都是数据。
 */
export function parseExcelSheet(
  buffer: ArrayBuffer,
  sheetName?: string,
  hasHeader = true
): { headers: string[]; rows: Record<string, unknown>[] } {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  const targetName = sheetName ?? wb.SheetNames[0];
  const sheet = wb.Sheets[targetName];
  if (!sheet) return { headers: [], rows: [] };

  // 用 array of arrays 模式读，方便处理空单元格和列头
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, blankrows: false, raw: false });
  if (aoa.length === 0) return { headers: [], rows: [] };

  // 列数：取所有行里最大的列数，避免短行丢列
  const colCount = aoa.reduce((m, row) => Math.max(m, (row as unknown[]).length), 0);

  let headers: string[];
  let dataStart: number;
  if (hasHeader) {
    const headerRow = aoa[0] as unknown[];
    headers = Array.from({ length: colCount }, (_, i) => {
      const v = headerRow[i];
      const s = v === null || v === undefined ? '' : String(v).trim();
      return s.length > 0 ? s : `col_${i + 1}`;
    });
    dataStart = 1;
  } else {
    headers = Array.from({ length: colCount }, (_, i) => `col_${i + 1}`);
    dataStart = 0;
  }

  const rows: Record<string, unknown>[] = [];
  for (let i = dataStart; i < aoa.length; i++) {
    const r = aoa[i] as unknown[];
    const obj: Record<string, unknown> = {};
    headers.forEach((h, j) => {
      const v = r[j];
      if (v instanceof Date) {
        obj[h] = v.toISOString().replace('T', ' ').slice(0, 19);
      } else {
        obj[h] = v ?? null;
      }
    });
    rows.push(obj);
  }
  return { headers, rows };
}

// ==================== JSON / XML / HTML / SQL ====================

export function toJSON(rows: Record<string, unknown>[], pretty = true): string {
  return JSON.stringify(rows, null, pretty ? 2 : 0);
}

/** XML 解析（简易，从导出的 <root><row><col>v</col>...</row></root> 还原） */
export function parseXMLRows(text: string): { headers: string[]; rows: Record<string, unknown>[] } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('XML 格式无效');
  }
  const root = doc.documentElement;
  const rowEls = Array.from(root.children);
  if (rowEls.length === 0) return { headers: [], rows: [] };

  const headers = Array.from(rowEls[0].children).map((c) => c.tagName);
  const rows: Record<string, unknown>[] = rowEls.map((rowEl) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h) => {
      const child = rowEl.getElementsByTagName(h)[0];
      obj[h] = child ? child.textContent : null;
    });
    return obj;
  });
  return { headers, rows };
}

export function toXML(rows: Record<string, unknown>[], rootName = 'records', rowName = 'row'): string {
  const escape = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const parts: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', `<${rootName}>`];
  for (const r of rows) {
    parts.push(`  <${rowName}>`);
    for (const [k, v] of Object.entries(r)) {
      parts.push(`    <${k}>${escape(v)}</${k}>`);
    }
    parts.push(`  </${rowName}>`);
  }
  parts.push(`</${rootName}>`);
  return parts.join('\n');
}

export function toHTML(rows: Record<string, unknown>[], title = ''): string {
  if (rows.length === 0) return `<html><body><p>无数据</p></body></html>`;
  const cols = Object.keys(rows[0]);
  const escape = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const head = cols.map((c) => `<th>${escape(c)}</th>`).join('');
  const body = rows.map((r) => `<tr>${cols.map((c) => `<td>${escape(r[c])}</td>`).join('')}</tr>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title || '导出'}</title>
<style>body{font-family:sans-serif;font-size:12px}table{border-collapse:collapse}th,td{border:1px solid #999;padding:4px 8px}th{background:#eee}</style>
</head><body><h3>${title}</h3><table><thead><tr>${head}</tr></thead><tbody>\n${body}\n</tbody></table></body></html>`;
}

export function toInsertSQL(table: string, rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const cols = Object.keys(rows[0]);
  const colList = cols.map((c) => `\`${c}\``).join(',');
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v ? '1' : '0';
    const s = String(v);
    return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\r?\n/g, '\\n')}'`;
  };
  const lines: string[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const values = chunk.map((r) => '(' + cols.map((c) => escape(r[c])).join(',') + ')').join(',\n');
    lines.push(`INSERT INTO \`${table}\` (${colList}) VALUES\n${values};`);
  }
  return lines.join('\n\n');
}

// ============ 流式 INSERT SQL / JSON / XML / HTML ============

function sqlEscapeValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\r?\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/\0/g, '\\0')}'`;
}

/** 一批行 → 多条 INSERT INTO ... VALUES (...),(...); 文本，不再尝试拼整张表。 */
export function insertSqlChunk(
  table: string,
  columns: string[],
  rows: Record<string, unknown>[],
  options: { quote?: '`' | '"'; rowsPerStatement?: number } = {}
): string {
  if (rows.length === 0 || columns.length === 0) return '';
  const q = options.quote ?? '`';
  const per = Math.max(1, options.rowsPerStatement ?? 200);
  const colList = columns.map((c) => `${q}${c}${q}`).join(',');
  const out: string[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const slice = rows.slice(i, i + per);
    const values = slice.map((r) => '(' + columns.map((c) => sqlEscapeValue(r[c])).join(',') + ')').join(',\n');
    out.push(`INSERT INTO ${q}${table}${q} (${colList}) VALUES\n${values};`);
  }
  return out.join('\n') + '\n';
}

/** 流式 JSON 数组：开头 / 中间 / 结尾辅助。 */
export function jsonArrayBegin(): string { return '[\n'; }
export function jsonArrayEnd(): string { return '\n]\n'; }
/** 一批行 → JSON 片段；caller 必须在前导片段后用恰当的逗号粘合。 */
export function jsonRowsChunk(rows: Record<string, unknown>[], leadingComma: boolean): string {
  if (rows.length === 0) return '';
  const text = rows.map((r) => '  ' + JSON.stringify(r)).join(',\n');
  return (leadingComma ? ',\n' : '') + text;
}

const XML_ESCAPE_RE = /[&<>"]/g;
const XML_ESCAPE_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function xmlEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(XML_ESCAPE_RE, (c) => XML_ESCAPE_MAP[c]);
}

export function xmlBegin(rootName = 'records'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${rootName}>\n`;
}
export function xmlEnd(rootName = 'records'): string {
  return `</${rootName}>\n`;
}
export function xmlRowsChunk(rows: Record<string, unknown>[], rowName = 'row'): string {
  if (rows.length === 0) return '';
  const out: string[] = [];
  for (const r of rows) {
    out.push(`  <${rowName}>`);
    for (const [k, v] of Object.entries(r)) {
      out.push(`    <${k}>${xmlEscape(v)}</${k}>`);
    }
    out.push(`  </${rowName}>`);
  }
  return out.join('\n') + '\n';
}

const HTML_ESCAPE_RE = /[&<>"]/g;
const HTML_ESCAPE_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function htmlEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(HTML_ESCAPE_RE, (c) => HTML_ESCAPE_MAP[c]);
}

export function htmlBegin(title: string, columns: string[]): string {
  const head = columns.map((c) => `<th>${htmlEscape(c)}</th>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${htmlEscape(title)}</title>
<style>body{font-family:sans-serif;font-size:12px}table{border-collapse:collapse}th,td{border:1px solid #999;padding:4px 8px}th{background:#eee}</style>
</head><body><h3>${htmlEscape(title)}</h3><table><thead><tr>${head}</tr></thead><tbody>\n`;
}
export function htmlEnd(): string {
  return '</tbody></table></body></html>\n';
}
export function htmlRowsChunk(columns: string[], rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const out: string[] = [];
  for (const r of rows) {
    out.push('<tr>' + columns.map((c) => `<td>${htmlEscape(r[c])}</td>`).join('') + '</tr>');
  }
  return out.join('\n') + '\n';
}

// ==================== 统一入口：根据格式解析任意上传文件 ====================

export type ImportFormat = 'csv' | 'tsv' | 'txt' | 'json' | 'xml' | 'xlsx' | 'sql';

export interface ParseResult {
  /** sheet 列表（仅 Excel 多 sheet 时） */
  sheets?: ExcelSheetInfo[];
  headers: string[];
  rows: Record<string, unknown>[];
  /** SQL 文件原文（用于直接执行而非映射导入） */
  sqlScript?: string;
}

export async function parseImportFile(
  file: File,
  format: ImportFormat,
  options: { encoding?: string; sheetName?: string; delimiter?: string; hasHeader?: boolean } = {}
): Promise<ParseResult> {
  const enc = options.encoding ?? 'utf-8';
  const hasHeader = options.hasHeader !== false; // 默认 true，向后兼容旧调用

  if (format === 'csv' || format === 'tsv' || format === 'txt') {
    const delim = options.delimiter ?? (format === 'tsv' ? '\t' : ',');
    const text = await readFileAsText(file, enc);
    const grid = parseCSV(text, delim);
    if (grid.length === 0) return { headers: [], rows: [] };

    // 列数：所有行里最长的，避免短行丢列
    const colCount = grid.reduce((m, row) => Math.max(m, row.length), 0);

    let headers: string[];
    let dataStart: number;
    if (hasHeader) {
      const headerRow = grid[0];
      headers = Array.from({ length: colCount }, (_, i) => {
        const s = (headerRow[i] ?? '').toString().trim();
        return s.length > 0 ? s : `col_${i + 1}`;
      });
      dataStart = 1;
    } else {
      headers = Array.from({ length: colCount }, (_, i) => `col_${i + 1}`);
      dataStart = 0;
    }

    const rows: Record<string, unknown>[] = [];
    for (let i = dataStart; i < grid.length; i++) {
      const row = grid[i];
      // 跳过完全空行
      if (row.length === 0 || (row.length === 1 && row[0] === '')) continue;
      const obj: Record<string, unknown> = {};
      headers.forEach((h, j) => { obj[h] = row[j] ?? null; });
      rows.push(obj);
    }
    return { headers, rows };
  }

  if (format === 'json') {
    const text = await readFileAsText(file, enc);
    const json = JSON.parse(text);
    if (!Array.isArray(json)) throw new Error('JSON 必须是数组 [{...}, {...}]');
    const arr = json as Record<string, unknown>[];
    // 合并所有对象的 key，保证短对象也能被识别字段
    const headerSet = new Set<string>();
    for (const obj of arr) {
      if (obj && typeof obj === 'object') for (const k of Object.keys(obj)) headerSet.add(k);
    }
    return { headers: Array.from(headerSet), rows: arr };
  }

  if (format === 'xml') {
    const text = await readFileAsText(file, enc);
    const r = parseXMLRows(text);
    return r;
  }

  if (format === 'xlsx') {
    const buf = await readFileAsArrayBuffer(file);
    const sheets = parseExcelSheets(buf);
    const r = parseExcelSheet(buf, options.sheetName, hasHeader);
    return { ...r, sheets };
  }

  if (format === 'sql') {
    const text = await readFileAsText(file, enc);
    return { headers: [], rows: [], sqlScript: text };
  }

  throw new Error(`不支持的格式: ${format}`);
}

export function detectFormatByExt(filename: string): ImportFormat | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.tsv')) return 'tsv';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.xml')) return 'xml';
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) return 'xlsx';
  if (lower.endsWith('.sql')) return 'sql';
  return null;
}


// =============================================================================
// 流式 TXT (制表符分隔的纯文本)
// =============================================================================

/**
 * TXT 与 CSV 的差别：
 *   - 默认 \t 分隔，符合 Navicat / Excel 默认习惯
 *   - 不强制 quote；只在字段里出现分隔符 / 换行 / 双引号时才 quote
 *   - 不输出 UTF-8 BOM（调用方决定，跟 CSV 保持一致）
 */
export function txtHeaderLine(columns: string[], delimiter = '\t', recordSep = '\n'): string {
  return columns.map((c) => csvEscape(c, delimiter)).join(delimiter) + recordSep;
}

export function txtRowsChunk(
  columns: string[],
  rows: Record<string, unknown>[],
  delimiter = '\t',
  recordSep = '\n'
): string {
  if (rows.length === 0) return '';
  const out: string[] = [];
  for (const r of rows) {
    out.push(columns.map((c) => csvEscape(r[c], delimiter)).join(delimiter));
  }
  return out.join(recordSep) + recordSep;
}

// =============================================================================
// Excel (.xls / .xlsx) - 通过 xlsx (SheetJS) 单文件构造
// =============================================================================

/**
 * 累积器：把流式过来的行先聚到一个 array-of-arrays 里，结束时一次性写成 Excel 文件。
 *
 * 为什么不能像 CSV 那样真正流式：
 *   - .xlsx 是 ZIP 包，需要在写入末尾计算 central directory + 表关系；
 *     SheetJS / 浏览器端没有可流式追加的 API。
 *   - .xls (BIFF8) 同理，需要在文件末尾写 EOF + BOF 链。
 *
 * 因此对 Excel 我们仍按"批量收集 → 一次性 write"的策略；为避免 OOM，调用方
 * 需要在导出大表时优先选 CSV / TXT / SQL / JSON，UI 层给出提示。
 */
export interface ExcelAccumulator {
  /** 添加表头（仅一次） */
  setHeader(columns: string[]): void;
  /** 添加一批数据行（顺序与 setHeader 的 columns 对齐） */
  addRows(rows: Record<string, unknown>[]): void;
  /** 已收集行数 */
  size(): number;
  /** 写出 Blob 并触发下载 */
  download(filename: string, format: 'xlsx' | 'xls', sheetName?: string): void;
  /** 转 Blob（不下载） */
  toBlob(format: 'xlsx' | 'xls', sheetName?: string): Blob;
  /** 转字节数组（测试 / 编程使用，无需 Blob 包装） */
  toBytes(format: 'xlsx' | 'xls', sheetName?: string): Uint8Array;
}

export function createExcelAccumulator(): ExcelAccumulator {
  let headers: string[] | null = null;
  const aoa: unknown[][] = [];

  const buildBook = (sheetName?: string): XLSX.WorkBook => {
    const wb = XLSX.utils.book_new();
    const finalAoa: unknown[][] = headers ? [headers, ...aoa] : aoa;
    const ws = XLSX.utils.aoa_to_sheet(finalAoa);
    // sheet 名长度限制 31，且不能含 : \ / ? * [ ]
    const safeName = (sheetName ?? 'Sheet1').replace(/[:\\/?*[\]]/g, '_').slice(0, 31) || 'Sheet1';
    XLSX.utils.book_append_sheet(wb, ws, safeName);
    return wb;
  };

  return {
    setHeader(columns) { headers = [...columns]; },
    addRows(rows) {
      if (rows.length === 0) return;
      const cols = headers ?? Object.keys(rows[0]);
      if (!headers) headers = cols;
      for (const r of rows) {
        aoa.push(cols.map((c) => normalizeCellValue(r[c])));
      }
    },
    size() { return aoa.length; },
    download(filename, format, sheetName) {
      const wb = buildBook(sheetName);
      const buf = XLSX.write(wb, { bookType: format, type: 'array' });
      const mime = format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/vnd.ms-excel';
      downloadBlob(new Blob([buf], { type: mime }), filename);
    },
    toBlob(format, sheetName) {
      const wb = buildBook(sheetName);
      const buf = XLSX.write(wb, { bookType: format, type: 'array' });
      const mime = format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/vnd.ms-excel';
      return new Blob([buf], { type: mime });
    },
    toBytes(format, sheetName) {
      const wb = buildBook(sheetName);
      const buf = XLSX.write(wb, { bookType: format, type: 'array' });
      return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    }
  };
}

/** 把数据库取回的"什么都可能"的值规范化为 Excel 单元格能直接放的值。 */
function normalizeCellValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'bigint') {
    // bigint 超出 Number 范围时退化为字符串
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v.toString();
  }
  if (v instanceof Date) return v;
  // 对象 / 数组 / Buffer：JSON 序列化
  try { return JSON.stringify(v); } catch { return String(v); }
}

// =============================================================================
// DBF (dBase III) 二进制写入 / 读取
// =============================================================================

/** 列定义：name + 推断的类型 */
export interface DbfFieldSpec {
  name: string;
  type: 'C' | 'N' | 'D' | 'L';
  length: number;
  decimals: number;
}

/**
 * 从一批样本行推断 DBase 字段类型和长度。
 *
 * 规则：
 *   - 全 boolean / 0|1 → L (1 字节)
 *   - 全数字 → N (长度按整数 / 小数位拟合，最多 18)
 *   - YYYY-MM-DD / YYYYMMDD 格式 → D (8 字节)
 *   - 其他 → C (取样本里最长的字节数，向上对齐到 1，最大 254)
 *
 * 字段名最长 10 字节 (DBase III 限制)，超出会被截短并去重。
 */
export function inferDbfFields(columns: string[], rows: Record<string, unknown>[]): DbfFieldSpec[] {
  const usedNames = new Set<string>();
  const out: DbfFieldSpec[] = [];

  for (const col of columns) {
    // 字段名规范化：仅允许 ASCII 字母/数字/下划线，最长 10 字节
    let safeName = col.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 10);
    if (!safeName) safeName = `c${out.length + 1}`;
    if (/^\d/.test(safeName)) safeName = '_' + safeName.slice(0, 9);
    // 去重：若重名追加序号
    let final = safeName;
    let n = 1;
    while (usedNames.has(final.toUpperCase())) {
      const tail = String(++n);
      final = safeName.slice(0, Math.max(1, 10 - tail.length)) + tail;
    }
    usedNames.add(final.toUpperCase());

    // 类型推断：扫描全部行（最多 1000 行避免 O(N^2)）
    const sample = rows.length > 1000 ? rows.slice(0, 1000) : rows;
    let allBool = true, anyBool = false;
    let allNum = true, anyNum = false;
    let maxIntPart = 0, maxDec = 0;
    let allDate = true, anyDate = false;
    let maxStrBytes = 1;

    for (const r of sample) {
      const v = r[col];
      if (v === null || v === undefined || v === '') continue;
      // boolean
      if (typeof v === 'boolean'
          || v === 0 || v === 1
          || v === '0' || v === '1'
          || v === 'true' || v === 'false') {
        anyBool = true;
      } else {
        allBool = false;
      }
      // number
      const numStr = String(v).trim();
      if (numStr !== '' && /^-?\d+(\.\d+)?$/.test(numStr)) {
        anyNum = true;
        const dotIdx = numStr.indexOf('.');
        const sign = numStr.startsWith('-') ? 1 : 0;
        if (dotIdx >= 0) {
          maxIntPart = Math.max(maxIntPart, dotIdx - sign);
          maxDec = Math.max(maxDec, numStr.length - dotIdx - 1);
        } else {
          maxIntPart = Math.max(maxIntPart, numStr.length - sign);
        }
      } else {
        allNum = false;
      }
      // date
      const dateStr = String(v).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || /^\d{8}$/.test(dateStr) || v instanceof Date) {
        anyDate = true;
      } else {
        allDate = false;
      }
      // string fallback length（按 UTF-8 字节）
      const bytes = unsafeUtf8Length(stringifyForDbf(v));
      if (bytes > maxStrBytes) maxStrBytes = Math.min(254, bytes);
    }

    let type: DbfFieldSpec['type'] = 'C';
    let length = Math.min(254, Math.max(1, maxStrBytes));
    let decimals = 0;
    if (anyBool && allBool) {
      type = 'L'; length = 1;
    } else if (anyNum && allNum && maxIntPart > 0) {
      type = 'N';
      decimals = Math.min(maxDec, 6);
      // length = 整数位 + 小数位 + 1 (符号位) + 1 (小数点)
      length = Math.min(18, Math.max(1, maxIntPart + decimals + (decimals > 0 ? 1 : 0) + 1));
    } else if (anyDate && allDate) {
      type = 'D'; length = 8;
    }
    out.push({ name: final, type, length, decimals });
  }
  return out;
}

/** UTF-8 字节长度（不分配中间数组） */
function unsafeUtf8Length(s: string): number {
  let len = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) len += 1;
    else if (c < 0x800) len += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { len += 4; i++; } // surrogate pair
    else len += 3;
  }
  return len;
}

/** 把任意值转成可写入 DBase 字符字段的字符串：
 *  Buffer/Uint8Array → 0xHEX；对象/数组 → JSON；其他 → String() */
function stringifyForDbf(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  // Node Buffer
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(v)) {
    return '0x' + (v as Buffer).toString('hex').toUpperCase();
  }
  if (v instanceof Uint8Array) {
    let hex = '';
    for (let i = 0; i < v.length; i++) {
      const b = v[i].toString(16).padStart(2, '0');
      hex += b;
    }
    return '0x' + hex.toUpperCase();
  }
  // 对象 / 数组 → JSON；失败则 String()
  try { return JSON.stringify(v); } catch { return String(v); }
}

/**
 * 按推断字段写入 DBF (dBase III without memo)。
 *
 * 编码：DBase III 严格说是 ASCII / OEM；我们这里直接写 UTF-8 字节，并在 LDID
 * 写 0x00 (no language) - 用 OEM 编辑器打开非 ASCII 字段会乱码，但用现代工具
 * (LibreOffice Base / dbf-utils / arcgis 都按 UTF-8 / Latin1 灵活解读)。
 *
 * @param columns 列名（顺序就是 DBF 写入顺序）
 * @param rows    数据行
 * @param fields  可选：自定义字段类型；不传则自动推断
 */
export function writeDBF(
  columns: string[],
  rows: Record<string, unknown>[],
  fields?: DbfFieldSpec[]
): Uint8Array {
  const specs = fields ?? inferDbfFields(columns, rows);
  if (specs.length === 0) {
    // 至少一列才能成为合法 DBF
    throw new Error('DBF 至少需要一列');
  }

  const headerLen = 32 + specs.length * 32 + 1;
  const recordLen = 1 + specs.reduce((s, f) => s + f.length, 0);
  const totalLen = headerLen + rows.length * recordLen + 1;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);

  // ===== 文件头 (32 字节) =====
  buf[0] = 0x03; // dBase III without memo
  const now = new Date();
  buf[1] = now.getFullYear() - 1900;
  buf[2] = now.getMonth() + 1;
  buf[3] = now.getDate();
  view.setUint32(4, rows.length, true); // 记录数（小端）
  view.setUint16(8, headerLen, true);   // header 长度
  view.setUint16(10, recordLen, true);  // record 长度
  // bytes 12-31: reserved，留 0；LDID 在 byte 29，留 0 表示未指定

  // ===== 字段描述 (每字段 32 字节) =====
  let offset = 32;
  const enc = new TextEncoder();
  for (const f of specs) {
    const nameBytes = enc.encode(f.name);
    for (let i = 0; i < 11; i++) buf[offset + i] = i < nameBytes.length ? nameBytes[i] : 0;
    buf[offset + 11] = f.type.charCodeAt(0);
    buf[offset + 16] = f.length;
    buf[offset + 17] = f.decimals;
    offset += 32;
  }
  buf[offset] = 0x0d; // header terminator

  // ===== 记录区 =====
  offset = headerLen;
  for (const row of rows) {
    buf[offset] = 0x20; // not deleted
    let p = offset + 1;
    for (let fi = 0; fi < specs.length; fi++) {
      const f = specs[fi];
      const v = row[columns[fi]];
      let cell: string;
      if (v === null || v === undefined) {
        cell = '';
      } else if (f.type === 'L') {
        const truthy = v === true || v === 1 || v === '1'
          || (typeof v === 'string' && v.toLowerCase() === 'true');
        cell = truthy ? 'T' : 'F';
      } else if (f.type === 'D') {
        if (v instanceof Date) {
          cell = `${v.getFullYear()}${String(v.getMonth() + 1).padStart(2, '0')}${String(v.getDate()).padStart(2, '0')}`;
        } else {
          const s = String(v).trim();
          // YYYY-MM-DD → YYYYMMDD
          const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
          if (m) cell = `${m[1]}${m[2]}${m[3]}`;
          else if (/^\d{8}$/.test(s)) cell = s;
          else cell = '        '; // 8 个空格 = 缺失
        }
      } else if (f.type === 'N') {
        const n = Number(v);
        if (Number.isFinite(n)) {
          cell = f.decimals > 0 ? n.toFixed(f.decimals) : Math.trunc(n).toString();
        } else {
          cell = '';
        }
        // 数字字段右对齐
        cell = cell.length > f.length ? cell.slice(0, f.length) : cell.padStart(f.length, ' ');
      } else {
        // C: 字符字段，UTF-8 字节，不足右补空格，超长截断
        const raw = stringifyForDbf(v).replace(/\r?\n/g, ' ');
        const bytes = enc.encode(raw);
        if (bytes.length > f.length) {
          // 直接按字节截断（可能截断到字符中间，但对 DBase 来说就是字节级写入）
          for (let i = 0; i < f.length; i++) buf[p + i] = bytes[i];
          p += f.length;
          continue;
        }
        for (let i = 0; i < bytes.length; i++) buf[p + i] = bytes[i];
        for (let i = bytes.length; i < f.length; i++) buf[p + i] = 0x20;
        p += f.length;
        continue;
      }
      // L/D/N 字段：UTF-8 字节填充
      const cellBytes = enc.encode(cell);
      const pad = (f.type === 'C') ? 0x20 : 0x20; // 都用空格填充
      for (let i = 0; i < f.length; i++) {
        buf[p + i] = i < cellBytes.length ? cellBytes[i] : pad;
      }
      p += f.length;
    }
    offset += recordLen;
  }
  buf[totalLen - 1] = 0x1a; // EOF marker
  return buf;
}

/** 从 DBF 字节流读出表头 + 行 */
export function readDBF(buf: Uint8Array): { fields: DbfFieldSpec[]; rows: Record<string, unknown>[] } {
  if (buf.length < 32) throw new Error('DBF 文件过小');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const numRecords = view.getUint32(4, true);
  const headerLen = view.getUint16(8, true);
  const recordLen = view.getUint16(10, true);

  const dec = new TextDecoder('utf-8', { fatal: false });
  const fields: (DbfFieldSpec & { offset: number })[] = [];
  let off = 32;
  let dataOff = 1;
  while (off < headerLen - 1 && buf[off] !== 0x0d) {
    let nameLen = 0;
    while (nameLen < 11 && buf[off + nameLen] !== 0) nameLen++;
    const name = dec.decode(buf.slice(off, off + nameLen));
    const type = String.fromCharCode(buf[off + 11]) as DbfFieldSpec['type'];
    const length = buf[off + 16];
    const decimals = buf[off + 17];
    fields.push({ name, type, length, decimals, offset: dataOff });
    dataOff += length;
    off += 32;
  }

  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < numRecords; i++) {
    const rOff = headerLen + i * recordLen;
    if (rOff + recordLen > buf.length) break;
    if (buf[rOff] === 0x2a) continue; // deleted
    const r: Record<string, unknown> = {};
    for (const f of fields) {
      const slice = buf.slice(rOff + f.offset, rOff + f.offset + f.length);
      const s = dec.decode(slice).replace(/\u0000+$/g, '').trim();
      if (f.type === 'N') {
        r[f.name] = s === '' ? null : Number(s);
      } else if (f.type === 'L') {
        r[f.name] = s === 'T' || s === 't' || s === 'Y' || s === 'y' ? true
                  : s === 'F' || s === 'f' || s === 'N' || s === 'n' ? false
                  : null;
      } else if (f.type === 'D') {
        // YYYYMMDD → YYYY-MM-DD
        if (/^\d{8}$/.test(s)) {
          r[f.name] = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
        } else {
          r[f.name] = s || null;
        }
      } else {
        r[f.name] = s;
      }
    }
    rows.push(r);
  }
  return {
    fields: fields.map(({ name, type, length, decimals }) => ({ name, type, length, decimals })),
    rows
  };
}

// =============================================================================
// 导出格式注册表（给 ExportWizardDialog 用）
// =============================================================================

export type ExportFormat =
  | 'dbf' | 'txt' | 'csv' | 'html' | 'xls' | 'xlsx'
  | 'sql' | 'xml' | 'json' | 'accdb';

export interface ExportFormatInfo {
  key: ExportFormat;
  label: string;
  ext: string;
  /** 是否能在浏览器端生成 */
  supported: boolean;
  /** 是否是流式（CSV/TXT/SQL/JSON/XML/HTML） vs 一次性 (XLS/XLSX/DBF) */
  streaming: boolean;
  /** 是否二进制（DBF/XLS/XLSX） */
  binary: boolean;
  mime: string;
  desc: string;
  note?: string;
}

export const EXPORT_FORMAT_LIST: ExportFormatInfo[] = [
  { key: 'dbf',  label: 'DBase 文件 (*.dbf)',                            ext: 'dbf',  supported: true,  streaming: false, binary: true,  mime: 'application/x-dbf',                                                                desc: 'dBase III 兼容（C/N/D/L 类型）' },
  { key: 'txt',  label: '文本文件 (*.txt)',                               ext: 'txt',  supported: true,  streaming: true,  binary: false, mime: 'text/plain',                                                                       desc: '制表符分隔，UTF-8' },
  { key: 'csv',  label: 'CSV 文件 (*.csv)',                               ext: 'csv',  supported: true,  streaming: true,  binary: false, mime: 'text/csv',                                                                         desc: '逗号分隔，带 BOM 的 UTF-8' },
  { key: 'html', label: 'HTML 文件 (*.htm; *.html)',                      ext: 'html', supported: true,  streaming: true,  binary: false, mime: 'text/html',                                                                        desc: '可打印的网页表格' },
  { key: 'xls',  label: 'Excel 数据表 (*.xls)',                           ext: 'xls',  supported: true,  streaming: false, binary: true,  mime: 'application/vnd.ms-excel',                                                         desc: '兼容 Excel 97-2003' },
  { key: 'xlsx', label: 'Excel 文件 (2007 或更高版本) (*.xlsx)',           ext: 'xlsx', supported: true,  streaming: false, binary: true,  mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',                desc: 'OOXML 工作表' },
  { key: 'sql',  label: 'SQL 脚本文件 (*.sql)',                           ext: 'sql',  supported: true,  streaming: true,  binary: false, mime: 'application/sql',                                                                  desc: 'INSERT 语句，可选含建表' },
  { key: 'xml',  label: 'XML 文件 (*.xml)',                               ext: 'xml',  supported: true,  streaming: true,  binary: false, mime: 'application/xml',                                                                  desc: '<row><col>v</col></row> 形式' },
  { key: 'json', label: 'JSON 文件 (*.json)',                             ext: 'json', supported: true,  streaming: true,  binary: false, mime: 'application/json',                                                                 desc: '对象数组，UTF-8' },
  { key: 'accdb',label: 'MS Access 2007 数据库 (*.accdb)',                ext: 'accdb',supported: false, streaming: false, binary: true,  mime: 'application/vnd.ms-access',                                                        desc: '需要 Microsoft ACE 驱动；浏览器端无法直接生成', note: '请改用 SQL 脚本导出后在 Access 里运行；或使用 ODBC / mdb-tools 转换' }
];

export function findExportFormat(key: ExportFormat | string | undefined): ExportFormatInfo | undefined {
  return EXPORT_FORMAT_LIST.find((f) => f.key === key);
}
