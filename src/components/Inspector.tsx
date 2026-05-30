import React, { useEffect, useState } from 'react';
import { Button, Input, Space, Tooltip, message } from 'antd';
import {
  InfoCircleOutlined,
  CodeOutlined,
  BarsOutlined,
  DatabaseOutlined,
  TableOutlined,
  EyeOutlined,
  FunctionOutlined,
  CopyOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import DolphinIcon from './common/DolphinIcon';
import { useWorkspace } from '../store/workspace';
import { useConnections } from '../store/connections';
import { getCreateTableDDL } from '../services/dbService';

interface Props { width: number; }

type ITab = 'general' | 'ddl' | 'project';

const Inspector: React.FC<Props> = ({ width }) => {
  const node = useWorkspace((s) => s.selectedNode);
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);
  const [tab, setTab] = useState<ITab>('general');
  const [ddlDraft, setDdlDraft] = useState('-- 选择对象后会显示 DDL');
  const [ddlLoading, setDdlLoading] = useState(false);
  const [ddlError, setDdlError] = useState<string | null>(null);

  const conn = node?.connection ? connections.find((c) => c.name === node.connection) : undefined;
  const dbCache = node?.connection ? cache[node.connection] : undefined;
  const tInfo = node?.connection && node.database
    ? dbCache?.tablesByDb[node.database]?.tables.find((t) => t.name === node.object)
    : undefined;
  const colInfo = node?.connection && node.database && node.object && node.group === 't'
    ? dbCache?.columnsByTable[`${node.database}.${node.object}`]
    : undefined;

  const heroIcon = (() => {
    if (!node?.connection) return <DolphinIcon size={36} color="#fff" />;
    if (!node.database) return <DolphinIcon size={36} color="#fff" />;
    if (node.group === 't') return <TableOutlined style={{ fontSize: 28 }} />;
    if (node.group === 'v') return <EyeOutlined style={{ fontSize: 28 }} />;
    if (node.group === 'f') return <FunctionOutlined style={{ fontSize: 28 }} />;
    return <DatabaseOutlined style={{ fontSize: 28 }} />;
  })();

  const heroTitle = node?.object ?? node?.database ?? node?.connection ?? '未选择对象';
  const heroSubtitle = (() => {
    if (!node?.connection) return '';
    if (!node.database) return conn?.type ?? '';
    if (node.group === 't') return '表';
    if (node.group === 'v') return '视图';
    if (node.group === 'f') return '函数';
    return '数据库';
  })();

  const breadcrumb: { icon: React.ReactNode; label: string }[] = [];
  if (node?.connection) breadcrumb.push({ icon: <DolphinIcon size={11} />, label: node.connection });
  if (node?.database) breadcrumb.push({ icon: <DatabaseOutlined />, label: node.database });

  let kvs: { label: string; value: string }[] = [];
  let ddl = '-- 选择对象后会显示 DDL';

  if (!node?.connection) {
    kvs = [];
  } else if (!node.database) {
    if (conn) {
      kvs = [
        { label: '主机', value: conn.host },
        { label: '端口', value: String(conn.port) },
        { label: '类型', value: conn.type },
        { label: '状态', value: conn.status === 'connected' ? '已连接' : '已断开' },
        { label: '数据库数', value: dbCache?.state === 'loaded' ? String(dbCache.databases.length) : '加载中…' }
      ];
      ddl = `# ${conn.name}\nHost: ${conn.host}\nPort: ${conn.port}\nType: ${conn.type}\nStatus: ${conn.status}`;
    }
  } else if (node.group === 't' && node.object && tInfo) {
    kvs = [
      { label: '行数', value: String(tInfo.rows) },
      { label: '引擎', value: tInfo.engine ?? '—' },
      { label: '创建时间', value: tInfo.createdAt ?? '—' },
      { label: '字段数', value: colInfo?.state === 'loaded' ? String(colInfo.columns.length) : '加载中…' }
    ];
    if (colInfo?.state === 'loaded') {
      ddl = `CREATE TABLE \`${node.object}\` (\n${colInfo.columns.map((c) =>
        `  \`${c.name}\` ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.pk ? ' PRIMARY KEY' : ''}${c.comment ? ` COMMENT '${c.comment}'` : ''}`
      ).join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;
    }
  } else {
    const tInfoForDb = node.database ? dbCache?.tablesByDb[node.database] : undefined;
    kvs = [
      { label: '名称', value: node.database ?? '' },
      { label: '表数', value: tInfoForDb?.state === 'loaded' ? String(tInfoForDb.tables.length) : '展开后加载' },
      { label: '字符集', value: 'utf8mb4' },
      { label: '排序规则', value: 'utf8mb4_general_ci' }
    ];
    ddl = `CREATE DATABASE \`${node.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;`;
  }

  const reloadDdl = async (fallback = ddl) => {
    setDdlError(null);
    if (!node?.connection || !node.database || !node.object || node.group !== 't') {
      setDdlDraft(fallback);
      return;
    }
    setDdlLoading(true);
    try {
      const text = await getCreateTableDDL(node.connection, node.database, node.object);
      setDdlDraft(text?.trim() ? text : fallback);
    } catch (e: any) {
      setDdlDraft(fallback);
      setDdlError(e?.message ?? String(e));
    } finally {
      setDdlLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setDdlError(null);
      if (!node?.connection || !node.database || !node.object || node.group !== 't') {
        setDdlDraft(ddl);
        return;
      }
      setDdlLoading(true);
      try {
        const text = await getCreateTableDDL(node.connection, node.database, node.object);
        if (!cancelled) setDdlDraft(text?.trim() ? text : ddl);
      } catch (e: any) {
        if (!cancelled) {
          setDdlDraft(ddl);
          setDdlError(e?.message ?? String(e));
        }
      } finally {
        if (!cancelled) setDdlLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [node?.connection, node?.database, node?.group, node?.object, colInfo?.state]);

  const copyDdl = async () => {
    try {
      await navigator.clipboard.writeText(ddlDraft);
      message.success('DDL 已复制');
    } catch {
      message.error('复制失败，请检查剪贴板权限');
    }
  };

  return (
    <div className="inspector" style={{ width }}>
      <div className="inspector-tools">
        <Tooltip title="一般"><span className="status-icon-btn" onClick={() => setTab('general')} style={{ color: tab === 'general' ? 'var(--nv-brand)' : undefined }}><InfoCircleOutlined /></span></Tooltip>
        <Tooltip title="项目"><span className="status-icon-btn" onClick={() => setTab('project')} style={{ color: tab === 'project' ? 'var(--nv-brand)' : undefined }}><BarsOutlined /></span></Tooltip>
        <Tooltip title="DDL"><span className="status-icon-btn" onClick={() => setTab('ddl')} style={{ color: tab === 'ddl' ? 'var(--nv-brand)' : undefined }}><CodeOutlined /></span></Tooltip>
      </div>

      {tab === 'general' && (
        <>
          <div className="inspector-hero">
            <div className="hero-avatar">{heroIcon}</div>
            <div className="hero-text">
              <div className="hero-title">{heroTitle}</div>
              <div className="hero-subtitle">{heroSubtitle}</div>
            </div>
          </div>
          {breadcrumb.length > 0 && (
            <div className="inspector-breadcrumb">
              {breadcrumb.map((b, i) => (
                <div key={i} className="crumb">{b.icon}<span>{b.label}</span></div>
              ))}
            </div>
          )}
          <div className="inspector-body">
            {kvs.length === 0 && <div className="empty-tip">没有可用的对象信息。</div>}
            {kvs.map((kv, i) => (
              <div key={i} className="kv-row">
                <div className="kv-label">{kv.label}</div>
                <div className="kv-value">{kv.value}</div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'ddl' && (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 12, gap: 8 }}>
          <Space size={6} style={{ flexShrink: 0 }}>
            <Button size="small" icon={<CopyOutlined />} onClick={copyDdl}>复制</Button>
            <Button size="small" icon={<ReloadOutlined />} loading={ddlLoading} onClick={() => void reloadDdl()}>重新加载</Button>
            <Button size="small" onClick={() => setDdlDraft(ddl)}>重置</Button>
          </Space>
          {ddlError && (
            <div style={{ color: 'var(--nv-danger)', fontSize: 11, lineHeight: 1.4 }}>
              真实 DDL 加载失败，已显示本地生成版本：{ddlError}
            </div>
          )}
          <Input.TextArea
            value={ddlDraft}
            onChange={(e) => setDdlDraft(e.target.value)}
            spellCheck={false}
            style={{
              flex: 1,
              minHeight: 0,
              resize: 'none',
              fontFamily: 'Consolas, "Cascadia Mono", monospace',
              fontSize: 11.5,
              color: 'var(--nv-text-primary)',
              background: 'var(--nv-bg-surface)',
              borderColor: 'var(--nv-border-subtle)'
            }}
          />
        </div>
      )}

      {tab === 'project' && (
        <div style={{ padding: 12 }}>
          <div className="empty-tip">没有可用的对象信息。</div>
        </div>
      )}
    </div>
  );
};

export default Inspector;
