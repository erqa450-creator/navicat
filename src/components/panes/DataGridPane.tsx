import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Input, Table, Tooltip, Tag, message, Spin, Modal, Dropdown, MenuProps, Select,
  InputNumber, DatePicker, Checkbox, Empty
} from 'antd';
import {
  ReloadOutlined,
  PlusOutlined,
  MinusOutlined,
  CheckOutlined,
  CloseOutlined,
  FilterOutlined,
  StepBackwardOutlined,
  StepForwardOutlined,
  CaretLeftOutlined,
  CaretRightOutlined,
  SortAscendingOutlined,
  SortDescendingOutlined,
  SaveOutlined,
  KeyOutlined,
  LoadingOutlined,
  ExportOutlined
} from '@ant-design/icons';
import dayjs from 'dayjs';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { usePreferences } from '../../store/preferences';
import type { RemoteColumn } from '../../services/dbService';
import {
  getTableData,
  insertRow,
  queryTablePage,
  updateRow,
  deleteRows,
  updateRowBySnapshot,
  deleteRowBySnapshot
} from '../../services/dbService';
import { downloadText, toCSV, toJSON } from '../../utils/fileIO';
import { inferCellInput, CellInputMeta, DbType } from '../../utils/sqlDialects';

type RowKey = number;

interface PendingChange {
  changes: Record<string, unknown>;
  /** 这一行加载时的全列原始快照（用于 WHERE 匹配） */
  origSnapshot: Record<string, unknown>;
}
interface NewRow { tempKey: string; data: Record<string, unknown>; }

const DEFAULT_PAGE_SIZE = 200;
const PAGE_SIZE_OPTIONS = [50, 100, 200, 500, 1000, 2000];

const DataGridPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const recordsPrefs = usePreferences((s) => s.records);
  const { connection: conn, database: db, object: tableName } = tab;
  const cache = useConnections((s) => s.cache);
  const loadColumns = useConnections((s) => s.loadColumns);
  const connType = useConnections((s) => s.connections.find((c) => c.name === conn)?.type) as DbType | undefined;

  // 分页 / 排序 / 筛选
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(recordsPrefs.pageSize || DEFAULT_PAGE_SIZE);
  const [sortBy, setSortBy] = useState<{ col: string; dir: 'asc' | 'desc' }[]>([]);
  const [keyword, setKeyword] = useState('');
  const [committedKeyword, setCommittedKeyword] = useState('');
  const [whereClause, setWhereClause] = useState('');
  const [committedWhere, setCommittedWhere] = useState('');

  // 视图 / 编辑状态
  const [view, setView] = useState<'data' | 'structure'>('data');
  const [selectedKeys, setSelectedKeys] = useState<RowKey[]>([]);
  const [editing, setEditing] = useState<{ key: RowKey | string; col: string } | null>(null);

  const [pendingEdits, setPendingEdits] = useState<Record<RowKey, PendingChange>>({});
  const [pendingDeletes, setPendingDeletes] = useState<{ key: RowKey; origSnapshot: Record<string, unknown> }[]>([]);
  const [newRows, setNewRows] = useState<NewRow[]>([]);
  const [saving, setSaving] = useState(false);

  // 服务器返回的当前页
  const [pageRows, setPageRows] = useState<Record<string, unknown>[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // 单元格右键菜单
  const [cellCtx, setCellCtx] = useState<{ rowKey: RowKey | string; col: string; value: unknown; kind: 'existing' | 'new' } | null>(null);
  const [bigEditOpen, setBigEditOpen] = useState<{ rowKey: RowKey | string; kind: 'existing' | 'new'; col: string; value: unknown; meta: CellInputMeta } | null>(null);

  const tkey = `${db}.${tableName}`;
  const c = conn ? cache[conn] : undefined;
  const colInfo = c?.columnsByTable[tkey];

  const columns: RemoteColumn[] = colInfo?.columns ?? [];
  const pkColumns = columns.filter((c) => c.pk).map((c) => c.name);
  const hasPk = pkColumns.length > 0;
  /** 用于 WHERE 匹配：有主键就用主键，否则用全部列 */
  const matchCols = hasPk ? pkColumns : columns.map((c) => c.name);

  // 加载列定义
  useEffect(() => {
    if (!conn || !db || !tableName) return;
    loadColumns(conn, db, tableName);
  }, [conn, db, tableName, loadColumns]);

  // 服务端取数：分页 / 排序 / 筛选变化时重拉
  const reqSeqRef = useRef(0);
  const reload = async () => {
    if (!conn || !db || !tableName) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const r = await queryTablePage(conn, connType, db, tableName, {
        page, pageSize, orderBy: sortBy.map((s) => ({ column: s.col, dir: s.dir })),
        whereClause: committedWhere,
        keyword: committedKeyword,
        keywordColumns: columns.map((c) => c.name)
      });
      if (seq !== reqSeqRef.current) return; // 被新请求覆盖
      if (r.error && r.total === 0) {
        setLoadError(r.error);
        setPageRows([]); setTotal(0);
        return;
      }
      setPageRows(r.rows);
      setTotal(r.total);
      if (r.error) setLoadError(`COUNT 失败: ${r.error}（页数据已加载）`);
    } catch (e: any) {
      if (seq !== reqSeqRef.current) return;
      setLoadError(e?.message ?? String(e));
      setPageRows([]); setTotal(0);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [conn, db, tableName, page, pageSize, sortBy, committedWhere, committedKeyword, columns.length]);

  // 监听全局 F5 / Ctrl+R 刷新事件
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tabKey?: string }>).detail;
      // 只有当事件目标是当前 tab 时才 reload，避免后台 tab 也跑
      if (!detail?.tabKey || detail.tabKey === tab.key) void reload();
    };
    window.addEventListener('navicat:datagrid-refresh', handler as EventListener);
    return () => window.removeEventListener('navicat:datagrid-refresh', handler as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, conn, db, tableName, page, pageSize, sortBy, committedWhere, committedKeyword]);

  // 偏好：自动刷新（秒），0 关闭
  useEffect(() => {
    const sec = recordsPrefs.autoRefreshSec;
    if (!sec || sec <= 0) return;
    const t = setInterval(() => { void reload(); }, sec * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordsPrefs.autoRefreshSec, conn, db, tableName, page, pageSize, sortBy, committedWhere, committedKeyword]);

  const dirty = Object.keys(pendingEdits).length > 0 || pendingDeletes.length > 0 || newRows.length > 0;
  const totalPages = total > 0 ? Math.max(1, Math.ceil(total / pageSize)) : (pageRows.length > 0 ? page : 1);

  // 合并当前页数据 + 编辑/删除标记 + 新增行
  const dataSource = useMemo(() => {
    const base = pageRows.map((row, i) => {
      const k: RowKey = (page - 1) * pageSize + i;
      const merged: Record<string, unknown> = { ...row };
      if (pendingEdits[k]) Object.assign(merged, pendingEdits[k].changes);
      const isDeleted = pendingDeletes.some((d) => d.key === k);
      return { __key: k, __kind: 'existing' as const, __deleted: isDeleted, __orig: row, ...merged };
    });
    const news = newRows.map((nr) => ({
      __key: nr.tempKey,
      __kind: 'new' as const,
      __deleted: false,
      ...nr.data
    }));
    return [...base, ...news];
  }, [pageRows, page, pageSize, pendingEdits, pendingDeletes, newRows]);

  // ============ 编辑工具 ============
  const captureSnapshot = (origRow: Record<string, unknown>): Record<string, unknown> => {
    const snap: Record<string, unknown> = {};
    for (const col of matchCols) snap[col] = origRow[col];
    return snap;
  };

  const commitEdit = (rowKey: RowKey | string, kind: 'existing' | 'new', col: string, value: unknown) => {
    if (kind === 'new') {
      setNewRows((cur) => cur.map((nr) => nr.tempKey === rowKey ? { ...nr, data: { ...nr.data, [col]: value } } : nr));
    } else {
      const k = rowKey as RowKey;
      const originalIdx = k - (page - 1) * pageSize;
      const orig = pageRows[originalIdx];
      if (!orig) return;
      setPendingEdits((cur) => {
        const prev = cur[k] ?? { changes: {}, origSnapshot: captureSnapshot(orig) };
        return { ...cur, [k]: { changes: { ...prev.changes, [col]: value }, origSnapshot: prev.origSnapshot } };
      });
    }
    setEditing(null);
  };

  const toggleDelete = () => {
    if (selectedKeys.length === 0) { message.info('请先选中要删除的行'); return; }
    setPendingDeletes((cur) => {
      const next = [...cur];
      for (const k of selectedKeys) {
        const idx = next.findIndex((d) => d.key === k);
        if (idx >= 0) next.splice(idx, 1);
        else {
          const originalIdx = k - (page - 1) * pageSize;
          const orig = pageRows[originalIdx];
          if (orig) next.push({ key: k, origSnapshot: captureSnapshot(orig) });
        }
      }
      return next;
    });
    setSelectedKeys([]);
  };

  const addNewRow = () => {
    const data: Record<string, unknown> = {};
    columns.forEach((c) => { data[c.name] = null; });
    setNewRows((cur) => [...cur, { tempKey: `__new_${Date.now()}_${cur.length}`, data }]);
  };

  const cancelChanges = () => {
    if (!dirty) return;
    Modal.confirm({
      title: '放弃所有修改？',
      content: `${Object.keys(pendingEdits).length} 项编辑、${pendingDeletes.length} 项删除、${newRows.length} 项新增将被丢弃。`,
      okText: '放弃', okType: 'danger', cancelText: '继续编辑',
      onOk: () => {
        setPendingEdits({}); setPendingDeletes([]); setNewRows([]); setEditing(null);
      }
    });
  };

  const apply = async () => {
    if (!dirty) { message.info('没有需要保存的修改'); return; }
    if (!conn || !db || !tableName) return;

    // 偏好：编辑保存前需要确认
    if (recordsPrefs.confirmEdit) {
      const ok = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: '提交修改？',
          content: `${Object.keys(pendingEdits).length} 项编辑、${pendingDeletes.length} 项删除、${newRows.length} 项新增将被写入数据库。`,
          okText: '提交', cancelText: '取消',
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!ok) return;
    }

    setSaving(true);
    let updated = 0, inserted = 0, deleted = 0;
    const errors: string[] = [];

    try {
      // 1) UPDATE - 用快照精确匹配单行
      for (const [key, change] of Object.entries(pendingEdits)) {
        try {
          const r = await updateRowBySnapshot(conn, connType, db, tableName, change.origSnapshot, matchCols, change.changes);
          if (r.error) errors.push(`更新行 #${key}: ${r.error}`);
          else updated += r.affectedRows;
        } catch (e: any) { errors.push(`更新行 #${key}: ${e.message ?? e}`); }
      }

      // 2) INSERT
      for (const nr of newRows) {
        const allEmpty = Object.values(nr.data).every((v) => v === null || v === '');
        if (allEmpty) continue;
        const cleanRow: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(nr.data)) cleanRow[k] = v === '' ? null : v;
        try {
          const r = await insertRow(conn, db, tableName, cleanRow);
          inserted += r.affectedRows;
        } catch (e: any) { errors.push(`插入新行: ${e.message ?? e}`); }
      }

      // 3) DELETE - 同样用快照
      for (const d of pendingDeletes) {
        try {
          const r = await deleteRowBySnapshot(conn, connType, db, tableName, d.origSnapshot, matchCols);
          if (r.error) errors.push(`删除行 #${d.key}: ${r.error}`);
          else deleted += r.affectedRows;
        } catch (e: any) { errors.push(`删除行 #${d.key}: ${e.message ?? e}`); }
      }

      if (errors.length === 0) {
        message.success(`已保存: ${updated} 更新, ${inserted} 新增, ${deleted} 删除`);
      } else {
        Modal.error({
          title: `部分保存失败 (成功: ${updated} 更新, ${inserted} 新增, ${deleted} 删除)`,
          content: <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 400, overflow: 'auto' }}>{errors.join('\n')}</pre>
        });
      }

      setPendingEdits({}); setPendingDeletes([]); setNewRows([]);
      await reload();
    } finally { setSaving(false); }
  };

  // ============ 排序：表头点击 ============
  const toggleSort = (col: string, additive: boolean) => {
    setSortBy((cur) => {
      const existing = cur.find((s) => s.col === col);
      if (!additive) {
        // 单列排序模式
        if (!existing) return [{ col, dir: 'asc' }];
        if (existing.dir === 'asc') return [{ col, dir: 'desc' }];
        return [];
      }
      // 多列模式（Shift）
      const without = cur.filter((s) => s.col !== col);
      if (!existing) return [...without, { col, dir: 'asc' }];
      if (existing.dir === 'asc') return [...without, { col, dir: 'desc' }];
      return without;
    });
  };

  // ============ 单元格右键菜单 ============
  const cellMenu: MenuProps['items'] = useMemo(() => {
    if (!cellCtx) return [];
    const { rowKey, col, value, kind } = cellCtx;
    return [
      {
        key: 'edit-large', label: '在大窗口编辑...',
        onClick: () => {
          const cm = inferCellInput(columns.find((c) => c.name === col)?.type);
          setBigEditOpen({ rowKey, kind, col, value, meta: cm });
        }
      },
      { type: 'divider' },
      { key: 'set-empty', label: '设置为空白字符串', onClick: () => commitEdit(rowKey, kind, col, '') },
      { key: 'set-null', label: '设置为 NULL', onClick: () => commitEdit(rowKey, kind, col, null) },
      { key: 'gen-uuid', label: '生成 UUID', onClick: () => commitEdit(rowKey, kind, col, crypto.randomUUID()) },
      { key: 'gen-now', label: '填入当前时间', onClick: () => commitEdit(rowKey, kind, col, dayjs().format('YYYY-MM-DD HH:mm:ss')) },
      { type: 'divider' },
      {
        key: 'delete-record', label: '删除记录', danger: true,
        onClick: () => {
          if (kind === 'new') {
            setNewRows((cur) => cur.filter((nr) => nr.tempKey !== rowKey));
          } else {
            const k = rowKey as RowKey;
            const originalIdx = k - (page - 1) * pageSize;
            const orig = pageRows[originalIdx];
            if (orig) {
              setPendingDeletes((cur) => {
                if (cur.some((d) => d.key === k)) return cur;
                return [...cur, { key: k, origSnapshot: captureSnapshot(orig) }];
              });
            }
          }
        }
      },
      { type: 'divider' },
      {
        key: 'copy', label: '复制',
        onClick: () => {
          const text = value === null || value === undefined ? '' : String(value);
          navigator.clipboard.writeText(text).then(() => message.success('已复制'));
        }
      },
      {
        key: 'copy-as', label: '复制为',
        children: [
          {
            key: 'copy-as-sql', label: 'SQL 字面量',
            onClick: () => {
              const text = value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`;
              navigator.clipboard.writeText(text);
              message.success('已复制');
            }
          },
          {
            key: 'copy-as-json', label: 'JSON',
            onClick: () => { navigator.clipboard.writeText(JSON.stringify(value)); message.success('已复制'); }
          }
        ]
      },
      {
        key: 'paste', label: '粘贴',
        onClick: async () => {
          try {
            const text = await navigator.clipboard.readText();
            commitEdit(rowKey, kind, col, text);
          } catch { message.error('粘贴失败：请允许剪贴板权限'); }
        }
      },
      { type: 'divider' },
      { key: 'sort-asc', label: '升序排序', onClick: () => setSortBy([{ col, dir: 'asc' }]) },
      { key: 'sort-desc', label: '降序排序', onClick: () => setSortBy([{ col, dir: 'desc' }]) },
      {
        key: 'filter-by', label: `筛选: ${col} = "${String(value).slice(0, 20)}"`,
        onClick: () => {
          const lit = value === null ? `${col} IS NULL` : `${col} = '${String(value).replace(/'/g, "''")}'`;
          setWhereClause(lit);
          setCommittedWhere(lit);
          setPage(1);
        }
      },
      { key: 'remove-filter', label: '移除排序和筛选', onClick: () => { setSortBy([]); setWhereClause(''); setCommittedWhere(''); setKeyword(''); setCommittedKeyword(''); } },
      { type: 'divider' },
      { key: 'refresh', label: '刷新', onClick: () => reload() }
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellCtx, page, pageSize, pageRows, columns]);

  // ============ 列渲染（含类型化编辑器） ============
  const renderEditor = (
    record: any, col: RemoteColumn, value: unknown
  ): React.ReactNode => {
    const meta = inferCellInput(col.type);
    const onCommit = (v: unknown) => commitEdit(record.__key, record.__kind, col.name, v);
    const onCancel = () => setEditing(null);

    // 通用 KeyDown 处理
    const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };

    if (meta.kind === 'boolean') {
      const cur = value === null || value === undefined
        ? null
        : (value === true || value === 1 || value === '1' || String(value).toLowerCase() === 'true');
      return (
        <Select size="small" autoFocus open defaultValue={cur as any}
          onChange={(v) => onCommit(v)} onBlur={onCancel} style={{ width: '100%', height: 22 }}
          options={[
            { value: true, label: 'TRUE (1)' },
            { value: false, label: 'FALSE (0)' },
            { value: null, label: 'NULL' }
          ]} />
      );
    }
    if (meta.kind === 'enum') {
      return (
        <Select size="small" autoFocus open defaultValue={value as any}
          onChange={(v) => onCommit(v)} onBlur={onCancel} style={{ width: '100%', height: 22 }}
          options={[{ value: null, label: 'NULL' }, ...(meta.options ?? []).map((o) => ({ value: o, label: o }))]}
          allowClear />
      );
    }
    if (meta.kind === 'set') {
      const arr = typeof value === 'string' ? value.split(',').filter(Boolean) : [];
      return (
        <Select size="small" mode="multiple" autoFocus open defaultValue={arr}
          onChange={(v) => onCommit((v as string[]).join(','))} onBlur={onCancel}
          style={{ width: '100%' }}
          options={(meta.options ?? []).map((o) => ({ value: o, label: o }))} />
      );
    }
    if (meta.kind === 'number') {
      return (
        <InputNumber size="small" autoFocus
          defaultValue={value === null || value === undefined ? undefined : Number(value)}
          onPressEnter={(e) => onCommit((e.target as HTMLInputElement).value === '' ? null : Number((e.target as HTMLInputElement).value))}
          onBlur={(e) => onCommit((e.target as HTMLInputElement).value === '' ? null : Number((e.target as HTMLInputElement).value))}
          onKeyDown={onKey}
          style={{ width: '100%', height: 22 }} />
      );
    }
    if (meta.kind === 'date' || meta.kind === 'datetime' || meta.kind === 'time') {
      const fmt = meta.kind === 'date' ? 'YYYY-MM-DD' : meta.kind === 'time' ? 'HH:mm:ss' : 'YYYY-MM-DD HH:mm:ss';
      const initial = value && typeof value === 'string' ? dayjs(value, fmt) : null;
      return (
        <DatePicker
          size="small" autoFocus open
          showTime={meta.kind !== 'date'}
          format={fmt}
          defaultValue={initial && initial.isValid() ? initial : undefined}
          onChange={(_, str) => onCommit(typeof str === 'string' ? (str || null) : null)}
          onOpenChange={(open) => { if (!open) onCancel(); }}
          style={{ width: '100%', height: 22 }}
        />
      );
    }
    if (meta.kind === 'json' || meta.kind === 'text' || meta.kind === 'binary') {
      // 长文本/二进制：直接打开大窗口编辑
      setTimeout(() => setBigEditOpen({ rowKey: record.__key, kind: record.__kind, col: col.name, value, meta }), 0);
      setEditing(null);
      return <span className="muted">打开大窗口...</span>;
    }
    // 默认 string
    return (
      <Input
        size="small" autoFocus
        defaultValue={value === null || value === undefined ? '' : String(value)}
        maxLength={meta.maxLength}
        onPressEnter={(e) => onCommit((e.target as HTMLInputElement).value)}
        onBlur={(e) => onCommit(e.target.value)}
        onKeyDown={onKey}
        style={{ height: 22 }}
      />
    );
  };

  const tableColumns = useMemo(() => {
    return columns.map((col) => {
      const sortInfo = sortBy.find((s) => s.col === col.name);
      const meta = inferCellInput(col.type);
      return {
        title: (
          <span
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', userSelect: 'none' }}
            onClick={(e) => toggleSort(col.name, e.shiftKey)}
            title="点击切换排序，Shift+点击多列排序"
          >
            {col.pk && <KeyOutlined style={{ color: '#e5a14d', fontSize: 11 }} />}
            <span style={{ fontWeight: 500 }}>{col.name}</span>
            <span style={{ color: 'var(--nv-text-muted)', fontSize: 10, marginLeft: 2 }}>{meta.kind}</span>
            {sortInfo && (
              sortInfo.dir === 'asc'
                ? <SortAscendingOutlined style={{ color: 'var(--nv-brand)', fontSize: 10 }} />
                : <SortDescendingOutlined style={{ color: 'var(--nv-brand)', fontSize: 10 }} />
            )}
            {sortInfo && sortBy.length > 1 && (
              <sub style={{ color: 'var(--nv-text-muted)', fontSize: 9, marginLeft: 2 }}>
                {sortBy.indexOf(sortInfo) + 1}
              </sub>
            )}
          </span>
        ),
        dataIndex: col.name,
        key: col.name,
        width: meta.kind === 'json' || meta.kind === 'text' ? 240 : 140,
        ellipsis: true,
        onCell: (record: any) => ({
          onDoubleClick: () => { if (!record.__deleted) setEditing({ key: record.__key, col: col.name }); },
          onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault();
            setCellCtx({ rowKey: record.__key, col: col.name, value: record[col.name], kind: record.__kind });
          }
        }),
        render: (v: unknown, record: any) => {
          const isEditing = editing != null && editing.key === record.__key && editing.col === col.name;
          if (isEditing) return renderEditor(record, col, v);

          const isModified = record.__kind === 'existing' && pendingEdits[record.__key as number]?.changes[col.name] !== undefined;
          let display: React.ReactNode;
          if (v === null || v === undefined) {
            display = <span className="muted">(null)</span>;
          } else if (meta.kind === 'boolean') {
            const truthy = v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';
            display = (
              <Tag color={truthy ? 'green' : 'default'} style={{ margin: 0 }}>
                {truthy ? 'TRUE' : 'FALSE'}
              </Tag>
            );
          } else if (meta.kind === 'json') {
            const s = typeof v === 'string' ? v : JSON.stringify(v);
            display = <span style={{ fontFamily: 'Consolas, monospace', color: '#9b6cd6' }}>{s.length > 80 ? s.slice(0, 80) + '...' : s}</span>;
          } else if (meta.kind === 'binary') {
            const len = typeof v === 'string' ? v.length : 0;
            display = <span className="muted">[BLOB · {len} bytes]</span>;
          } else {
            display = <span>{String(v)}</span>;
          }
          return (
            <span style={{
              color: isModified ? 'var(--nv-warning)' : undefined,
              textDecoration: record.__deleted ? 'line-through' : undefined,
              opacity: record.__deleted ? 0.5 : 1
            }}>
              {display}
            </span>
          );
        }
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, editing, pendingEdits, sortBy]);

  // 全局快捷键：Ctrl+S 保存
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault(); apply();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, pendingEdits, pendingDeletes, newRows]);

  if (!conn || !db || !tableName) return <div className="empty-tip">未选择数据表</div>;
  if (connType === 'Redis') {
    return <RedisRespPane conn={conn} db={db} group={tableName} pageSize={pageSize} />;
  }

  const exportCSV = () => {
    if (pageRows.length === 0) { message.info('当前页无数据'); return; }
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadText(toCSV(pageRows), `${tableName}_${ts}.csv`, 'text/csv');
  };
  const exportJSON = () => {
    if (pageRows.length === 0) { message.info('当前页无数据'); return; }
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadText(toJSON(pageRows), `${tableName}_${ts}.json`, 'application/json');
  };

  // 提交关键词 / WHERE 时回到第 1 页
  const commitFilter = () => {
    setCommittedKeyword(keyword);
    setCommittedWhere(whereClause);
    setPage(1);
  };

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs">
        <div className={`sub-tab ${view === 'data' ? 'active' : ''}`} onClick={() => setView('data')}>
          数据
          {dirty && (
            <Tag color="orange" style={{ marginLeft: 6, fontSize: 10 }}>
              已修改 {Object.keys(pendingEdits).length + newRows.length + pendingDeletes.length}
            </Tag>
          )}
        </div>
        <div className={`sub-tab ${view === 'structure' ? 'active' : ''}`} onClick={() => setView('structure')}>
          结构
        </div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)', alignSelf: 'center' }}>
          {connType ? `方言: ${connType}` : ''} {hasPk ? '· 有主键' : '· 无主键（用全列匹配）'}
        </span>
      </div>

      {view === 'structure' ? (
        <StructureView columns={columns} loading={!colInfo || colInfo.state === 'loading'} />
      ) : (
        <>
          <div className="action-bar">
            <Tooltip title="新增行"><span className="act-btn" onClick={addNewRow}>
              <PlusOutlined style={{ color: '#3aa55a' }} />新增
            </span></Tooltip>
            <Tooltip title={selectedKeys.length > 0 ? `标记 ${selectedKeys.length} 行待删除` : '选中行后再点这里'}>
              <span className="act-btn" onClick={toggleDelete} style={{ opacity: selectedKeys.length === 0 ? 0.5 : 1 }}>
                <MinusOutlined style={{ color: '#cf222e' }} />删除
              </span>
            </Tooltip>
            <span className="act-divider" />
            <Tooltip title="保存所有改动 (Ctrl+S)">
              <span className="act-btn" onClick={apply} style={{ opacity: dirty ? 1 : 0.5 }}>
                {saving ? <LoadingOutlined spin style={{ color: '#3aa55a' }} /> : <CheckOutlined style={{ color: dirty ? '#3aa55a' : 'var(--nv-text-muted)' }} />}
                应用
              </span>
            </Tooltip>
            <Tooltip title="放弃所有改动">
              <span className="act-btn" onClick={cancelChanges} style={{ opacity: dirty ? 1 : 0.5 }}>
                <CloseOutlined style={{ color: dirty ? '#cf222e' : 'var(--nv-text-muted)' }} />放弃
              </span>
            </Tooltip>
            <span className="act-divider" />
            <Input
              size="small" allowClear placeholder="关键词（任意列 LIKE）"
              prefix={<FilterOutlined />}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onPressEnter={commitFilter}
              onBlur={commitFilter}
              style={{ width: 200 }}
            />
            <Input
              size="small" allowClear placeholder="WHERE 子句（高级，原样下推）"
              value={whereClause}
              onChange={(e) => setWhereClause(e.target.value)}
              onPressEnter={commitFilter}
              onBlur={commitFilter}
              style={{ width: 280, fontFamily: 'Consolas, monospace', fontSize: 11 }}
            />
            {sortBy.length > 0 && (
              <Tag closable onClose={() => setSortBy([])} style={{ margin: 0 }}>
                排序: {sortBy.map((s) => `${s.col} ${s.dir === 'asc' ? '↑' : '↓'}`).join(', ')}
              </Tag>
            )}
            <span className="act-divider" />
            <Tooltip title="刷新"><span className="act-btn" onClick={() => reload()}><ReloadOutlined />刷新</span></Tooltip>
            <Tooltip title="导出当前页 CSV"><span className="act-btn" onClick={exportCSV}><ExportOutlined />CSV</span></Tooltip>
            <Tooltip title="导出当前页 JSON"><span className="act-btn" onClick={exportJSON}><ExportOutlined />JSON</span></Tooltip>
          </div>

          {loadError && (
            <div style={{ padding: '6px 12px', background: '#fff2f0', color: 'var(--nv-danger)', fontSize: 12, fontFamily: 'Consolas, monospace' }}>
              {loadError}
            </div>
          )}

          <Dropdown
            menu={{ items: cellMenu }}
            trigger={['contextMenu']}
            onOpenChange={(open) => { if (!open) setCellCtx(null); }}
          >
            <div style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff', position: 'relative' }}>
              <Spin spinning={loading || saving} indicator={<LoadingOutlined spin style={{ fontSize: 22 }} />}>
                <Table
                  size="small"
                  columns={tableColumns as any}
                  dataSource={dataSource}
                  pagination={false}
                  bordered sticky
                  scroll={{ x: 'max-content' }}
                  rowKey="__key"
                  rowSelection={{
                    selectedRowKeys: selectedKeys,
                    onChange: (keys) => setSelectedKeys(keys.filter((k) => typeof k === 'number') as number[]),
                    getCheckboxProps: (r: any) => ({ disabled: r.__kind === 'new' })
                  }}
                  rowClassName={(r) => {
                    if (r.__deleted) return 'row-deleted';
                    if (r.__kind === 'new') return 'row-new';
                    if (pendingEdits[r.__key as number]) return 'row-modified';
                    return '';
                  }}
                  locale={{ emptyText: loading ? '加载中...' : (committedKeyword || committedWhere ? '没有匹配筛选的数据' : '无数据') }}
                />
              </Spin>
            </div>
          </Dropdown>

          <div className="grid-footer">
            <Tooltip title="开始"><span className="nav-icon-btn" onClick={() => setPage(1)}><StepBackwardOutlined /></span></Tooltip>
            <Tooltip title="上一页"><span className="nav-icon-btn" onClick={() => setPage(Math.max(1, page - 1))}><CaretLeftOutlined /></span></Tooltip>
            <Tooltip title="下一页"><span className="nav-icon-btn" onClick={() => setPage(Math.min(totalPages, page + 1))}><CaretRightOutlined /></span></Tooltip>
            <Tooltip title="结束"><span className="nav-icon-btn" onClick={() => setPage(totalPages)}><StepForwardOutlined /></span></Tooltip>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--nv-text-muted)' }}>每页:</span>
              <Select size="small" value={pageSize}
                onChange={(v) => { setPageSize(v); setPage(1); }}
                options={PAGE_SIZE_OPTIONS.map((n) => ({ value: n, label: n }))}
                style={{ width: 80 }} />
            </span>
            <Tooltip title="新增"><span className="nav-icon-btn" onClick={addNewRow}><PlusOutlined /></span></Tooltip>
            <Tooltip title="删除选中"><span className="nav-icon-btn" onClick={toggleDelete}><MinusOutlined /></span></Tooltip>
            <Tooltip title="应用更改"><span className="nav-icon-btn" onClick={apply}><CheckOutlined style={{ color: dirty ? '#3aa55a' : undefined }} /></span></Tooltip>
            <Tooltip title="放弃"><span className="nav-icon-btn" onClick={cancelChanges}><CloseOutlined style={{ color: dirty ? '#cf222e' : undefined }} /></span></Tooltip>
            <Tooltip title="保存 (Ctrl+S)"><span className="nav-icon-btn" onClick={apply}><SaveOutlined /></span></Tooltip>

            <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12 }}>
              <span>共 {total >= 0 ? total.toLocaleString() : '?'} 条</span>
              <span>第 {page} / {totalPages} 页</span>
              {dirty && <Tag color="orange" style={{ margin: 0 }}>未保存改动</Tag>}
            </span>
          </div>
        </>
      )}

      {/* 大窗口编辑器 */}
      <BigEditor
        open={bigEditOpen != null}
        meta={bigEditOpen?.meta}
        value={bigEditOpen?.value}
        column={bigEditOpen?.col}
        onCancel={() => setBigEditOpen(null)}
        onConfirm={(v) => {
          if (!bigEditOpen) return;
          commitEdit(bigEditOpen.rowKey, bigEditOpen.kind, bigEditOpen.col, v);
          setBigEditOpen(null);
        }}
      />
    </div>
  );
};

type RedisRespType = 'string' | 'list' | 'set' | 'zset' | 'hash' | 'stream' | 'none';

interface RedisRespRow {
  key: string;
  type: RedisRespType;
  ttl: number;
  value: unknown;
}

const REDIS_TYPE_OPTIONS = [
  { value: 'string', label: 'STRING' },
  { value: 'list', label: 'LIST' },
  { value: 'set', label: 'SET' },
  { value: 'hash', label: 'HASH' },
  { value: 'zset', label: 'ZSET' }
];

function normalizeRedisRow(row: Record<string, unknown>): RedisRespRow {
  const t = String(row.type ?? 'none').toLowerCase();
  const type = ['string', 'list', 'set', 'zset', 'hash', 'stream'].includes(t) ? t as RedisRespType : 'none';
  return {
    key: String(row.key ?? ''),
    type,
    ttl: Number(row.ttl ?? -1),
    value: row.value
  };
}

function parseRedisJsonish(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  try { return JSON.parse(trimmed); } catch { return value; }
}

function redisDraftFor(row: RedisRespRow): string {
  if (row.type === 'string') return row.value === null || row.value === undefined ? '' : String(row.value);
  const parsed = parseRedisJsonish(row.value);
  if (typeof parsed === 'string') return parsed;
  return JSON.stringify(parsed, null, 2);
}

function redisPreview(row: RedisRespRow): string {
  const parsed = parseRedisJsonish(row.value);
  if (row.type === 'string') return String(row.value ?? '');
  if (Array.isArray(parsed)) return `${parsed.length} items`;
  if (parsed && typeof parsed === 'object') return `${Object.keys(parsed as Record<string, unknown>).length} fields`;
  return String(row.value ?? '');
}

const RedisRespPane: React.FC<{ conn: string; db: string; group: string; pageSize: number }> = ({ conn, db, group, pageSize }) => {
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<RedisRespRow[]>([]);
  const [total, setTotal] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [editType, setEditType] = useState<RedisRespType>('string');
  const [editTtl, setEditTtl] = useState<number>(-1);
  const [newOpen, setNewOpen] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newType, setNewType] = useState<RedisRespType>('string');
  const [newTtl, setNewTtl] = useState<number>(-1);
  const [newValue, setNewValue] = useState('');

  const filteredRows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return rows;
    return rows.filter((r) =>
      r.key.toLowerCase().includes(kw)
      || r.type.includes(kw)
      || String(r.value ?? '').toLowerCase().includes(kw)
    );
  }, [rows, keyword]);

  const selected = useMemo(
    () => rows.find((r) => r.key === selectedKey) ?? filteredRows[0] ?? null,
    [rows, selectedKey, filteredRows]
  );
  const totalPages = total > 0 ? Math.max(1, Math.ceil(total / pageSize)) : 1;

  const selectRow = (row: RedisRespRow | null) => {
    setSelectedKey(row?.key ?? null);
    setEditType(row?.type === 'none' ? 'string' : row?.type ?? 'string');
    setEditTtl(Number.isFinite(row?.ttl) ? Number(row?.ttl) : -1);
    setDraft(row ? redisDraftFor(row) : '');
  };

  const reloadRedis = async () => {
    setLoading(true);
    try {
      const r = await getTableData(conn, db, group, page, pageSize);
      const next = (r.rows ?? []).map(normalizeRedisRow);
      setRows(next);
      setTotal(r.total ?? next.length);
      const keep = selectedKey ? next.find((row) => row.key === selectedKey) : null;
      selectRow(keep ?? next[0] ?? null);
    } catch (e: any) {
      message.error(`加载 Redis key 失败: ${e?.message ?? e}`);
      setRows([]);
      setTotal(0);
      selectRow(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reloadRedis();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, group, page, pageSize]);

  useEffect(() => {
    if (!selectedKey && filteredRows[0]) selectRow(filteredRows[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredRows.length]);

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const changes: Record<string, unknown> = editType === 'stream'
        ? { ttl: editTtl }
        : { type: editType, ttl: editTtl, value: draft };
      await updateRow(conn, db, group, ['key'], { key: selected.key }, changes);
      message.success(`已保存 ${selected.key}`);
      await reloadRedis();
    } catch (e: any) {
      message.error(`保存失败: ${e?.message ?? e}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!selected) return;
    Modal.confirm({
      title: '删除 Redis Key',
      content: selected.key,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        await deleteRows(conn, db, group, ['key'], [{ key: selected.key }]);
        message.success(`已删除 ${selected.key}`);
        setSelectedKey(null);
        await reloadRedis();
      }
    });
  };

  const handleCreate = async () => {
    if (!newKey.trim()) { message.error('请输入 key'); return; }
    try {
      await insertRow(conn, db, group, { key: newKey.trim(), type: newType, ttl: newTtl, value: newValue });
      setNewOpen(false);
      setNewKey('');
      setNewValue('');
      message.success(`已创建 ${newKey.trim()}`);
      await reloadRedis();
    } catch (e: any) {
      message.error(`创建失败: ${e?.message ?? e}`);
    }
  };

  const valueHelp = editType === 'string'
    ? 'STRING 直接编辑原始文本。'
    : editType === 'hash'
      ? 'HASH 使用 JSON 对象，例如 {"field":"value"}。'
      : editType === 'zset'
        ? 'ZSET 使用 JSON 数组，例如 [{"member":"a","score":1}]。'
        : editType === 'stream'
          ? 'STREAM 当前按只读预览展示；可在命令行里使用 XRANGE / XADD。'
          : 'LIST / SET 使用 JSON 数组，例如 ["a","b"]。';

  return (
    <div className="redis-resp flex-col">
      <div className="sub-tabs">
        <div className="sub-tab active">RESP 视图</div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)', alignSelf: 'center' }}>
          {conn} / {db} / {group === '(无前缀)' ? '无前缀 Key' : `${group}:*`}
        </span>
      </div>

      <div className="action-bar">
        <Tooltip title="刷新 key 列表"><span className="act-btn" onClick={() => reloadRedis()}><ReloadOutlined />刷新</span></Tooltip>
        <Tooltip title="新建 Redis key"><span className="act-btn" onClick={() => setNewOpen(true)}><PlusOutlined />新建 Key</span></Tooltip>
        <Tooltip title="保存当前 key 的类型 / TTL / 值"><span className="act-btn" onClick={handleSave} style={{ opacity: selected ? 1 : 0.5 }}>
          {saving ? <LoadingOutlined spin /> : <SaveOutlined />}保存
        </span></Tooltip>
        <Tooltip title="删除当前 key"><span className="act-btn" onClick={handleDelete} style={{ opacity: selected ? 1 : 0.5 }}><MinusOutlined />删除</span></Tooltip>
        <span className="act-divider" />
        <Input
          size="small"
          allowClear
          prefix={<FilterOutlined />}
          placeholder="过滤当前页 key / value"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 260 }}
        />
      </div>

      <div className="redis-resp-body">
        <div className="redis-key-pane">
          <Spin spinning={loading}>
            {filteredRows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? '当前页无匹配 key' : '该键空间没有 key'} />
            ) : (
              filteredRows.map((row) => (
                <div
                  key={row.key}
                  className={`redis-key-item ${selected?.key === row.key ? 'active' : ''}`}
                  onClick={() => selectRow(row)}
                >
                  <div className="redis-key-main">
                    <span className="redis-key-name">{row.key}</span>
                    <Tag color={redisTypeColor(row.type)} style={{ margin: 0 }}>{row.type.toUpperCase()}</Tag>
                  </div>
                  <div className="redis-key-meta">
                    <span>TTL {row.ttl}</span>
                    <span>{redisPreview(row)}</span>
                  </div>
                </div>
              ))
            )}
          </Spin>
        </div>

        <div className="redis-value-pane">
          {!selected ? (
            <div className="empty-tip">请选择一个 Redis key</div>
          ) : (
            <>
              <div className="redis-value-head">
                <div>
                  <div className="redis-value-title">{selected.key}</div>
                  <div className="redis-value-sub">RESP key/value 编辑器</div>
                </div>
                <Tag color={redisTypeColor(selected.type)}>{selected.type.toUpperCase()}</Tag>
              </div>

              <div className="redis-meta-row">
                <span>类型</span>
                <Select
                  size="small"
                  value={editType}
                  disabled={selected.type === 'stream'}
                  onChange={(v) => setEditType(v)}
                  options={selected.type === 'stream' ? [{ value: 'stream', label: 'STREAM' }] : REDIS_TYPE_OPTIONS}
                  style={{ width: 150 }}
                />
                <span>TTL 秒</span>
                <InputNumber size="small" value={editTtl} onChange={(v) => setEditTtl(typeof v === 'number' ? v : -1)} style={{ width: 120 }} />
                <span className="muted">-1 永不过期，正数为剩余秒数</span>
              </div>

              <div className="redis-type-help">{valueHelp}</div>
              <Input.TextArea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                readOnly={editType === 'stream'}
                rows={18}
                spellCheck={false}
                style={{ flex: 1, resize: 'none', fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 12 }}
              />
            </>
          )}
        </div>
      </div>

      <div className="grid-footer">
        <Tooltip title="开始"><span className="nav-icon-btn" onClick={() => setPage(1)}><StepBackwardOutlined /></span></Tooltip>
        <Tooltip title="上一页"><span className="nav-icon-btn" onClick={() => setPage(Math.max(1, page - 1))}><CaretLeftOutlined /></span></Tooltip>
        <Tooltip title="下一页"><span className="nav-icon-btn" onClick={() => setPage(Math.min(totalPages, page + 1))}><CaretRightOutlined /></span></Tooltip>
        <Tooltip title="结束"><span className="nav-icon-btn" onClick={() => setPage(totalPages)}><StepForwardOutlined /></span></Tooltip>
        <span style={{ marginLeft: 'auto' }}>共 {total.toLocaleString()} keys，页 {page} / {totalPages}</span>
      </div>

      <Modal
        open={newOpen}
        title="新建 Redis Key"
        onCancel={() => setNewOpen(false)}
        onOk={handleCreate}
        okText="创建"
        cancelText="取消"
        destroyOnClose
      >
        <div className="form-view" style={{ padding: 0, maxWidth: 'none' }}>
          <div className="form-row">
            <div className="form-label">Key</div>
            <Input value={newKey} onChange={(e) => setNewKey(e.target.value)} autoFocus />
          </div>
          <div className="form-row">
            <div className="form-label">类型</div>
            <Select value={newType} onChange={(v) => setNewType(v)} options={REDIS_TYPE_OPTIONS} style={{ flex: 1 }} />
          </div>
          <div className="form-row">
            <div className="form-label">TTL 秒</div>
            <InputNumber value={newTtl} onChange={(v) => setNewTtl(typeof v === 'number' ? v : -1)} style={{ flex: 1 }} />
          </div>
          <div className="form-row" style={{ alignItems: 'flex-start' }}>
            <div className="form-label">Value</div>
            <Input.TextArea
              rows={8}
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              style={{ flex: 1, fontFamily: 'Consolas, monospace' }}
              placeholder={newType === 'string' ? 'value' : 'JSON'}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};

function redisTypeColor(type: RedisRespType): string {
  switch (type) {
    case 'string': return 'blue';
    case 'hash': return 'purple';
    case 'list': return 'green';
    case 'set': return 'cyan';
    case 'zset': return 'gold';
    case 'stream': return 'volcano';
    default: return 'default';
  }
}

const StructureView: React.FC<{ columns: RemoteColumn[]; loading: boolean }> = ({ columns, loading }) => (
  <div style={{ flex: 1, overflow: 'auto', background: '#fff', position: 'relative' }}>
    <Spin spinning={loading} indicator={<LoadingOutlined spin style={{ fontSize: 22 }} />}>
      <Table
        size="small" bordered pagination={false} sticky
        columns={[
          { title: '#', dataIndex: 'idx', width: 50, align: 'right' as const, render: (_: unknown, __: unknown, i: number) => i + 1 },
          {
            title: '字段名', dataIndex: 'name', width: 200,
            render: (v: string, r: any) => (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {r.pk ? <KeyOutlined style={{ color: '#e5a14d' }} /> : <span style={{ width: 12, color: '#999' }}>•</span>}
                <span style={{ fontWeight: r.pk ? 600 : 400 }}>{v}</span>
              </span>
            )
          },
          { title: '数据类型', dataIndex: 'type', width: 200, render: (v: string) => <span style={{ fontFamily: 'Consolas, monospace', color: 'var(--nv-brand)' }}>{v}</span> },
          { title: '推断', dataIndex: 'type', width: 90, render: (v: string) => <span style={{ fontSize: 11 }}>{inferCellInput(v).kind}</span> },
          { title: '可空', dataIndex: 'nullable', width: 70, align: 'center' as const, render: (v: boolean) => v ? <Tag style={{ margin: 0 }}>YES</Tag> : <Tag color="red" style={{ margin: 0 }}>NO</Tag> },
          { title: '主键', dataIndex: 'pk', width: 70, align: 'center' as const, render: (v: boolean) => v ? <Tag color="orange" style={{ margin: 0 }}>PRI</Tag> : null },
          { title: '默认值', dataIndex: 'defaultValue', width: 110, render: (v: any) => v ?? <span className="muted">NULL</span> },
          { title: '注释', dataIndex: 'comment', ellipsis: true }
        ] as any}
        dataSource={columns.map((c, i) => ({ key: c.name, idx: i + 1, ...c }))}
        locale={{ emptyText: loading ? '加载中...' : '无字段' }}
      />
    </Spin>
  </div>
);

/** 大窗口编辑器：长文本 / JSON / 二进制都用它 */
const BigEditor: React.FC<{
  open: boolean;
  meta?: CellInputMeta;
  value: unknown;
  column?: string;
  onCancel: () => void;
  onConfirm: (v: unknown) => void;
}> = ({ open, meta, value, column, onCancel, onConfirm }) => {
  const [draft, setDraft] = useState<string>('');
  const [setNull, setSetNull] = useState(false);
  const [base64Mode, setBase64Mode] = useState(false);

  useEffect(() => {
    if (open) {
      setSetNull(value === null || value === undefined);
      setBase64Mode(meta?.kind === 'binary');
      if (value === null || value === undefined) setDraft('');
      else if (typeof value === 'object') setDraft(JSON.stringify(value, null, 2));
      else setDraft(String(value));
    }
  }, [open, value, meta?.kind]);

  const validate = (): { ok: boolean; out?: unknown; error?: string } => {
    if (setNull) return { ok: true, out: null };
    if (meta?.kind === 'json') {
      if (!draft.trim()) return { ok: true, out: null };
      try {
        // 验证可解析；保存原文本（数据库会再做校验）
        JSON.parse(draft);
        return { ok: true, out: draft };
      } catch (e: any) {
        return { ok: false, error: `JSON 解析失败: ${e.message}` };
      }
    }
    if (meta?.kind === 'binary' && base64Mode) {
      // 把 base64 转成 0xhex SQL 字面量字符串
      try {
        const bin = atob(draft.replace(/\s/g, ''));
        let hex = '';
        for (let i = 0; i < bin.length; i++) {
          hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
        }
        return { ok: true, out: `0x${hex.toUpperCase()}` };
      } catch (e: any) {
        return { ok: false, error: `Base64 解析失败: ${e.message}` };
      }
    }
    return { ok: true, out: draft };
  };

  const handleOk = () => {
    const r = validate();
    if (!r.ok) { message.error(r.error ?? '校验失败'); return; }
    onConfirm(r.out);
  };

  return (
    <Modal
      open={open}
      title={`编辑值${column ? ` · ${column}` : ''}${meta?.kind ? ` (${meta.kind})` : ''}`}
      onCancel={onCancel}
      onOk={handleOk}
      okText="确定"
      cancelText="取消"
      width={720}
      destroyOnClose
    >
      <div style={{ marginBottom: 8, display: 'flex', gap: 12, alignItems: 'center' }}>
        <Checkbox checked={setNull} onChange={(e) => setSetNull(e.target.checked)}>
          设置为 NULL
        </Checkbox>
        {meta?.kind === 'binary' && (
          <Checkbox checked={base64Mode} onChange={(e) => setBase64Mode(e.target.checked)}>
            按 Base64 解析（保存为 0xHEX）
          </Checkbox>
        )}
        {meta?.kind === 'json' && (
          <span style={{ fontSize: 11, color: 'var(--nv-text-muted)' }}>JSON 模式：保存前会做语法校验</span>
        )}
      </div>
      <Input.TextArea
        rows={14}
        value={draft}
        disabled={setNull}
        onChange={(e) => setDraft(e.target.value)}
        style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}
        placeholder={meta?.kind === 'json' ? '{ "key": "value" }' : meta?.kind === 'binary' ? 'base64 编码...' : '在这里编辑'}
      />
    </Modal>
  );
};

export default DataGridPane;
