import React, { useEffect, useMemo, useState } from 'react';
import { Tooltip, message, Modal, Spin, Input, Select, Empty } from 'antd';
import { SaveOutlined, CaretRightOutlined, LoadingOutlined } from '@ant-design/icons';
import Editor from '@monaco-editor/react';
import type { WorkTab } from '../../store/workspace';
import { useSettings } from '../../store/settings';
import { useConnections } from '../../store/connections';
import { executeSQL } from '../../services/dbService';
import { getViewDialect, DbType } from '../../utils/sqlDialects';

const ViewDesignerPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const { connection: conn, database: db, object: viewName } = tab;
  const isNew = !viewName || viewName === '__new__';
  const [activeTab, setActiveTab] = useState('def');
  const theme = useSettings((s) => s.theme);

  // 拿到当前连接的真实类型，选用对应方言
  const connType = useConnections((s) => s.connections.find((c) => c.name === conn)?.type) as DbType | undefined;
  const dialect = useMemo(() => getViewDialect(connType), [connType]);

  const [name, setName] = useState(isNew ? '' : (viewName ?? ''));
  const [definition, setDefinition] = useState('SELECT \nFROM \nWHERE 1=1');
  const [algorithm, setAlgorithm] = useState('UNDEFINED');
  const [security, setSecurity] = useState('DEFINER');
  const [checkOption, setCheckOption] = useState('NONE');
  const [extras, setExtras] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // 切到不支持视图的连接时，给出明确提示
  if (connType && !dialect.supportsViews) {
    return (
      <div className="flex-col" style={{ height: '100%' }}>
        <div className="sub-tabs">
          <div className="sub-tab active">视图</div>
        </div>
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description={`${connType} 不支持视图（View）。请使用集合/键空间结构或对应工具管理。`} />
        </div>
      </div>
    );
  }

  // 加载已有视图定义
  useEffect(() => {
    if (isNew || !conn || !db || !viewName) return;
    if (!dialect.supportsViews) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const q = dialect.fetchViewDefinitionSQL(db, viewName);
        const r = await executeSQL(conn, q.sql, db);
        if (cancelled) return;
        if (r.error) {
          message.error(`加载视图失败: ${r.error}`);
          return;
        }
        const row = (r.rows ?? [])[0] as any;
        if (row) {
          setDefinition(String(row[q.column] ?? row.definition ?? ''));
          // MySQL 风格的额外字段
          if (typeof row.check_option === 'string') setCheckOption(row.check_option);
          if (typeof row.security_type === 'string') setSecurity(row.security_type);
          setExtras(row);
        }
      } catch (e: any) {
        if (!cancelled) message.error(`加载视图失败: ${e.message ?? e}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [conn, db, viewName, isNew, dialect]);

  const generatedSQL = useMemo(() => {
    if (!name.trim()) return '-- 请输入视图名';
    if (!definition.trim()) return '-- 请填写定义';
    return dialect.buildCreateViewSQL({
      dbName: db ?? '',
      viewName: name.trim(),
      isNew,
      definition: definition.trim(),
      algorithm: dialect.supportsAlgorithm ? algorithm : undefined,
      sqlSecurity: dialect.supportsSqlSecurity ? security : undefined,
      checkOption: dialect.supportsCheckOption ? checkOption : undefined
    });
  }, [name, definition, algorithm, security, checkOption, isNew, dialect, db]);

  const save = async () => {
    if (!conn || !db) { message.error('未指定连接'); return; }
    if (!name.trim()) { message.error('请输入视图名'); return; }
    setSaving(true);
    try {
      // SQLite 没有 OR REPLACE：先 DROP 再 CREATE
      const needDropFirst = connType === 'SQLite' && !isNew;
      if (needDropFirst) {
        const dropSql = dialect.buildDropViewSQL(db, name.trim());
        const r0 = await executeSQL(conn, dropSql, db);
        if (r0.error) { Modal.error({ title: '保存失败', content: `DROP 阶段失败: ${r0.error}` }); return; }
      }
      const r = await executeSQL(conn, generatedSQL, db);
      if (r.error) {
        Modal.error({ title: '保存失败', content: r.error });
      } else {
        message.success('视图已保存');
        const c = useConnections.getState().cache[conn];
        if (c?.viewsByDb[db]) delete c.viewsByDb[db];
        await useConnections.getState().loadViews(conn, db);
      }
    } catch (e: any) {
      message.error(`保存失败: ${e.message ?? e}`);
    } finally { setSaving(false); }
  };

  const preview = async () => {
    if (!conn || !db) return;
    const r = await executeSQL(conn, definition, db);
    if (r.error) {
      Modal.error({ title: '预览失败', content: r.error });
    } else {
      Modal.info({
        title: `预览结果 (${r.rows?.length ?? 0} 行)`,
        width: 700,
        content: <pre style={{ maxHeight: 400, overflow: 'auto', fontSize: 12 }}>
          {JSON.stringify(r.rows?.slice(0, 50), null, 2)}
        </pre>
      });
    }
  };

  // 没有 connType（连接还没打开）就不知道方言；这种情况下可以用 MySQL 默认渲染但保存时阻止
  const noDialect = !connType;

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs">
        <div className="sub-tab active">{isNew ? '新建视图' : `${viewName} - 视图`}</div>
        <span style={{ marginLeft: 'auto', paddingRight: 12, fontSize: 11, color: 'var(--nv-text-muted)' }}>
          {connType ? `方言: ${connType}` : ''}
        </span>
      </div>

      <div className="designer-toolbar">
        <Tooltip title="保存"><span className="act-btn" onClick={save}>
          {saving ? <LoadingOutlined spin /> : <SaveOutlined style={{ color: '#3aa55a' }} />}保存
        </span></Tooltip>
        <Tooltip title="预览结果"><span className="act-btn" onClick={preview}><CaretRightOutlined style={{ color: '#3aa55a' }} />预览</span></Tooltip>
        <span className="act-divider" />
        <span style={{ marginLeft: 8, fontSize: 12 }}>
          视图名: <Input size="small" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 200 }} disabled={!isNew} />
        </span>
      </div>

      <div className="designer-tabs">
        {[
          { key: 'def', label: '定义' },
          { key: 'adv', label: '高级' },
          { key: 'sql', label: 'SQL 预览' }
        ].map((t) => (
          <div key={t.key} className={`dtab ${activeTab === t.key ? 'active' : ''}`} onClick={() => setActiveTab(t.key)}>
            {t.label}
          </div>
        ))}
      </div>

      <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
        {activeTab === 'def' && (
          <div style={{ flex: 1, minHeight: 0, height: 'calc(100vh - 240px)' }}>
            <Editor theme={theme === 'dark' ? 'vs-dark' : 'light'} defaultLanguage="sql"
              value={definition} onChange={(v) => setDefinition(v ?? '')}
              options={{ minimap: { enabled: false }, fontSize: 13, automaticLayout: true, padding: { top: 8 } }} />
          </div>
        )}
        {activeTab === 'adv' && (
          <div style={{ padding: 24, maxWidth: 600 }}>
            {noDialect && (
              <div style={{ marginBottom: 16, padding: 10, background: 'var(--nv-bg-strip)', borderRadius: 4, fontSize: 12, color: 'var(--nv-text-secondary)' }}>
                未识别连接类型，先打开对应连接后再设置高级选项。
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', rowGap: 12, columnGap: 12, alignItems: 'center' }}>
              {dialect.supportsAlgorithm && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>算法 (ALGORITHM):</span>
                  <Select size="small" value={algorithm} onChange={setAlgorithm}
                    options={['UNDEFINED', 'MERGE', 'TEMPTABLE'].map((v) => ({ value: v }))} />
                </>
              )}
              {dialect.supportsSqlSecurity && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>SQL 安全性:</span>
                  <Select size="small" value={security} onChange={setSecurity}
                    options={['DEFINER', 'INVOKER'].map((v) => ({ value: v }))} />
                </>
              )}
              {dialect.supportsCheckOption && (
                <>
                  <span style={{ textAlign: 'right', color: 'var(--nv-text-secondary)' }}>检查选项:</span>
                  <Select size="small" value={checkOption} onChange={setCheckOption}
                    options={['NONE', 'CASCADED', 'LOCAL'].map((v) => ({ value: v }))} />
                </>
              )}
              {!dialect.supportsAlgorithm && !dialect.supportsSqlSecurity && !dialect.supportsCheckOption && (
                <span style={{ gridColumn: '1 / -1', color: 'var(--nv-text-muted)', fontSize: 12 }}>
                  当前数据库（{connType}）的视图没有可配置的高级选项。
                </span>
              )}
            </div>
            {Object.keys(extras).length > 0 && !isNew && (
              <div style={{ marginTop: 24, fontSize: 12, color: 'var(--nv-text-muted)' }}>
                <div style={{ marginBottom: 4 }}>来自服务器的元信息：</div>
                <pre style={{ background: 'var(--nv-bg-strip)', padding: 8, borderRadius: 4, fontSize: 11 }}>
                  {JSON.stringify(extras, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}
        {activeTab === 'sql' && (
          <pre style={{ padding: 16, fontFamily: 'Consolas, monospace', fontSize: 12, margin: 0, overflow: 'auto', flex: 1, background: 'var(--nv-bg-surface)' }}>
            {generatedSQL}
          </pre>
        )}
      </Spin>
    </div>
  );
};

export default ViewDesignerPane;
