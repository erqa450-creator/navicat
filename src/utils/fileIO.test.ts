import { describe, it, expect } from 'vitest';
import {
  parseCSV, toCSV,
  csvHeaderLine, csvRowsChunk,
  insertSqlChunk,
  jsonArrayBegin, jsonArrayEnd, jsonRowsChunk,
  xmlBegin, xmlEnd, xmlRowsChunk,
  detectFormatByExt,
  parseXMLRows
} from './fileIO';

describe('parseCSV', () => {
  it('parses a simple CSV', () => {
    const grid = parseCSV('a,b,c\n1,2,3\n4,5,6');
    expect(grid).toEqual([['a', 'b', 'c'], ['1', '2', '3'], ['4', '5', '6']]);
  });

  it('handles quoted fields with commas and quotes', () => {
    const grid = parseCSV('a,b\n"x,y","he said ""hi"""');
    expect(grid).toEqual([['a', 'b'], ['x,y', 'he said "hi"']]);
  });

  it('supports tab separator', () => {
    const grid = parseCSV('a\tb\n1\t2', '\t');
    expect(grid).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('toCSV', () => {
  it('emits header and rows with delimiter', () => {
    const csv = toCSV([{ a: 1, b: 'x' }, { a: 2, b: 'y' }]);
    expect(csv).toBe('a,b\n1,x\n2,y');
  });

  it('quotes fields containing the delimiter or quotes', () => {
    const csv = toCSV([{ a: 'a,b' }, { a: 'has"quote' }]);
    expect(csv).toBe('a\n"a,b"\n"has""quote"');
  });

  it('skips header when includeHeader=false', () => {
    expect(toCSV([{ a: 1 }], { includeHeader: false })).toBe('1');
  });
});

describe('streaming serializers', () => {
  it('csvHeaderLine + csvRowsChunk round-trip via parseCSV', () => {
    const cols = ['a', 'b'];
    const rows = [{ a: 1, b: 'x' }, { a: 2, b: 'y' }];
    const out = csvHeaderLine(cols) + csvRowsChunk(cols, rows);
    const grid = parseCSV(out);
    expect(grid[0]).toEqual(['a', 'b']);
    expect(grid[1]).toEqual(['1', 'x']);
    expect(grid[2]).toEqual(['2', 'y']);
  });

  it('insertSqlChunk emits expected MySQL-style INSERTs', () => {
    const cols = ['id', 'name'];
    const rows = [{ id: 1, name: "O'Brien" }, { id: 2, name: 'Tom' }];
    const sql = insertSqlChunk('users', cols, rows, { quote: '`', rowsPerStatement: 200 });
    expect(sql.startsWith('INSERT INTO `users` (`id`,`name`) VALUES')).toBe(true);
    // Ensure single quote is escaped
    expect(sql).toContain("'O''Brien'");
    // Numbers stay unquoted
    expect(sql).toContain('(1,');
    expect(sql).toContain('(2,');
  });

  it('insertSqlChunk handles NULL', () => {
    const sql = insertSqlChunk('t', ['v'], [{ v: null }], { quote: '`' });
    expect(sql).toContain('(NULL)');
  });

  it('insertSqlChunk respects rowsPerStatement to split big batches', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ a: i }));
    const sql = insertSqlChunk('t', ['a'], rows, { quote: '`', rowsPerStatement: 2 });
    // 5 rows / 2 per stmt = 3 INSERTs
    expect(sql.match(/INSERT INTO/g)?.length).toBe(3);
  });

  it('jsonRowsChunk handles leading comma logic', () => {
    const a = jsonRowsChunk([{ x: 1 }], false);
    const b = jsonRowsChunk([{ x: 2 }], true);
    const full = jsonArrayBegin() + a + b + jsonArrayEnd();
    const parsed = JSON.parse(full);
    expect(parsed).toEqual([{ x: 1 }, { x: 2 }]);
  });

  it('xmlBegin/end + xmlRowsChunk produce valid XML structure', () => {
    const xml = xmlBegin('records') + xmlRowsChunk([{ a: 'x', b: 'y' }], 'row') + xmlEnd('records');
    expect(xml).toContain('<?xml version="1.0"');
    expect(xml).toContain('<records>');
    expect(xml).toContain('<row>');
    expect(xml).toContain('<a>x</a>');
    expect(xml).toContain('<b>y</b>');
    expect(xml).toContain('</records>');
  });

  it('xmlRowsChunk escapes special chars', () => {
    const xml = xmlRowsChunk([{ v: '<a&b>"c"' }], 'row');
    expect(xml).toContain('&lt;a&amp;b&gt;&quot;c&quot;');
  });
});

describe('detectFormatByExt', () => {
  it('maps common extensions', () => {
    expect(detectFormatByExt('a.csv')).toBe('csv');
    expect(detectFormatByExt('a.JSON')).toBe('json');
    expect(detectFormatByExt('a.xlsx')).toBe('xlsx');
    expect(detectFormatByExt('a.xls')).toBe('xlsx');
    expect(detectFormatByExt('a.sql')).toBe('sql');
    expect(detectFormatByExt('readme.md')).toBe(null);
  });
});

describe('parseXMLRows', () => {
  it('parses Navicat-style XML output', () => {
    const xml = `<?xml version="1.0"?><records>
      <row><a>1</a><b>x</b></row>
      <row><a>2</a><b>y</b></row>
    </records>`;
    const r = parseXMLRows(xml);
    expect(r.headers).toEqual(['a', 'b']);
    expect(r.rows).toEqual([
      { a: '1', b: 'x' },
      { a: '2', b: 'y' }
    ]);
  });

  it('rejects malformed XML', () => {
    expect(() => parseXMLRows('not <xml')).toThrow();
  });
});


// =============================================================================
// 新增导出器测试：TXT / DBF / Excel / 格式注册表
// =============================================================================

import {
  txtHeaderLine, txtRowsChunk,
  writeDBF, readDBF, inferDbfFields,
  createExcelAccumulator,
  EXPORT_FORMAT_LIST, findExportFormat
} from './fileIO';
import * as XLSX from 'xlsx';

describe('TXT streaming serializer', () => {
  it('writes tab-separated header + rows by default', () => {
    const cols = ['a', 'b'];
    const rows = [{ a: 1, b: 'x' }, { a: 2, b: 'y' }];
    const out = txtHeaderLine(cols) + txtRowsChunk(cols, rows);
    expect(out).toBe('a\tb\n1\tx\n2\ty\n');
  });

  it('respects custom delimiter and recordSep', () => {
    const cols = ['x', 'y'];
    const out = txtHeaderLine(cols, '|', '\r\n') + txtRowsChunk(cols, [{ x: 'a', y: 'b' }], '|', '\r\n');
    expect(out).toBe('x|y\r\na|b\r\n');
  });

  it('quotes fields with the delimiter inside', () => {
    const out = txtRowsChunk(['v'], [{ v: 'a\tb' }]);
    // \t inside the value gets the field quoted
    expect(out).toContain('"a\tb"');
  });

  it('escapes embedded newline + quote', () => {
    const out = txtRowsChunk(['v'], [{ v: 'line1\nline"2' }]);
    expect(out).toContain('"line1\nline""2"');
  });
});

describe('DBF writer / reader', () => {
  it('round-trips simple character + numeric + boolean + date data', () => {
    const cols = ['name', 'age', 'active', 'birth'];
    const rows = [
      { name: 'Alice', age: 30, active: true,  birth: '1995-01-15' },
      { name: 'Bob',   age: 25, active: false, birth: '2000-06-30' },
      { name: '王二', age: 40, active: true,  birth: '1985-12-01' }
    ];
    const fields = inferDbfFields(cols, rows);
    expect(fields.find((f) => f.name === 'NAME' || f.name === 'name')?.type).toBe('C');
    expect(fields.find((f) => f.name.toLowerCase() === 'age')?.type).toBe('N');
    expect(fields.find((f) => f.name.toLowerCase() === 'active')?.type).toBe('L');
    expect(fields.find((f) => f.name.toLowerCase() === 'birth')?.type).toBe('D');

    const buf = writeDBF(cols, rows, fields);
    expect(buf[0]).toBe(0x03); // dBase III header marker
    expect(buf[buf.length - 1]).toBe(0x1a); // EOF marker

    const back = readDBF(buf);
    expect(back.rows.length).toBe(3);
    // name 字段（推断时统一保留原大小写）
    const nameField = back.fields[0].name;
    expect(back.rows[0][nameField]).toBe('Alice');
    expect(back.rows[1][nameField]).toBe('Bob');
    // 数值
    const ageField = back.fields[1].name;
    expect(back.rows[0][ageField]).toBe(30);
    // boolean
    const activeField = back.fields[2].name;
    expect(back.rows[0][activeField]).toBe(true);
    expect(back.rows[1][activeField]).toBe(false);
    // 日期：YYYYMMDD → YYYY-MM-DD
    const birthField = back.fields[3].name;
    expect(back.rows[0][birthField]).toBe('1995-01-15');
  });

  it('truncates very long character fields rather than crashing', () => {
    const longText = 'x'.repeat(500);
    const cols = ['t'];
    const rows = [{ t: longText }];
    const buf = writeDBF(cols, rows);
    const back = readDBF(buf);
    expect(typeof back.rows[0][back.fields[0].name]).toBe('string');
    // DBF 字符字段最长 254
    expect(String(back.rows[0][back.fields[0].name]).length).toBeLessThanOrEqual(254);
  });

  it('inferDbfFields normalizes invalid identifier names', () => {
    const fields = inferDbfFields(['用户 ID'], [{ '用户 ID': 1 }]);
    // 中文 / 空格 → '_'，10 字节限制
    expect(fields[0].name.length).toBeLessThanOrEqual(10);
    // 不应包含空格 / 中文
    expect(/^[A-Za-z0-9_]+$/.test(fields[0].name)).toBe(true);
  });

  it('inferDbfFields deduplicates colliding names', () => {
    const fields = inferDbfFields(['User Name', 'user_name'], [{ 'User Name': 'a', user_name: 'b' }]);
    expect(fields.length).toBe(2);
    expect(new Set(fields.map((f) => f.name.toUpperCase())).size).toBe(2);
  });

  it('writeDBF rejects empty column list', () => {
    expect(() => writeDBF([], [])).toThrow();
  });

  it('handles all-null column gracefully (writes empty character field)', () => {
    const buf = writeDBF(['v'], [{ v: null }, { v: null }]);
    const back = readDBF(buf);
    expect(back.rows.length).toBe(2);
  });

  it('serializes Buffer / Uint8Array as 0xHEX in character fields', () => {
    const cols = ['name', 'data'];
    const rows = [{ name: 'a', data: Buffer.from([0xde, 0xad, 0xbe, 0xef]) }];
    const buf = writeDBF(cols, rows);
    const back = readDBF(buf);
    const dataField = back.fields.find((f) => f.name.toUpperCase() === 'DATA')!;
    expect(String(back.rows[0][dataField.name])).toContain('0xDEADBEEF');
  });

  it('serializes objects / arrays as JSON in character fields', () => {
    const cols = ['name', 'meta'];
    const rows = [{ name: 'a', meta: { k: 1, arr: [1, 2] } }];
    const buf = writeDBF(cols, rows);
    const back = readDBF(buf);
    const metaField = back.fields.find((f) => f.name.toUpperCase() === 'META')!;
    expect(String(back.rows[0][metaField.name])).toContain('"k":1');
  });
});

describe('Excel accumulator', () => {
  it('produces a parseable xlsx blob', () => {
    const acc = createExcelAccumulator();
    acc.setHeader(['id', 'name']);
    acc.addRows([{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]);
    expect(acc.size()).toBe(2);

    const ab = acc.toBytes('xlsx', 'Users');
    const wb = XLSX.read(ab, { type: 'array' });
    expect(wb.SheetNames).toContain('Users');
    const ws = wb.Sheets['Users'];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
    expect(aoa[0]).toEqual(['id', 'name']);
    expect(aoa[1]).toEqual([1, 'Alice']);
    expect(aoa[2]).toEqual([2, 'Bob']);
  });

  it('produces a parseable xls blob', () => {
    const acc = createExcelAccumulator();
    acc.setHeader(['k', 'v']);
    acc.addRows([{ k: 'pi', v: 3.14 }]);
    const ab = acc.toBytes('xls', 'Data');
    const wb = XLSX.read(ab, { type: 'array' });
    expect(wb.SheetNames.length).toBeGreaterThan(0);
  });

  it('sanitizes invalid sheet name characters', () => {
    const acc = createExcelAccumulator();
    acc.addRows([{ a: 1 }]);
    const ab = acc.toBytes('xlsx', 'a/b\\c?d*e[f]g');
    const wb = XLSX.read(ab, { type: 'array' });
    // 应当仍然是合法 sheet 名（无 / \ ? * [ ]）
    expect(wb.SheetNames[0]).not.toMatch(/[:\\/?*[\]]/);
    expect(wb.SheetNames[0].length).toBeLessThanOrEqual(31);
  });

  it('keeps Date values as native Date in cell', () => {
    const acc = createExcelAccumulator();
    const d = new Date('2024-06-01T00:00:00Z');
    acc.addRows([{ ts: d }]);
    const ab = acc.toBytes('xlsx', 'T');
    const wb = XLSX.read(ab, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    // 第一行第一列应当是日期或 ISO 字符串
    const cell = ws['A1'];
    expect(cell).toBeDefined();
    expect(cell.v).toBeDefined();
  });

  it('toBlob still produces a Blob with correct mime', () => {
    const acc = createExcelAccumulator();
    acc.addRows([{ a: 1 }]);
    const blob = acc.toBlob('xlsx', 'X');
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toContain('officedocument.spreadsheetml');
  });
});

describe('EXPORT_FORMAT_LIST registry', () => {
  it('contains all 10 formats from the screenshot', () => {
    const keys = EXPORT_FORMAT_LIST.map((f) => f.key);
    expect(keys).toEqual(['dbf', 'txt', 'csv', 'html', 'xls', 'xlsx', 'sql', 'xml', 'json', 'accdb']);
  });

  it('marks accdb as unsupported and binary', () => {
    const f = findExportFormat('accdb')!;
    expect(f.supported).toBe(false);
    expect(f.binary).toBe(true);
    expect(f.note).toBeDefined();
  });

  it('marks all text formats as streaming', () => {
    for (const k of ['txt', 'csv', 'sql', 'xml', 'json', 'html'] as const) {
      const f = findExportFormat(k)!;
      expect(f.streaming, `${k} should be streaming`).toBe(true);
      expect(f.binary, `${k} should not be binary`).toBe(false);
    }
  });

  it('marks excel/dbf as binary non-streaming', () => {
    for (const k of ['xls', 'xlsx', 'dbf'] as const) {
      const f = findExportFormat(k)!;
      expect(f.binary, `${k} should be binary`).toBe(true);
      expect(f.streaming, `${k} should not be streaming`).toBe(false);
    }
  });

  it('every supported format has a non-empty mime + ext', () => {
    for (const f of EXPORT_FORMAT_LIST) {
      if (!f.supported) continue;
      expect(f.mime, `${f.key} mime`).toBeTruthy();
      expect(f.ext, `${f.key} ext`).toBeTruthy();
    }
  });
});
