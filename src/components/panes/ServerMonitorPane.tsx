import React, { useEffect, useMemo, useState } from 'react';
import { Table, Tooltip, Spin, Empty, Select, Modal, message, Popconfirm, Input, Tag } from 'antd';
import { ReloadOutlined, StopOutlined, LoadingOutlined, CloseCircleOutlined, SearchOutlined } from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import {
  listSessions, killSession, fetchServerStats, RemoteSession, ServerKV, ServerStats
} from '../../services/dbService';

type Tab = 'processes' | 'variables' | 'status';

const ServerMonitorPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const opened = useConnections((s) => s.opened);

  const openedList = connections.filter((c) => opened.has(c.name));
  const [conn, setConn] = useState<string>(tab.connection ?? openedList[0]?.name ?? '');
  const connType = connections.find((c) => c.name === conn)?.type;

  const [active, setActive] = useState<Tab>('processes');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [tick, setTick] = useState(0);

  // 通用会话（走 listSessions IPC）
  const [sessions, setSessions] = useState<RemoteSession[]>([]);
  // 通用变量与状态（走 serverStats IPC）
  const [stats, setStats] = useState<ServerStats>({ variables: [], status: [] });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  // 自动刷新
  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(() => setTick((n) => n + 1), 3000);
    return () => clearInterval(t);
  }, [autoRefresh]);

  useEffect(() => {
    if (!conn) return;
    let cancelled = false;
    const fetch = async () => {
      setLoading(true);
      setErr(null);
      try {
        if (active === 'processes') {
          const list = await listSessions(conn);
          if (cancelled) return;
          setSessions(list ?? []);
        } else {
          // 第一次进入 variables / status 才拉一次完整统计；之后 tick 触发刷新
          const s = await fetchServerStats(conn);
          if (cancelled) return;
          setStats(s);
        }
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetch();
    return () => { cancelled = true; };
  }, [conn, active, tick]);

  // 切换连接时重置筛选
  useEffect(() => { setFilter(''); }, [conn, active]);

  const onKill = async (sessionId: string | number) => {
    try {
      await killSession(conn, sessionId);
      message.success(`已终止会话 ${sessionId}`);
      setTick((n) => n + 1);
    } catch (e: any) {
      Modal.error({ title: '终止会话失败', content: e?.message ?? String(e) });
    }
  };

  const onShowSql = (sql: string) => {
    Modal.info({
      title: '当前执行的 SQL',
      width: 700,
      content: (
        <pre style={{ background: 'var(--nv-bg-surface)', padding: 10, borderRadius: 4, maxHeight: 380, overflow: 'auto', fontFamily: 'Consolas, monospace', fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {sql || '(空)'}
        </pre>
      )
    });
  };

  if (openedList.length === 0) {
    return (
      <div className="flex-col" style={{ height: '100%' }}>
        <div className="sub-tabs"><div className="sub-tab active">服务器监控</div></div>
        <Empty description="先打开一个连接" style={{ marginTop: 60 }} />
      </div>
    );
  }

  const filteredVars = useMemo(() => filterKVs(stats.variables, filter), [stats.variables, filter]);
  const filteredStatus = useMemo(() => filterKVs(stats.status, filter), [stats.status, filter]);

  const showKill = canKill(connType);

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs">
        <div className="sub-tab active">服务器监控</div>
      </div>

      <div className="designer-tabs">
        {([
          { key: 'processes', label: '进程 / 会话' },
          { key: 'variables', label: '变量 / 配置' },
          { key: 'status', label: '状态 / 指标' }
        ] as const).map((t) => (
          <div
            key={t.key}
            className={`dtab ${active === t.key ? 'active' : ''}`}
            onClick={() => setActive(t.key as Tab)}
          >
            {t.label}
          </div>
        ))}
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, paddingRight: 8 }}>
          {(active === 'variables' || active === 'status') && (
            <Input
              size="small"
              allowClear
              placeholder="过滤名称 / 值 / 分组"
              prefix={<SearchOutlined />}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              style={{ width: 220 }}
            />
          )}
          <Select
            size="small"
            style={{ width: 220 }}
            value={conn}
            onChange={setConn}
            options={openedList.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))}
          />
          <span style={{ fontSize: 11, color: 'var(--nv-text-muted)' }}>
            {autoRefresh ? '● 自动刷新中' : '○ 已暂停'}
          </span>
          <Tooltip title={autoRefresh ? '暂停' : '继续'}>
            <span className="act-btn" style={{ padding: '2px 8px' }} onClick={() => setAutoRefresh((v) => !v)}>
              {autoRefresh ? <StopOutlined /> : <ReloadOutlined />}
            </span>
          </Tooltip>
          <Tooltip title="立即刷新">
            <span className="act-btn" style={{ padding: '2px 8px' }} onClick={() => setTick((n) => n + 1)}>
              <ReloadOutlined />
            </span>
          </Tooltip>
        </span>
      </div>

      <div style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff', position: 'relative' }}>
        <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
          {err && (
            <div style={{ padding: 12, color: 'var(--nv-danger)', fontFamily: 'Consolas, monospace', fontSize: 12 }}>
              {err}
            </div>
          )}
          {active === 'processes' && (
            <Table
              size="small" bordered pagination={false} sticky
              scroll={{ x: 'max-content' }}
              columns={[
                { title: 'ID', dataIndex: 'id', width: 130 },
                { title: '用户', dataIndex: 'user', width: 130 },
                { title: '主机/客户端', dataIndex: 'host', width: 220 },
                { title: '数据库', dataIndex: 'db', width: 130 },
                { title: '命令', dataIndex: 'command', width: 130 },
                { title: '状态', dataIndex: 'state', width: 140 },
                { title: '时长(秒)', dataIndex: 'durationSec', width: 90, align: 'right' as const },
                {
                  title: 'SQL',
                  dataIndex: 'sql',
                  ellipsis: true,
                  render: (v: string) => (
                    v
                      ? <a onClick={() => onShowSql(v)} style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>{v.length > 80 ? v.slice(0, 80) + '...' : v}</a>
                      : <span className="muted">-</span>
                  )
                },
                {
                  title: '操作',
                  width: 80,
                  fixed: 'right' as const,
                  render: (_v, r: any) => (
                    showKill
                      ? <Popconfirm
                          title="终止该会话?"
                          description={`将向数据库发送 KILL/ALTER SYSTEM/pg_terminate_backend 等指令，依方言而定`}
                          onConfirm={() => onKill(r.id)}
                          okText="终止" okButtonProps={{ danger: true }}
                          cancelText="取消"
                        >
                          <a style={{ color: 'var(--nv-danger)' }}>
                            <CloseCircleOutlined /> 终止
                          </a>
                        </Popconfirm>
                      : <span className="muted" title="当前驱动不支持服务端终止会话">-</span>
                  )
                }
              ]}
              dataSource={sessions.map((s, i) => ({ key: `${s.id}-${i}`, ...s }))}
              locale={{ emptyText: loading ? '加载中...' : (connType === 'SQLite' ? 'SQLite 是嵌入式数据库，没有服务端会话' : '无活跃会话') }}
            />
          )}
          {active === 'variables' && (
            <Table
              size="small" bordered pagination={false} sticky
              columns={[
                {
                  title: '分组', dataIndex: 'group', width: 160,
                  filters: uniqueGroups(stats.variables).map((g) => ({ text: g, value: g })),
                  onFilter: (val, r: any) => (r.group ?? 'General') === val,
                  render: (v: string) => v ? <Tag>{v}</Tag> : <Tag>General</Tag>
                },
                { title: '变量名', dataIndex: 'name', width: 320 },
                {
                  title: '值', dataIndex: 'value',
                  render: (v) => <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>{String(v ?? '')}</span>
                }
              ]}
              dataSource={filteredVars.map((v, i) => ({ key: `${v.name}-${i}`, ...v }))}
              locale={{ emptyText: loading ? '加载中...' : '当前驱动未提供变量数据' }}
            />
          )}
          {active === 'status' && (
            <Table
              size="small" bordered pagination={false} sticky
              columns={[
                {
                  title: '分组', dataIndex: 'group', width: 200,
                  filters: uniqueGroups(stats.status).map((g) => ({ text: g, value: g })),
                  onFilter: (val, r: any) => (r.group ?? 'General') === val,
                  render: (v: string) => v ? <Tag color="blue">{v}</Tag> : <Tag>General</Tag>
                },
                { title: '指标', dataIndex: 'name', width: 320 },
                {
                  title: '值', dataIndex: 'value', align: 'right',
                  render: (v) => <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>{String(v ?? '')}</span>
                }
              ]}
              dataSource={filteredStatus.map((v, i) => ({ key: `${v.name}-${i}`, ...v }))}
              locale={{ emptyText: loading ? '加载中...' : '当前驱动未提供状态数据' }}
            />
          )}
        </Spin>
      </div>
    </div>
  );
};

function filterKVs(list: ServerKV[], q: string): ServerKV[] {
  if (!q.trim()) return list;
  const k = q.toLowerCase();
  return list.filter((x) =>
    x.name.toLowerCase().includes(k)
    || x.value.toLowerCase().includes(k)
    || (x.group ?? '').toLowerCase().includes(k)
  );
}

function uniqueGroups(list: ServerKV[]): string[] {
  const set = new Set<string>();
  for (const x of list) set.add(x.group ?? 'General');
  return Array.from(set).sort();
}

function canKill(type: string | undefined): boolean {
  // SQLite 没有服务端会话，Cassandra 在我们这里是只读
  return type !== 'SQLite' && type !== 'Cassandra';
}

export default ServerMonitorPane;
