import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Select, Tooltip, Table, Tabs, message, Spin, Dropdown, MenuProps, Modal, Input } from 'antd';
import {
  SaveOutlined,
  AppstoreOutlined,
  BulbOutlined,
  CodeOutlined,
  CaretRightOutlined,
  StopOutlined,
  DatabaseOutlined,
  LoadingOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  ProfileOutlined,
  ClearOutlined,
  DeleteOutlined,
  PlayCircleOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined
} from '@ant-design/icons';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { useSettings } from '../../store/settings';
import { usePreferences } from '../../store/preferences';
import DolphinIcon from '../common/DolphinIcon';
import { executeSQL, executeScript, executeCancellable, cancelQuery } from '../../services/dbService';
import { downloadText, toCSV, toJSON } from '../../utils/fileIO';
import { beautifySQL } from '../../utils/sqlFormat';
import SNIPPETS, { expandSnippet } from '../../data/sqlSnippets';
import { useDialogs } from '../../store/dialogs';
import { useSavedQueries } from '../../store/savedQueries';
import { useQueryHistory } from '../../store/queryHistory';
import OpenQueryDialog from '../dialogs/OpenQueryDialog';
import { explainSQL, supportsExplain, DbType } from '../../utils/sqlDialects';
import { isMongoLike, isNoSqlType, editorLanguage } from '../../utils/dbCapability';

/** 单段 SQL 的执行结果 */
interface RunResult {
  rows?: Record<string, unknown>[];
  columns?: string[];
  affectedRows?: number;
  error?: string;
  sql: string;
  durationMs: number;
}

type ExecutionMode = 'single' | 'script' | 'explain';

interface ScriptStatementResult {
  sql: string;
  ok: boolean;
  affectedRows?: number;
  rowCount?: number;
  error?: string;
}

interface ScriptOutcome {
  results: ScriptStatementResult[];
  totalOk: number;
  totalFail: number;
  durationMs: number;
}

const SqlEditorPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);
  const [conn, setConn] = useState(tab.connection ?? connections[0]?.name ?? '');
  const dbsForConn = conn ? (cache[conn]?.databases ?? []) : [];
  const [db, setDb] = useState(tab.database ?? dbsForConn[0] ?? '');
  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;

  const [sql, setSql] = useState('');
  const [savedQueryId, setSavedQueryId] = useState<string | null>(null);

  const [savedQueryName, setSavedQueryName] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<RunResult | null>(null);
  const [scriptOutcome, setScriptOutcome] = useState<ScriptOutcome | null>(null);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('single');
  const [activeResTab, setActiveResTab] = useState<'result' | 'message' | 'history' | 'script'>('result');
  const [openLibVisible, setOpenLibVisible] = useState(false);
  const [historyKeyword, setHistoryKeyword] = useState('');
  const theme = useSettings((s) => s.theme);

  // 从 sessionStorage 加载预置脚本（聚合管道 / explain 等场景）
  useEffect(() => {
    try {
      const k = `sql-init:${tab.key}`;
      const seed = sessionStorage.getItem(k);
      if (seed) {
        setSql(seed);
        setDirty(true);
        sessionStorage.removeItem(k);
      }
    } catch { /* sessionStorage 不可用就忽略 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key]);
  const editorPrefs = usePreferences((s) => s.editor);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);

  /** 客户端请求序号：序号变化时丢弃旧响应 */
  const requestSeqRef = useRef(0);
  /** 当前运行中的 queryId（用于真正取消服务端查询） */
  const currentQueryIdRef = useRef<string | null>(null);
  const openDialog = useDialogs((s) => s.open);

  const saveQuery = useSavedQueries((s) => s.save);
  const hasName = useSavedQueries((s) => s.hasName);
  const removeQuery = useSavedQueries((s) => s.remove);

  const history = useQueryHistory((s) => s.list);
  const addHistory = useQueryHistory((s) => s.add);
  const removeHistory = useQueryHistory((s) => s.remove);
  const clearHistory = useQueryHistory((s) => s.clear);

  const connOption = connections.map((c) => ({
    label: (<span><DolphinIcon size={11} color="#3aa55a" /> {c.name}</span>),
    value: c.name
  }));
  const dbOption = dbsForConn.map((dName) => ({
    label: (<span><DatabaseOutlined style={{ color: '#3aa55a', marginRight: 5 }} />{dName}</span>),
    value: dName
  }));

  // ============== 历史 ==============
  const recordHistory = (entry: {
    sql: string;
    durationMs: number;
    status: 'ok' | 'error';
    errorMessage?: string;
    rowCount?: number;
    affectedRows?: number;
  }) => {
    addHistory({
      connection: conn || undefined,
      database: db || undefined,
      ...entry
    });
  };

  // ============== 单段查询 ==============
  const runOne = async (sqlText: string) => {
    if (!conn) { message.error('请先选择连接'); return; }
    if (!sqlText.trim()) { message.error('请输入 SQL'); return; }

    const seq = ++requestSeqRef.current;
    const queryId = `q_${seq}_${Date.now()}`;
    currentQueryIdRef.current = queryId;
    setRunning(true);
    setExecutionMode('single');
    setScriptOutcome(null);
    setActiveResTab('result');
    const t0 = performance.now();
    try {
      const r = await executeCancellable(conn, sqlText, db || undefined, queryId);
      if (seq !== requestSeqRef.current) return; // 被新请求覆盖
      const dt = Math.round(performance.now() - t0);
      setResult({ ...r, sql: sqlText, durationMs: dt });
      if (r.error) {
        setActiveResTab('message');
        recordHistory({ sql: sqlText, durationMs: dt, status: 'error', errorMessage: r.error });
        message.error(`执行失败: ${r.error.slice(0, 100)}`);
      } else if (r.rows) {
        recordHistory({ sql: sqlText, durationMs: dt, status: 'ok', rowCount: r.rows.length });
        message.success(`查询成功: ${r.rows.length} 行 (${dt}ms)`);
      } else {
        recordHistory({ sql: sqlText, durationMs: dt, status: 'ok', affectedRows: r.affectedRows ?? 0 });
        message.success(`执行成功: ${r.affectedRows ?? 0} 行受影响 (${dt}ms)`);
      }
    } catch (e: any) {
      if (seq !== requestSeqRef.current) return;
      const dt = Math.round(performance.now() - t0);
      const errMsg = e?.message ?? String(e);
      setResult({ sql: sqlText, durationMs: dt, error: errMsg });
      setActiveResTab('message');
      recordHistory({ sql: sqlText, durationMs: dt, status: 'error', errorMessage: errMsg });
      message.error(`执行失败: ${errMsg}`);
    } finally {
      if (seq === requestSeqRef.current) {
        setRunning(false);
        currentQueryIdRef.current = null;
      }
    }
  };

  // ============== 多段脚本 ==============
  const runScript = async (sqlText: string) => {
    if (!conn) { message.error('请先选择连接'); return; }
    if (!sqlText.trim()) { message.error('请输入 SQL'); return; }

    const seq = ++requestSeqRef.current;
    setRunning(true);
    setExecutionMode('script');
    setResult(null);
    setActiveResTab('script');
    const t0 = performance.now();
    try {
      const r = await executeScript(conn, sqlText, db || undefined);
      if (seq !== requestSeqRef.current) return;
      const dt = Math.round(performance.now() - t0);
      setScriptOutcome({ ...r, durationMs: dt });
      if (r.totalFail === 0) {
        message.success(`脚本执行完成: ${r.totalOk} 条全部成功 (${dt}ms)`);
      } else if (r.totalOk === 0) {
        message.error(`脚本全部失败 (${r.totalFail}/${r.totalFail})`);
      } else {
        message.warning(`脚本部分成功: 成功 ${r.totalOk}，失败 ${r.totalFail}`);
      }
      // 历史每条单独记一次
      for (const stmt of r.results) {
        recordHistory({
          sql: stmt.sql,
          durationMs: 0,
          status: stmt.ok ? 'ok' : 'error',
          errorMessage: stmt.error,
          rowCount: stmt.rowCount,
          affectedRows: stmt.affectedRows
        });
      }
    } catch (e: any) {
      if (seq !== requestSeqRef.current) return;
      const errMsg = e?.message ?? String(e);
      setScriptOutcome({
        results: [{ sql: sqlText, ok: false, error: errMsg }],
        totalOk: 0, totalFail: 1, durationMs: Math.round(performance.now() - t0)
      });
      message.error(`脚本执行失败: ${errMsg}`);
    } finally {
      if (seq === requestSeqRef.current) {
        setRunning(false);
        currentQueryIdRef.current = null;
      }
    }
  };

  // ============== EXPLAIN ==============
  const runExplain = async (sqlText: string) => {
    if (!conn) { message.error('请先选择连接'); return; }
    if (!sqlText.trim()) { message.error('请输入 SQL'); return; }
    if (!supportsExplain(connType)) {
      message.warning(`${connType ?? '当前数据库'} 不支持 EXPLAIN`);
      return;
    }
    const explained = explainSQL(connType, sqlText, 'plain');
    if (!explained || explained === sqlText) {
      message.info('EXPLAIN 包装失败');
      return;
    }
    setExecutionMode('explain');
    await runOne(explained);
  };

  const runAll = () => runOne(sql);

  const runSelected = () => {
    const ed = editorRef.current;
    if (!ed) { runAll(); return; }
    const selection = ed.getSelection();
    if (!selection || selection.isEmpty()) { runAll(); return; }
    const text = ed.getModel()?.getValueInRange(selection);
    if (text) runOne(text); else runAll();
  };

  /**
   * 停止：
   *  1) 真正向数据库发送 cancel 信号（KILL QUERY / pg_cancel_backend / Request.cancel / break()）
   *  2) 客户端层面让序号失效，保险起见
   */
  const stopRun = async () => {
    if (!running) { message.info('当前没有运行中的查询'); return; }
    const queryId = currentQueryIdRef.current;
    requestSeqRef.current++; // 让正在等待的 await 结果作废
    setRunning(false);
    if (!queryId || !conn) {
      message.warning('已停止：客户端将忽略该次查询的返回结果');
      return;
    }
    try {
      const r = await cancelQuery(conn, queryId);
      if (r.ok) {
        message.success('已向数据库发送取消信号');
      } else {
        message.warning(`服务端取消失败 (${r.error ?? '未知'})；客户端已忽略结果`);
      }
    } catch (e: any) {
      message.warning(`服务端取消失败: ${e?.message ?? e}；客户端已忽略结果`);
    }
  };

  // ============== 美化 / 代码段 ==============
  const beautify = () => {
    const ed = editorRef.current;
    if (!ed) return;
    const model = ed.getModel();
    if (!model) return;
    const sel = ed.getSelection();
    const hasSel = sel && !sel.isEmpty();
    const range = hasSel ? sel : model.getFullModelRange();
    const original = model.getValueInRange(range);
    if (!original.trim()) { message.info('没有可美化的 SQL'); return; }
    let formatted: string;
    try { formatted = beautifySQL(original); }
    catch (e: any) { message.error(`美化失败: ${e?.message ?? e}`); return; }
    if (formatted === original) { message.info('SQL 已经是规范格式'); return; }
    ed.executeEdits('beautify', [{ range, text: formatted, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    message.success(hasSel ? '已美化选中片段' : '已美化全部 SQL');
  };

  const insertSnippet = (body: string) => {
    const ed = editorRef.current;
    if (!ed) return;
    const text = expandSnippet(body);
    const sel = ed.getSelection() ?? ed.getModel()!.getFullModelRange();
    ed.executeEdits('snippet', [{ range: sel, text, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    ed.focus();
  };

  const snippetMenu: MenuProps['items'] = SNIPPETS.map((g) => ({
    key: g.group,
    label: g.group,
    children: g.items.map((it) => ({
      key: `${g.group}:${it.key}`,
      label: (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 220, gap: 12 }}>
          <span>{it.label}</span>
          {it.description && <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>{it.description}</span>}
        </div>
      ),
      onClick: () => insertSnippet(it.body)
    }))
  }));

  // ============== 持久化保存 ==============
  const persistByName = (name: string, asNew: boolean) => {
    const trimmed = name.trim();
    if (!trimmed) { message.error('名称不能为空'); return; }
    const existingId = asNew ? undefined : (savedQueryId ?? undefined);
    if (hasName(trimmed, existingId)) {
      message.error(`已有名为 "${trimmed}" 的查询。请用"另存为"重新命名，或先删除原查询。`);
      return;
    }
    const saved = saveQuery({
      id: existingId, name: trimmed,
      connection: conn || undefined, database: db || undefined,
      content: sql
    });
    setSavedQueryId(saved.id);
    setSavedQueryName(saved.name);
    setDirty(false);
    message.success(asNew ? `已另存为: ${saved.name}` : `已保存: ${saved.name}`);
  };

  const promptForName = (asNew: boolean) => {
    const initial = asNew && savedQueryName
      ? `${savedQueryName} 副本`
      : (savedQueryName ?? `query_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`);
    openDialog({
      kind: 'save-as',
      title: asNew ? '另存为查询' : '保存查询',
      label: '查询名称',
      placeholder: '输入查询名称',
      initial,
      onConfirm: (name) => persistByName(name, asNew)
    });
  };

  const save = () => {
    if (!sql.trim()) { message.info('SQL 为空，没什么可保存的'); return; }
    if (savedQueryId) {
      const updated = saveQuery({
        id: savedQueryId, name: savedQueryName ?? '未命名',
        connection: conn || undefined, database: db || undefined,
        content: sql
      });
      setDirty(false);
      message.success(`已保存: ${updated.name}`);
      return;
    }
    promptForName(false);
  };

  const saveAs = () => {
    if (!sql.trim()) { message.info('SQL 为空，没什么可保存的'); return; }
    promptForName(true);
  };

  const openLibrary = () => setOpenLibVisible(true);

  const loadSaved = (q: { id: string; name: string; connection?: string; database?: string; content: string }) => {
    if (dirty) message.warning(`已有未保存修改，已被覆盖（被替换的内容仍可通过编辑器 Undo 找回）`);
    setSql(q.content);
    setSavedQueryId(q.id);
    setSavedQueryName(q.name);
    if (q.connection) setConn(q.connection);
    if (q.database) setDb(q.database);
    setDirty(false);
  };

  const exportToFile = () => {
    if (!sql.trim()) { message.info('SQL 为空'); return; }
    const baseName = savedQueryName ?? `query_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
    const finalName = baseName.endsWith('.sql') ? baseName : `${baseName}.sql`;
    const header = [
      `-- ${finalName}`,
      conn ? `-- Connection: ${conn}` : null,
      db ? `-- Database: ${db}` : null,
      `-- Exported: ${new Date().toISOString()}`
    ].filter(Boolean).join('\n');
    downloadText(`${header}\n\n${sql.trimEnd()}\n`, finalName, 'application/sql');
    message.success(`已导出: ${finalName}`);
  };

  const deleteCurrentSaved = () => {
    if (!savedQueryId) { message.info('当前查询尚未保存到查询库'); return; }
    const id = savedQueryId;
    const name = savedQueryName ?? '查询';
    removeQuery(id);
    setSavedQueryId(null);
    setSavedQueryName(null);
    setDirty(true);
    message.success(`已从查询库删除: ${name}`);
  };

  // ============== 全局快捷键 ==============
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ed = editorRef.current;
      if (!ed) return;
      const dom = ed.getDomNode();
      const focused = dom && (dom === document.activeElement || dom.contains(document.activeElement));
      if (!focused) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) saveAs(); else save();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o' && !e.shiftKey) {
        e.preventDefault();
        openLibrary();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sql, savedQueryId, savedQueryName, conn, db]);

  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  // ============== 导出结果 ==============
  const exportCSV = () => {
    if (!result?.rows || result.rows.length === 0) { message.info('无结果可导出'); return; }
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadText(toCSV(result.rows), `query_${ts}.csv`, 'text/csv');
  };

  const exportJSON = () => {
    if (!result?.rows || result.rows.length === 0) { message.info('无结果可导出'); return; }
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    downloadText(toJSON(result.rows), `query_${ts}.json`, 'application/json');
  };

  // ============== 历史辅助 ==============
  const filteredHistory = useMemo(() => {
    const kw = historyKeyword.trim().toLowerCase();
    return history.filter((h) =>
      (!kw || h.sql.toLowerCase().includes(kw) || (h.connection ?? '').toLowerCase().includes(kw))
    );
  }, [history, historyKeyword]);

  const useHistorySql = (sqlText: string) => {
    setSql(sqlText);
    setDirty(true);
    setActiveResTab('result');
    editorRef.current?.focus();
  };

  // ============== 标题 / 菜单 ==============
  const editorTitle = useMemo(() => {
    const base = savedQueryName ?? '未保存查询';
    return dirty ? `${base} *` : base;
  }, [savedQueryName, dirty]);

  const saveMenu: MenuProps['items'] = [
    { key: 'save', label: '保存 (Ctrl+S)', onClick: save },
    { key: 'saveas', label: '另存为... (Ctrl+Shift+S)', onClick: saveAs },
    { type: 'divider' },
    { key: 'export', label: '导出为 .sql 文件...', onClick: exportToFile },
    ...(savedQueryId ? [
      { type: 'divider' as const },
      { key: 'remove', label: '从查询库删除', danger: true, onClick: deleteCurrentSaved }
    ] : [])
  ];

  // 决定下方面板是否显示
  const showResultsPane = result !== null || scriptOutcome !== null || activeResTab === 'history';

  return (
    <div className="sql-editor-wrap">
      <div className="sub-tabs">
        <div className="sub-tab active">查询 · {editorTitle}</div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)', alignSelf: 'center' }}>
          {connType ? `方言: ${connType}${isMongoLike(connType) ? ' (mongosh)' : isNoSqlType(connType) ? ' (命令)' : ''}` : ''}
        </span>
      </div>

      <div className="sql-editor-toolbar">
        <Tooltip title="打开已保存的查询 (Ctrl+O)">
          <span className="act-btn" onClick={openLibrary}>
            <FolderOpenOutlined />打开
          </span>
        </Tooltip>
        <Dropdown menu={{ items: saveMenu }} trigger={['click']}>
          <Tooltip title={savedQueryName ? `保存到 "${savedQueryName}"` : '保存到查询库'}>
            <span className="act-btn">
              <SaveOutlined style={{ color: dirty ? '#3aa55a' : undefined }} />
              保存
            </span>
          </Tooltip>
        </Dropdown>
        <Tooltip title="美化 SQL（选中即仅美化选中部分）">
          <span className="act-btn" onClick={beautify}><BulbOutlined />美化</span>
        </Tooltip>
        <Dropdown menu={{ items: snippetMenu }} trigger={['click']} placement="bottomLeft">
          <Tooltip title="代码段">
            <span className="act-btn"><CodeOutlined />代码段</span>
          </Tooltip>
        </Dropdown>
        <span className="act-divider" />
        <Tooltip title="查看查询历史">
          <span className="act-btn" onClick={() => setActiveResTab('history')}>
            <HistoryOutlined />历史
          </span>
        </Tooltip>
        <span className="act-divider" />
        <Tooltip title="导出结果为 CSV"><span className="act-btn" onClick={exportCSV}><DownloadOutlined />CSV</span></Tooltip>
        <Tooltip title="导出结果为 JSON"><span className="act-btn" onClick={exportJSON}><DownloadOutlined />JSON</span></Tooltip>
      </div>

      <div className="sql-editor-conn-bar">
        <Select size="small" style={{ width: 200 }} value={conn} onChange={setConn} options={connOption} />
        <Select size="small" style={{ width: 200 }} value={db || undefined} onChange={setDb} options={dbOption} placeholder="(未选择库)" allowClear />
        <span style={{ flex: 1 }} />
        <Tooltip title="运行整段 SQL (F9)">
          <span className="act-btn" onClick={runAll}>
            <CaretRightOutlined style={{ color: '#3aa55a' }} />
            {running && executionMode === 'single' ? '运行中...' : '运行'}
          </span>
        </Tooltip>
        <Tooltip title="运行选中 (Ctrl+Enter)">
          <span className="act-btn" onClick={runSelected}>
            <AppstoreOutlined />运行选中
          </span>
        </Tooltip>
        <Tooltip title="按 ; 拆分多段并依次执行（Ctrl+Shift+Enter）">
          <span className="act-btn" onClick={() => runScript(sql)}>
            <PlayCircleOutlined style={{ color: '#3aa55a' }} />
            {running && executionMode === 'script' ? '执行中...' : '执行脚本'}
          </span>
        </Tooltip>
        <Tooltip title={supportsExplain(connType) ? '查看执行计划 (EXPLAIN)' : `${connType ?? '当前数据库'} 不支持 EXPLAIN`}>
          <span className="act-btn"
            onClick={() => {
              const ed = editorRef.current;
              const sel = ed?.getSelection();
              const text = sel && !sel.isEmpty() ? ed?.getModel()?.getValueInRange(sel) : sql;
              runExplain(text || sql);
            }}
            style={{ opacity: supportsExplain(connType) ? 1 : 0.5 }}>
            <ProfileOutlined />剖析
          </span>
        </Tooltip>
        <Tooltip title={running ? '取消正在运行的查询（向服务端发送 KILL/pg_cancel_backend/Request.cancel/break）' : '当前没有运行中的查询'}>
          <span className="act-btn"
            onClick={stopRun}
            style={{ opacity: running ? 1 : 0.5, cursor: running ? 'pointer' : 'not-allowed' }}>
            <StopOutlined style={{ color: running ? '#cf222e' : undefined }} />
            停止
          </span>
        </Tooltip>
      </div>

      <div className="sql-editor-body" style={{ minHeight: 0, flex: showResultsPane ? '0 0 50%' : 1 }}>
        <Editor
          theme={theme === 'dark' ? 'vs-dark' : 'light'}
          defaultLanguage="sql"
          language={editorLanguage(connType)}
          path={`editor-${conn || 'noconn'}.${editorLanguage(connType)}`}
          value={sql}
          onChange={(v) => { setSql(v ?? ''); setDirty(true); }}
          onMount={(ed, monaco) => {
            editorRef.current = ed;
            monacoRef.current = monaco;
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
              const sel = ed.getSelection();
              const text = sel && !sel.isEmpty() ? ed.getModel()?.getValueInRange(sel) : ed.getValue();
              if (text) runOne(text);
            });
            // 多段：Ctrl+Shift+Enter 走 executeScript
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => {
              const text = ed.getValue();
              if (text) runScript(text);
            });
            ed.addCommand(monaco.KeyCode.F9, () => {
              const text = ed.getValue();
              if (text) runOne(text);
            });
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS, () => saveAs());
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyO, () => openLibrary());
            ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => beautify());
          }}
          options={{
            fontSize: editorPrefs.fontSize,
            fontFamily: editorPrefs.fontFamily,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            wordWrap: editorPrefs.wordWrap ? 'on' : 'off',
            renderLineHighlight: 'all',
            tabSize: editorPrefs.tabSize,
            padding: { top: 8, bottom: 8 },
            lineNumbers: editorPrefs.showLineNumbers ? 'on' : 'off',
            lineNumbersMinChars: 3,
            quickSuggestions: editorPrefs.autoCompletion,
            suggestOnTriggerCharacters: editorPrefs.autoCompletion
          }}
        />
      </div>

      {showResultsPane && (
        <div style={{ borderTop: '1px solid var(--nv-border-regular)', flex: 1, minHeight: 200, display: 'flex', flexDirection: 'column' }}>
          <Tabs
            size="small"
            type="card"
            activeKey={activeResTab}
            onChange={(k) => setActiveResTab(k as any)}
            tabBarStyle={{ margin: 0, paddingLeft: 8, background: 'var(--nv-bg-strip)' }}
            items={[
              ...(result ? [{
                key: 'result',
                label: result.rows ? `结果集 (${result.rows.length})${executionMode === 'explain' ? ' · 剖析' : ''}` : '受影响行',
                children: (
                  <div style={{ padding: 0, height: '100%', overflow: 'auto' }}>
                    <Spin spinning={running} indicator={<LoadingOutlined spin />}>
                      {result.error ? (
                        <pre style={{ padding: 12, color: 'var(--nv-danger)', fontFamily: 'Consolas, monospace', fontSize: 12, margin: 0 }}>
                          {result.error}
                        </pre>
                      ) : result.rows ? (
                        <Table
                          size="small" bordered pagination={false} sticky
                          scroll={{ x: 'max-content' }}
                          columns={(result.columns ?? Object.keys(result.rows[0] ?? {})).map((c) => ({
                            title: c, dataIndex: c, ellipsis: true,
                            render: (v: unknown) => v === null || v === undefined ? <span className="muted">(null)</span> : String(v)
                          }))}
                          dataSource={result.rows.map((r, i) => ({ key: i, ...r }))}
                        />
                      ) : (
                        <div style={{ padding: 16, color: 'var(--nv-text-secondary)' }}>
                          受影响行: <strong>{result.affectedRows ?? 0}</strong>
                          <br />耗时: {result.durationMs} ms
                        </div>
                      )}
                    </Spin>
                  </div>
                )
              }] : []),
              ...(scriptOutcome ? [{
                key: 'script',
                label: `脚本结果 (${scriptOutcome.totalOk}✓ / ${scriptOutcome.totalFail}✗)`,
                children: (
                  <div style={{ padding: 8, height: '100%', overflow: 'auto' }}>
                    <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--nv-text-muted)' }}>
                      共 {scriptOutcome.results.length} 条 · 耗时 {scriptOutcome.durationMs} ms · 成功 {scriptOutcome.totalOk} · 失败 {scriptOutcome.totalFail}
                    </div>
                    <Table
                      size="small" bordered pagination={false} sticky
                      columns={[
                        {
                          title: '#', dataIndex: 'idx', width: 50, align: 'right' as const
                        },
                        {
                          title: '状态', dataIndex: 'ok', width: 80,
                          render: (ok: boolean) => ok
                            ? <span style={{ color: '#3aa55a' }}><CheckCircleOutlined /> 成功</span>
                            : <span style={{ color: '#cf222e' }}><CloseCircleOutlined /> 失败</span>
                        },
                        {
                          title: 'SQL', dataIndex: 'sql', ellipsis: true,
                          render: (s: string) => <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>{s.slice(0, 200)}{s.length > 200 ? '...' : ''}</span>
                        },
                        {
                          title: '影响 / 行数', dataIndex: 'count', width: 110, align: 'right' as const,
                          render: (_v, r: any) => r.affectedRows != null ? `${r.affectedRows} 影响` : (r.rowCount != null ? `${r.rowCount} 行` : '-')
                        },
                        {
                          title: '错误', dataIndex: 'error', ellipsis: true,
                          render: (e: string) => e ? <span style={{ color: 'var(--nv-danger)' }}>{e}</span> : <span className="muted">-</span>
                        }
                      ]}
                      dataSource={scriptOutcome.results.map((r, i) => ({ key: i, idx: i + 1, ...r }))}
                    />
                  </div>
                )
              }] : []),
              ...(result ? [{
                key: 'message',
                label: '信息',
                children: (
                  <div style={{ padding: 12, fontFamily: 'Consolas, monospace', fontSize: 12, lineHeight: 1.6 }}>
                    <div style={{ color: 'var(--nv-text-muted)' }}>SQL:</div>
                    <pre style={{ margin: '4px 0 12px', whiteSpace: 'pre-wrap' }}>{result.sql}</pre>
                    {result.error
                      ? <div style={{ color: 'var(--nv-danger)' }}>错误: {result.error}</div>
                      : <div>
                          <div>耗时: <strong>{result.durationMs}</strong> ms</div>
                          {result.rows && <div>返回行数: <strong>{result.rows.length}</strong></div>}
                          {result.affectedRows !== undefined && <div>受影响行: <strong>{result.affectedRows}</strong></div>}
                        </div>
                    }
                  </div>
                )
              }] : []),
              {
                key: 'history',
                label: `历史 (${history.length})`,
                children: (
                  <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderBottom: '1px solid var(--nv-border-subtle)' }}>
                      <Input.Search
                        size="small"
                        placeholder="搜索历史 SQL / 连接名"
                        value={historyKeyword}
                        onChange={(e) => setHistoryKeyword(e.target.value)}
                        style={{ width: 280 }}
                        allowClear
                      />
                      <span style={{ flex: 1 }} />
                      <Tooltip title="清空所有历史">
                        <span className="act-btn"
                          onClick={() => Modal.confirm({
                            title: '清空查询历史',
                            content: `确认删除全部 ${history.length} 条历史记录？此操作不可撤销。`,
                            okText: '清空', okType: 'danger', cancelText: '取消',
                            onOk: () => { clearHistory(); message.success('历史已清空'); }
                          })}>
                          <ClearOutlined />清空
                        </span>
                      </Tooltip>
                    </div>
                    <div style={{ flex: 1, overflow: 'auto' }}>
                      <Table
                        size="small" bordered={false} pagination={false} sticky
                        columns={[
                          {
                            title: '时间', dataIndex: 'ts', width: 160,
                            render: (ts: number) => new Date(ts).toLocaleString()
                          },
                          {
                            title: '状态', dataIndex: 'status', width: 80,
                            render: (s: string) => s === 'ok'
                              ? <span style={{ color: '#3aa55a' }}><CheckCircleOutlined /> 成功</span>
                              : <span style={{ color: '#cf222e' }}><CloseCircleOutlined /> 失败</span>
                          },
                          {
                            title: '连接 / 库', dataIndex: 'connection', width: 200,
                            render: (_v, r: any) => `${r.connection ?? '?'} ${r.database ? `/ ${r.database}` : ''}`
                          },
                          {
                            title: '耗时', dataIndex: 'durationMs', width: 80, align: 'right' as const,
                            render: (v: number) => `${v} ms`
                          },
                          {
                            title: '行数 / 影响', dataIndex: 'rowCount', width: 100, align: 'right' as const,
                            render: (_v, r: any) => r.rowCount != null ? `${r.rowCount} 行` : (r.affectedRows != null ? `${r.affectedRows} 影响` : '-')
                          },
                          {
                            title: 'SQL', dataIndex: 'sql', ellipsis: true,
                            render: (s: string) => (
                              <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>
                                {s.slice(0, 240)}{s.length > 240 ? '...' : ''}
                              </span>
                            )
                          },
                          {
                            title: '操作', width: 110, align: 'center' as const,
                            render: (_v, r: any) => (
                              <span style={{ display: 'inline-flex', gap: 8 }}>
                                <a onClick={() => useHistorySql(r.sql)}>载入</a>
                                <a onClick={() => removeHistory(r.id)} style={{ color: 'var(--nv-danger)' }}>
                                  <DeleteOutlined />
                                </a>
                              </span>
                            )
                          }
                        ]}
                        dataSource={filteredHistory.map((h) => ({ ...h, key: h.id }))}
                        locale={{ emptyText: history.length === 0 ? '尚无历史。运行任意 SQL 即可记录。' : '没有匹配的历史' }}
                      />
                    </div>
                  </div>
                )
              }
            ]}
          />
        </div>
      )}

      <OpenQueryDialog
        open={openLibVisible}
        onClose={() => setOpenLibVisible(false)}
        onPick={loadSaved}
      />
    </div>
  );
};

export default SqlEditorPane;
