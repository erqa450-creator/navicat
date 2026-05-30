import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Input, Select, Radio, Tooltip, message, Modal, Spin, Form, InputNumber, DatePicker, Empty } from 'antd';
import {
  SaveOutlined, PlusOutlined, DeleteOutlined, LoadingOutlined,
  CaretRightOutlined, ReloadOutlined, CopyOutlined
} from '@ant-design/icons';
import Editor from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import type { WorkTab } from '../../store/workspace';
import { useSettings } from '../../store/settings';
import { useConnections } from '../../store/connections';
import { useWorkspace } from '../../store/workspace';
import { executeSQL } from '../../services/dbService';
import { getRoutineDialect, paramTypesFor, DbType, Routine } from '../../utils/sqlDialects';

interface ParamRow {
  key: number;
  mode: 'IN' | 'OUT' | 'INOUT';
  name: string;
  type: string;
}

const DEFAULT_BODY_FN = `BEGIN
  DECLARE result DECIMAL(10,2) DEFAULT 0;
  SELECT SUM(amount) INTO result FROM orders WHERE user_id = uid;
  RETURN COALESCE(result, 0);
END`;

const DEFAULT_BODY_SP = `BEGIN
  -- 在这里写过程体
  SELECT 1;
END`;

interface AdvOptions {
  deterministic: boolean;
  /** SQL 数据访问 */
  dataAccess: 'CONTAINS SQL' | 'NO SQL' | 'READS SQL DATA' | 'MODIFIES SQL DATA' | '';
  /** 安全性 */
  sqlSecurity: 'DEFINER' | 'INVOKER' | '';
  /** 定义者：留空则使用当前用户 */
  definer: string;
  comment: string;
}

const FunctionDesignerPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const [activeTab, setActiveTab] = useState<'params' | 'def' | 'adv' | 'sql'>('def');
  const theme = useSettings((s) => s.theme);

  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);
  const opened = useConnections((s) => s.opened);
  const openedConnections = connections.filter((c) => opened.has(c.name));
  const closeTab = useWorkspace((s) => s.closeTab);
  const openTab = useWorkspace((s) => s.openTab);

  const isNewRoutine = !tab.object;

  const [conn, setConn] = useState<string>(tab.connection ?? openedConnections[0]?.name ?? '');
  const dbsForConn = conn ? (cache[conn]?.databases ?? []) : [];
  const [db, setDb] = useState<string>(tab.database ?? dbsForConn[0] ?? '');

  // 当前连接的数据库类型 + 对应方言
  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;
  const dialect = useMemo(() => getRoutineDialect(connType), [connType]);
  const PARAM_TYPES_DIALECT = useMemo(() => paramTypesFor(connType), [connType]);

  // 不支持函数/过程的数据库（SQLite / NoSQL / ClickHouse）：直接给出空状态
  const noRoutineSupport = connType !== undefined && !dialect.supportsFunctions && !dialect.supportsProcedures;

  const [routine, setRoutine] = useState<Routine>('function');
  const [name, setName] = useState<string>(tab.object ?? '');
  /** 服务器上当前真实存在的名字（用于 DROP / 重新加载）。新建态为 null。 */
  const [persistedName, setPersistedName] = useState<string | null>(tab.object ?? null);
  const [returnType, setReturnType] = useState<string>('DECIMAL(10,2)');
  const [params, setParams] = useState<ParamRow[]>([
    { key: 1, mode: 'IN', name: 'uid', type: 'BIGINT' }
  ]);
  const [paramSeq, setParamSeq] = useState(2);
  const [body, setBody] = useState<string>(DEFAULT_BODY_FN);
  const [adv, setAdv] = useState<AdvOptions>({
    deterministic: false,
    dataAccess: '',
    sqlSecurity: '',
    definer: '',
    comment: ''
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);

  // 运行参数对话框
  const [runOpen, setRunOpen] = useState(false);
  const [runValues, setRunValues] = useState<Record<string, string>>({});
  const [runResult, setRunResult] = useState<{
    sql: string;
    durationMs: number;
    rows?: Record<string, unknown>[];
    error?: string;
  } | null>(null);
  const [runBusy, setRunBusy] = useState(false);

  // ============ 加载已存在的 routine ============
  const reload = async () => {
    if (!persistedName) return;
    if (!conn || !db) return;
    if (!dialect.supportsFunctions && !dialect.supportsProcedures) return;
    setLoading(true);
    try {
      // 1) 元信息
      const metaQ = dialect.fetchRoutineMetaSQL(db, persistedName);
      const metaR = await executeSQL(conn, metaQ.sql, db);
      const meta: any = metaR.rows?.[0];
      if (!meta) {
        message.warning(`服务器上不再存在例程 ${persistedName}，将清空界面进入新建模式`);
        setPersistedName(null);
        return;
      }
      const isFunction = String(meta.routine_type ?? meta.ROUTINE_TYPE ?? 'FUNCTION').toUpperCase() === 'FUNCTION';
      setRoutine(isFunction ? 'function' : 'procedure');
      if (isFunction) {
        const rt = String(meta.dtd_identifier ?? meta.data_type ?? meta.DTD_IDENTIFIER ?? meta.DATA_TYPE ?? 'TEXT').toUpperCase();
        setReturnType(rt);
      }
      setAdv({
        deterministic: String(meta.is_deterministic ?? meta.IS_DETERMINISTIC ?? 'NO').toUpperCase() === 'YES',
        dataAccess: (String(meta.sql_data_access ?? meta.SQL_DATA_ACCESS ?? '').toUpperCase() as AdvOptions['dataAccess']) || '',
        sqlSecurity: (String(meta.security_type ?? meta.SECURITY_TYPE ?? '').toUpperCase() as AdvOptions['sqlSecurity']) || '',
        definer: String(meta.definer ?? meta.DEFINER ?? ''),
        comment: String(meta.comment ?? meta.ROUTINE_COMMENT ?? '')
      });

      // 2) 参数列表
      const paramQ = dialect.fetchRoutineParamsSQL(db, persistedName);
      if (paramQ.sql) {
        const paramR = await executeSQL(conn, paramQ.sql, db);
        const paramRows = (paramR.rows ?? [])
          .filter((p: any) => p && p.name && Number(p.ordinal ?? 0) > 0)
          .map((p: any, i: number): ParamRow => ({
            key: i + 1,
            mode: ((String(p.mode ?? 'IN').toUpperCase()) as ParamRow['mode']) || 'IN',
            name: String(p.name),
            type: String(p.type ?? 'INT').toUpperCase()
          }));
        setParams(paramRows);
        setParamSeq(paramRows.length + 1);
      }

      // 3) Body
      const bodyQ = dialect.fetchRoutineBodySQL(db, persistedName, isFunction ? 'function' : 'procedure');
      const showR = await executeSQL(conn, bodyQ.sql, db);
      const ddlRows: any[] = showR.rows ?? [];
      // Oracle ALL_SOURCE 是逐行的，把所有行拼起来；其他驱动只有一行
      let ddl = '';
      if (ddlRows.length > 1 && bodyQ.column === 'ddl' && connType === 'Oracle') {
        ddl = ddlRows.map((r) => String(r.ddl ?? r.DDL ?? '')).join('');
      } else {
        const ddlRow: any = ddlRows[0];
        ddl = String(ddlRow?.[bodyQ.column] ?? ddlRow?.ddl ?? ddlRow?.DDL ?? ddlRow?.['Create Function'] ?? ddlRow?.['Create Procedure'] ?? '');
      }
      const extracted = dialect.extractBody ? dialect.extractBody(ddl) : ddl;
      if (extracted) setBody(extracted);

      setName(persistedName);
    } catch (e: any) {
      message.error(`加载例程失败: ${e?.message ?? e}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isNewRoutine) return;
    if (!persistedName || !conn || !db) return;
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, db, persistedName, refreshTick]);

  // 切换 function/procedure 时换默认体（仅新建时）
  useEffect(() => {
    if (!isNewRoutine) return;
    if (persistedName) return;
    setBody(dialect.defaultBody(routine) || (routine === 'function' ? DEFAULT_BODY_FN : DEFAULT_BODY_SP));
  }, [routine, isNewRoutine, persistedName, dialect]);

  // 当方言不支持当前 routine 类型时，自动切到支持的那个
  useEffect(() => {
    if (!connType) return;
    if (routine === 'function' && !dialect.supportsFunctions && dialect.supportsProcedures) {
      setRoutine('procedure');
    } else if (routine === 'procedure' && !dialect.supportsProcedures && dialect.supportsFunctions) {
      setRoutine('function');
    }
  }, [connType, dialect, routine]);

  // ============ 参数行操作 ============
  const addParam = () => {
    setParams((cur) => [...cur, { key: paramSeq, mode: 'IN', name: '', type: 'INT' }]);
    setParamSeq((s) => s + 1);
  };
  const removeParam = (key: number) => setParams((cur) => cur.filter((p) => p.key !== key));
  const updateParam = (key: number, patch: Partial<ParamRow>) =>
    setParams((cur) => cur.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  // ============ 构造 DDL ============
  const buildDDL = (overrideName?: string): string => {
    const trimmedName = (overrideName ?? name).trim();
    return dialect.buildCreateRoutineSQL({
      routine,
      name: trimmedName,
      params: params.filter((p) => p.name.trim()).map((p) => ({ mode: p.mode, name: p.name.trim(), type: p.type })),
      returnType: routine === 'function' ? returnType : undefined,
      body,
      deterministic: dialect.supportsDeterministic ? adv.deterministic : undefined,
      sqlSecurity: dialect.supportsSqlSecurity ? (adv.sqlSecurity || undefined) : undefined,
      dataAccess: adv.dataAccess || undefined,
      definer: adv.definer || undefined,
      comment: adv.comment || undefined
    });
  };

  const buildExecutableSQL = (overrideName?: string): { drop: string; create: string } => {
    const trimmedName = (overrideName ?? name).trim();
    const drop = dialect.buildDropRoutineSQL(routine, trimmedName, params.filter((p) => p.name.trim()).map((p) => p.type));
    return { drop, create: buildDDL(overrideName) };
  };

  const previewSQL = useMemo(() => {
    if (!name.trim()) return '-- 请填写名称';
    const { drop, create } = buildExecutableSQL();
    return `${drop}\n\n${create}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, routine, returnType, params, body, adv]);

  // ============ 校验 + 保存 ============
  const validate = (forName?: string): string | null => {
    if (!conn) return '请选择连接';
    if (!db) return '请选择数据库';
    const n = (forName ?? name).trim();
    if (!n) return '请输入名称';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) return '名称只能是字母/下划线开头，由字母数字下划线组成';
    if (routine === 'function' && !returnType.trim()) return '函数必须指定返回类型';
    const seen = new Set<string>();
    for (const p of params) {
      const pn = p.name.trim();
      if (!pn) return '参数名不能为空';
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(pn)) return `参数名 "${pn}" 不合法`;
      if (seen.has(pn.toLowerCase())) return `参数名重复: ${pn}`;
      seen.add(pn.toLowerCase());
      if (!p.type.trim()) return `参数 "${pn}" 缺少类型`;
    }
    if (!body.trim()) return '请填写函数/过程体';
    return null;
  };

  /** 真正写库：先 DROP 后 CREATE。`opts.targetName` 用于"另存为"传入新名称。 */
  const performSave = async (opts: { title: string; targetName?: string }) => {
    const finalName = (opts.targetName ?? name).trim();
    const err = validate(finalName);
    if (err) { message.error(err); return false; }
    const { drop, create } = buildExecutableSQL(finalName);

    return new Promise<boolean>((resolve) => {
      Modal.confirm({
        title: opts.title,
        width: 720,
        content: (
          <>
            <p style={{ marginTop: 0, color: 'var(--nv-text-secondary)', fontSize: 12 }}>
              将先 <strong>DROP IF EXISTS</strong> 再 <strong>CREATE</strong>，请确认 SQL：
            </p>
            <pre style={{
              padding: 10, background: 'var(--nv-bg-surface)',
              border: '1px solid var(--nv-border-subtle)', borderRadius: 4,
              fontFamily: 'Consolas, monospace', fontSize: 12, whiteSpace: 'pre-wrap',
              maxHeight: 400, overflow: 'auto', margin: 0
            }}>{`${drop}\n\n${create}`}</pre>
          </>
        ),
        okText: '执行',
        cancelText: '取消',
        onCancel: () => resolve(false),
        onOk: async () => {
          setSaving(true);
          try {
            const r1 = await executeSQL(conn, drop, db);
            if (r1.error) { message.error(`DROP 失败: ${r1.error}`); resolve(false); return; }
            const r2 = await executeSQL(conn, create, db);
            if (r2.error) { message.error(`CREATE 失败: ${r2.error}`); resolve(false); return; }
            message.success(`已保存${routine === 'function' ? '函数' : '过程'}: ${finalName}`);
            setName(finalName);
            setPersistedName(finalName);
            resolve(true);
          } catch (e: any) {
            message.error(`执行失败: ${e?.message ?? e}`);
            resolve(false);
          } finally {
            setSaving(false);
          }
        }
      });
    });
  };

  const save = () => performSave({ title: persistedName ? '保存例程' : `创建${routine === 'function' ? '函数' : '过程'}` });

  /** 另存为：弹出输入新名称的对话框 */
  const saveAs = () => {
    const cur = name.trim();
    if (validate(cur || 'temp')) { /* 让 performSave 报具体错误 */ }
    let newName = cur ? `${cur}_copy` : '';
    Modal.confirm({
      title: '另存为',
      width: 420,
      content: (
        <Form layout="vertical">
          <Form.Item label="新名称" required>
            <Input defaultValue={newName} autoFocus
              onChange={(e) => { newName = e.target.value; }}
              placeholder="新的函数/过程名" />
          </Form.Item>
        </Form>
      ),
      okText: '另存为', cancelText: '取消',
      onOk: async () => {
        const trimmed = newName.trim();
        if (!trimmed) { message.error('名称不能为空'); throw new Error('cancel'); }
        if (trimmed === persistedName) { message.error('与原例程同名，请换一个名字'); throw new Error('cancel'); }
        await performSave({ title: '另存为', targetName: trimmed });
      }
    });
  };

  /** 删除例程（仅在已保存到服务器时启用） */
  const dropRoutine = () => {
    if (!persistedName) { message.info('当前未保存，无需删除'); return; }
    Modal.confirm({
      title: `删除${routine === 'function' ? '函数' : '过程'}`,
      content: `永久删除 ${db}.${persistedName}？此操作不可恢复！`,
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        const sql = dialect.buildDropRoutineSQL(routine, persistedName, params.filter((p) => p.name.trim()).map((p) => p.type));
        const r = await executeSQL(conn, sql, db);
        if (r.error) { message.error(`删除失败: ${r.error}`); return; }
        message.success(`已删除: ${persistedName}`);
        // 关闭当前 tab
        closeTab(tab.key);
      }
    });
  };

  // ============ 运行 ============
  const openRun = () => {
    if (!persistedName) {
      message.info('请先保存到服务器后再运行');
      return;
    }
    // 初始化参数默认值
    const init: Record<string, string> = {};
    for (const p of params) {
      const pn = p.name.trim();
      if (!pn) continue;
      init[pn] = '';
    }
    setRunValues(init);
    setRunResult(null);
    setRunOpen(true);
  };

  /** 真正运行例程 */
  const doRun = async () => {
    if (!conn || !db || !persistedName) return;
    const inParams = params.filter((p) => p.name.trim() && (routine === 'function' || p.mode !== 'OUT'));
    const callArgs = inParams.map((p) => dialect.literalFor(p.type, runValues[p.name.trim()] ?? ''));

    setRunBusy(true);
    const t0 = performance.now();
    try {
      if (routine === 'function') {
        const sql = dialect.buildFunctionCallSQL(persistedName, callArgs);
        const r = await executeSQL(conn, sql, db);
        const dt = Math.round(performance.now() - t0);
        if (r.error) { setRunResult({ sql, durationMs: dt, error: r.error }); return; }
        setRunResult({ sql, durationMs: dt, rows: r.rows ?? [] });
      } else {
        // 过程：让方言自己决定怎么 CALL + 怎么读 OUT
        const { setUp, call, readBack } = dialect.buildProcedureCallSQL(
          persistedName,
          params.filter((p) => p.name.trim()).map((p) => ({ mode: p.mode, name: p.name.trim(), type: p.type })),
          runValues
        );

        // 1) 准备 OUT/INOUT 变量
        if (setUp) {
          const r0 = await executeSQL(conn, setUp, db);
          if (r0.error) { setRunResult({ sql: setUp, durationMs: 0, error: r0.error }); return; }
        }
        // 2) CALL
        const r1 = await executeSQL(conn, call, db);
        if (r1.error) { setRunResult({ sql: call, durationMs: Math.round(performance.now() - t0), error: r1.error }); return; }
        // 3) 取出 OUT/INOUT 变量值
        let outRows: Record<string, unknown>[] = [];
        if (readBack) {
          const r2 = await executeSQL(conn, readBack, db);
          outRows = r2.rows ?? [];
        }
        const dt = Math.round(performance.now() - t0);
        const baseRows = r1.rows ?? [];
        const fullSQL = [setUp, `${call};`, readBack ? `${readBack};` : '']
          .filter(Boolean).join('\n');

        if (baseRows.length > 0 && outRows.length > 0) {
          setRunResult({
            sql: fullSQL, durationMs: dt,
            rows: [...baseRows, { __divider__: '— 输出参数 —' }, ...outRows]
          });
        } else if (outRows.length > 0) {
          setRunResult({ sql: fullSQL, durationMs: dt, rows: outRows });
        } else {
          setRunResult({ sql: fullSQL, durationMs: dt, rows: baseRows });
        }
      }
    } catch (e: any) {
      setRunResult({ sql: '', durationMs: Math.round(performance.now() - t0), error: e?.message ?? String(e) });
    } finally {
      setRunBusy(false);
    }
  };

  const PARAM_COLS = [
    {
      title: '模式', dataIndex: 'mode', width: 100,
      render: (_v: string, r: ParamRow) => (
        routine === 'function'
          ? <span style={{ color: 'var(--nv-text-muted)' }}>IN</span>
          : <Select size="small" value={r.mode} variant="borderless"
              options={[{ value: 'IN' }, { value: 'OUT' }, { value: 'INOUT' }]}
              onChange={(v) => updateParam(r.key, { mode: v as ParamRow['mode'] })} />
      )
    },
    {
      title: '名', dataIndex: 'name',
      render: (_v: string, r: ParamRow) => (
        <Input size="small" value={r.name} variant="borderless"
          onChange={(e) => updateParam(r.key, { name: e.target.value })} />
      )
    },
    {
      title: '类型', dataIndex: 'type', width: 200,
      render: (_v: string, r: ParamRow) => (
        <Select size="small" value={r.type} variant="borderless"
          showSearch
          style={{ width: '100%' }}
          options={PARAM_TYPES_DIALECT.map((t) => ({ value: t }))}
          dropdownRender={(menu) => (<>
            {menu}
            <div style={{ padding: 6, borderTop: '1px solid #eee' }}>
              <Input size="small" placeholder="自定义类型，按 Enter 应用"
                onPressEnter={(e) => updateParam(r.key, { type: (e.target as HTMLInputElement).value.toUpperCase() })} />
            </div>
          </>)}
          onChange={(v) => updateParam(r.key, { type: v })} />
      )
    },
    {
      title: '', width: 40, dataIndex: 'op',
      render: (_v: any, r: ParamRow) => (
        <DeleteOutlined style={{ color: '#cf222e', cursor: 'pointer' }} onClick={() => removeParam(r.key)} />
      )
    }
  ];

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      {noRoutineSupport && (
        <>
          <div className="sub-tabs">
            <div className="sub-tab active">函数 / 过程</div>
          </div>
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty description={`${connType} 不支持函数/存储过程。请在 SQL 编辑器中使用对应数据库的内建机制。`} />
          </div>
        </>
      )}
      {!noRoutineSupport && (
      <>
      <div className="sub-tabs">
        <div className="sub-tab active">
          {persistedName ? `${routine === 'function' ? '函数' : '过程'} · ${persistedName}` : (routine === 'function' ? '新建函数' : '新建过程')}
        </div>
      </div>

      <div className="designer-toolbar">
        <Tooltip title="保存 (Ctrl+S)">
          <span className="act-btn" onClick={save} style={{ pointerEvents: saving ? 'none' : undefined, opacity: saving ? 0.6 : 1 }}>
            <SaveOutlined style={{ color: '#3aa55a' }} />{saving ? '保存中...' : '保存'}
          </span>
        </Tooltip>
        <Tooltip title="另存为...">
          <span className="act-btn" onClick={saveAs}><CopyOutlined />另存为</span>
        </Tooltip>
        <span className="act-divider" />
        <Tooltip title={persistedName ? '运行例程（弹出参数表）' : '请先保存后再运行'}>
          <span className="act-btn" onClick={openRun}
            style={{ opacity: persistedName ? 1 : 0.5, cursor: persistedName ? 'pointer' : 'not-allowed' }}>
            <CaretRightOutlined style={{ color: persistedName ? '#3aa55a' : undefined }} />运行
          </span>
        </Tooltip>
        <Tooltip title={persistedName ? '从服务器重新加载定义' : '尚未保存到服务器'}>
          <span className="act-btn" onClick={() => { if (persistedName) setRefreshTick((t) => t + 1); }}
            style={{ opacity: persistedName ? 1 : 0.5, cursor: persistedName ? 'pointer' : 'not-allowed' }}>
            <ReloadOutlined />刷新
          </span>
        </Tooltip>
        <Tooltip title={persistedName ? '从服务器删除该例程' : '尚未保存到服务器'}>
          <span className="act-btn" onClick={dropRoutine}
            style={{ opacity: persistedName ? 1 : 0.5, cursor: persistedName ? 'pointer' : 'not-allowed' }}>
            <DeleteOutlined style={{ color: persistedName ? '#cf222e' : undefined }} />删除
          </span>
        </Tooltip>
        <span className="act-divider" />
        <Radio.Group size="small" value={routine}
          onChange={(e) => setRoutine(e.target.value)}
          disabled={!!persistedName}
          style={{ marginLeft: 6 }}>
          <Radio.Button value="function" disabled={!dialect.supportsFunctions}>函数</Radio.Button>
          <Radio.Button value="procedure" disabled={!dialect.supportsProcedures}>过程</Radio.Button>
        </Radio.Group>
        <span className="act-divider" />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          连接:
          <Select size="small" style={{ width: 160 }} value={conn} onChange={setConn}
            options={openedConnections.map((c) => ({ value: c.name, label: c.name }))} />
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          库:
          <Select size="small" style={{ width: 160 }} value={db || undefined} onChange={setDb}
            options={dbsForConn.map((d) => ({ value: d }))}
            placeholder="(未选择)" allowClear />
        </span>
        <span className="act-divider" />
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          名称:
          <Input size="small" value={name} disabled={!!persistedName}
            onChange={(e) => setName(e.target.value)}
            style={{ width: 180 }}
            placeholder="例如 fn_total" />
        </span>
        {routine === 'function' && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            返回:
            <Input size="small" value={returnType}
              onChange={(e) => setReturnType(e.target.value.toUpperCase())}
              style={{ width: 160 }}
              placeholder="DECIMAL(10,2)" />
          </span>
        )}
      </div>

      <div className="designer-tabs">
        {[
          { key: 'params', label: `参数 (${params.length})` },
          { key: 'def', label: '定义' },
          { key: 'adv', label: '高级' },
          { key: 'sql', label: 'SQL 预览' }
        ].map((t) => (
          <div key={t.key} className={`dtab ${activeTab === t.key ? 'active' : ''}`} onClick={() => setActiveTab(t.key as any)}>
            {t.label}
          </div>
        ))}
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
        {loading && (
          <div style={{
            position: 'absolute', inset: 0, zIndex: 10, display: 'flex',
            alignItems: 'center', justifyContent: 'center', background: 'rgba(255,255,255,0.5)'
          }}>
            <Spin indicator={<LoadingOutlined spin style={{ fontSize: 22 }} />} />
          </div>
        )}
        {activeTab === 'params' && (
          <div className="field-grid" style={{ flex: 1, overflow: 'auto' }}>
            <div style={{ padding: 8, display: 'flex', justifyContent: 'flex-end' }}>
              <span className="act-btn" onClick={addParam}><PlusOutlined style={{ color: '#3aa55a' }} />添加参数</span>
            </div>
            <Table
              size="small" bordered pagination={false}
              columns={PARAM_COLS as any}
              dataSource={params}
              locale={{ emptyText: '无参数' }}
            />
          </div>
        )}

        {activeTab === 'def' && (
          <div style={{ flex: 1, minHeight: 0 }}>
            <Editor
              theme={theme === 'dark' ? 'vs-dark' : 'light'}
              defaultLanguage="sql"
              value={body}
              onChange={(v) => setBody(v ?? '')}
              onMount={(ed, monaco) => {
                editorRef.current = ed;
                ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
              }}
              options={{ minimap: { enabled: false }, fontSize: 13, automaticLayout: true, padding: { top: 8 } }}
            />
          </div>
        )}

        {activeTab === 'adv' && (
          <div style={{ padding: 24, overflow: 'auto', flex: 1 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', rowGap: 14, columnGap: 14, alignItems: 'center', maxWidth: 600 }}>
              {dialect.supportsDeterministic && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>确定性:</span>
                  <Radio.Group value={adv.deterministic ? 'YES' : 'NO'}
                    onChange={(e) => setAdv({ ...adv, deterministic: e.target.value === 'YES' })}>
                    <Radio.Button value="NO">{connType === 'PostgreSQL' ? 'VOLATILE / STABLE' : 'NOT DETERMINISTIC'}</Radio.Button>
                    <Radio.Button value="YES">{connType === 'PostgreSQL' ? 'IMMUTABLE' : 'DETERMINISTIC'}</Radio.Button>
                  </Radio.Group>
                </>
              )}

              {(connType === 'MySQL' || connType === 'MariaDB') && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>SQL 数据访问:</span>
                  <Select value={adv.dataAccess} onChange={(v) => setAdv({ ...adv, dataAccess: v })}
                    allowClear placeholder="（默认 CONTAINS SQL）"
                    options={[
                      { value: 'CONTAINS SQL' },
                      { value: 'NO SQL' },
                      { value: 'READS SQL DATA' },
                      { value: 'MODIFIES SQL DATA' }
                    ]} />
                </>
              )}

              {dialect.supportsSqlSecurity && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>SQL 安全性:</span>
                  <Select value={adv.sqlSecurity} onChange={(v) => setAdv({ ...adv, sqlSecurity: v })}
                    allowClear placeholder="（默认 DEFINER）"
                    options={[{ value: 'DEFINER' }, { value: 'INVOKER' }]} />
                </>
              )}

              {(connType === 'MySQL' || connType === 'MariaDB') && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>定义者:</span>
                  <Input value={adv.definer} placeholder="例如 'root'@'localhost'，留空使用当前用户"
                    onChange={(e) => setAdv({ ...adv, definer: e.target.value })} />
                </>
              )}

              <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>注释:</span>
              <Input.TextArea rows={3} value={adv.comment}
                onChange={(e) => setAdv({ ...adv, comment: e.target.value })} />
            </div>
            {!dialect.supportsDeterministic && !dialect.supportsSqlSecurity && (
              <div style={{ marginTop: 16, color: 'var(--nv-text-muted)', fontSize: 12 }}>
                {connType ? `${connType} 暂无更多可配置的高级选项。` : '请先打开连接以根据数据库类型显示选项。'}
              </div>
            )}
          </div>
        )}

        {activeTab === 'sql' && (
          <pre style={{ padding: 16, fontFamily: 'Consolas, monospace', fontSize: 12, margin: 0, overflow: 'auto', flex: 1, whiteSpace: 'pre-wrap' }}>
            {previewSQL}
          </pre>
        )}
      </div>

      {/* ========== 运行参数对话框 ========== */}
      <Modal
        open={runOpen}
        title={`运行 ${routine === 'function' ? '函数' : '过程'} · ${persistedName ?? ''}`}
        width={680}
        onCancel={() => setRunOpen(false)}
        okText="运行"
        cancelText="关闭"
        confirmLoading={runBusy}
        onOk={doRun}
        destroyOnClose
      >
        {params.filter((p) => p.name.trim() && (routine === 'function' || p.mode !== 'OUT')).length === 0 ? (
          <div style={{ color: 'var(--nv-text-secondary)' }}>该例程没有输入参数。</div>
        ) : (
          <Form layout="vertical" size="small">
            {params.filter((p) => p.name.trim() && (routine === 'function' || p.mode !== 'OUT')).map((p) => (
              <Form.Item
                key={p.key}
                label={
                  <span>
                    <strong>{p.name}</strong>
                    <span style={{ color: 'var(--nv-text-muted)', marginLeft: 6, fontSize: 11 }}>
                      {p.type}{routine === 'procedure' && p.mode !== 'IN' ? ` · ${p.mode}` : ''}
                    </span>
                  </span>
                }
              >
                <ParamInput
                  type={p.type}
                  value={runValues[p.name] ?? ''}
                  onChange={(v) => setRunValues((cur) => ({ ...cur, [p.name]: v }))}
                />
              </Form.Item>
            ))}
          </Form>
        )}

        {runResult && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--nv-border-subtle)', paddingTop: 12 }}>
            <div style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>
              耗时 {runResult.durationMs} ms · SQL：
            </div>
            <pre style={{
              padding: 8, background: 'var(--nv-bg-surface)',
              border: '1px solid var(--nv-border-subtle)', borderRadius: 4,
              fontFamily: 'Consolas, monospace', fontSize: 11.5, margin: '4px 0 8px',
              maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap'
            }}>{runResult.sql}</pre>
            {runResult.error ? (
              <pre style={{ color: 'var(--nv-danger)', margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>{runResult.error}</pre>
            ) : runResult.rows && runResult.rows.length > 0 ? (
              <Table
                size="small" bordered pagination={false} sticky
                scroll={{ x: 'max-content', y: 200 }}
                columns={Object.keys(runResult.rows[0]).map((c) => ({
                  title: c, dataIndex: c, ellipsis: true,
                  render: (v: unknown) => v === null || v === undefined ? <span className="muted">(null)</span> : String(v)
                }))}
                dataSource={runResult.rows.map((r, i) => ({ key: i, ...r }))}
              />
            ) : (
              <div style={{ color: 'var(--nv-text-secondary)' }}>执行成功，无返回行。</div>
            )}
          </div>
        )}
      </Modal>
      </>
      )}
    </div>
  );
};

/** 单个参数输入控件，按类型给最合适的输入器 */
const ParamInput: React.FC<{ type: string; value: string; onChange: (v: string) => void }> = ({ type, value, onChange }) => {
  const t = type.toUpperCase();
  if (/^(BOOLEAN|BIT)/.test(t)) {
    return (
      <Select size="small" value={value || undefined} onChange={(v) => onChange(String(v))}
        options={[{ value: '1', label: 'TRUE (1)' }, { value: '0', label: 'FALSE (0)' }, { value: 'NULL', label: 'NULL' }]}
        style={{ width: '100%' }} placeholder="选择布尔值" />
    );
  }
  if (/^(INT|BIGINT|SMALLINT|TINYINT)/.test(t)) {
    return (
      <InputNumber
        value={value === '' ? null : Number(value)}
        onChange={(v) => onChange(v == null ? '' : String(v))}
        style={{ width: '100%' }}
        placeholder="留空 = NULL"
      />
    );
  }
  if (/^(DECIMAL|FLOAT|DOUBLE|NUMERIC)/.test(t)) {
    return (
      <InputNumber
        value={value === '' ? null : Number(value)}
        onChange={(v) => onChange(v == null ? '' : String(v))}
        step={0.01} style={{ width: '100%' }} placeholder="留空 = NULL"
      />
    );
  }
  if (/^DATE/.test(t) || /^DATETIME/.test(t) || /^TIMESTAMP/.test(t)) {
    return (
      <DatePicker
        showTime={!/^DATE\b/.test(t)}
        format={/^DATE\b/.test(t) ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:mm:ss'}
        value={null /* 用受控字符串避免 dayjs 依赖 */}
        onChange={(_, dateStr) => onChange(typeof dateStr === 'string' ? dateStr : '')}
        style={{ width: '100%' }}
        placeholder="选择日期，留空 = NULL"
      />
    );
  }
  return <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="留空 = NULL" />;
};

export default FunctionDesignerPane;
