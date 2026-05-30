import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Input, Select, Checkbox, Tooltip, message, Modal, Spin } from 'antd';
import {
  SaveOutlined,
  PlusOutlined,
  SwapRightOutlined,
  DeleteOutlined,
  KeyOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  LoadingOutlined,
  DatabaseOutlined,
  TableOutlined as TableIcon,
  ReloadOutlined
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import {
  executeSQL,
  getTableColumns,
  getTableIndexes,
  getTableForeignKeys
} from '../../services/dbService';
import type { RemoteColumn, RemoteIndex, RemoteForeignKey } from '../../services/dbService';

// =====================================================================
// 类型定义
// =====================================================================

interface FieldRow {
  /** 行内 React key，仅前端使用 */
  key: number;
  /** 原始字段名（如果是已存在字段）；为 null 表示新增行 */
  origName: string | null;
  name: string;
  type: string;
  len: string;
  scale: string;
  notnull: boolean;
  virtual: boolean;
  pk: boolean;
  /** 自动递增 */
  autoIncrement: boolean;
  /** 无符号（仅数值类型有意义） */
  unsigned: boolean;
  /** 填充零（仅数值类型有意义） */
  zerofill: boolean;
  defaultValue: string;
  charset: string;
  collation: string;
  comment: string;
}

interface IndexRow {
  /** 行内 React key */
  key: number;
  origName: string | null;
  name: string;
  /** BTREE / HASH / FULLTEXT / SPATIAL */
  type: string;
  /** 涉及的字段（逗号分隔字符串展示，编辑） */
  columns: string;
  unique: boolean;
  method: string;
  comment: string;
}

interface FKRow {
  key: number;
  origName: string | null;
  name: string;
  columns: string;
  refTable: string;
  refColumns: string;
  onUpdate: string;
  onDelete: string;
}

// =====================================================================
// 常量与工具函数
// =====================================================================

const TYPES = [
  'int', 'bigint', 'smallint', 'tinyint',
  'varchar', 'char', 'text', 'longtext', 'mediumtext',
  'datetime', 'timestamp', 'date', 'time',
  'decimal', 'float', 'double', 'boolean', 'json', 'blob', 'longblob'
];
const TYPE_NEEDS_LEN = new Set(['varchar', 'char', 'binary', 'varbinary', 'decimal', 'numeric', 'float', 'double']);
const TYPE_NEEDS_SCALE = new Set(['decimal', 'numeric', 'float', 'double']);
const NUMERIC_TYPES = new Set(['int', 'bigint', 'smallint', 'tinyint', 'mediumint', 'decimal', 'numeric', 'float', 'double', 'real', 'bit']);

const CHARSETS = [
  { value: '' }, { value: 'utf8mb4' }, { value: 'utf8' }, { value: 'latin1' }, { value: 'gbk' }, { value: 'binary' }
];
const COLLATIONS = [
  { value: '' }, { value: 'utf8mb4_unicode_ci' }, { value: 'utf8mb4_general_ci' }, { value: 'utf8mb4_bin' }, { value: 'utf8_general_ci' }, { value: 'latin1_swedish_ci' }
];
const INDEX_TYPES = [
  { value: 'BTREE' }, { value: 'HASH' }, { value: 'FULLTEXT' }, { value: 'SPATIAL' }
];
const FK_ACTIONS = [
  { value: 'NO ACTION' },
  { value: 'CASCADE' },
  { value: 'SET NULL' },
  { value: 'RESTRICT' },
  { value: 'SET DEFAULT' }
];

function backtick(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`';
}

function escapeStr(v: string): string {
  return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

function isNumericType(t: string): boolean {
  return NUMERIC_TYPES.has(t.toLowerCase());
}

/** 把单行字段定义渲染为 SQL 列定义片段（不含字段名前的列名）。 */
function fieldDefSQL(f: FieldRow): string {
  let typeStr = f.type;
  const needLen = TYPE_NEEDS_LEN.has(f.type.toLowerCase());
  const needScale = TYPE_NEEDS_SCALE.has(f.type.toLowerCase());
  if (needLen && f.len.trim()) {
    if (needScale && f.scale.trim() && f.scale.trim() !== '0') {
      typeStr += `(${f.len.trim()},${f.scale.trim()})`;
    } else {
      typeStr += `(${f.len.trim()})`;
    }
  }

  const parts: string[] = [typeStr];
  if (isNumericType(f.type)) {
    if (f.unsigned) parts.push('UNSIGNED');
    if (f.zerofill) parts.push('ZEROFILL');
  }
  const isCharType = /^(var)?char|text|enum|set/.test(f.type.toLowerCase());
  if (isCharType) {
    if (f.charset) parts.push(`CHARACTER SET ${f.charset}`);
    if (f.collation) parts.push(`COLLATE ${f.collation}`);
  }
  parts.push(f.notnull ? 'NOT NULL' : 'NULL');

  if (f.defaultValue.trim()) {
    const dv = f.defaultValue.trim();
    if (/^(NULL|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NOW\(\))$/i.test(dv)) {
      parts.push(`DEFAULT ${dv}`);
    } else if (/^-?\d+(\.\d+)?$/.test(dv)) {
      parts.push(`DEFAULT ${dv}`);
    } else if (/^'.*'$/.test(dv)) {
      parts.push(`DEFAULT ${dv}`);
    } else {
      parts.push(`DEFAULT ${escapeStr(dv)}`);
    }
  }

  if (f.autoIncrement) parts.push('AUTO_INCREMENT');

  if (f.comment.trim()) {
    parts.push(`COMMENT ${escapeStr(f.comment.trim())}`);
  }

  return parts.join(' ');
}

function buildCreateTableSQL(
  tableName: string,
  fields: FieldRow[],
  indexes: IndexRow[],
  fks: FKRow[],
  tableComment: string
): string {
  const lines: string[] = [];
  for (const f of fields) {
    if (!f.name.trim()) continue;
    lines.push(`  ${backtick(f.name.trim())} ${fieldDefSQL(f)}`);
  }
  const pks = fields.filter((f) => f.pk && f.name.trim()).map((f) => backtick(f.name.trim()));
  if (pks.length > 0) {
    lines.push(`  PRIMARY KEY (${pks.join(', ')})`);
  }
  // 非主键索引（PRIMARY 已经被上面那行处理了）
  for (const idx of indexes) {
    if (!idx.name.trim() || idx.name.trim().toUpperCase() === 'PRIMARY') continue;
    const cols = idx.columns.split(',').map((c) => c.trim()).filter(Boolean);
    if (cols.length === 0) continue;
    const colSQL = cols.map((c) => backtick(c)).join(', ');
    if ((idx.type || '').toUpperCase() === 'FULLTEXT') {
      lines.push(`  FULLTEXT KEY ${backtick(idx.name.trim())} (${colSQL})`);
    } else if ((idx.type || '').toUpperCase() === 'SPATIAL') {
      lines.push(`  SPATIAL KEY ${backtick(idx.name.trim())} (${colSQL})`);
    } else if (idx.unique) {
      lines.push(`  UNIQUE KEY ${backtick(idx.name.trim())} (${colSQL}) USING ${idx.method || 'BTREE'}`);
    } else {
      lines.push(`  KEY ${backtick(idx.name.trim())} (${colSQL}) USING ${idx.method || 'BTREE'}`);
    }
  }
  // 外键
  for (const fk of fks) {
    if (!fk.refTable.trim() || !fk.columns.trim() || !fk.refColumns.trim()) continue;
    const cols = fk.columns.split(',').map((c) => c.trim()).filter(Boolean);
    const rcols = fk.refColumns.split(',').map((c) => c.trim()).filter(Boolean);
    if (cols.length === 0 || rcols.length === 0) continue;
    const namePart = fk.name.trim() ? `CONSTRAINT ${backtick(fk.name.trim())} ` : '';
    let line = `  ${namePart}FOREIGN KEY (${cols.map((c) => backtick(c)).join(', ')}) REFERENCES ${backtick(fk.refTable.trim())} (${rcols.map((c) => backtick(c)).join(', ')})`;
    if (fk.onDelete) line += ` ON DELETE ${fk.onDelete}`;
    if (fk.onUpdate) line += ` ON UPDATE ${fk.onUpdate}`;
    lines.push(line);
  }
  const tail = tableComment.trim()
    ? ` COMMENT=${escapeStr(tableComment.trim())}`
    : '';
  return `CREATE TABLE ${backtick(tableName)} (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci${tail};`;
}

interface AlterPlan {
  drop: string[];          // DROP COLUMN xxx
  add: string[];           // ADD COLUMN xxx ... [AFTER yyy]
  change: string[];        // CHANGE COLUMN old new ...（含改名）
  modify: string[];        // MODIFY COLUMN xxx ...（不改名）
  pkChange: string | null; // DROP PRIMARY KEY, ADD PRIMARY KEY (...)
  indexOps: string[];      // DROP INDEX / ADD INDEX
  fkOps: string[];         // DROP FOREIGN KEY / ADD CONSTRAINT
  commentChange: string | null;
}

function buildAlterPlan(
  _tableName: string,
  original: FieldRow[],
  current: FieldRow[],
  origIndexes: IndexRow[],
  curIndexes: IndexRow[],
  origFks: FKRow[],
  curFks: FKRow[],
  origComment: string,
  curComment: string
): AlterPlan {
  const plan: AlterPlan = { drop: [], add: [], change: [], modify: [], pkChange: null, indexOps: [], fkOps: [], commentChange: null };

  const origByName = new Map(original.filter((f) => f.origName).map((f) => [f.origName as string, f]));
  const currentByOrig = new Map(current.filter((f) => f.origName).map((f) => [f.origName as string, f]));

  // 1) 删除：原表里有，但当前 currentByOrig 里没有
  for (const o of original) {
    if (o.origName && !currentByOrig.has(o.origName)) {
      plan.drop.push(`DROP COLUMN ${backtick(o.origName)}`);
    }
  }

  // 计算"原始字段在原表中的相对顺序"，用于检测顺序变化
  const origOrderMap = new Map<string, number>();
  original.forEach((o, i) => { if (o.origName) origOrderMap.set(o.origName, i); });

  // 当前快照里"留下来的原始列"按顺序排出来；若与 origOrderMap 中顺序不一致 → 顺序变了
  const keptOrigOrder = current
    .filter((c) => c.origName !== null && origOrderMap.has(c.origName))
    .map((c) => origOrderMap.get(c.origName as string) as number);
  let reordered = false;
  for (let i = 1; i < keptOrigOrder.length; i++) {
    if (keptOrigOrder[i] < keptOrigOrder[i - 1]) { reordered = true; break; }
  }

  // 2) 新增 / 修改：遍历 current
  let prevColName: string | null = null;
  for (const c of current) {
    if (!c.name.trim()) continue;
    const isFirst = prevColName === null;
    const positionClause = isFirst ? ' FIRST' : ` AFTER ${backtick(prevColName as string)}`;

    if (c.origName === null) {
      const def = fieldDefSQL(c);
      plan.add.push(`ADD COLUMN ${backtick(c.name.trim())} ${def}${positionClause}`);
    } else {
      const o = origByName.get(c.origName);
      if (!o) { prevColName = c.name.trim(); continue; }
      const renamed = o.name !== c.name;
      const defChanged = fieldDefSQL(o) !== fieldDefSQL(c);

      let positionChanged = false;
      if (reordered) {
        const idxInCurrent = current.findIndex((x) => x.key === c.key);
        let prevKeptInCurrent: string | null = null;
        for (let i = idxInCurrent - 1; i >= 0; i--) {
          if (current[i].origName) { prevKeptInCurrent = current[i].origName; break; }
        }
        const idxInOrig = original.findIndex((x) => x.origName === c.origName);
        let prevKeptInOrig: string | null = null;
        for (let i = idxInOrig - 1; i >= 0; i--) {
          if (original[i].origName) { prevKeptInOrig = original[i].origName; break; }
        }
        if (prevKeptInCurrent !== prevKeptInOrig) positionChanged = true;
      }

      if (renamed) {
        plan.change.push(
          `CHANGE COLUMN ${backtick(o.origName!)} ${backtick(c.name.trim())} ${fieldDefSQL(c)}${positionChanged ? positionClause : ''}`
        );
      } else if (defChanged || positionChanged) {
        plan.modify.push(
          `MODIFY COLUMN ${backtick(c.name.trim())} ${fieldDefSQL(c)}${positionChanged ? positionClause : ''}`
        );
      }
    }
    prevColName = c.name.trim();
  }

  // 3) 主键变化检测
  const origPks = original.filter((f) => f.pk && f.origName).map((f) => f.name).join(',');
  const curPks = current.filter((f) => f.pk && f.name.trim()).map((f) => f.name.trim()).join(',');
  if (origPks !== curPks) {
    const pieces: string[] = [];
    if (origPks) pieces.push('DROP PRIMARY KEY');
    if (curPks) pieces.push(`ADD PRIMARY KEY (${current.filter((f) => f.pk && f.name.trim()).map((f) => backtick(f.name.trim())).join(', ')})`);
    if (pieces.length) plan.pkChange = pieces.join(', ');
  }

  // 4) 索引变化检测
  const origIdxByName = new Map(origIndexes.filter((i) => i.origName && i.origName !== 'PRIMARY').map((i) => [i.origName as string, i]));
  const curIdxByOrig = new Map(curIndexes.filter((i) => i.origName && i.origName !== 'PRIMARY').map((i) => [i.origName as string, i]));
  const indexSig = (i: IndexRow) =>
    `${i.unique ? 'U' : 'I'}|${(i.type || 'BTREE').toUpperCase()}|${i.columns.split(',').map((c) => c.trim()).filter(Boolean).join(',')}`;
  // 删除：原索引里有，新里没有（且不是 PRIMARY）
  for (const oi of origIndexes) {
    if (!oi.origName || oi.origName === 'PRIMARY') continue;
    if (!curIdxByOrig.has(oi.origName)) {
      plan.indexOps.push(`DROP INDEX ${backtick(oi.origName)}`);
    }
  }
  // 新增 / 修改
  for (const ci of curIndexes) {
    if (!ci.name.trim() || ci.name.trim().toUpperCase() === 'PRIMARY') continue;
    const cols = ci.columns.split(',').map((c) => c.trim()).filter(Boolean);
    if (cols.length === 0) continue;
    if (ci.origName === null) {
      // 新增
      const colSQL = cols.map((c) => backtick(c)).join(', ');
      const t = (ci.type || '').toUpperCase();
      if (t === 'FULLTEXT') {
        plan.indexOps.push(`ADD FULLTEXT INDEX ${backtick(ci.name.trim())} (${colSQL})`);
      } else if (t === 'SPATIAL') {
        plan.indexOps.push(`ADD SPATIAL INDEX ${backtick(ci.name.trim())} (${colSQL})`);
      } else if (ci.unique) {
        plan.indexOps.push(`ADD UNIQUE INDEX ${backtick(ci.name.trim())} (${colSQL}) USING ${ci.method || 'BTREE'}`);
      } else {
        plan.indexOps.push(`ADD INDEX ${backtick(ci.name.trim())} (${colSQL}) USING ${ci.method || 'BTREE'}`);
      }
    } else {
      // 修改：先 DROP 再 ADD
      const oi = origIdxByName.get(ci.origName);
      if (!oi) continue;
      if (oi.name !== ci.name || indexSig(oi) !== indexSig(ci)) {
        plan.indexOps.push(`DROP INDEX ${backtick(oi.origName!)}`);
        const colSQL = cols.map((c) => backtick(c)).join(', ');
        const t = (ci.type || '').toUpperCase();
        if (t === 'FULLTEXT') {
          plan.indexOps.push(`ADD FULLTEXT INDEX ${backtick(ci.name.trim())} (${colSQL})`);
        } else if (t === 'SPATIAL') {
          plan.indexOps.push(`ADD SPATIAL INDEX ${backtick(ci.name.trim())} (${colSQL})`);
        } else if (ci.unique) {
          plan.indexOps.push(`ADD UNIQUE INDEX ${backtick(ci.name.trim())} (${colSQL}) USING ${ci.method || 'BTREE'}`);
        } else {
          plan.indexOps.push(`ADD INDEX ${backtick(ci.name.trim())} (${colSQL}) USING ${ci.method || 'BTREE'}`);
        }
      }
    }
  }

  // 5) 外键变化（删/增；改的话简单做 DROP + ADD）
  const fkSig = (f: FKRow) => `${f.columns}|${f.refTable}|${f.refColumns}|${f.onUpdate}|${f.onDelete}`;
  const origFkByName = new Map(origFks.filter((f) => f.origName).map((f) => [f.origName as string, f]));
  const curFkByOrig = new Map(curFks.filter((f) => f.origName).map((f) => [f.origName as string, f]));
  for (const of of origFks) {
    if (of.origName && !curFkByOrig.has(of.origName)) {
      plan.fkOps.push(`DROP FOREIGN KEY ${backtick(of.origName)}`);
    }
  }
  for (const cf of curFks) {
    if (!cf.refTable.trim() || !cf.columns.trim() || !cf.refColumns.trim()) continue;
    const cols = cf.columns.split(',').map((c) => c.trim()).filter(Boolean);
    const rcols = cf.refColumns.split(',').map((c) => c.trim()).filter(Boolean);
    if (cols.length === 0 || rcols.length === 0) continue;

    if (cf.origName === null) {
      const namePart = cf.name.trim() ? `CONSTRAINT ${backtick(cf.name.trim())} ` : '';
      let s = `ADD ${namePart}FOREIGN KEY (${cols.map((c) => backtick(c)).join(', ')}) REFERENCES ${backtick(cf.refTable.trim())} (${rcols.map((c) => backtick(c)).join(', ')})`;
      if (cf.onDelete) s += ` ON DELETE ${cf.onDelete}`;
      if (cf.onUpdate) s += ` ON UPDATE ${cf.onUpdate}`;
      plan.fkOps.push(s);
    } else {
      const of = origFkByName.get(cf.origName);
      if (!of) continue;
      if (of.name !== cf.name || fkSig(of) !== fkSig(cf)) {
        plan.fkOps.push(`DROP FOREIGN KEY ${backtick(of.origName!)}`);
        const namePart = cf.name.trim() ? `CONSTRAINT ${backtick(cf.name.trim())} ` : '';
        let s = `ADD ${namePart}FOREIGN KEY (${cols.map((c) => backtick(c)).join(', ')}) REFERENCES ${backtick(cf.refTable.trim())} (${rcols.map((c) => backtick(c)).join(', ')})`;
        if (cf.onDelete) s += ` ON DELETE ${cf.onDelete}`;
        if (cf.onUpdate) s += ` ON UPDATE ${cf.onUpdate}`;
        plan.fkOps.push(s);
      }
    }
  }

  if (origComment !== curComment) {
    plan.commentChange = `COMMENT=${escapeStr(curComment)}`;
  }

  return plan;
}

function buildAlterTableSQL(tableName: string, plan: AlterPlan): string | null {
  const ops = [...plan.drop, ...plan.fkOps.filter((s) => s.startsWith('DROP')), ...plan.indexOps.filter((s) => s.startsWith('DROP')),
               ...plan.change, ...plan.modify, ...plan.add,
               ...plan.indexOps.filter((s) => s.startsWith('ADD')), ...plan.fkOps.filter((s) => s.startsWith('ADD'))];
  if (plan.pkChange) ops.push(plan.pkChange);
  if (plan.commentChange) ops.push(plan.commentChange);
  if (ops.length === 0) return null;
  return `ALTER TABLE ${backtick(tableName)}\n  ${ops.join(',\n  ')};`;
}

/** 把 RemoteColumn 转回 FieldRow（用于打开已有表）。 */
function fromRemote(col: RemoteColumn, idx: number): FieldRow {
  let baseType = col.type;
  let len = '';
  let scale = '';
  const m = col.type.match(/^([A-Za-z0-9_]+)\s*(?:\(([^)]+)\))?/);
  if (m) {
    baseType = m[1].toLowerCase();
    const inside = m[2];
    if (inside) {
      const parts = inside.split(',').map((s) => s.trim());
      len = parts[0] ?? '';
      scale = parts[1] ?? '';
    }
  }
  return {
    key: idx + 1,
    origName: col.name,
    name: col.name,
    type: baseType,
    len,
    scale,
    notnull: !col.nullable,
    virtual: !!col.virtual,
    pk: !!col.pk,
    autoIncrement: !!col.autoIncrement,
    unsigned: !!col.unsigned,
    zerofill: !!col.zerofill,
    defaultValue: col.defaultValue == null ? '' : String(col.defaultValue),
    charset: col.charset ?? '',
    collation: col.collation ?? '',
    comment: col.comment ?? ''
  };
}

function fromRemoteIndex(idx: RemoteIndex, i: number): IndexRow {
  return {
    key: i + 1,
    origName: idx.name,
    name: idx.name,
    type: idx.type || 'BTREE',
    method: idx.method || idx.type || 'BTREE',
    columns: idx.columns.join(', '),
    unique: idx.unique,
    comment: idx.comment ?? ''
  };
}

function fromRemoteFK(fk: RemoteForeignKey, i: number): FKRow {
  return {
    key: i + 1,
    origName: fk.name,
    name: fk.name,
    columns: fk.columns.join(', '),
    refTable: fk.referencedTable,
    refColumns: fk.referencedColumns.join(', '),
    onUpdate: fk.onUpdate ?? '',
    onDelete: fk.onDelete ?? ''
  };
}

// =====================================================================
// 主组件
// =====================================================================

const TableDesignerPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const { connection: conn, database: db, object } = tab;
  const isNewTable = !object || object === '__new__';

  type DTab = 'fields' | 'index' | 'fk' | 'sql';
  const [activeTab, setActiveTab] = useState<DTab>('fields');
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const [activeIdxRow, setActiveIdxRow] = useState<number | null>(null);
  const [activeFkRow, setActiveFkRow] = useState<number | null>(null);
  const [tableName, setTableName] = useState<string>(isNewTable ? '' : (object as string));
  const [fields, setFields] = useState<FieldRow[]>([]);
  const [originalFields, setOriginalFields] = useState<FieldRow[]>([]);
  const [indexes, setIndexes] = useState<IndexRow[]>([]);
  const [originalIndexes, setOriginalIndexes] = useState<IndexRow[]>([]);
  const [fks, setFks] = useState<FKRow[]>([]);
  const [originalFks, setOriginalFks] = useState<FKRow[]>([]);
  const [tableComment, setTableComment] = useState('');
  const [originalTableComment, setOriginalTableComment] = useState('');
  const [loading, setLoading] = useState(false);
  const [indexLoading, setIndexLoading] = useState(false);
  const [fkLoading, setFkLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [keySeq, setKeySeq] = useState(1);
  const [idxKeySeq, setIdxKeySeq] = useState(1);
  const [fkKeySeq, setFkKeySeq] = useState(1);

  const indexLoadedRef = useRef(false);
  const fkLoadedRef = useRef(false);

  const tabsDef: { key: DTab; label: string }[] = [
    { key: 'fields', label: '字段' },
    { key: 'index', label: '索引' },
    { key: 'fk', label: '外键' },
    { key: 'sql', label: 'SQL 预览' }
  ];

  // ============ 加载字段 ============
  useEffect(() => {
    let cancelled = false;
    if (isNewTable) {
      const initial: FieldRow[] = [{
        key: 1,
        origName: null,
        name: 'id',
        type: 'bigint',
        len: '20',
        scale: '0',
        notnull: true,
        virtual: false,
        pk: true,
        autoIncrement: true,
        unsigned: false,
        zerofill: false,
        defaultValue: '',
        charset: '',
        collation: '',
        comment: '主键ID'
      }];
      setFields(initial);
      setOriginalFields([]);
      setKeySeq(2);
      setActiveRow(1);
      // 新表没有索引/外键
      setIndexes([]);
      setOriginalIndexes([]);
      setFks([]);
      setOriginalFks([]);
      indexLoadedRef.current = true;
      fkLoadedRef.current = true;
      return;
    }
    if (!conn || !db || !object) return;
    setLoading(true);
    (async () => {
      try {
        const cols = await getTableColumns(conn, db, object);
        if (cancelled) return;
        const rows = cols.map((c, i) => fromRemote(c, i));
        setFields(rows.map((r) => ({ ...r })));
        setOriginalFields(rows.map((r) => ({ ...r })));
        setKeySeq(rows.length + 1);
        // 默认选中第一行（除非有指定 field）
        const focusName = tab.field;
        const focused = focusName ? rows.find((r) => r.name === focusName) : rows[0];
        setActiveRow(focused?.key ?? rows[0]?.key ?? null);
        setActiveTab('fields');

        try {
          const r = await executeSQL(conn, `SHOW TABLE STATUS WHERE Name = ${escapeStr(object)}`, db);
          const cmt = r.rows?.[0]?.['Comment'];
          if (typeof cmt === 'string') {
            setTableComment(cmt);
            setOriginalTableComment(cmt);
          }
        } catch { /* 忽略 */ }
      } catch (e: any) {
        if (!cancelled) message.error(`加载表结构失败: ${e?.message ?? e}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, object, isNewTable]);

  // tab.field 变化时（同一个 tab 上点击不同字段），切到 fields 并聚焦
  useEffect(() => {
    if (!tab.field) return;
    const target = fields.find((f) => f.name === tab.field);
    if (target) {
      setActiveTab('fields');
      setActiveRow(target.key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.field]);

  // ============ 加载索引（首次进入索引选项卡或保存后强制刷新） ============
  const loadIndexes = async (force = false) => {
    if (isNewTable) return;
    if (!conn || !db || !object) return;
    if (!force && indexLoadedRef.current) return;
    setIndexLoading(true);
    try {
      const list = await getTableIndexes(conn, db, object);
      let rows = list.map((x, i) => fromRemoteIndex(x, i));

      // 兜底：若数据库返回的索引列表为空，但当前字段中存在主键，
      // 则合成一条 PRIMARY 索引展示，保证"索引列表不可为空"。
      if (rows.length === 0) {
        const pkCols = fields.filter((f) => f.pk && f.name.trim()).map((f) => f.name.trim());
        if (pkCols.length > 0) {
          rows = [{
            key: 1,
            origName: 'PRIMARY',
            name: 'PRIMARY',
            type: 'BTREE',
            method: 'BTREE',
            columns: pkCols.join(', '),
            unique: true,
            comment: '主键索引（自动）'
          }];
        }
      }

      setIndexes(rows.map((r) => ({ ...r })));
      setOriginalIndexes(rows.map((r) => ({ ...r })));
      setIdxKeySeq(rows.length + 1);
      setActiveIdxRow(rows[0]?.key ?? null);
      indexLoadedRef.current = true;
    } catch (e: any) {
      message.error(`加载索引失败: ${e?.message ?? e}`);
    } finally {
      setIndexLoading(false);
    }
  };

  // ============ 加载外键 ============
  const loadFks = async (force = false) => {
    if (isNewTable) return;
    if (!conn || !db || !object) return;
    if (!force && fkLoadedRef.current) return;
    setFkLoading(true);
    try {
      const list = await getTableForeignKeys(conn, db, object);
      const rows = list.map((x, i) => fromRemoteFK(x, i));
      setFks(rows.map((r) => ({ ...r })));
      setOriginalFks(rows.map((r) => ({ ...r })));
      setFkKeySeq(rows.length + 1);
      setActiveFkRow(rows[0]?.key ?? null);
      fkLoadedRef.current = true;
    } catch (e: any) {
      message.error(`加载外键失败: ${e?.message ?? e}`);
    } finally {
      setFkLoading(false);
    }
  };

  // 当切换到索引/外键选项卡时按需懒加载
  useEffect(() => {
    if (activeTab === 'index') void loadIndexes();
    if (activeTab === 'fk') void loadFks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // 索引列表兜底：保证"索引列表不能为空"
  // - 新建表：根据当前字段中的主键自动同步一条 PRIMARY
  // - 已存在表（极少数 SHOW INDEX 返回空但定义了主键的场景）：上面 loadIndexes 已兜底
  useEffect(() => {
    if (!isNewTable) return;
    const pkCols = fields.filter((f) => f.pk && f.name.trim()).map((f) => f.name.trim());
    setIndexes((cur) => {
      const others = cur.filter((i) => i.name.toUpperCase() !== 'PRIMARY' && i.origName !== 'PRIMARY');
      if (pkCols.length === 0) {
        // 没有主键：移除 PRIMARY 行
        return others;
      }
      // 有主键：合成/更新 PRIMARY 行
      const primaryRow: IndexRow = {
        key: -1, // 用负数避免与用户新增的索引行 key 冲突
        origName: null,
        name: 'PRIMARY',
        type: 'BTREE',
        method: 'BTREE',
        columns: pkCols.join(', '),
        unique: true,
        comment: '主键索引（自动）'
      };
      return [primaryRow, ...others];
    });
    // 新表无需触发"已加载"标记
    indexLoadedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields, isNewTable]);

  // ============ 字段行操作 ============
  const updateField = (key: number, patch: Partial<FieldRow>) => {
    setFields((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  };

  const blankField = (k: number): FieldRow => ({
    key: k,
    origName: null,
    name: '',
    type: 'varchar',
    len: '255',
    scale: '0',
    notnull: false,
    virtual: false,
    pk: false,
    autoIncrement: false,
    unsigned: false,
    zerofill: false,
    defaultValue: '',
    charset: '',
    collation: '',
    comment: ''
  });

  const addField = () => {
    const k = keySeq;
    setKeySeq(k + 1);
    setFields((cur) => [...cur, blankField(k)]);
    setActiveRow(k);
    setActiveTab('fields');
  };

  const insertField = () => {
    if (activeRow == null) { addField(); return; }
    const k = keySeq;
    setKeySeq(k + 1);
    setFields((cur) => {
      const idx = cur.findIndex((f) => f.key === activeRow);
      if (idx === -1) return [...cur, blankField(k)];
      const next = cur.slice();
      next.splice(idx, 0, blankField(k));
      return next;
    });
    setActiveRow(k);
    setActiveTab('fields');
  };

  const deleteField = () => {
    if (activeRow == null) { message.info('请先选中一行'); return; }
    setFields((cur) => {
      const idx = cur.findIndex((f) => f.key === activeRow);
      if (idx === -1) return cur;
      const next = cur.slice();
      next.splice(idx, 1);
      const focus = next[Math.min(idx, next.length - 1)];
      setActiveRow(focus?.key ?? null);
      return next;
    });
  };

  const togglePk = () => {
    if (activeRow == null) { message.info('请先选中一行'); return; }
    setFields((cur) => cur.map((f) => f.key === activeRow ? { ...f, pk: !f.pk, notnull: !f.pk ? true : f.notnull } : f));
  };

  const moveRow = (delta: -1 | 1) => {
    if (activeRow == null) { message.info('请先选中一行'); return; }
    setFields((cur) => {
      const idx = cur.findIndex((f) => f.key === activeRow);
      const target = idx + delta;
      if (idx === -1 || target < 0 || target >= cur.length) return cur;
      const next = cur.slice();
      const [m] = next.splice(idx, 1);
      next.splice(target, 0, m);
      return next;
    });
  };

  // ============ 索引行操作 ============
  const updateIndex = (key: number, patch: Partial<IndexRow>) => {
    setIndexes((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  };
  const addIndex = () => {
    const k = idxKeySeq;
    setIdxKeySeq(k + 1);
    setIndexes((cur) => [...cur, {
      key: k, origName: null, name: '', type: 'BTREE', method: 'BTREE',
      columns: '', unique: false, comment: ''
    }]);
    setActiveIdxRow(k);
  };
  const deleteIndex = () => {
    if (activeIdxRow == null) { message.info('请先选中一行索引'); return; }
    setIndexes((cur) => {
      const idx = cur.findIndex((f) => f.key === activeIdxRow);
      if (idx === -1) return cur;
      const target = cur[idx];
      // 不允许删除 PRIMARY，主键应通过字段中的"键"切换
      if (target.origName === 'PRIMARY' || target.name.toUpperCase() === 'PRIMARY') {
        message.warning('PRIMARY 索引请通过字段的"键"切换来管理');
        return cur;
      }
      const next = cur.slice();
      next.splice(idx, 1);
      const focus = next[Math.min(idx, next.length - 1)];
      setActiveIdxRow(focus?.key ?? null);
      return next;
    });
  };

  // ============ 外键行操作 ============
  const updateFK = (key: number, patch: Partial<FKRow>) => {
    setFks((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  };
  const addFK = () => {
    const k = fkKeySeq;
    setFkKeySeq(k + 1);
    setFks((cur) => [...cur, {
      key: k, origName: null, name: '', columns: '',
      refTable: '', refColumns: '', onUpdate: 'NO ACTION', onDelete: 'NO ACTION'
    }]);
    setActiveFkRow(k);
  };
  const deleteFK = () => {
    if (activeFkRow == null) { message.info('请先选中一行外键'); return; }
    setFks((cur) => {
      const idx = cur.findIndex((f) => f.key === activeFkRow);
      if (idx === -1) return cur;
      const next = cur.slice();
      next.splice(idx, 1);
      const focus = next[Math.min(idx, next.length - 1)];
      setActiveFkRow(focus?.key ?? null);
      return next;
    });
  };

  // ============ 校验 ============
  const validate = (): string | null => {
    const name = tableName.trim();
    if (!name) return '请输入表名';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return '表名只能是字母/下划线开头，由字母数字下划线组成';
    if (fields.length === 0) return '至少需要一个字段';
    const seenNames = new Set<string>();
    for (const f of fields) {
      const n = f.name.trim();
      if (!n) return `字段名不能为空（行 ${f.key}）`;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) return `字段名 "${n}" 不合法`;
      const lower = n.toLowerCase();
      if (seenNames.has(lower)) return `字段名重复: ${n}`;
      seenNames.add(lower);
      if (!f.type.trim()) return `字段 "${n}" 缺少类型`;
      if (TYPE_NEEDS_LEN.has(f.type.toLowerCase()) && !f.len.trim()) {
        return `字段 "${n}" (${f.type}) 必须指定长度`;
      }
      if (f.autoIncrement && !isNumericType(f.type)) {
        return `字段 "${n}" 是 ${f.type} 类型，不支持自动递增`;
      }
    }
    // 索引校验
    const idxNames = new Set<string>();
    for (const i of indexes) {
      const n = i.name.trim();
      if (!n) return '索引名称不能为空';
      const upper = n.toUpperCase();
      if (idxNames.has(upper)) return `索引名重复: ${n}`;
      idxNames.add(upper);
      const cols = i.columns.split(',').map((c) => c.trim()).filter(Boolean);
      if (cols.length === 0) return `索引 "${n}" 必须指定字段`;
    }
    return null;
  };

  /** 计算最终要执行的 SQL（CREATE 或 ALTER） */
  const buildSavedSQL = (): string | null => {
    const name = tableName.trim();
    if (isNewTable) return buildCreateTableSQL(name, fields, indexes, fks, tableComment);
    const plan = buildAlterPlan(name, originalFields, fields, originalIndexes, indexes, originalFks, fks, originalTableComment, tableComment);
    return buildAlterTableSQL(name, plan);
  };

  const previewSQL = useMemo(() => {
    const name = tableName.trim() || (isNewTable ? 'untitled' : 'table');
    if (isNewTable) {
      try { return buildCreateTableSQL(name, fields, indexes, fks, tableComment); }
      catch { return '-- 字段定义不完整'; }
    }
    const plan = buildAlterPlan(name, originalFields, fields, originalIndexes, indexes, originalFks, fks, originalTableComment, tableComment);
    const sql = buildAlterTableSQL(name, plan);
    return sql ?? '-- 与原表无差异，无需变更';
  }, [tableName, fields, originalFields, indexes, originalIndexes, fks, originalFks, isNewTable, tableComment, originalTableComment]);

  const save = async () => {
    if (!conn) { message.error('请先选择连接'); return; }
    if (!db) { message.error('请先选择数据库'); return; }
    const err = validate();
    if (err) { message.error(err); return; }

    const sql = buildSavedSQL();
    if (!sql) { message.info('没有需要保存的变更'); return; }

    Modal.confirm({
      title: isNewTable ? '创建表' : '保存表结构变更',
      width: 640,
      content: (
        <pre style={{
          marginTop: 8, padding: 10, background: 'var(--nv-bg-surface)',
          border: '1px solid var(--nv-border-subtle)', borderRadius: 4,
          fontFamily: 'Consolas, monospace', fontSize: 12, whiteSpace: 'pre-wrap',
          maxHeight: 360, overflow: 'auto'
        }}>{sql}</pre>
      ),
      okText: '执行',
      cancelText: '取消',
      onOk: async () => {
        setSaving(true);
        try {
          const r = await executeSQL(conn, sql, db);
          if (r.error) {
            message.error(`执行失败: ${r.error}`);
            return;
          }
          message.success(isNewTable ? `表 ${tableName} 已创建` : `已保存对 ${tableName} 的修改`);
          // 重拉一次结构作为新基线
          try {
            const cols = await getTableColumns(conn, db, tableName.trim());
            const rows = cols.map((c, i) => fromRemote(c, i));
            setFields(rows.map((r) => ({ ...r })));
            setOriginalFields(rows.map((r) => ({ ...r })));
            setKeySeq(rows.length + 1);
            setOriginalTableComment(tableComment);
            // 同时重拉索引/外键作为新基线
            indexLoadedRef.current = false;
            fkLoadedRef.current = false;
            await loadIndexes(true);
            await loadFks(true);
          } catch { /* 忽略二次拉取错误 */ }
        } catch (e: any) {
          message.error(`执行失败: ${e?.message ?? e}`);
        } finally {
          setSaving(false);
        }
      }
    });
  };

  // ============ 字段表列定义 ============
  const FIELD_COLS = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 200,
      render: (_v: string, r: FieldRow) => (
        <Input size="small" value={r.name} variant="borderless"
          onChange={(e) => updateField(r.key, { name: e.target.value })} />
      )
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 130,
      render: (_v: string, r: FieldRow) => (
        <Select size="small" variant="borderless" style={{ width: '100%' }}
          value={r.type}
          onChange={(v) => updateField(r.key, { type: v })}
          options={TYPES.map((t) => ({ value: t, label: t }))}
          showSearch />
      )
    },
    {
      title: '长度',
      dataIndex: 'len',
      width: 80,
      render: (_v: string, r: FieldRow) => (
        <Input size="small" value={r.len} variant="borderless"
          style={{ textAlign: 'right' }}
          disabled={!TYPE_NEEDS_LEN.has(r.type.toLowerCase())}
          onChange={(e) => updateField(r.key, { len: e.target.value.replace(/[^0-9]/g, '') })} />
      )
    },
    {
      title: '小数点',
      dataIndex: 'scale',
      width: 80,
      render: (_v: string, r: FieldRow) => (
        <Input size="small" value={r.scale} variant="borderless"
          style={{ textAlign: 'right' }}
          disabled={!TYPE_NEEDS_SCALE.has(r.type.toLowerCase())}
          onChange={(e) => updateField(r.key, { scale: e.target.value.replace(/[^0-9]/g, '') })} />
      )
    },
    {
      title: '不是 null',
      dataIndex: 'notnull',
      width: 80,
      align: 'center' as const,
      render: (_v: boolean, r: FieldRow) => (
        <Checkbox checked={r.notnull} onChange={(e) => updateField(r.key, { notnull: e.target.checked })} />
      )
    },
    {
      title: '虚拟',
      dataIndex: 'virtual',
      width: 60,
      align: 'center' as const,
      render: (_v: boolean, r: FieldRow) => (
        <Checkbox checked={r.virtual} onChange={(e) => updateField(r.key, { virtual: e.target.checked })} />
      )
    },
    {
      title: '键',
      dataIndex: 'pk',
      width: 50,
      align: 'center' as const,
      render: (_v: boolean, r: FieldRow) => {
        // 仅 PK 行显示橙色钥匙图标 + 序号；非 PK 行点击空白即可设为主键
        const pkSeq = r.pk
          ? fields.filter((f) => f.pk).findIndex((f) => f.key === r.key) + 1
          : 0;
        return (
          <span
            style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 18, color: r.pk ? '#e5a14d' : 'transparent' }}
            onClick={() => updateField(r.key, { pk: !r.pk, notnull: !r.pk ? true : r.notnull })}
            title={r.pk ? `主键 #${pkSeq}` : '点击设为主键'}
          >
            {r.pk ? (
              <>
                <KeyOutlined />
                <span style={{ marginLeft: 2, fontSize: 11, color: '#e5a14d' }}>{pkSeq}</span>
              </>
            ) : (
              // 占位空白，保持点击区域
              <span style={{ width: 16, height: 16 }}>&nbsp;</span>
            )}
          </span>
        );
      }
    },
    {
      title: '注释',
      dataIndex: 'comment',
      render: (_v: string, r: FieldRow) => (
        <Input size="small" value={r.comment} variant="borderless"
          onChange={(e) => updateField(r.key, { comment: e.target.value })} />
      )
    }
  ];

  // ============ 索引表列定义 ============
  const INDEX_COLS = [
    {
      title: '索引名称',
      dataIndex: 'name',
      width: 240,
      render: (_v: string, r: IndexRow) => (
        <Input size="small" variant="borderless" value={r.name}
          disabled={r.origName === 'PRIMARY'}
          onChange={(e) => updateIndex(r.key, { name: e.target.value })} />
      )
    },
    {
      title: '索引类型',
      dataIndex: 'type',
      width: 140,
      render: (_v: string, r: IndexRow) => (
        <Select size="small" variant="borderless" style={{ width: '100%' }}
          value={r.type || 'BTREE'} options={INDEX_TYPES}
          onChange={(v) => updateIndex(r.key, { type: v, method: v })} />
      )
    },
    {
      title: '字段',
      dataIndex: 'columns',
      render: (_v: string, r: IndexRow) => (
        <Input size="small" variant="borderless" value={r.columns}
          placeholder="多个字段用英文逗号分隔，如 user_id, status"
          onChange={(e) => updateIndex(r.key, { columns: e.target.value })} />
      )
    },
    {
      title: '是否唯一',
      dataIndex: 'unique',
      width: 90,
      align: 'center' as const,
      render: (_v: boolean, r: IndexRow) => {
        const isPrimary = r.origName === 'PRIMARY' || r.name.toUpperCase() === 'PRIMARY';
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Checkbox checked={isPrimary ? true : r.unique}
              disabled={isPrimary}
              onChange={(e) => updateIndex(r.key, { unique: e.target.checked })} />
            <span style={{ fontSize: 12 }}>{(isPrimary || r.unique) ? '是' : '否'}</span>
          </span>
        );
      }
    },
    {
      title: '索引方法',
      dataIndex: 'method',
      width: 120,
      render: (_v: string, r: IndexRow) => (
        <Select size="small" variant="borderless" style={{ width: '100%' }}
          value={r.method || 'BTREE'} options={INDEX_TYPES}
          onChange={(v) => updateIndex(r.key, { method: v })} />
      )
    }
  ];

  // ============ 外键表列定义 ============
  const FK_COLS = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 200,
      render: (_v: string, r: FKRow) => (
        <Input size="small" variant="borderless" value={r.name}
          onChange={(e) => updateFK(r.key, { name: e.target.value })} />
      )
    },
    {
      title: '字段',
      dataIndex: 'columns',
      width: 200,
      render: (_v: string, r: FKRow) => (
        <Input size="small" variant="borderless" value={r.columns}
          placeholder="本表字段"
          onChange={(e) => updateFK(r.key, { columns: e.target.value })} />
      )
    },
    {
      title: '引用表',
      dataIndex: 'refTable',
      width: 180,
      render: (_v: string, r: FKRow) => (
        <Input size="small" variant="borderless" value={r.refTable}
          onChange={(e) => updateFK(r.key, { refTable: e.target.value })} />
      )
    },
    {
      title: '引用字段',
      dataIndex: 'refColumns',
      render: (_v: string, r: FKRow) => (
        <Input size="small" variant="borderless" value={r.refColumns}
          onChange={(e) => updateFK(r.key, { refColumns: e.target.value })} />
      )
    },
    {
      title: '更新时',
      dataIndex: 'onUpdate',
      width: 140,
      render: (_v: string, r: FKRow) => (
        <Select size="small" variant="borderless" style={{ width: '100%' }}
          value={r.onUpdate || 'NO ACTION'} options={FK_ACTIONS}
          onChange={(v) => updateFK(r.key, { onUpdate: v })} />
      )
    },
    {
      title: '删除时',
      dataIndex: 'onDelete',
      width: 140,
      render: (_v: string, r: FKRow) => (
        <Select size="small" variant="borderless" style={{ width: '100%' }}
          value={r.onDelete || 'NO ACTION'} options={FK_ACTIONS}
          onChange={(v) => updateFK(r.key, { onDelete: v })} />
      )
    }
  ];

  // 当前选中行的"详情面板"
  const selected = useMemo(() => fields.find((f) => f.key === activeRow), [fields, activeRow]);

  // 数值类型才允许使用自动递增/无符号/填充零
  const numericSel = selected ? isNumericType(selected.type) : false;

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      {/* 顶部信息栏 */}
      <div className="designer-info-bar">
        <span className="info-pill">
          <TableIcon style={{ color: 'var(--nv-table-icon)', fontSize: 13 }} />
          <span className="info-label">当前操作对象:</span>
          <span className="info-value">{isNewTable ? '(新表)' : (object as string)}</span>
          <span className="info-tag-name">表</span>
        </span>
        <span className="info-divider" />
        <span className="info-pill">
          <DatabaseOutlined style={{ color: '#3aa55a', fontSize: 13 }} />
          <span className="info-label">所属数据库:</span>
          <span className="info-value">{db ?? '-'}</span>
        </span>
        {conn && (
          <span className="info-pill" style={{ marginLeft: 'auto', color: 'var(--nv-text-secondary)' }}>
            连接: <span style={{ color: 'var(--nv-text-primary)' }}>{conn}</span>
          </span>
        )}
      </div>

      {/* 工具栏 */}
      <div className="designer-toolbar">
        <Tooltip title="保存 (Ctrl+S)">
          <span className="act-btn" onClick={save} style={{ pointerEvents: saving ? 'none' : undefined, opacity: saving ? 0.6 : 1 }}>
            <SaveOutlined style={{ color: '#3aa55a' }} />{saving ? '保存中...' : '保存'}
          </span>
        </Tooltip>
        <span className="act-divider" />
        <Tooltip title="添加字段（追加到末尾）"><span className="act-btn" onClick={addField}><PlusOutlined style={{ color: '#3aa55a' }} />添加字段</span></Tooltip>
        <Tooltip title="在选中行之前插入字段"><span className="act-btn" onClick={insertField}><SwapRightOutlined style={{ color: '#3aa55a' }} />插入字段</span></Tooltip>
        <Tooltip title="删除选中字段"><span className="act-btn" onClick={deleteField}><DeleteOutlined style={{ color: '#cf222e' }} />删除字段</span></Tooltip>
        <span className="act-divider" />
        <Tooltip title="设置/取消主键"><span className="act-btn" onClick={togglePk}><KeyOutlined style={{ color: '#e5a14d' }} />设置主键</span></Tooltip>
        <Tooltip title="上移选中行"><span className="act-btn" onClick={() => moveRow(-1)}><ArrowUpOutlined />上移</span></Tooltip>
        <Tooltip title="下移选中行"><span className="act-btn" onClick={() => moveRow(1)}><ArrowDownOutlined />下移</span></Tooltip>
        <span className="act-divider" />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--nv-text-secondary)' }}>
          表名:
          <Input size="small" value={tableName}
            placeholder={isNewTable ? '输入新表名' : ''}
            disabled={!isNewTable}
            onChange={(e) => setTableName(e.target.value)}
            style={{ width: 180 }} />
        </span>
      </div>

      {/* 选项卡 */}
      <div className="designer-tabs">
        {tabsDef.map((t) => (
          <div
            key={t.key}
            className={`dtab ${activeTab === t.key ? 'active' : ''}`}
            onClick={() => setActiveTab(t.key)}
          >
            {t.label}
          </div>
        ))}
      </div>

      {/* ===== 字段选项卡 ===== */}
      {activeTab === 'fields' && (
        <>
          <div className="field-grid" style={{ flex: 1, position: 'relative' }}>
            <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
              <Table
                size="small"
                columns={FIELD_COLS as any}
                dataSource={fields}
                pagination={false}
                bordered
                rowClassName={(r) => (activeRow === r.key ? 'row-selected' : '')}
                onRow={(r) => ({ onClick: () => setActiveRow(r.key) })}
                scroll={{ y: 'calc(100vh - 450px)' }}
              />
            </Spin>
          </div>
          <div className="designer-detail">
            {selected ? (
              <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr 90px auto', rowGap: 12, columnGap: 14, alignItems: 'center', maxWidth: 720 }}>
                <span className="detail-label">默认:</span>
                <Input size="small" placeholder="例如 NULL / CURRENT_TIMESTAMP / 0 / 'abc'"
                  value={selected.defaultValue}
                  onChange={(e) => updateField(selected.key, { defaultValue: e.target.value })} />
                <span className="detail-label">字符集:</span>
                <Select size="small" style={{ width: 200 }}
                  value={selected.charset || ''}
                  options={CHARSETS}
                  onChange={(v) => updateField(selected.key, { charset: v })} />

                <span className="detail-label">自动递增:</span>
                <Checkbox
                  checked={selected.autoIncrement}
                  disabled={!numericSel}
                  onChange={(e) => updateField(selected.key, { autoIncrement: e.target.checked })}
                />
                <span className="detail-label">排序规则:</span>
                <Select size="small" style={{ width: 200 }}
                  value={selected.collation || ''}
                  options={COLLATIONS}
                  onChange={(v) => updateField(selected.key, { collation: v })} />

                <span className="detail-label">无符号:</span>
                <Checkbox
                  checked={selected.unsigned}
                  disabled={!numericSel}
                  onChange={(e) => updateField(selected.key, { unsigned: e.target.checked })}
                />
                <span className="detail-label">长度:</span>
                <Input size="small"
                  value={selected.len} style={{ width: 200, textAlign: 'right' }}
                  disabled={!TYPE_NEEDS_LEN.has(selected.type.toLowerCase())}
                  onChange={(e) => updateField(selected.key, { len: e.target.value.replace(/[^0-9]/g, '') })} />

                <span className="detail-label">填充零:</span>
                <Checkbox
                  checked={selected.zerofill}
                  disabled={!numericSel}
                  onChange={(e) => updateField(selected.key, { zerofill: e.target.checked })}
                />
                <span />
                <span />
              </div>
            ) : (
              <span className="muted" style={{ fontSize: 12 }}>选中一行以查看详情</span>
            )}
          </div>
        </>
      )}

      {/* ===== 索引选项卡 ===== */}
      {activeTab === 'index' && (
        <div className="flex-col" style={{ flex: 1, minHeight: 0 }}>
          <div className="designer-sub-toolbar">
            <span className="act-btn" onClick={addIndex}><PlusOutlined style={{ color: '#3aa55a' }} />添加索引</span>
            <span className="act-btn" onClick={deleteIndex}><DeleteOutlined style={{ color: '#cf222e' }} />删除索引</span>
            <span className="act-divider" />
            <span className="act-btn" onClick={() => loadIndexes(true)}>
              <ReloadOutlined />刷新
            </span>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--nv-text-secondary)' }}>
              共 {indexes.length} 个索引
            </span>
          </div>
          <div className="field-grid" style={{ flex: 1 }}>
            <Spin spinning={indexLoading} indicator={<LoadingOutlined spin />}>
              <Table
                size="small"
                columns={INDEX_COLS as any}
                dataSource={indexes}
                pagination={false}
                bordered
                rowClassName={(r) => (activeIdxRow === r.key ? 'row-selected' : '')}
                onRow={(r) => ({ onClick: () => setActiveIdxRow(r.key) })}
                scroll={{ y: 'calc(100vh - 360px)' }}
                locale={{
                  emptyText: indexLoading
                    ? <span className="muted">加载索引中...</span>
                    : <span className="muted">该表当前没有索引，可点击"添加索引"新建</span>
                }}
              />
            </Spin>
          </div>
        </div>
      )}

      {/* ===== 外键选项卡 ===== */}
      {activeTab === 'fk' && (
        <div className="flex-col" style={{ flex: 1, minHeight: 0 }}>
          <div className="designer-sub-toolbar">
            <span className="act-btn" onClick={addFK}><PlusOutlined style={{ color: '#3aa55a' }} />添加外键</span>
            <span className="act-btn" onClick={deleteFK}><DeleteOutlined style={{ color: '#cf222e' }} />删除外键</span>
            <span className="act-divider" />
            <span className="act-btn" onClick={() => loadFks(true)}>
              <ReloadOutlined />刷新
            </span>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--nv-text-secondary)' }}>
              共 {fks.length} 个外键
            </span>
          </div>
          <div className="field-grid" style={{ flex: 1 }}>
            <Spin spinning={fkLoading} indicator={<LoadingOutlined spin />}>
              <Table
                size="small"
                columns={FK_COLS as any}
                dataSource={fks}
                pagination={false}
                bordered
                rowClassName={(r) => (activeFkRow === r.key ? 'row-selected' : '')}
                onRow={(r) => ({ onClick: () => setActiveFkRow(r.key) })}
                scroll={{ y: 'calc(100vh - 360px)' }}
                locale={{
                  emptyText: fkLoading
                    ? <span className="muted">加载外键中...</span>
                    : <span className="muted">该表当前没有外键，可点击"添加外键"新建</span>
                }}
              />
            </Spin>
          </div>
        </div>
      )}

      {/* ===== SQL 预览 ===== */}
      {activeTab === 'sql' && (
        <pre style={{ padding: 16, fontFamily: 'Consolas, monospace', fontSize: 12, margin: 0, overflow: 'auto', flex: 1, whiteSpace: 'pre-wrap', background: 'var(--nv-bg-surface)' }}>
          {previewSQL}
        </pre>
      )}
    </div>
  );
};

export default TableDesignerPane;
