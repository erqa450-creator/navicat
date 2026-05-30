import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Table, Input, Select, Checkbox, Tooltip, message, Modal, Spin, Alert, InputNumber, Button, Space
} from 'antd';
import {
  SaveOutlined,
  PlusOutlined,
  DeleteOutlined,
  ReloadOutlined,
  KeyOutlined,
  LoadingOutlined,
  TableOutlined as TableIcon
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import {
  executeSQL, getTableColumns, getTableIndexes, getCreateTableDDL
} from '../../services/dbService';
import type { RemoteColumn, RemoteIndex } from '../../services/dbService';

/**
 * MongoDB 集合设计器
 *
 * 与 MySQL 风格的 TableDesignerPane 不同：MongoDB 没有强 schema，
 * 这里把"字段"展示成抽样推断出的字段并允许标记"应当存在 / 类型校验"，
 * 主要交互集中在 索引管理 和 集合选项（capped / timeseries / validator）。
 *
 * 保存时把变更翻译成 mongosh 风格命令通过 executeSQL 下发：
 *   - 改集合名     → db.coll.renameCollection('newName')
 *   - 新增索引     → db.coll.createIndex({...}, {name, unique, ...})
 *   - 删除索引     → db.coll.dropIndex('name')
 *   - 更新校验器   → db.runCommand({ collMod, validator, validationLevel, validationAction })
 *   - 新建集合     → db.createCollection('name', { ...options })
 */

// =============================================================================
// 类型定义
// =============================================================================

interface FieldRow {
  key: number;
  origName: string | null;
  /** 字段路径，支持点号 nested */
  name: string;
  /** 抽样推断的 BSON 类型集合：'objectId|string|null' 等 */
  type: string;
  /** 是否要求存在（write 时进入 $jsonSchema.required） */
  required: boolean;
  /** 是否 _id（不可改） */
  pk: boolean;
  comment: string;
}

type IndexDir = '1' | '-1' | 'text' | 'hashed' | '2dsphere' | '2d';

interface IndexRow {
  key: number;
  origName: string | null;
  name: string;
  /** 多列由逗号分隔: "user_id:1, created_at:-1" */
  columns: string;
  unique: boolean;
  sparse: boolean;
  ttlSeconds?: number;
  partialFilter?: string;  // JSON 表达式
  comment: string;
}

const BSON_TYPES = [
  'string', 'int', 'long', 'double', 'decimal', 'bool',
  'date', 'objectId', 'binary', 'object', 'array',
  'null', 'mixed'
];

// =============================================================================
// 工具
// =============================================================================

function jsString(s: string): string { return JSON.stringify(s); }

/** "field:1, field2:-1" → mongosh 索引 key 对象 */
function parseIndexColumns(text: string): Record<string, IndexDir> {
  const out: Record<string, IndexDir> = {};
  const parts = text.split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    const m = p.match(/^([^:\s]+)\s*(?::\s*(.+))?$/);
    if (!m) continue;
    const key = m[1];
    let dir: IndexDir = '1';
    if (m[2]) {
      const v = m[2].trim().toLowerCase();
      if (v === '1' || v === 'asc' || v === 'a') dir = '1';
      else if (v === '-1' || v === 'desc' || v === 'd') dir = '-1';
      else if (v === 'text') dir = 'text';
      else if (v === 'hashed') dir = 'hashed';
      else if (v === '2dsphere') dir = '2dsphere';
      else if (v === '2d') dir = '2d';
      else dir = '1';
    }
    out[key] = dir;
  }
  return out;
}

function objectToMongoLiteral(o: Record<string, unknown>): string {
  // 注意：mongosh 接受 JSON，所以直接 JSON.stringify 即可
  return JSON.stringify(o);
}

function fromRemoteCol(c: RemoteColumn, i: number): FieldRow {
  return {
    key: i + 1,
    origName: c.name,
    name: c.name,
    type: c.type || 'mixed',
    required: !c.nullable,
    pk: !!c.pk,
    comment: c.comment ?? ''
  };
}

function fromRemoteIdx(idx: RemoteIndex, i: number): IndexRow {
  return {
    key: i + 1,
    origName: idx.name,
    name: idx.name,
    columns: idx.columns.join(', '),
    unique: idx.unique,
    sparse: /sparse/i.test(idx.comment ?? ''),
    ttlSeconds: (() => {
      const m = (idx.comment ?? '').match(/TTL=(\d+)/);
      return m ? Number(m[1]) : undefined;
    })(),
    partialFilter: /partial/i.test(idx.comment ?? '') ? '{}' : undefined,
    comment: idx.comment ?? ''
  };
}

// =============================================================================
// 主组件
// =============================================================================

const MongoCollectionDesignerPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const { connection: conn, database: db, object } = tab;
  const isNew = !object || object === '__new__';

  type DTab = 'fields' | 'index' | 'options' | 'preview';
  const [activeTab, setActiveTab] = useState<DTab>(isNew ? 'options' : 'fields');
  const [activeRow, setActiveRow] = useState<number | null>(null);
  const [activeIdxRow, setActiveIdxRow] = useState<number | null>(null);

  const [collName, setCollName] = useState<string>(isNew ? '' : (object as string));
  const [origCollName, setOrigCollName] = useState<string>(isNew ? '' : (object as string));

  const [fields, setFields] = useState<FieldRow[]>([]);
  const [indexes, setIndexes] = useState<IndexRow[]>([]);
  const [origIndexes, setOrigIndexes] = useState<IndexRow[]>([]);

  // 集合选项
  const [capped, setCapped] = useState(false);
  const [cappedSize, setCappedSize] = useState<number | undefined>();
  const [cappedMax, setCappedMax] = useState<number | undefined>();
  const [tsField, setTsField] = useState('');
  const [tsMetaField, setTsMetaField] = useState('');
  const [tsGranularity, setTsGranularity] = useState<'seconds' | 'minutes' | 'hours' | ''>('');
  const [validator, setValidator] = useState('');         // JSON 文本
  const [validationLevel, setValidationLevel] = useState<'off' | 'strict' | 'moderate'>('off');
  const [validationAction, setValidationAction] = useState<'error' | 'warn'>('error');
  const [sampleDoc, setSampleDoc] = useState<string>('');
  const [comment, setComment] = useState('');

  // 加载状态
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [keySeq, setKeySeq] = useState(1);
  const [idxKeySeq, setIdxKeySeq] = useState(1);
  const indexLoadedRef = useRef(false);
  const optsLoadedRef = useRef(false);

  // ============ 加载字段 ============
  useEffect(() => {
    let cancelled = false;
    if (isNew) {
      setFields([{
        key: 1, origName: null, name: '_id', type: 'objectId',
        required: true, pk: true, comment: '主键（MongoDB 自动生成）'
      }]);
      setKeySeq(2);
      setActiveRow(1);
      setIndexes([]);
      setOrigIndexes([]);
      indexLoadedRef.current = true;
      optsLoadedRef.current = true;
      return;
    }
    if (!conn || !db || !object) return;
    setLoading(true);
    (async () => {
      try {
        const cols = await getTableColumns(conn, db, object);
        if (cancelled) return;
        const rows = cols.map(fromRemoteCol);
        setFields(rows);
        setKeySeq(rows.length + 1);
        setActiveRow(rows[0]?.key ?? null);
      } catch (e: any) {
        if (!cancelled) message.error(`加载集合字段失败: ${e?.message ?? e}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, object, isNew]);

  // 加载索引（懒加载）
  const loadIndexes = async (force = false) => {
    if (isNew) return;
    if (!conn || !db || !object) return;
    if (!force && indexLoadedRef.current) return;
    try {
      const list = await getTableIndexes(conn, db, object);
      const rows = list.map(fromRemoteIdx);
      setIndexes(rows.map((r) => ({ ...r })));
      setOrigIndexes(rows.map((r) => ({ ...r })));
      setIdxKeySeq(rows.length + 1);
      setActiveIdxRow(rows[0]?.key ?? null);
      indexLoadedRef.current = true;
    } catch (e: any) {
      message.error(`加载索引失败: ${e?.message ?? e}`);
    }
  };

  // 加载集合选项（从 listCollections 元数据 + collStats）
  const loadOptions = async (force = false) => {
    if (isNew) return;
    if (!conn || !db || !object) return;
    if (!force && optsLoadedRef.current) return;
    try {
      // 通过 db.runCommand listCollections 拿到 options
      const r = await executeSQL(conn, `db.runCommand({ listCollections: 1, filter: { name: ${jsString(object)} } })`, db);
      const out = r.rows?.[0] ?? {};
      const cursor = (out as any).cursor;
      const firstBatch = (cursor && typeof cursor === 'string') ? JSON.parse(cursor)?.firstBatch : (cursor?.firstBatch);
      const meta = Array.isArray(firstBatch) ? firstBatch[0] : null;
      const opts = meta?.options ?? {};
      if (opts.capped) {
        setCapped(true);
        setCappedSize(opts.size);
        setCappedMax(opts.max);
      }
      if (opts.timeseries) {
        setTsField(String(opts.timeseries.timeField ?? ''));
        setTsMetaField(String(opts.timeseries.metaField ?? ''));
        setTsGranularity((opts.timeseries.granularity as any) ?? '');
      }
      if (opts.validator) {
        try { setValidator(JSON.stringify(opts.validator, null, 2)); } catch { setValidator(''); }
        setValidationLevel((opts.validationLevel as any) ?? 'strict');
        setValidationAction((opts.validationAction as any) ?? 'error');
      }
      // 取一份样例文档
      try {
        const r2 = await executeSQL(conn, `db.${object}.findOne()`, db);
        const doc = r2.rows?.[0];
        if (doc) {
          setSampleDoc(JSON.stringify(doc, null, 2));
        }
      } catch { /* ignore */ }
      optsLoadedRef.current = true;
    } catch (e: any) {
      // 不阻塞主流程
      // eslint-disable-next-line no-console
      console.warn('加载集合选项失败:', e);
    }
  };

  useEffect(() => {
    if (activeTab === 'index') void loadIndexes();
    if (activeTab === 'options') void loadOptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // ============ 字段操作 ============
  const updateField = (key: number, patch: Partial<FieldRow>) => {
    setFields((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  };
  const addField = () => {
    const k = keySeq;
    setKeySeq(k + 1);
    setFields((cur) => [...cur, { key: k, origName: null, name: '', type: 'string', required: false, pk: false, comment: '' }]);
    setActiveRow(k);
  };
  const deleteField = () => {
    if (activeRow == null) { message.info('请先选中一行字段'); return; }
    setFields((cur) => {
      const idx = cur.findIndex((f) => f.key === activeRow);
      if (idx === -1) return cur;
      const target = cur[idx];
      if (target.pk || target.name === '_id') { message.warning('_id 字段不能删除'); return cur; }
      const next = cur.slice();
      next.splice(idx, 1);
      const focus = next[Math.min(idx, next.length - 1)];
      setActiveRow(focus?.key ?? null);
      return next;
    });
  };

  // ============ 索引操作 ============
  const updateIndex = (key: number, patch: Partial<IndexRow>) => {
    setIndexes((cur) => cur.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  };
  const addIndex = () => {
    const k = idxKeySeq;
    setIdxKeySeq(k + 1);
    setIndexes((cur) => [...cur, {
      key: k, origName: null, name: '', columns: '',
      unique: false, sparse: false, comment: ''
    }]);
    setActiveIdxRow(k);
  };
  const deleteIndex = () => {
    if (activeIdxRow == null) { message.info('请先选中一行索引'); return; }
    setIndexes((cur) => {
      const idx = cur.findIndex((f) => f.key === activeIdxRow);
      if (idx === -1) return cur;
      const target = cur[idx];
      if (target.name === '_id_') { message.warning('_id_ 索引不能删除'); return cur; }
      const next = cur.slice();
      next.splice(idx, 1);
      const focus = next[Math.min(idx, next.length - 1)];
      setActiveIdxRow(focus?.key ?? null);
      return next;
    });
  };

  // ============ 校验 ============
  const validate = (): string | null => {
    const name = collName.trim();
    if (!name) return '请输入集合名';
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) return '集合名只能由字母数字下划线点号组成，且不以数字开头';
    if (validator.trim()) {
      try { JSON.parse(validator); }
      catch { return '校验器（validator）不是合法 JSON'; }
    }
    if (sampleDoc.trim()) {
      try { JSON.parse(sampleDoc); }
      catch { return '示例文档（preview 用）不是合法 JSON，请修正或清空'; }
    }
    for (const idx of indexes) {
      if (!idx.name.trim()) return '索引名称不能为空';
      if (!idx.columns.trim()) return `索引 "${idx.name}" 必须指定字段`;
      const keys = parseIndexColumns(idx.columns);
      if (Object.keys(keys).length === 0) return `索引 "${idx.name}" 字段语法错误，应为 "field:1, field2:-1" 或 "field:text"`;
      if (idx.partialFilter && idx.partialFilter.trim()) {
        try { JSON.parse(idx.partialFilter); } catch { return `索引 "${idx.name}" 的部分过滤器不是合法 JSON`; }
      }
    }
    return null;
  };

  // ============ 计算需执行的 mongosh 命令序列 ============
  const buildMongoCommands = (): string[] => {
    const cmds: string[] = [];
    const name = collName.trim();

    if (isNew) {
      // 1. createCollection（含 options）
      const options: Record<string, unknown> = {};
      if (capped) {
        options.capped = true;
        if (cappedSize !== undefined) options.size = cappedSize;
        if (cappedMax !== undefined) options.max = cappedMax;
      }
      if (tsField.trim()) {
        const ts: any = { timeField: tsField.trim() };
        if (tsMetaField.trim()) ts.metaField = tsMetaField.trim();
        if (tsGranularity) ts.granularity = tsGranularity;
        options.timeseries = ts;
      }
      if (validator.trim()) {
        try {
          options.validator = JSON.parse(validator);
          if (validationLevel !== 'off') options.validationLevel = validationLevel;
          options.validationAction = validationAction;
        } catch { /* validate() 已经拦截 */ }
      }
      if (Object.keys(options).length > 0) {
        cmds.push(`db.createCollection(${jsString(name)}, ${objectToMongoLiteral(options)});`);
      } else {
        cmds.push(`db.createCollection(${jsString(name)});`);
      }
    } else {
      // 重命名
      if (name !== origCollName) {
        cmds.push(`db.${origCollName}.renameCollection(${jsString(name)});`);
      }
      // 集合选项变化（capped 不能切换；timeseries 不能修改；只允许 collMod 改 validator）
      if (validator.trim()) {
        try {
          const v = JSON.parse(validator);
          const vCmd: any = { collMod: name, validator: v };
          if (validationLevel !== 'off') vCmd.validationLevel = validationLevel;
          vCmd.validationAction = validationAction;
          cmds.push(`db.runCommand(${objectToMongoLiteral(vCmd)});`);
        } catch { /* validate 已拦截 */ }
      } else if (validationLevel === 'off') {
        // 清掉校验器
        cmds.push(`db.runCommand({ "collMod": ${jsString(name)}, "validator": {} });`);
      }
    }

    // 索引差异：旧 - 新 = 删除；新增的 origName==null = 创建；name 改变 = 删旧建新
    const origByName = new Map(origIndexes.filter((i) => i.origName).map((i) => [i.origName as string, i]));
    const curByOrig = new Map(indexes.filter((i) => i.origName).map((i) => [i.origName as string, i]));
    for (const oi of origIndexes) {
      if (oi.origName && oi.name === '_id_') continue;
      if (oi.origName && !curByOrig.has(oi.origName)) {
        cmds.push(`db.${name}.dropIndex(${jsString(oi.origName)});`);
      }
    }
    for (const ci of indexes) {
      if (!ci.name.trim() || ci.name === '_id_') continue;
      const keys = parseIndexColumns(ci.columns);
      const opts: Record<string, unknown> = { name: ci.name };
      if (ci.unique) opts.unique = true;
      if (ci.sparse) opts.sparse = true;
      if (ci.ttlSeconds !== undefined && ci.ttlSeconds >= 0) opts.expireAfterSeconds = ci.ttlSeconds;
      if (ci.partialFilter && ci.partialFilter.trim()) {
        try { opts.partialFilterExpression = JSON.parse(ci.partialFilter); } catch { /* ignore */ }
      }
      if (ci.origName === null) {
        cmds.push(`db.${name}.createIndex(${objectToMongoLiteral(keys)}, ${objectToMongoLiteral(opts)});`);
      } else {
        const old = origByName.get(ci.origName);
        if (!old) continue;
        const sameKeys = JSON.stringify(parseIndexColumns(old.columns)) === JSON.stringify(keys);
        const sameUnique = old.unique === ci.unique;
        const sameSparse = old.sparse === ci.sparse;
        const sameTTL = old.ttlSeconds === ci.ttlSeconds;
        const sameName = old.name === ci.name;
        if (!(sameKeys && sameUnique && sameSparse && sameTTL && sameName)) {
          cmds.push(`db.${name}.dropIndex(${jsString(ci.origName)});`);
          cmds.push(`db.${name}.createIndex(${objectToMongoLiteral(keys)}, ${objectToMongoLiteral(opts)});`);
        }
      }
    }
    return cmds;
  };

  const previewSQL = useMemo(() => {
    try {
      const cmds = buildMongoCommands();
      if (cmds.length === 0) return '// 没有待提交的变更';
      return cmds.join('\n');
    } catch (e: any) {
      return `// 预览失败: ${e?.message ?? e}`;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collName, origCollName, indexes, origIndexes, capped, cappedSize, cappedMax, tsField, tsMetaField, tsGranularity, validator, validationLevel, validationAction, isNew]);

  // ============ 保存 ============
  const save = async () => {
    if (!conn || !db) { message.error('请先选择连接 / 数据库'); return; }
    const err = validate();
    if (err) { message.error(err); return; }
    const cmds = buildMongoCommands();
    if (cmds.length === 0) { message.info('没有需要提交的变更'); return; }

    setSaving(true);
    try {
      for (const cmd of cmds) {
        const r = await executeSQL(conn, cmd, db);
        if (r.error) throw new Error(`命令失败: ${cmd}\n${r.error}`);
      }
      message.success(`提交成功，共执行 ${cmds.length} 条命令`);
      setOrigCollName(collName);
      // 刷新索引
      indexLoadedRef.current = false;
      await loadIndexes(true);
    } catch (e: any) {
      Modal.error({ title: 'MongoDB 命令执行失败', content: e?.message ?? String(e), width: 720 });
    } finally {
      setSaving(false);
    }
  };

  const refreshAll = async () => {
    if (isNew) return;
    setLoading(true);
    indexLoadedRef.current = false;
    optsLoadedRef.current = false;
    try {
      const [cols, _] = await Promise.all([
        getTableColumns(conn!, db!, object as string),
        loadIndexes(true)
      ]);
      const rows = cols.map(fromRemoteCol);
      setFields(rows);
      await loadOptions(true);
    } catch (e: any) { message.error(`刷新失败: ${e?.message ?? e}`); }
    finally { setLoading(false); }
  };

  const tabsDef: { key: DTab; label: string }[] = [
    { key: 'fields', label: '字段（抽样）' },
    { key: 'index', label: '索引' },
    { key: 'options', label: '集合选项' },
    { key: 'preview', label: 'mongosh 预览' }
  ];

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs">
        <div className="sub-tab active">
          {isNew ? '新建集合' : `${object} - 集合`}
        </div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)', alignSelf: 'center' }}>
          MongoDB 集合 · 不强制 schema
        </span>
      </div>

      {/* 工具条 */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px',
        borderBottom: '1px solid var(--nv-border-subtle)', background: 'var(--nv-bg-strip)'
      }}>
        <Input
          size="small" value={collName} onChange={(e) => setCollName(e.target.value)}
          placeholder="集合名（必填）"
          style={{ width: 240 }}
          prefix={<TableIcon style={{ color: 'var(--nv-table-icon)', fontSize: 12 }} />}
        />
        <Button size="small" type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>
          {isNew ? '创建集合' : '保存变更'}
        </Button>
        {!isNew && (
          <Button size="small" icon={<ReloadOutlined />} onClick={refreshAll} disabled={loading}>刷新</Button>
        )}
        <span style={{ flex: 1 }} />
        <Tooltip title="MongoDB 集合的所有字段都通过抽样推断；新增字段不需要 DDL，直接 insertOne 即可。">
          <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>{loading ? <LoadingOutlined spin /> : '· 准备就绪'}</span>
        </Tooltip>
      </div>

      {/* 内部 tabs */}
      <div className="sub-tabs" style={{ borderTop: 'none' }}>
        {tabsDef.map((t) => (
          <div key={t.key} className={`sub-tab ${activeTab === t.key ? 'active' : ''}`} onClick={() => setActiveTab(t.key)}>{t.label}</div>
        ))}
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 8 }}>
        {activeTab === 'fields' && (
          <Spin spinning={loading}>
            <Alert
              type="info" showIcon
              message="抽样字段"
              description="MongoDB 没有 schema，这里展示从 200 条样本里推断出的字段 + 出现的 BSON 类型。修改字段名 / 类型不会真的改变历史文档，但会用于 $jsonSchema 校验器（保存到集合选项）。"
              style={{ marginBottom: 8 }}
            />
            <Space style={{ marginBottom: 8 }}>
              <Button size="small" icon={<PlusOutlined />} onClick={addField}>添加字段</Button>
              <Button size="small" icon={<DeleteOutlined />} onClick={deleteField} danger>删除字段</Button>
            </Space>
            <Table
              size="small" rowKey="key" pagination={false} dataSource={fields}
              rowClassName={(r) => r.key === activeRow ? 'editing-row' : ''}
              onRow={(r) => ({ onClick: () => setActiveRow(r.key) })}
              columns={[
                { title: '主键', dataIndex: 'pk', width: 50, align: 'center',
                  render: (_, r) => r.pk ? <KeyOutlined style={{ color: '#e5a14d' }} /> : null },
                { title: '字段名', dataIndex: 'name', width: 240,
                  render: (_, r) => <Input size="small" value={r.name} disabled={r.pk} onChange={(e) => updateField(r.key, { name: e.target.value })} /> },
                { title: '推断类型', dataIndex: 'type', width: 220,
                  render: (_, r) => <Select size="small" mode="tags" style={{ width: '100%' }}
                    value={r.type ? r.type.split('|') : []}
                    onChange={(v) => updateField(r.key, { type: v.join('|') })}
                    options={BSON_TYPES.map((b) => ({ value: b }))} /> },
                { title: '必填', dataIndex: 'required', width: 60, align: 'center',
                  render: (_, r) => <Checkbox checked={r.required} disabled={r.pk} onChange={(e) => updateField(r.key, { required: e.target.checked })} /> },
                { title: '注释', dataIndex: 'comment',
                  render: (_, r) => <Input size="small" value={r.comment} onChange={(e) => updateField(r.key, { comment: e.target.value })} /> }
              ]}
            />
          </Spin>
        )}

        {activeTab === 'index' && (
          <>
            <Space style={{ marginBottom: 8 }}>
              <Button size="small" icon={<PlusOutlined />} onClick={addIndex}>添加索引</Button>
              <Button size="small" icon={<DeleteOutlined />} onClick={deleteIndex} danger>删除索引</Button>
              <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>
                字段语法：<code>name:1, status:-1</code> ；text 索引用 <code>title:text</code> ；地理用 <code>loc:2dsphere</code>。
              </span>
            </Space>
            <Table
              size="small" rowKey="key" pagination={false} dataSource={indexes}
              rowClassName={(r) => r.key === activeIdxRow ? 'editing-row' : ''}
              onRow={(r) => ({ onClick: () => setActiveIdxRow(r.key) })}
              columns={[
                { title: '名称', dataIndex: 'name', width: 200,
                  render: (_, r) => <Input size="small" value={r.name} disabled={r.name === '_id_'} onChange={(e) => updateIndex(r.key, { name: e.target.value })} /> },
                { title: '字段', dataIndex: 'columns',
                  render: (_, r) => <Input size="small" value={r.columns} disabled={r.name === '_id_'} placeholder="name:1, status:-1" onChange={(e) => updateIndex(r.key, { columns: e.target.value })} /> },
                { title: 'unique', dataIndex: 'unique', width: 70, align: 'center',
                  render: (_, r) => <Checkbox checked={r.unique} onChange={(e) => updateIndex(r.key, { unique: e.target.checked })} /> },
                { title: 'sparse', dataIndex: 'sparse', width: 70, align: 'center',
                  render: (_, r) => <Checkbox checked={r.sparse} onChange={(e) => updateIndex(r.key, { sparse: e.target.checked })} /> },
                { title: 'TTL(秒)', dataIndex: 'ttlSeconds', width: 90,
                  render: (_, r) => <InputNumber size="small" min={0} value={r.ttlSeconds} onChange={(v) => updateIndex(r.key, { ttlSeconds: v as number })} style={{ width: '100%' }} /> },
                { title: 'partial', dataIndex: 'partialFilter', width: 220,
                  render: (_, r) => <Input size="small" value={r.partialFilter} placeholder='{"status":"active"}' onChange={(e) => updateIndex(r.key, { partialFilter: e.target.value })} /> },
                { title: '备注', dataIndex: 'comment', width: 180 }
              ]}
            />
          </>
        )}

        {activeTab === 'options' && (
          <div style={{ maxWidth: 720 }}>
            <h4 style={{ marginTop: 0 }}>Capped Collection（环形覆盖）</h4>
            <Space>
              <Checkbox checked={capped} disabled={!isNew} onChange={(e) => setCapped(e.target.checked)}>启用 capped</Checkbox>
              <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>仅创建时可设；既存集合不能切换</span>
            </Space>
            {capped && (
              <Space style={{ marginTop: 8 }}>
                <span>大小上限(byte)：</span>
                <InputNumber min={4096} step={1024} value={cappedSize} onChange={(v) => setCappedSize(v as number)} disabled={!isNew} placeholder="例如 1048576" />
                <span>最大文档数：</span>
                <InputNumber min={1} value={cappedMax} onChange={(v) => setCappedMax(v as number)} disabled={!isNew} placeholder="可选" />
              </Space>
            )}

            <h4 style={{ marginTop: 16 }}>时间序列（timeseries）</h4>
            <Space>
              <span>timeField：</span><Input value={tsField} onChange={(e) => setTsField(e.target.value)} disabled={!isNew} style={{ width: 160 }} placeholder="ts" />
              <span>metaField：</span><Input value={tsMetaField} onChange={(e) => setTsMetaField(e.target.value)} disabled={!isNew} style={{ width: 160 }} placeholder="可选" />
              <span>粒度：</span>
              <Select style={{ width: 120 }} value={tsGranularity} disabled={!isNew}
                onChange={(v) => setTsGranularity(v as any)}
                options={[
                  { value: '', label: '(默认)' },
                  { value: 'seconds' }, { value: 'minutes' }, { value: 'hours' }
                ]} />
            </Space>

            <h4 style={{ marginTop: 16 }}>JSON Schema 校验器</h4>
            <div style={{ color: 'var(--nv-text-muted)', fontSize: 11, marginBottom: 4 }}>
              MongoDB 通过 $jsonSchema 在写入时校验文档；非空时落到 collMod。
            </div>
            <Input.TextArea
              autoSize={{ minRows: 6, maxRows: 18 }}
              value={validator} onChange={(e) => setValidator(e.target.value)}
              placeholder={`{
  "$jsonSchema": {
    "bsonType": "object",
    "required": ["name"],
    "properties": {
      "name": { "bsonType": "string" }
    }
  }
}`} />
            <Space style={{ marginTop: 8 }}>
              <span>level：</span>
              <Select style={{ width: 120 }} value={validationLevel} onChange={(v) => setValidationLevel(v as any)} options={[
                { value: 'off', label: 'off（关闭）' },
                { value: 'strict' }, { value: 'moderate' }
              ]} />
              <span>action：</span>
              <Select style={{ width: 120 }} value={validationAction} onChange={(v) => setValidationAction(v as any)} options={[
                { value: 'error' }, { value: 'warn' }
              ]} />
            </Space>

            <h4 style={{ marginTop: 16 }}>样例文档（参考）</h4>
            <Input.TextArea
              autoSize={{ minRows: 4, maxRows: 12 }}
              value={sampleDoc} onChange={(e) => setSampleDoc(e.target.value)}
              placeholder='{"_id": "...", "name": "..."}'
            />
            <div style={{ color: 'var(--nv-text-muted)', fontSize: 11, marginTop: 4 }}>
              此处仅作展示，不会写入。
            </div>

            <h4 style={{ marginTop: 16 }}>注释</h4>
            <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="MongoDB 没有原生注释字段；这里仅作面板内备注" />
          </div>
        )}

        {activeTab === 'preview' && (
          <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ marginBottom: 8, color: 'var(--nv-text-muted)', fontSize: 11 }}>
              点击保存时将依次执行下面的命令；可复制到 mongosh 手动验证。
            </div>
            <pre style={{
              flex: 1, margin: 0, padding: 12,
              background: '#1e1e1e', color: '#e6e9ef',
              fontFamily: '"Cascadia Mono",Consolas,monospace',
              fontSize: 12.5, overflow: 'auto', borderRadius: 4, whiteSpace: 'pre-wrap'
            }}>{previewSQL}</pre>
            <div style={{ marginTop: 8 }}>
              <Button size="small" onClick={async () => {
                if (!conn || !db) return;
                try {
                  const ddl = await getCreateTableDDL(conn, db, object as string);
                  Modal.info({ title: `${object} - DDL`, width: 720, content: <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 500, overflow: 'auto' }}>{ddl}</pre> });
                } catch (e: any) { message.error(`获取 DDL 失败: ${e?.message ?? e}`); }
              }} disabled={isNew}>查看完整 DDL</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MongoCollectionDesignerPane;
