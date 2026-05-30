/**
 * Elasticsearch 数据浏览面板 —— Kibana / Discover 风格的文档查看与编辑。
 *
 * 设计目标：
 *   1) 文档（Documents）视图：可折叠的树状 JSON + 语法高亮
 *   2) 表格（Table）视图：仿 Kibana Discover 的字段选择 + 分页 + 排序
 *   3) JSON 视图：整页响应原文（Monaco 编辑器查看）
 *   4) 内置 JSON 编辑器：基于 Monaco，自带格式化 / 语法校验 / 错误提示
 *   5) 客户端搜索过滤、单字段 / 整文档复制、JSON / NDJSON / CSV 导出
 *
 * 与 DataGridPane 不同的是：本面板完全以"文档"为中心，
 * Elasticsearch 没有"行"概念，关系型表格的 PK / 列编辑器 / 批量改在这里都不合用。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Drawer,
  Dropdown,
  Empty,
  Input,
  MenuProps,
  message,
  Modal,
  Select,
  Spin,
  Tag,
  Tooltip
} from 'antd';
import {
  AppstoreOutlined,
  BarsOutlined,
  BranchesOutlined,
  CaretLeftOutlined,
  CaretRightOutlined,
  CheckOutlined,
  CloseOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  FileSearchOutlined,
  FilterOutlined,
  LoadingOutlined,
  MinusSquareOutlined,
  PlusOutlined,
  PlusSquareOutlined,
  ReloadOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  StepBackwardOutlined,
  StepForwardOutlined
} from '@ant-design/icons';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';

import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { useSettings } from '../../store/settings';
import { usePreferences } from '../../store/preferences';
import { getTableData, insertRow, updateRow, deleteRows } from '../../services/dbService';
import { downloadText } from '../../utils/fileIO';

// 元字段（来自 ES _source 之外）
const META_FIELDS = ['_id', '_index', '_score'] as const;
const META_SET = new Set<string>(META_FIELDS);

const DEFAULT_PAGE_SIZE = 50;
const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 200, 500];

type ViewMode = 'documents' | 'table' | 'json';

interface FlatField {
  /** 完整路径，例如 user.name */
  path: string;
  /** 出现次数（用于推断常用字段） */
  count: number;
  /** 简易类型推断 */
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null' | 'mixed';
}

const ElasticsearchPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const { connection: conn, database: db, object: index } = tab;
  const theme = useSettings((s) => s.theme);
  const recordsPrefs = usePreferences((s) => s.records);

  const cache = useConnections((s) => s.cache);
  const loadColumns = useConnections((s) => s.loadColumns);

  // ---- 列定义（来自 mapping） ----
  const tkey = `${db}.${index}`;
  const colInfo = conn ? cache[conn]?.columnsByTable[tkey] : undefined;
  const mappingColumns = useMemo(() => colInfo?.columns ?? [], [colInfo?.columns]);

  // ---- 分页 / 排序 / 视图 ----
  const [view, setView] = useState<ViewMode>('documents');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(recordsPrefs.pageSize > 0 && recordsPrefs.pageSize <= 1000 ? Math.min(recordsPrefs.pageSize, 500) : DEFAULT_PAGE_SIZE);
  const [sortBy, setSortBy] = useState<{ field: string; dir: 'asc' | 'desc' }[]>([]);

  // ---- 客户端搜索 ----
  const [filterText, setFilterText] = useState('');

  // ---- 服务端结果 ----
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // ---- 字段选择（Table 视图） ----
  const [selectedFields, setSelectedFields] = useState<string[]>(['_id']);
  const [showFieldsPanel, setShowFieldsPanel] = useState(true);

  // ---- 树状视图：每个文档的折叠状态 ----
  const [expandedDocs, setExpandedDocs] = useState<Record<string, boolean>>({});

  // ---- 编辑器抽屉 ----
  const [editingDoc, setEditingDoc] = useState<{
    rowKey: string;
    isNew: boolean;
    docId?: string;
    text: string;
    original?: Record<string, unknown>;
  } | null>(null);

  // ---- 拉数据 ----
  const reqSeqRef = useRef(0);
  const reload = async () => {
    if (!conn || !db || !index) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await getTableData(conn, db, index, page, pageSize);
      if (seq !== reqSeqRef.current) return;
      setRows(r.rows);
      setTotal(r.total);
    } catch (e: any) {
      if (seq !== reqSeqRef.current) return;
      setLoadError(e?.message ?? String(e));
      setRows([]);
      setTotal(0);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!conn || !db || !index) return;
    void loadColumns(conn, db, index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, index]);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, index, page, pageSize]);

  // 监听全局刷新事件（菜单 / F5）
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tabKey?: string }>).detail;
      if (!detail?.tabKey || detail.tabKey === tab.key) void reload();
    };
    window.addEventListener('navicat:datagrid-refresh', handler as EventListener);
    return () => window.removeEventListener('navicat:datagrid-refresh', handler as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, conn, db, index, page, pageSize]);

  // ---- 派生：字段清单 ----
  const allFields = useMemo<FlatField[]>(() => {
    const stats: Record<string, FlatField> = {};
    const visit = (val: unknown, prefix: string) => {
      if (val === null || val === undefined) {
        bump(stats, prefix, 'null');
        return;
      }
      if (Array.isArray(val)) {
        bump(stats, prefix, 'array');
        for (const v of val.slice(0, 4)) visit(v, prefix);
        return;
      }
      if (typeof val === 'object') {
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          visit(v, prefix ? `${prefix}.${k}` : k);
        }
        return;
      }
      if (typeof val === 'string') bump(stats, prefix, 'string');
      else if (typeof val === 'number') bump(stats, prefix, 'number');
      else if (typeof val === 'boolean') bump(stats, prefix, 'boolean');
      else bump(stats, prefix, 'mixed');
    };
    for (const r of rows) {
      // 顶层属性按 path 计数；嵌套 _source 内部对象再递归
      for (const [k, v] of Object.entries(r)) {
        if (META_SET.has(k)) {
          bump(stats, k, typeof v === 'number' ? 'number' : 'string');
          continue;
        }
        // 顶层值可能已经是 JSON 字符串（serializeEsValue 把对象/数组序列化了）
        if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
          try {
            visit(JSON.parse(v), k);
            continue;
          } catch { /* fall through */ }
        }
        visit(v, k);
      }
    }
    // 加上 mapping 给出的所有字段（即便当前页没出现也展示出来）
    for (const c of mappingColumns) {
      if (!stats[c.name]) stats[c.name] = { path: c.name, count: 0, type: 'mixed' };
    }
    // 排序：元字段在前，其余按出现次数倒序
    return Object.values(stats).sort((a, b) => {
      const am = META_SET.has(a.path) ? 0 : 1;
      const bm = META_SET.has(b.path) ? 0 : 1;
      if (am !== bm) return am - bm;
      if (b.count !== a.count) return b.count - a.count;
      return a.path.localeCompare(b.path);
    });
  }, [rows, mappingColumns]);

  function bump(stats: Record<string, FlatField>, path: string, t: FlatField['type']) {
    if (!path) return;
    const cur = stats[path];
    if (!cur) stats[path] = { path, count: 1, type: t };
    else {
      cur.count += 1;
      if (cur.type !== t && cur.type !== 'mixed') cur.type = 'mixed';
    }
  }

  // ---- 客户端过滤（仅当前页） ----
  const filteredRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => {
      try {
        return JSON.stringify(r).toLowerCase().includes(q);
      } catch {
        return false;
      }
    });
  }, [rows, filterText]);

  const sortedRows = useMemo(() => {
    if (sortBy.length === 0) return filteredRows;
    const fields = sortBy;
    return [...filteredRows].sort((a, b) => {
      for (const s of fields) {
        const av = getPath(a, s.field);
        const bv = getPath(b, s.field);
        if (av == null && bv == null) continue;
        if (av == null) return s.dir === 'asc' ? -1 : 1;
        if (bv == null) return s.dir === 'asc' ? 1 : -1;
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        if (cmp !== 0) return s.dir === 'asc' ? cmp : -cmp;
      }
      return 0;
    });
  }, [filteredRows, sortBy]);

  const totalPages = total > 0 ? Math.max(1, Math.ceil(total / pageSize)) : (rows.length > 0 ? page : 1);

  // ---- 编辑：打开抽屉 ----
  const openEditor = (row: Record<string, unknown> | null) => {
    if (row === null) {
      // 新增文档
      const tmpl = { /* 留空让用户自行填写 */ };
      setEditingDoc({
        rowKey: `__new_${Date.now()}`,
        isNew: true,
        text: JSON.stringify(tmpl, null, 2)
      });
      return;
    }
    const docId = row._id != null ? String(row._id) : undefined;
    setEditingDoc({
      rowKey: docId ?? `__doc_${Math.random()}`,
      isNew: false,
      docId,
      text: stringifyDoc(row, false, true),
      original: row
    });
  };

  // ---- 编辑：保存 ----
  const saveEditor = async (newText: string) => {
    if (!editingDoc || !conn || !db || !index) return;
    let parsed: any;
    try {
      parsed = JSON.parse(newText);
    } catch (e: any) {
      message.error(`JSON 解析失败: ${e.message}`);
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      message.error('文档必须是一个 JSON 对象');
      return;
    }

    try {
      if (editingDoc.isNew) {
        // 新增文档（_id 可选）
        const r = await insertRow(conn, db, index, parsed);
        message.success(`已写入文档（${r.affectedRows} 条），_id=${r.insertedId ?? '自动生成'}`);
      } else {
        // 更新文档：用 _id 作为主键
        const docId = parsed._id ?? editingDoc.docId;
        if (docId == null || docId === '') {
          message.error('文档缺少 _id，无法更新');
          return;
        }
        const changes: Record<string, unknown> = { ...parsed };
        delete changes._id;
        delete changes._index;
        delete changes._score;
        await updateDocById(conn, db, index, String(docId), changes);
        message.success('已更新文档');
      }
      setEditingDoc(null);
      await reload();
    } catch (e: any) {
      message.error(`保存失败: ${e?.message ?? e}`);
    }
  };

  // 用 _id 直接更新文档（ES 主键就是 _id）。dbService 已在底层抛错。
  const updateDocById = async (
    connName: string, dbName: string, table: string, id: string, changes: Record<string, unknown>
  ) => {
    return await updateRow(connName, dbName, table, ['_id'], { _id: id }, changes);
  };

  // ---- 删除文档 ----
  const deleteDoc = (row: Record<string, unknown>) => {
    const docId = row._id != null ? String(row._id) : '';
    if (!docId) { message.error('文档缺少 _id'); return; }
    Modal.confirm({
      title: '删除该文档？',
      icon: <ExclamationCircleOutlined />,
      content: <pre className="es-inline-json">{docId}</pre>,
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        try {
          const r = await deleteRows(conn!, db!, index!, ['_id'], [{ _id: docId }]);
          message.success(`已删除 ${r.affectedRows} 条`);
          await reload();
        } catch (e: any) {
          message.error(`删除失败: ${e?.message ?? e}`);
        }
      }
    });
  };

  // ---- 导出 ----
  const exportJSON = () => {
    if (sortedRows.length === 0) { message.info('无数据可导出'); return; }
    const ts = stamp();
    downloadText(JSON.stringify(sortedRows.map(deserializeRow), null, 2), `${index}_${ts}.json`, 'application/json');
  };
  const exportNDJSON = () => {
    if (sortedRows.length === 0) { message.info('无数据可导出'); return; }
    const ts = stamp();
    const text = sortedRows.map((r) => JSON.stringify(deserializeRow(r))).join('\n');
    downloadText(text, `${index}_${ts}.ndjson`, 'application/x-ndjson');
  };
  const exportCSV = () => {
    if (sortedRows.length === 0) { message.info('无数据可导出'); return; }
    const ts = stamp();
    const cols = selectedFields.length > 0 ? selectedFields : allFields.map((f) => f.path);
    const lines: string[] = [];
    lines.push(cols.map(csvCell).join(','));
    for (const r of sortedRows) {
      lines.push(cols.map((c) => csvCell(getPath(r, c))).join(','));
    }
    downloadText(lines.join('\n'), `${index}_${ts}.csv`, 'text/csv');
  };

  // ---- 工具：复制字段值 ----
  const copyText = (text: string, hint = '已复制') => {
    navigator.clipboard.writeText(text).then(
      () => message.success(hint),
      () => message.error('复制失败：请允许剪贴板权限')
    );
  };

  if (!conn || !db || !index) {
    return <div className="empty-tip">未选择索引</div>;
  }

  const noData = sortedRows.length === 0;

  return (
    <div className="flex-col es-pane" style={{ height: '100%' }}>
      {/* 顶部 sub-tabs（保持与 DataGrid 一致的视觉） */}
      <div className="sub-tabs">
        <div className={`sub-tab ${view === 'documents' ? 'active' : ''}`} onClick={() => setView('documents')}>
          <BranchesOutlined /> 文档
        </div>
        <div className={`sub-tab ${view === 'table' ? 'active' : ''}`} onClick={() => setView('table')}>
          <BarsOutlined /> 表格
        </div>
        <div className={`sub-tab ${view === 'json' ? 'active' : ''}`} onClick={() => setView('json')}>
          <CodeOutlined /> JSON
        </div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)', alignSelf: 'center' }}>
          Elasticsearch · {index}
        </span>
      </div>

      {/* 操作栏 */}
      <div className="action-bar es-action-bar">
        <Tooltip title="新增文档">
          <span className="act-btn" onClick={() => openEditor(null)}>
            <PlusOutlined style={{ color: '#3aa55a' }} />新增
          </span>
        </Tooltip>
        <span className="act-divider" />
        <Input
          size="small"
          allowClear
          placeholder="在当前页中搜索（字段 / 值 / JSON 子串）"
          prefix={<FileSearchOutlined />}
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          style={{ width: 280 }}
        />
        {sortBy.length > 0 && (
          <Tag closable onClose={() => setSortBy([])} style={{ margin: 0 }}>
            排序: {sortBy.map((s) => `${s.field} ${s.dir === 'asc' ? '↑' : '↓'}`).join(', ')}
          </Tag>
        )}
        <span className="act-divider" />
        <Tooltip title="刷新">
          <span className="act-btn" onClick={() => reload()}>
            <ReloadOutlined />刷新
          </span>
        </Tooltip>
        <Dropdown
          trigger={['click']}
          menu={{
            items: [
              { key: 'json', icon: <DownloadOutlined />, label: '导出 JSON 数组', onClick: exportJSON },
              { key: 'ndjson', icon: <DownloadOutlined />, label: '导出 NDJSON（_bulk 友好）', onClick: exportNDJSON },
              { key: 'csv', icon: <DownloadOutlined />, label: '导出 CSV（按选中字段）', onClick: exportCSV }
            ]
          }}
        >
          <span className="act-btn">
            <DownloadOutlined />导出
          </span>
        </Dropdown>
        <span className="act-divider" />
        <Tooltip title={view === 'table' ? '隐藏字段面板' : '只在表格视图可用'}>
          <span
            className="act-btn"
            onClick={() => view === 'table' && setShowFieldsPanel((v) => !v)}
            style={{ opacity: view === 'table' ? 1 : 0.5 }}
          >
            <AppstoreOutlined />字段
          </span>
        </Tooltip>
        <Tooltip title="收起所有文档">
          <span className="act-btn" onClick={() => setExpandedDocs({})} style={{ opacity: view === 'documents' ? 1 : 0.5 }}>
            <MinusSquareOutlined />全部折叠
          </span>
        </Tooltip>
        <Tooltip title="展开所有文档">
          <span
            className="act-btn"
            onClick={() => {
              const next: Record<string, boolean> = {};
              for (const r of sortedRows) next[docKey(r)] = true;
              setExpandedDocs(next);
            }}
            style={{ opacity: view === 'documents' ? 1 : 0.5 }}
          >
            <PlusSquareOutlined />全部展开
          </span>
        </Tooltip>
      </div>

      {loadError && (
        <div className="es-error-bar">
          <ExclamationCircleOutlined /> {loadError}
        </div>
      )}

      <div className="es-body" style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {view === 'table' && showFieldsPanel && (
          <FieldsSidebar
            fields={allFields}
            selected={selectedFields}
            onChange={setSelectedFields}
          />
        )}

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', position: 'relative', background: 'var(--nv-bg-workspace)' }}>
          <Spin spinning={loading} indicator={<LoadingOutlined spin style={{ fontSize: 22 }} />}>
            {noData ? (
              <div style={{ padding: 32 }}>
                <Empty
                  description={loading ? '加载中...' : (filterText ? '当前页未匹配过滤条件' : '索引中暂无文档')}
                />
              </div>
            ) : view === 'documents' ? (
              <DocumentsView
                rows={sortedRows}
                expandedDocs={expandedDocs}
                onToggleDoc={(k) => setExpandedDocs((cur) => ({ ...cur, [k]: !cur[k] }))}
                onEdit={openEditor}
                onDelete={deleteDoc}
                onCopyDoc={(r) => copyText(stringifyDoc(r, true, true), '已复制整个文档')}
                onCopyField={(p, v) => copyText(formatScalarForCopy(v), `已复制 ${p}`)}
                onAddFilter={(p, v) => {
                  setFilterText(`${formatScalarForCopy(v)}`);
                }}
              />
            ) : view === 'table' ? (
              <TableView
                rows={sortedRows}
                fields={selectedFields.length > 0 ? selectedFields : ['_id']}
                sortBy={sortBy}
                onToggleSort={(field, additive) => toggleSort(field, additive, setSortBy)}
                onEdit={openEditor}
                onDelete={deleteDoc}
                onCopyDoc={(r) => copyText(stringifyDoc(r, true, true), '已复制整个文档')}
                onCopyField={(p, v) => copyText(formatScalarForCopy(v), `已复制 ${p}`)}
              />
            ) : (
              <RawJsonView rows={sortedRows} theme={theme} />
            )}
          </Spin>
        </div>
      </div>

      {/* 底部分页 / 状态栏 */}
      <div className="grid-footer es-grid-footer">
        <Tooltip title="开始"><span className="nav-icon-btn" onClick={() => setPage(1)}><StepBackwardOutlined /></span></Tooltip>
        <Tooltip title="上一页"><span className="nav-icon-btn" onClick={() => setPage(Math.max(1, page - 1))}><CaretLeftOutlined /></span></Tooltip>
        <Tooltip title="下一页"><span className="nav-icon-btn" onClick={() => setPage(Math.min(totalPages, page + 1))}><CaretRightOutlined /></span></Tooltip>
        <Tooltip title="结束"><span className="nav-icon-btn" onClick={() => setPage(totalPages)}><StepForwardOutlined /></span></Tooltip>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--nv-text-muted)' }}>每页:</span>
          <Select
            size="small"
            value={pageSize}
            onChange={(v) => { setPageSize(v); setPage(1); }}
            options={PAGE_SIZE_OPTIONS.map((n) => ({ value: n, label: n }))}
            style={{ width: 80 }}
          />
        </span>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12, color: 'var(--nv-text-muted)', fontSize: 11 }}>
          <span>共 {total.toLocaleString()} 条匹配（当前页 {sortedRows.length} / {rows.length}）</span>
          <span>第 {page} / {totalPages} 页</span>
        </span>
      </div>

      {/* JSON 编辑器抽屉 */}
      <DocEditorDrawer
        open={editingDoc != null}
        initialText={editingDoc?.text ?? ''}
        title={editingDoc?.isNew ? '新增文档' : `编辑文档 · _id=${editingDoc?.docId ?? '(无)'}`}
        theme={theme}
        onClose={() => setEditingDoc(null)}
        onSave={saveEditor}
      />
    </div>
  );
};

// =============================================================================
// 字段侧栏
// =============================================================================
const FieldsSidebar: React.FC<{
  fields: FlatField[];
  selected: string[];
  onChange: (next: string[]) => void;
}> = ({ fields, selected, onChange }) => {
  const [keyword, setKeyword] = useState('');
  const lower = keyword.trim().toLowerCase();
  const shown = lower ? fields.filter((f) => f.path.toLowerCase().includes(lower)) : fields;

  const selectedSet = new Set(selected);
  const selectedFields = fields.filter((f) => selectedSet.has(f.path));
  const availableFields = shown.filter((f) => !selectedSet.has(f.path));

  return (
    <div className="es-fields-sidebar">
      <div className="es-fields-header">
        <Input
          size="small"
          allowClear
          placeholder="搜索字段..."
          prefix={<FilterOutlined />}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>
      <div className="es-fields-section">
        <div className="es-fields-title">已选字段 ({selectedFields.length})</div>
        {selectedFields.length === 0 && <div className="es-fields-empty">未选字段，默认显示 _id 与文档摘要</div>}
        {selectedFields.map((f) => (
          <div key={f.path} className="es-field-row es-field-row--selected">
            <span className="es-field-type">{shortType(f.type)}</span>
            <span className="es-field-name" title={f.path}>{f.path}</span>
            <Tooltip title="移除字段">
              <span className="es-field-action" onClick={() => onChange(selected.filter((p) => p !== f.path))}>
                <CloseOutlined />
              </span>
            </Tooltip>
          </div>
        ))}
      </div>
      <div className="es-fields-section">
        <div className="es-fields-title">可用字段 ({availableFields.length})</div>
        {availableFields.map((f) => (
          <div key={f.path} className="es-field-row">
            <span className="es-field-type">{shortType(f.type)}</span>
            <span className="es-field-name" title={f.path}>{f.path}</span>
            <Tooltip title="加入表格">
              <span className="es-field-action" onClick={() => onChange([...selected, f.path])}>
                <PlusOutlined />
              </span>
            </Tooltip>
          </div>
        ))}
      </div>
    </div>
  );
};

// =============================================================================
// 文档（树）视图
// =============================================================================
const DocumentsView: React.FC<{
  rows: Record<string, unknown>[];
  expandedDocs: Record<string, boolean>;
  onToggleDoc: (key: string) => void;
  onEdit: (row: Record<string, unknown>) => void;
  onDelete: (row: Record<string, unknown>) => void;
  onCopyDoc: (row: Record<string, unknown>) => void;
  onCopyField: (path: string, value: unknown) => void;
  onAddFilter: (path: string, value: unknown) => void;
}> = ({ rows, expandedDocs, onToggleDoc, onEdit, onDelete, onCopyDoc, onCopyField, onAddFilter }) => {
  return (
    <div className="es-documents-list">
      {rows.map((row, i) => {
        const key = docKey(row, i);
        const expanded = expandedDocs[key] !== false; // 默认展开
        const id = row._id != null ? String(row._id) : '(no _id)';
        const idx = row._index != null ? String(row._index) : '';
        const score = row._score != null ? String(row._score) : '';
        return (
          <div className="es-doc-card" key={key}>
            <div className="es-doc-header" onClick={() => onToggleDoc(key)}>
              <span className={`es-doc-chevron ${expanded ? 'expanded' : ''}`}>▸</span>
              <span className="es-doc-id" title="文档 _id">{id}</span>
              {idx && <span className="es-doc-meta">_index: {idx}</span>}
              {score && score !== 'null' && <span className="es-doc-meta">_score: {score}</span>}
              <span className="es-doc-actions" onClick={(e) => e.stopPropagation()}>
                <Tooltip title="复制整个文档 (JSON)">
                  <Button type="text" size="small" icon={<CopyOutlined />} onClick={() => onCopyDoc(row)} />
                </Tooltip>
                <Tooltip title="编辑文档">
                  <Button type="text" size="small" icon={<EditOutlined />} onClick={() => onEdit(row)} />
                </Tooltip>
                <Tooltip title="删除文档">
                  <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => onDelete(row)} />
                </Tooltip>
              </span>
            </div>
            {expanded && (
              <div className="es-doc-body">
                <JsonNode
                  value={normalizeForView(row)}
                  path=""
                  level={0}
                  defaultOpen
                  onCopyField={onCopyField}
                  onAddFilter={onAddFilter}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

// =============================================================================
// 表格视图 —— Kibana Discover 风格：单元格点击可加为过滤
// =============================================================================
const TableView: React.FC<{
  rows: Record<string, unknown>[];
  fields: string[];
  sortBy: { field: string; dir: 'asc' | 'desc' }[];
  onToggleSort: (field: string, additive: boolean) => void;
  onEdit: (row: Record<string, unknown>) => void;
  onDelete: (row: Record<string, unknown>) => void;
  onCopyDoc: (row: Record<string, unknown>) => void;
  onCopyField: (path: string, value: unknown) => void;
}> = ({ rows, fields, sortBy, onToggleSort, onEdit, onDelete, onCopyDoc, onCopyField }) => {
  const showSummary = fields.length <= 1;
  return (
    <div className="es-table-wrap">
      <table className="es-kibana-table">
        <thead>
          <tr>
            <th style={{ width: 28 }}></th>
            {fields.map((f) => {
              const s = sortBy.find((x) => x.field === f);
              return (
                <th
                  key={f}
                  className="es-th"
                  onClick={(e) => onToggleSort(f, e.shiftKey)}
                  title="点击切换排序；Shift+点击多列"
                >
                  <span className="es-th-name">{f}</span>
                  {s && (s.dir === 'asc'
                    ? <SortAscendingOutlined style={{ color: 'var(--nv-brand)', fontSize: 11 }} />
                    : <SortDescendingOutlined style={{ color: 'var(--nv-brand)', fontSize: 11 }} />)}
                </th>
              );
            })}
            {showSummary && <th className="es-th es-th-summary">文档</th>}
            <th style={{ width: 110, textAlign: 'right' }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const k = docKey(r, i);
            return (
              <tr key={k} className="es-row">
                <td className="es-cell es-cell-handle">›</td>
                {fields.map((f) => {
                  const v = getPath(r, f);
                  return (
                    <td key={f} className="es-cell" title={typeof v === 'string' ? v : JSON.stringify(v)}>
                      <Dropdown
                        trigger={['contextMenu']}
                        menu={{
                          items: [
                            { key: 'copy', icon: <CopyOutlined />, label: '复制单元格值', onClick: () => onCopyField(f, v) },
                            { key: 'copy-doc', icon: <CopyOutlined />, label: '复制整个文档', onClick: () => onCopyDoc(r) },
                            { type: 'divider' },
                            { key: 'sort-asc', icon: <SortAscendingOutlined />, label: `按 ${f} 升序`, onClick: () => onToggleSort(f, false) },
                            { key: 'sort-desc', icon: <SortDescendingOutlined />, label: `按 ${f} 降序`, onClick: () => onToggleSort(f, false) }
                          ]
                        }}
                      >
                        <span><CellValue value={v} /></span>
                      </Dropdown>
                    </td>
                  );
                })}
                {showSummary && (
                  <td className="es-cell es-cell-summary">
                    <DocSummary row={r} />
                  </td>
                )}
                <td className="es-cell" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <Tooltip title="编辑"><Button type="text" size="small" icon={<EditOutlined />} onClick={() => onEdit(r)} /></Tooltip>
                  <Tooltip title="复制"><Button type="text" size="small" icon={<CopyOutlined />} onClick={() => onCopyDoc(r)} /></Tooltip>
                  <Tooltip title="删除"><Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => onDelete(r)} /></Tooltip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

// =============================================================================
// 原始 JSON 视图（整页响应）
// =============================================================================
const RawJsonView: React.FC<{
  rows: Record<string, unknown>[];
  theme: 'light' | 'dark';
}> = ({ rows, theme }) => {
  const text = useMemo(() => JSON.stringify(rows.map(deserializeRow), null, 2), [rows]);
  return (
    <div className="es-json-view">
      <Editor
        height="100%"
        language="json"
        value={text}
        theme={theme === 'dark' ? 'vs-dark' : 'light'}
        options={{
          readOnly: true,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          fontSize: 12,
          wordWrap: 'on',
          renderWhitespace: 'selection',
          folding: true,
          foldingStrategy: 'indentation',
          lineNumbers: 'on'
        }}
      />
    </div>
  );
};

// =============================================================================
// 文档摘要（Kibana Discover 风格的紧凑字段:值串）
// =============================================================================
const DocSummary: React.FC<{ row: Record<string, unknown> }> = ({ row }) => {
  const norm = normalizeForView(row);
  const entries = Object.entries(norm).filter(([k]) => !META_SET.has(k));
  if (entries.length === 0) return <span className="muted">(空文档)</span>;
  return (
    <span className="es-doc-summary">
      {entries.slice(0, 12).map(([k, v]) => (
        <span key={k} className="es-doc-summary-entry">
          <span className="es-doc-summary-key">{k}</span>:
          <span className="es-doc-summary-value">{summarizeValue(v)}</span>
        </span>
      ))}
      {entries.length > 12 && <span className="muted"> …+{entries.length - 12} 字段</span>}
    </span>
  );
};

// =============================================================================
// 表格单元格值（带类型颜色）
// =============================================================================
const CellValue: React.FC<{ value: unknown }> = ({ value }) => {
  if (value === null || value === undefined) return <span className="es-tok-null">null</span>;
  if (typeof value === 'string') {
    // 看起来像 JSON 对象/数组的字符串：紧凑展示
    if (value.startsWith('{') || value.startsWith('[')) {
      return <span className="es-tok-json">{value.length > 80 ? value.slice(0, 80) + '...' : value}</span>;
    }
    return <span className="es-tok-string">{`"${value.length > 120 ? value.slice(0, 120) + '...' : value}"`}</span>;
  }
  if (typeof value === 'number') return <span className="es-tok-number">{value}</span>;
  if (typeof value === 'boolean') return <span className="es-tok-bool">{String(value)}</span>;
  if (typeof value === 'object') return <span className="es-tok-json">{JSON.stringify(value)}</span>;
  return <span>{String(value)}</span>;
};

// =============================================================================
// 可折叠 JSON 节点（带语法高亮 / 右键菜单）
// =============================================================================
const JsonNode: React.FC<{
  value: unknown;
  path: string;
  level: number;
  defaultOpen?: boolean;
  onCopyField: (path: string, value: unknown) => void;
  onAddFilter: (path: string, value: unknown) => void;
}> = ({ value, path, level, defaultOpen, onCopyField, onAddFilter }) => {
  const [open, setOpen] = useState(level < 2 || !!defaultOpen);

  if (value === null) {
    return <ScalarNode path={path} value={null} onCopy={onCopyField} onFilter={onAddFilter} />;
  }
  if (Array.isArray(value)) {
    return (
      <div className="es-json-array">
        <span className="es-json-bracket" onClick={() => setOpen((v) => !v)}>
          <span className={`es-json-chevron ${open ? 'expanded' : ''}`}>▸</span>
          [ <span className="es-json-meta">{value.length} items</span> {!open && ']'}
        </span>
        {open && (
          <div className="es-json-children" style={{ marginLeft: 16 }}>
            {value.map((v, i) => (
              <div key={i} className="es-json-row">
                <span className="es-json-key">{i}</span>
                <span className="es-json-colon">:</span>
                <JsonNode
                  value={v}
                  path={path ? `${path}[${i}]` : `[${i}]`}
                  level={level + 1}
                  onCopyField={onCopyField}
                  onAddFilter={onAddFilter}
                />
              </div>
            ))}
            <div className="es-json-bracket">]</div>
          </div>
        )}
      </div>
    );
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return (
      <div className="es-json-object">
        <span className="es-json-bracket" onClick={() => setOpen((v) => !v)}>
          <span className={`es-json-chevron ${open ? 'expanded' : ''}`}>▸</span>
          {'{ '}<span className="es-json-meta">{entries.length} fields</span>{!open && ' }'}
        </span>
        {open && (
          <div className="es-json-children" style={{ marginLeft: 16 }}>
            {entries.map(([k, v]) => (
              <div key={k} className="es-json-row">
                <Dropdown
                  trigger={['contextMenu']}
                  menu={{
                    items: keyMenu(path ? `${path}.${k}` : k, v, onCopyField, onAddFilter)
                  }}
                >
                  <span className="es-json-key">{`"${k}"`}</span>
                </Dropdown>
                <span className="es-json-colon">:</span>
                <JsonNode
                  value={v}
                  path={path ? `${path}.${k}` : k}
                  level={level + 1}
                  onCopyField={onCopyField}
                  onAddFilter={onAddFilter}
                />
              </div>
            ))}
            <div className="es-json-bracket">{'}'}</div>
          </div>
        )}
      </div>
    );
  }
  return <ScalarNode path={path} value={value} onCopy={onCopyField} onFilter={onAddFilter} />;
};

const ScalarNode: React.FC<{
  path: string;
  value: unknown;
  onCopy: (path: string, value: unknown) => void;
  onFilter: (path: string, value: unknown) => void;
}> = ({ path, value, onCopy, onFilter }) => {
  return (
    <Dropdown trigger={['contextMenu']} menu={{ items: scalarMenu(path, value, onCopy, onFilter) }}>
      <span><CellValue value={value} /></span>
    </Dropdown>
  );
};

function keyMenu(path: string, value: unknown, onCopy: (p: string, v: unknown) => void, onFilter: (p: string, v: unknown) => void): MenuProps['items'] {
  return [
    { key: 'copy-path', icon: <CopyOutlined />, label: `复制路径: ${path}`, onClick: () => onCopy(path, path) },
    { key: 'copy-value', icon: <CopyOutlined />, label: '复制值', onClick: () => onCopy(path, value) },
    { key: 'add-filter', icon: <FilterOutlined />, label: '加入页内过滤', onClick: () => onFilter(path, value) }
  ];
}

function scalarMenu(path: string, value: unknown, onCopy: (p: string, v: unknown) => void, onFilter: (p: string, v: unknown) => void): MenuProps['items'] {
  return [
    { key: 'copy', icon: <CopyOutlined />, label: '复制值', onClick: () => onCopy(path, value) },
    { key: 'copy-path', icon: <CopyOutlined />, label: `复制路径 ${path}`, onClick: () => onCopy(path, path) },
    { key: 'filter', icon: <FilterOutlined />, label: '加入页内过滤', onClick: () => onFilter(path, value) }
  ];
}

// =============================================================================
// 文档编辑器抽屉（Monaco JSON）
// =============================================================================
const DocEditorDrawer: React.FC<{
  open: boolean;
  initialText: string;
  title: string;
  theme: 'light' | 'dark';
  onClose: () => void;
  onSave: (text: string) => void | Promise<void>;
}> = ({ open, initialText, title, theme, onClose, onSave }) => {
  const [text, setText] = useState(initialText);
  const [parseError, setParseError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);

  // open / initialText 变化时重置
  useEffect(() => {
    if (open) {
      setText(initialText);
      setParseError(null);
    }
  }, [open, initialText]);

  // 校验当前文本
  useEffect(() => {
    if (!text.trim()) { setParseError(null); return; }
    try {
      JSON.parse(text);
      setParseError(null);
    } catch (e: any) {
      setParseError(e?.message ?? '无效 JSON');
    }
  }, [text]);

  const format = () => {
    try {
      const parsed = JSON.parse(text);
      setText(JSON.stringify(parsed, null, 2));
      message.success('已格式化');
    } catch (e: any) {
      message.error(`无法格式化：${e?.message ?? e}`);
    }
  };

  const minify = () => {
    try {
      const parsed = JSON.parse(text);
      setText(JSON.stringify(parsed));
    } catch (e: any) {
      message.error(`无法压缩：${e?.message ?? e}`);
    }
  };

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => message.success('已复制到剪贴板'),
      () => message.error('复制失败')
    );
  };

  const handleSave = async () => {
    if (parseError) { message.error('JSON 校验未通过，无法保存'); return; }
    try { setSaving(true); await onSave(text); } finally { setSaving(false); }
  };

  return (
    <Drawer
      title={title}
      placement="right"
      width={720}
      open={open}
      onClose={onClose}
      destroyOnClose
      styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column' } }}
      extra={
        <span style={{ display: 'inline-flex', gap: 8 }}>
          <Button size="small" icon={<CodeOutlined />} onClick={format}>格式化</Button>
          <Button size="small" onClick={minify}>压缩</Button>
          <Button size="small" icon={<CopyOutlined />} onClick={copy}>复制</Button>
          <Button
            size="small"
            type="primary"
            icon={<CheckOutlined />}
            loading={saving}
            disabled={!!parseError}
            onClick={handleSave}
          >
            保存
          </Button>
        </span>
      }
    >
      <div style={{ flex: 1, minHeight: 0 }}>
        <Editor
          height="100%"
          language="json"
          value={text}
          onChange={(v) => setText(v ?? '')}
          theme={theme === 'dark' ? 'vs-dark' : 'light'}
          onMount={(ed, m) => { editorRef.current = ed; monacoRef.current = m; }}
          options={{
            minimap: { enabled: false },
            fontSize: 12,
            wordWrap: 'on',
            lineNumbers: 'on',
            tabSize: 2,
            formatOnPaste: true,
            scrollBeyondLastLine: false
          }}
        />
      </div>
      <div className={`es-editor-status ${parseError ? 'has-error' : ''}`}>
        {parseError ? (
          <span><ExclamationCircleOutlined /> {parseError}</span>
        ) : (
          <span><CheckOutlined /> JSON 校验通过</span>
        )}
      </div>
    </Drawer>
  );
};

// =============================================================================
// 工具函数
// =============================================================================

function docKey(row: Record<string, unknown>, idx?: number): string {
  if (row._id != null) return String(row._id);
  if (typeof idx === 'number') return `__row_${idx}`;
  return `__row_${Math.random().toString(36).slice(2)}`;
}

function getPath(row: Record<string, unknown>, path: string): unknown {
  if (!path) return row;
  if (META_SET.has(path)) return row[path];
  // 先看顶层（ES 已展平的字符串值）
  if (Object.prototype.hasOwnProperty.call(row, path)) {
    const v = row[path];
    if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
      try { return JSON.parse(v); } catch { return v; }
    }
    return v;
  }
  // 否则按点路径取
  const parts = path.split('.');
  let cur: any = row;
  for (const p of parts) {
    if (cur == null) return undefined;
    if (typeof cur === 'string') {
      try { cur = JSON.parse(cur); } catch { return undefined; }
    }
    cur = cur[p];
  }
  return cur;
}

/** 把驱动序列化的字符串还原成对象（用于"复制""导出"等场景） */
function deserializeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
      try { out[k] = JSON.parse(v); continue; } catch { /* fall */ }
    }
    out[k] = v;
  }
  return out;
}

/** 为视图把字符串化的对象 / 数组还原成结构 */
function normalizeForView(row: Record<string, unknown>): Record<string, unknown> {
  return deserializeRow(row);
}

function stringifyDoc(row: Record<string, unknown>, withMeta: boolean, pretty: boolean): string {
  const out: Record<string, unknown> = {};
  if (withMeta) {
    for (const m of META_FIELDS) if (row[m] != null) out[m] = row[m];
  }
  const norm = deserializeRow(row);
  for (const [k, v] of Object.entries(norm)) {
    if (!withMeta && META_SET.has(k)) continue;
    if (withMeta && META_SET.has(k)) continue; // 已写过
    out[k] = v;
  }
  return pretty ? JSON.stringify(out, null, 2) : JSON.stringify(out);
}

function formatScalarForCopy(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

function summarizeValue(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return v.length > 40 ? `"${v.slice(0, 40)}…"` : `"${v}"`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 40 ? s.slice(0, 40) + '…' : s;
  } catch { return String(v); }
}

function shortType(t: FlatField['type']): string {
  switch (t) {
    case 'string': return 't';
    case 'number': return '#';
    case 'boolean': return 'b';
    case 'object': return '{}';
    case 'array': return '[]';
    case 'null': return '∅';
    default: return '?';
  }
}

function toggleSort(
  field: string,
  additive: boolean,
  setter: React.Dispatch<React.SetStateAction<{ field: string; dir: 'asc' | 'desc' }[]>>
) {
  setter((cur) => {
    const existing = cur.find((s) => s.field === field);
    if (!additive) {
      if (!existing) return [{ field, dir: 'asc' }];
      if (existing.dir === 'asc') return [{ field, dir: 'desc' }];
      return [];
    }
    const without = cur.filter((s) => s.field !== field);
    if (!existing) return [...without, { field, dir: 'asc' }];
    if (existing.dir === 'asc') return [...without, { field, dir: 'desc' }];
    return without;
  });
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function stamp(): string {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

export default ElasticsearchPane;
