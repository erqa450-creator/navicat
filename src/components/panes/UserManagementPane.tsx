import React, { useEffect, useMemo, useState } from 'react';
import {
  Table, Tooltip, Input, Tag, Select, Empty, Spin, Modal, Form, message, Popconfirm, Switch, Button, Drawer, Space
} from 'antd';
import {
  UserAddOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  KeyOutlined,
  SearchOutlined,
  TeamOutlined,
  LoadingOutlined,
  SafetyCertificateOutlined,
  LockOutlined,
  UnlockOutlined
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import {
  listUsers, createUserAccount, dropUserAccount, setUserPassword, setUserLocked,
  listUserGrants, grantPrivileges, revokePrivileges,
  DbUser, PrivilegeChange
} from '../../services/dbService';
import { DbType } from '../../utils/sqlDialects';

const UserManagementPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const opened = useConnections((s) => s.opened);
  const cache = useConnections((s) => s.cache);
  const openedList = connections.filter((c) => opened.has(c.name));

  const [conn, setConn] = useState<string>(tab.connection ?? openedList[0]?.name ?? '');
  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;

  const [users, setUsers] = useState<DbUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<DbUser | null>(null);

  // 创建/编辑弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [grantsOpen, setGrantsOpen] = useState(false);
  const [grantsList, setGrantsList] = useState<string[]>([]);
  const [grantsLoading, setGrantsLoading] = useState(false);

  const supportsHost = connType === 'MySQL' || connType === 'MariaDB';
  const supportsLock = connType !== 'MongoDB' && connType !== 'ClickHouse' && connType !== 'SQLite';

  useEffect(() => {
    if (!conn) return;
    let cancelled = false;
    (async () => {
      setLoading(true); setErr(null);
      try {
        const list = await listUsers(conn);
        if (cancelled) return;
        setUsers(list ?? []);
      } catch (e: any) {
        if (!cancelled) setErr(e?.message ?? String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [conn, tick]);

  const refresh = () => setTick((n) => n + 1);

  const filtered = useMemo(() => users.filter((u) =>
    !keyword
    || u.user.toLowerCase().includes(keyword.toLowerCase())
    || (u.host ?? '').toLowerCase().includes(keyword.toLowerCase())
    || (u.plugin ?? '').toLowerCase().includes(keyword.toLowerCase())
  ), [users, keyword]);

  // ===== 操作 =====
  const onDrop = async (u: DbUser) => {
    try {
      await dropUserAccount(conn, u.user, u.host);
      message.success(`已删除 ${u.user}${u.host ? `@${u.host}` : ''}`);
      if (selected && selected.user === u.user && selected.host === u.host) setSelected(null);
      refresh();
    } catch (e: any) {
      Modal.error({ title: '删除失败', content: e?.message ?? String(e) });
    }
  };

  const onToggleLock = async (u: DbUser) => {
    try {
      await setUserLocked(conn, u.user, !u.locked, u.host);
      message.success(u.locked ? '已解锁' : '已锁定');
      refresh();
    } catch (e: any) {
      Modal.error({ title: u.locked ? '解锁失败' : '锁定失败', content: e?.message ?? String(e) });
    }
  };

  const openGrants = async (u: DbUser) => {
    setSelected(u);
    setGrantsOpen(true);
    setGrantsList([]);
    setGrantsLoading(true);
    try {
      const list = await listUserGrants(conn, u.user, u.host);
      setGrantsList(list ?? []);
    } catch (e: any) {
      setGrantsList([`-- 读取失败: ${e?.message ?? e}`]);
    } finally {
      setGrantsLoading(false);
    }
  };

  if (openedList.length === 0) {
    return (
      <div className="flex-col" style={{ height: '100%' }}>
        <div className="sub-tabs"><div className="sub-tab active">用户管理</div></div>
        <Empty description="先打开一个连接" style={{ marginTop: 60 }} />
      </div>
    );
  }

  // 哪些操作可用（按驱动）
  const canCreate = !(connType === 'SQLite');
  const canEditPwd = canCreate;

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs"><div className="sub-tab active">用户管理</div></div>

      <div className="action-bar">
        <Tooltip title={canCreate ? '创建账号 / 角色' : '当前驱动不支持账号管理'}>
          <span
            className="act-btn"
            style={!canCreate ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            onClick={() => { if (canCreate) setCreateOpen(true); }}
          ><UserAddOutlined style={{ color: '#3aa55a' }} />新建用户</span>
        </Tooltip>
        <Tooltip title="查看 / 编辑授权">
          <span
            className="act-btn"
            style={!selected ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            onClick={() => { if (selected) openGrants(selected); }}
          ><EditOutlined />授权</span>
        </Tooltip>
        <Tooltip title="删除选中用户">
          <span
            className="act-btn"
            style={!selected ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            onClick={() => {
              if (!selected) return;
              Modal.confirm({
                title: '删除账号？',
                content: `确定删除 ${selected.user}${selected.host ? `@${selected.host}` : ''}？此操作不可恢复。`,
                okType: 'danger',
                okText: '删除',
                onOk: () => onDrop(selected)
              });
            }}
          ><DeleteOutlined style={{ color: '#cf222e' }} />删除用户</span>
        </Tooltip>
        <span className="act-divider" />
        <Tooltip title={canEditPwd ? '重置选中用户密码' : '当前驱动不支持密码管理'}>
          <span
            className="act-btn"
            style={!selected || !canEditPwd ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
            onClick={() => { if (selected && canEditPwd) setPwdOpen(true); }}
          ><KeyOutlined style={{ color: '#e5a14d' }} />重置密码</span>
        </Tooltip>
        <Tooltip title="刷新"><span className="act-btn" onClick={refresh}><ReloadOutlined />刷新</span></Tooltip>
        <span className="act-divider" />
        <Select
          size="small"
          style={{ width: 220, marginLeft: 4 }}
          value={conn}
          onChange={(v) => { setConn(v); setSelected(null); }}
          options={openedList.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))}
        />
        <Input
          className="filter-input"
          size="small"
          allowClear
          placeholder="过滤用户"
          prefix={<SearchOutlined />}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <div style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff' }}>
        <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
          {err && (
            <div style={{ padding: 16, color: 'var(--nv-danger)', fontFamily: 'Consolas, monospace', fontSize: 12 }}>
              {err}
            </div>
          )}
          <Table
            size="small" bordered pagination={false} sticky
            scroll={{ x: 'max-content' }}
            rowSelection={{
              type: 'radio',
              selectedRowKeys: selected ? [`${selected.user}@${selected.host ?? ''}`] : [],
              onChange: (_keys, rows) => setSelected(rows[0] ?? null)
            }}
            onRow={(record) => ({
              onClick: () => setSelected(record as DbUser)
            })}
            columns={[
              {
                title: '用户名', dataIndex: 'user', width: 220,
                render: (v: string, r: DbUser) => (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <TeamOutlined style={{ color: r.locked ? '#999' : '#3782c8' }} />
                    {v}
                    {r.superuser && <Tag color="gold" style={{ marginLeft: 6 }}><SafetyCertificateOutlined /> 超级用户</Tag>}
                  </span>
                )
              },
              ...(supportsHost ? [{
                title: '主机', dataIndex: 'host', width: 180,
                render: (v: string) => v || <span className="muted">-</span>
              }] : []),
              { title: '认证方式', dataIndex: 'plugin', width: 220, render: (v: string) => v || <span className="muted">-</span> },
              {
                title: '密码过期', dataIndex: 'expires', width: 130,
                render: (v: string) => {
                  if (!v || v === 'N' || v === 'NO') return <Tag>正常</Tag>;
                  if (v === 'Y' || v === 'YES') return <Tag color="red">已过期</Tag>;
                  return <Tag>{v.length > 18 ? v.slice(0, 18) : v}</Tag>;
                }
              },
              {
                title: '状态', dataIndex: 'locked', width: 100,
                render: (v: boolean) => v ? <Tag color="default" icon={<LockOutlined />}>已锁定</Tag> : <Tag color="green" icon={<UnlockOutlined />}>活跃</Tag>
              },
              {
                title: '操作', width: 240, fixed: 'right' as const,
                render: (_v, r: DbUser) => (
                  <Space size="small" onClick={(e) => e.stopPropagation()}>
                    {supportsLock && (
                      <a onClick={() => onToggleLock(r)}>{r.locked ? '解锁' : '锁定'}</a>
                    )}
                    <a onClick={() => openGrants(r)}>授权</a>
                    {canEditPwd && <a onClick={() => { setSelected(r); setPwdOpen(true); }}>改密</a>}
                    <Popconfirm
                      title={`删除 ${r.user}${r.host ? `@${r.host}` : ''}？`}
                      okType="danger" okText="删除"
                      onConfirm={() => onDrop(r)}
                    >
                      <a style={{ color: 'var(--nv-danger)' }}>删除</a>
                    </Popconfirm>
                  </Space>
                )
              }
            ]}
            dataSource={filtered.map((u) => ({ key: `${u.user}@${u.host ?? ''}`, ...u }))}
            locale={{
              emptyText: loading
                ? '加载中...'
                : connType === 'SQLite' ? 'SQLite 没有用户系统' : '无用户'
            }}
          />
        </Spin>
      </div>

      <CreateUserModal
        open={createOpen}
        connType={connType}
        databases={cache[conn]?.databases ?? []}
        onClose={() => setCreateOpen(false)}
        onSubmit={async (form) => {
          try {
            await createUserAccount(conn, form);
            message.success('用户已创建');
            setCreateOpen(false);
            refresh();
          } catch (e: any) {
            Modal.error({ title: '创建失败', content: e?.message ?? String(e) });
          }
        }}
      />

      <ResetPasswordModal
        open={pwdOpen}
        user={selected}
        onClose={() => setPwdOpen(false)}
        onSubmit={async (pwd) => {
          if (!selected) return;
          try {
            await setUserPassword(conn, selected.user, pwd, selected.host);
            message.success('密码已重置');
            setPwdOpen(false);
          } catch (e: any) {
            Modal.error({ title: '重置失败', content: e?.message ?? String(e) });
          }
        }}
      />

      <GrantsDrawer
        open={grantsOpen}
        user={selected}
        connType={connType}
        databases={cache[conn]?.databases ?? []}
        loading={grantsLoading}
        grants={grantsList}
        onClose={() => setGrantsOpen(false)}
        onGrant={async (change) => {
          try {
            await grantPrivileges(conn, change);
            message.success('授权已生效');
            // 刷新当前用户的授权列表
            if (selected) openGrants(selected);
          } catch (e: any) {
            Modal.error({ title: '授权失败', content: e?.message ?? String(e) });
          }
        }}
        onRevoke={async (change) => {
          try {
            await revokePrivileges(conn, change);
            message.success('已撤回');
            if (selected) openGrants(selected);
          } catch (e: any) {
            Modal.error({ title: '撤权失败', content: e?.message ?? String(e) });
          }
        }}
      />
    </div>
  );
};

// ====================== 子组件：创建用户 ======================

const CreateUserModal: React.FC<{
  open: boolean;
  connType?: DbType;
  databases: string[];
  onClose: () => void;
  onSubmit: (form: { user: string; host?: string; password?: string; plugin?: string; defaultDb?: string; superuser?: boolean }) => Promise<void>;
}> = ({ open, connType, databases, onClose, onSubmit }) => {
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const supportsHost = connType === 'MySQL' || connType === 'MariaDB';

  useEffect(() => {
    if (open) form.resetFields();
  }, [open, form]);

  const pluginOptions = pluginOptionsFor(connType);

  return (
    <Modal
      open={open} onCancel={onClose} title="新建用户 / 角色" width={520}
      okText="创建" cancelText="取消"
      confirmLoading={submitting}
      onOk={async () => {
        try {
          const v = await form.validateFields();
          setSubmitting(true);
          await onSubmit(v);
        } catch (e) { /* 校验失败或 onSubmit 内部已处理 */ }
        finally { setSubmitting(false); }
      }}
    >
      <Form form={form} layout="vertical" size="small" initialValues={{ host: '%', superuser: false }}>
        <Form.Item label="用户名" name="user" rules={[{ required: true, message: '请填写用户名' }]}>
          <Input placeholder="如 alice" autoComplete="off" />
        </Form.Item>
        {supportsHost && (
          <Form.Item label="主机 (Host)" name="host" tooltip="MySQL 用 % 表示任意主机；指定 IP 时仅该 IP 可登录">
            <Input placeholder="%" autoComplete="off" />
          </Form.Item>
        )}
        <Form.Item label="密码" name="password" rules={[{ required: true, message: '请填写初始密码' }]}>
          <Input.Password placeholder="初始密码" autoComplete="new-password" />
        </Form.Item>
        {pluginOptions.length > 0 && (
          <Form.Item label="认证方式 / 角色类型" name="plugin">
            <Select allowClear options={pluginOptions} />
          </Form.Item>
        )}
        <Form.Item label="默认数据库 (可选)" name="defaultDb" tooltip="给新用户该库的全部权限，便于上手">
          <Select allowClear showSearch options={databases.map((d) => ({ value: d }))} />
        </Form.Item>
        <Form.Item label="授予超级用户 / 全权限" name="superuser" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
};

// ====================== 子组件：重置密码 ======================

const ResetPasswordModal: React.FC<{
  open: boolean;
  user: DbUser | null;
  onClose: () => void;
  onSubmit: (pwd: string) => Promise<void>;
}> = ({ open, user, onClose, onSubmit }) => {
  const [pwd, setPwd] = useState('');
  const [pwd2, setPwd2] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) { setPwd(''); setPwd2(''); }
  }, [open]);

  return (
    <Modal
      open={open} onCancel={onClose}
      title={user ? `重置密码 - ${user.user}${user.host ? `@${user.host}` : ''}` : '重置密码'}
      okText="重置" cancelText="取消"
      confirmLoading={submitting}
      onOk={async () => {
        if (!pwd) { message.warning('请填写新密码'); return; }
        if (pwd !== pwd2) { message.warning('两次输入不一致'); return; }
        setSubmitting(true);
        try { await onSubmit(pwd); } finally { setSubmitting(false); }
      }}
    >
      <Form layout="vertical" size="small">
        <Form.Item label="新密码">
          <Input.Password value={pwd} onChange={(e) => setPwd(e.target.value)} autoComplete="new-password" />
        </Form.Item>
        <Form.Item label="确认密码">
          <Input.Password value={pwd2} onChange={(e) => setPwd2(e.target.value)} autoComplete="new-password" />
        </Form.Item>
      </Form>
    </Modal>
  );
};

// ====================== 子组件：授权抽屉 ======================

const GrantsDrawer: React.FC<{
  open: boolean;
  user: DbUser | null;
  connType?: DbType;
  databases: string[];
  loading: boolean;
  grants: string[];
  onClose: () => void;
  onGrant: (change: PrivilegeChange) => Promise<void>;
  onRevoke: (change: PrivilegeChange) => Promise<void>;
}> = ({ open, user, connType, databases, loading, grants, onClose, onGrant, onRevoke }) => {
  const [scope, setScope] = useState<'global' | 'db' | 'table'>('db');
  const [db, setDb] = useState<string>('');
  const [table, setTable] = useState<string>('');
  const [privs, setPrivs] = useState<string[]>([]);
  const [withGrant, setWithGrant] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setScope(connType === 'PostgreSQL' || connType === 'MongoDB' || connType === 'Cassandra' ? 'db' : 'global');
      setDb(databases[0] ?? '');
      setTable('');
      setPrivs([]);
      setWithGrant(false);
    }
  }, [open, connType, databases]);

  const privOptions = privilegeOptionsFor(connType, scope);
  const supportsTableScope = scope === 'table' && (connType === 'MySQL' || connType === 'MariaDB' || connType === 'PostgreSQL' || connType === 'SQL Server' || connType === 'Cassandra' || connType === 'ClickHouse' || connType === 'Elasticsearch' || connType === 'Snowflake');

  const buildChange = (): PrivilegeChange | null => {
    if (!user) return null;
    if (privs.length === 0) {
      message.warning('请选择权限');
      return null;
    }
    return {
      user: user.user,
      host: user.host,
      privileges: privs.includes('ALL') ? 'ALL' : privs,
      db: scope === 'global' ? undefined : db || undefined,
      table: scope === 'table' && table ? table : undefined,
      withGrantOption: withGrant
    };
  };

  return (
    <Drawer
      open={open} onClose={onClose}
      title={user ? `授权 - ${user.user}${user.host ? `@${user.host}` : ''}` : '授权'}
      width={620} destroyOnClose
    >
      <h4 style={{ marginTop: 0 }}>当前授权</h4>
      <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
        <div style={{
          background: '#1e1e1e', color: '#e6e9ef', padding: 10, borderRadius: 4,
          fontFamily: 'Consolas, monospace', fontSize: 12, maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap'
        }}>
          {grants.length === 0 ? <span style={{ color: '#888' }}>无</span> : grants.map((g, i) => <div key={i}>{g}</div>)}
        </div>
      </Spin>

      <h4 style={{ marginTop: 20 }}>新增 / 撤销授权</h4>
      <Form layout="vertical" size="small">
        <Form.Item label="范围">
          <Select
            value={scope}
            onChange={setScope}
            options={[
              { value: 'global', label: '全局 (*.*)' },
              { value: 'db', label: '数据库' },
              { value: 'table', label: '表 / 集合' }
            ]}
          />
        </Form.Item>
        {scope !== 'global' && (
          <Form.Item label="数据库">
            <Select
              showSearch
              value={db || undefined}
              onChange={setDb}
              options={databases.map((d) => ({ value: d }))}
              placeholder="选择数据库"
            />
          </Form.Item>
        )}
        {supportsTableScope && (
          <Form.Item label="表名" tooltip="留空 = 该库所有表">
            <Input value={table} onChange={(e) => setTable(e.target.value)} placeholder="表名" />
          </Form.Item>
        )}
        <Form.Item label="权限">
          <Select
            mode="multiple"
            value={privs}
            onChange={setPrivs}
            options={privOptions.map((p) => ({ value: p, label: p }))}
            placeholder="选择权限或选 ALL"
          />
        </Form.Item>
        {(connType === 'MySQL' || connType === 'MariaDB' || connType === 'PostgreSQL' || connType === 'SQL Server') && (
          <Form.Item label="WITH GRANT OPTION" valuePropName="checked">
            <Switch checked={withGrant} onChange={setWithGrant} />
          </Form.Item>
        )}
        <Space>
          <Button type="primary" loading={submitting} onClick={async () => {
            const c = buildChange(); if (!c) return;
            setSubmitting(true);
            try { await onGrant(c); } finally { setSubmitting(false); }
          }}>授予 (GRANT)</Button>
          <Button danger loading={submitting} onClick={async () => {
            const c = buildChange(); if (!c) return;
            setSubmitting(true);
            try { await onRevoke(c); } finally { setSubmitting(false); }
          }}>撤销 (REVOKE)</Button>
        </Space>
      </Form>
    </Drawer>
  );
};

// ====================== 各方言权限选项 ======================

function pluginOptionsFor(type: DbType | undefined): { value: string; label: string }[] {
  switch (type) {
    case 'MySQL':
      return [
        { value: 'mysql_native_password', label: 'mysql_native_password (默认)' },
        { value: 'caching_sha2_password', label: 'caching_sha2_password (8.0+)' },
        { value: 'sha256_password', label: 'sha256_password' }
      ];
    case 'MariaDB':
      // MariaDB 自己的认证插件比 MySQL 多两个：ed25519 / unix_socket / pam
      return [
        { value: 'mysql_native_password', label: 'mysql_native_password (默认)' },
        { value: 'ed25519', label: 'ed25519 (MariaDB 推荐)' },
        { value: 'unix_socket', label: 'unix_socket (本机操作系统帐号)' },
        { value: 'pam', label: 'pam (Linux PAM 集成)' },
        { value: 'gssapi', label: 'gssapi (Kerberos)' }
      ];
    case 'PostgreSQL':
      return [
        { value: 'LOGIN', label: 'LOGIN (默认登录角色)' },
        { value: 'NOLOGIN', label: 'NOLOGIN (仅作为角色组)' }
      ];
    case 'SQL Server':
      return [
        { value: 'SQL', label: 'SQL Login (用户名+密码)' },
        { value: 'WINDOWS', label: 'Windows 集成认证' }
      ];
    default:
      return [];
  }
}

function privilegeOptionsFor(type: DbType | undefined, scope: 'global' | 'db' | 'table'): string[] {
  const ALL = ['ALL'];
  switch (type) {
    case 'MySQL':
      if (scope === 'global') return [...ALL, 'CREATE', 'DROP', 'ALTER', 'PROCESS', 'RELOAD', 'SHUTDOWN', 'SUPER', 'REPLICATION CLIENT', 'REPLICATION SLAVE', 'GRANT OPTION'];
      if (scope === 'table') return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'REFERENCES', 'TRIGGER'];
      return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'INDEX', 'CREATE VIEW', 'SHOW VIEW', 'EXECUTE', 'EVENT', 'TRIGGER'];
    case 'MariaDB':
      // MariaDB 比 MySQL 多：DELETE HISTORY (10.3+ 系统版本化表)、BINLOG ADMIN、READ_ONLY ADMIN、
      // SET USER、FEDERATED ADMIN、CONNECTION ADMIN 等
      if (scope === 'global') return [
        ...ALL, 'CREATE', 'DROP', 'ALTER', 'PROCESS', 'RELOAD', 'SHUTDOWN', 'SUPER',
        'REPLICATION CLIENT', 'REPLICATION SLAVE', 'GRANT OPTION',
        'BINLOG ADMIN', 'CONNECTION ADMIN', 'READ_ONLY ADMIN', 'FEDERATED ADMIN',
        'SET USER', 'BINLOG REPLAY', 'SLAVE MONITOR'
      ];
      if (scope === 'table') return [
        ...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER',
        'INDEX', 'REFERENCES', 'TRIGGER', 'DELETE HISTORY'
      ];
      return [
        ...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER',
        'INDEX', 'CREATE VIEW', 'SHOW VIEW', 'EXECUTE', 'EVENT', 'TRIGGER',
        'CREATE SEQUENCE', 'ALTER SEQUENCE', 'DELETE HISTORY'
      ];
    case 'PostgreSQL':
      if (scope === 'table') return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
      return [...ALL, 'CONNECT', 'CREATE', 'TEMPORARY'];
    case 'SQL Server':
      if (scope === 'table') return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'EXECUTE', 'REFERENCES'];
      return [...ALL, 'CONNECT', 'CREATE TABLE', 'CREATE VIEW', 'CREATE PROCEDURE', 'CREATE FUNCTION', 'BACKUP DATABASE'];
    case 'Oracle':
      if (scope === 'global') return [...ALL, 'CREATE SESSION', 'CREATE TABLE', 'CREATE VIEW', 'CREATE PROCEDURE', 'CREATE SEQUENCE', 'CREATE TRIGGER', 'UNLIMITED TABLESPACE', 'DBA'];
      return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'INDEX'];
    case 'MongoDB':
      // MongoDB 用 role-based；这里按习惯映射
      return ['ALL', 'SELECT', 'INSERT', 'UPDATE', 'DELETE'];
    case 'Redis':
      return ['ALL', 'GET', 'SET', 'DEL', 'KEYS', 'SCAN', 'INFO'];
    case 'ClickHouse':
      return [...ALL, 'SELECT', 'INSERT', 'ALTER', 'CREATE', 'DROP', 'TRUNCATE'];
    case 'Cassandra':
      return [...ALL, 'SELECT', 'MODIFY', 'CREATE', 'DROP', 'ALTER', 'AUTHORIZE'];
    case 'Elasticsearch':
      // ES 通过 Role 来表达；这里把常用 index/cluster privilege 暴露出来
      if (scope === 'global') return [...ALL, 'monitor', 'manage', 'manage_security', 'manage_index_templates', 'cluster:admin/snapshot/*'];
      return [...ALL, 'read', 'write', 'create', 'create_index', 'delete', 'delete_index', 'view_index_metadata', 'manage', 'monitor'];
    case 'Snowflake':
      // Snowflake 用 role-based privileges
      if (scope === 'global') return [...ALL, 'CREATE DATABASE', 'CREATE WAREHOUSE', 'CREATE ROLE', 'CREATE USER', 'MANAGE GRANTS', 'MONITOR', 'MONITOR USAGE'];
      if (scope === 'table') return [...ALL, 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES'];
      return [...ALL, 'USAGE', 'CREATE SCHEMA', 'MODIFY', 'MONITOR', 'CREATE TABLE', 'CREATE VIEW', 'CREATE FUNCTION', 'CREATE PROCEDURE'];
    default:
      return ['ALL'];
  }
}

export default UserManagementPane;
