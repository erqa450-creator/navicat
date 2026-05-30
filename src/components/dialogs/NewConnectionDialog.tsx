import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Tabs,
  Form,
  Input,
  InputNumber,
  Switch,
  Select,
  Button,
  Space,
  message,
  Tag,
  Alert
} from 'antd';
import { ArrowLeftOutlined, ApiOutlined, FileSearchOutlined } from '@ant-design/icons';
import DbTypePicker from './DbTypePicker';
import { findDbType, isPickable, RuntimeType } from '../../data/dbTypes';
import { useConnections, ConnectionInfo } from '../../store/connections';
import { testConnection, testSshConnection } from '../../services/dbService';
import { canUseNativeFileExport, chooseOpenFile } from '../../services/fileService';

interface Props {
  open: boolean;
  onClose: () => void;
  mode?: 'create' | 'edit';
  connectionName?: string;
}

type Step = 'pick' | 'config';
type SshAuthMethod = 'password' | 'privateKeyFile' | 'privateKeyText';

const DEFAULT_SSH_TIMEOUT_SECONDS = 10;
const DEFAULT_TYPE_KEY_BY_RUNTIME: Record<ConnectionInfo['type'], string> = {
  MySQL: 'mysql',
  MariaDB: 'mariadb',
  PostgreSQL: 'postgresql',
  SQLite: 'sqlite',
  'SQL Server': 'mssql',
  Oracle: 'oracle',
  MongoDB: 'mongodb',
  Redis: 'redis',
  ClickHouse: 'clickhouse',
  Cassandra: 'cassandra',
  Elasticsearch: 'elasticsearch',
  Snowflake: 'snowflake'
};

const NewConnectionDialog: React.FC<Props> = ({
  open,
  onClose,
  mode = 'create',
  connectionName
}) => {
  const isEditing = mode === 'edit';
  const [step, setStep] = useState<Step>('pick');
  const [typeKey, setTypeKey] = useState<string>('mysql');

  // 常规
  const [connName, setConnName] = useState('');
  const [host, setHost] = useState('localhost');
  const [port, setPort] = useState(3306);
  const [user, setUser] = useState('root');
  const [password, setPassword] = useState('');
  const [database, setDatabase] = useState('');
  const [savePassword, setSavePassword] = useState(true);
  const [testing, setTesting] = useState(false);
  const [testingSsh, setTestingSsh] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // SSL
  const [sslEnabled, setSslEnabled] = useState(false);
  const [sslKey, setSslKey] = useState('');
  const [sslCert, setSslCert] = useState('');
  const [sslCa, setSslCa] = useState('');
  const [sslReject, setSslReject] = useState(true);
  const [sslServername, setSslServername] = useState('');

  // SSH
  const [sshEnabled, setSshEnabled] = useState(false);
  const [sshHost, setSshHost] = useState('');
  const [sshPort, setSshPort] = useState(22);
  const [sshUser, setSshUser] = useState('');
  const [sshTimeoutSeconds, setSshTimeoutSeconds] = useState(DEFAULT_SSH_TIMEOUT_SECONDS);
  const [sshAuth, setSshAuth] = useState<SshAuthMethod>('password');
  const [sshPassword, setSshPassword] = useState('');
  const [sshPrivateKeyPath, setSshPrivateKeyPath] = useState('');
  const [sshPrivateKeyText, setSshPrivateKeyText] = useState('');
  const [sshPassphrase, setSshPassphrase] = useState('');

  // HTTP（用于 ClickHouse 等 HTTP-native 驱动）
  const [httpHttps, setHttpHttps] = useState(false);
  const [httpPathPrefix, setHttpPathPrefix] = useState('');
  const [httpHeadersJson, setHttpHeadersJson] = useState('');

  const connections = useConnections((s) => s.connections);
  const addConnection = useConnections((s) => s.addConnection);
  const updateConnection = useConnections((s) => s.updateConnection);
  const openConnectionStore = useConnections((s) => s.openConnection);
  const existingConn = useMemo(
    () => (isEditing && connectionName ? connections.find((c) => c.name === connectionName) : undefined),
    [connectionName, connections, isEditing]
  );

  const dbType = findDbType(typeKey);
  const isHttpNative = dbType?.runtimeType === 'ClickHouse' || dbType?.runtimeType === 'Elasticsearch' || dbType?.runtimeType === 'Snowflake';
  const isSnowflake = dbType?.runtimeType === 'Snowflake';
  const canPickNativeFile = canUseNativeFileExport();

  const resetForCreate = () => {
    setStep('pick');
    setTypeKey('mysql');
    setConnName('');
    setHost('localhost');
    setPort(3306);
    setUser('root');
    setPassword('');
    setDatabase('');
    setSavePassword(true);
    setTesting(false);
    setTestingSsh(false);
    setSubmitting(false);

    setSslEnabled(false);
    setSslKey('');
    setSslCert('');
    setSslCa('');
    setSslReject(true);
    setSslServername('');

    setSshEnabled(false);
    setSshHost('');
    setSshPort(22);
    setSshUser('');
    setSshTimeoutSeconds(DEFAULT_SSH_TIMEOUT_SECONDS);
    setSshAuth('password');
    setSshPassword('');
    setSshPrivateKeyPath('');
    setSshPrivateKeyText('');
    setSshPassphrase('');

    setHttpHttps(false);
    setHttpPathPrefix('');
    setHttpHeadersJson('');
  };

  const loadFromExisting = (conn: ConnectionInfo) => {
    setStep('config');
    setTypeKey(DEFAULT_TYPE_KEY_BY_RUNTIME[conn.type] ?? 'mysql');
    setConnName(conn.name);
    setHost(conn.host);
    setPort(conn.port);
    setUser(conn.user);
    setPassword(conn.password ?? '');
    setDatabase(conn.database ?? '');
    setSavePassword(!!conn.password);
    setTesting(false);
    setTestingSsh(false);
    setSubmitting(false);

    setSslEnabled(!!conn.ssl?.enabled);
    setSslKey(conn.ssl?.key ?? '');
    setSslCert(conn.ssl?.cert ?? '');
    setSslCa(conn.ssl?.ca ?? '');
    setSslReject(conn.ssl?.rejectUnauthorized !== false);
    setSslServername(conn.ssl?.servername ?? '');

    setSshEnabled(!!conn.ssh?.enabled);
    setSshHost(conn.ssh?.host ?? '');
    setSshPort(conn.ssh?.port ?? 22);
    setSshUser(conn.ssh?.user ?? '');
    setSshTimeoutSeconds(conn.ssh?.timeoutSeconds ?? DEFAULT_SSH_TIMEOUT_SECONDS);
    setSshAuth((conn.ssh?.authMethod as SshAuthMethod | undefined) ?? 'password');
    setSshPassword(conn.ssh?.password ?? '');
    setSshPrivateKeyPath(conn.ssh?.privateKeyPath ?? '');
    setSshPrivateKeyText(conn.ssh?.privateKey ?? '');
    setSshPassphrase(conn.ssh?.passphrase ?? '');

    setHttpHttps(!!conn.http?.https);
    setHttpPathPrefix(conn.http?.pathPrefix ?? '');
    setHttpHeadersJson(conn.http?.headers ? JSON.stringify(conn.http.headers, null, 2) : '');
  };

  useEffect(() => {
    if (!open) return;
    if (isEditing) {
      if (existingConn) loadFromExisting(existingConn);
      return;
    }
    resetForCreate();
  }, [existingConn, isEditing, open]);

  useEffect(() => {
    if (dbType && !isEditing) {
      setPort(dbType.defaultPort || 3306);
    }
  }, [dbType, isEditing]);

  useEffect(() => {
    if (dbType && !connName && !isEditing) {
      setConnName(`${dbType.name}@${host}`);
    }
  }, [connName, dbType, host, isEditing]);

  const buildConn = (overrideName?: string): Omit<ConnectionInfo, 'status'> => {
    const t = dbType?.runtimeType as RuntimeType;
    let httpHeaders: Record<string, string> | undefined;
    if (httpHeadersJson.trim()) {
      try { httpHeaders = JSON.parse(httpHeadersJson); }
      catch { httpHeaders = undefined; }
    }
    return {
      name: overrideName ?? connName,
      type: t as ConnectionInfo['type'],
      host,
      port,
      user,
      password: savePassword ? password : '',
      database: database || undefined,
      ssl: sslEnabled
        ? {
            enabled: true,
            key: sslKey || undefined,
            cert: sslCert || undefined,
            ca: sslCa || undefined,
            rejectUnauthorized: sslReject,
            servername: sslServername || undefined
          }
        : undefined,
      ssh: sshEnabled
        ? {
            enabled: true,
            host: sshHost,
            port: sshPort,
            timeoutSeconds: sshTimeoutSeconds,
            user: sshUser,
            authMethod: sshAuth,
            password: sshAuth === 'password' ? sshPassword : undefined,
            privateKeyPath: sshAuth === 'privateKeyFile' ? sshPrivateKeyPath : undefined,
            privateKey: sshAuth === 'privateKeyText' ? sshPrivateKeyText : undefined,
            passphrase: sshAuth !== 'password' && sshPassphrase ? sshPassphrase : undefined
          }
        : undefined,
      http: isHttpNative
        ? { https: httpHttps, pathPrefix: httpPathPrefix || undefined, headers: httpHeaders }
        : undefined
    };
  };

  const validateSshForm = (): string | null => {
    if (!sshEnabled) return null;
    if (dbType?.runtimeType === 'SQLite') return 'SQLite 不支持 SSH 隧道';
    if (dbType?.runtimeType === 'Snowflake') return 'Snowflake 走 HTTPS 到云端，无需 SSH 隧道';
    if (!sshHost.trim()) return 'SSH 主机不能为空';
    if (!sshUser.trim()) return 'SSH 用户名不能为空';
    if (!Number.isFinite(sshPort) || sshPort <= 0 || sshPort > 65535) return 'SSH 端口必须在 1 ~ 65535 之间';
    if (!Number.isFinite(sshTimeoutSeconds) || sshTimeoutSeconds <= 0) return '连接超时必须大于 0 秒';
    if (sshAuth === 'password' && !sshPassword) return 'SSH 密码认证下密码不能为空';
    if (sshAuth === 'privateKeyFile' && !sshPrivateKeyPath.trim()) return 'SSH 私钥文件不能为空';
    if (sshAuth === 'privateKeyText' && !sshPrivateKeyText.trim()) return 'SSH 私钥内容不能为空';
    return null;
  };

  const validateForm = (): string | null => {
    if (!dbType?.runtimeType) return `数据库类型 "${dbType?.name ?? '未知'}" 暂不支持`;
    if (!host.trim()) return dbType.runtimeType === 'SQLite' ? '数据库文件路径不能为空' : '主机地址不能为空';
    if (dbType.runtimeType !== 'SQLite' && dbType.runtimeType !== 'Snowflake') {
      if (!Number.isFinite(port) || port <= 0 || port > 65535) return '端口必须在 1 ~ 65535 之间';
    }
    const sshError = validateSshForm();
    if (sshError) return sshError;
    if (isHttpNative && httpHeadersJson.trim()) {
      try {
        const v = JSON.parse(httpHeadersJson);
        if (!v || typeof v !== 'object' || Array.isArray(v)) return 'HTTP 头必须是 JSON 对象（{"key":"value"}）';
      } catch {
        return 'HTTP 头不是合法 JSON';
      }
    }
    return null;
  };

  const handleTest = async () => {
    const err = validateForm();
    if (err) { message.error(err); return; }
    setTesting(true);
    try {
      const c = buildConn(connName || `${dbType!.name}@${host}`);
      await testConnection({
        name: c.name,
        type: c.type,
        host: c.host,
        port: c.port,
        user: c.user,
        password,
        database: c.database,
        ssl: c.ssl,
        ssh: c.ssh,
        http: c.http
      });
      message.success(`连接测试成功${sshEnabled ? '（已通过 SSH 隧道）' : ''}`);
    } catch (e: any) {
      message.error(`连接失败: ${e?.message ?? e}`);
    } finally {
      setTesting(false);
    }
  };

  const handleTestSsh = async () => {
    if (!sshEnabled) {
      message.warning('请先启用 SSH 隧道');
      return;
    }
    const err = validateSshForm();
    if (err) { message.error(err); return; }
    setTestingSsh(true);
    try {
      await testSshConnection(buildConn(connName || `${dbType!.name}@${host}`).ssh!);
      message.success('SSH 连接测试成功');
    } catch (e: any) {
      message.error(`SSH 连接失败: ${e?.message ?? e}`);
    } finally {
      setTestingSsh(false);
    }
  };

  const handleChoosePrivateKeyFile = async () => {
    try {
      const file = await chooseOpenFile({ title: '选择 SSH 私钥文件' });
      if (file) setSshPrivateKeyPath(file);
    } catch (e: any) {
      message.error(`选择私钥文件失败: ${e?.message ?? e}`);
    }
  };

  const handleSubmit = async () => {
    const err = validateForm();
    if (err) { message.error(err); return; }
    const safeName = (connName || `${dbType!.name}@${host}`).trim();
    if (!safeName) {
      message.error('连接名不能为空');
      return;
    }

    setSubmitting(true);
    try {
      if (isEditing) {
        if (!existingConn) throw new Error('未找到要编辑的连接');
        const updated: ConnectionInfo = {
          ...buildConn(existingConn.name),
          name: existingConn.name,
          status: existingConn.status
        };
        await updateConnection(existingConn.name, updated);
        message.success(`已保存: ${existingConn.name}`);
        onClose();
        return;
      }

      if (useConnections.getState().connections.some((c) => c.name === safeName)) {
        message.error(`已存在同名连接: ${safeName}`);
        return;
      }
      const newConn: ConnectionInfo = {
        ...buildConn(safeName),
        status: 'disconnected'
      };
      addConnection(newConn);
      await openConnectionStore(safeName);
      message.success(`已连接: ${safeName}`);
      onClose();
    } catch (e: any) {
      message.error(`连接失败: ${e?.message ?? e}`);
    } finally {
      setSubmitting(false);
    }
  };

  const PickFooter = (
    <Space>
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" disabled={!isPickable(dbType)} onClick={() => setStep('config')}>
        下一步
      </Button>
    </Space>
  );

  const ConfigFooter = (
    <Space style={{ width: '100%' }}>
      <Button onClick={handleTest} loading={testing}>测试连接</Button>
      <span style={{ flex: 1 }} />
      {!isEditing && <Button onClick={() => setStep('pick')}>上一步</Button>}
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" onClick={handleSubmit} loading={submitting}>
        {isEditing ? '保存' : '确定'}
      </Button>
    </Space>
  );

  const title = step === 'pick' && !isEditing
    ? (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <ApiOutlined /> 新建连接 — 选择数据库类型
      </span>
    )
    : (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {!isEditing && (
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => setStep('pick')} />
        )}
        <div style={{
          width: 22,
          height: 22,
          borderRadius: 4,
          background: dbType?.color,
          color: '#fff',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          fontWeight: 600
        }}
        >
          {dbType?.monogram}
        </div>
        {isEditing ? `编辑连接 — ${connName || connectionName || dbType?.name || ''}` : `新建连接 — ${dbType?.name}`}
        <Tag
          color={
            dbType?.support === 'complete' ? 'green'
            : dbType?.support === 'basic' ? 'blue'
            : 'default'
          }
          style={{ marginLeft: 4 }}
        >
          {dbType?.support === 'complete' ? '完全支持'
            : dbType?.support === 'basic' ? '基本支持'
            : '暂不支持'}
        </Tag>
      </span>
    );

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onClose}
      width={step === 'pick' && !isEditing ? 880 : 720}
      footer={step === 'pick' && !isEditing ? PickFooter : ConfigFooter}
      destroyOnClose
      styles={{
        body: step === 'pick' && !isEditing ? { height: 540, padding: '12px 16px' } : { padding: '8px 16px 0' }
      }}
    >
      {step === 'pick' && !isEditing ? (
        <DbTypePicker value={typeKey} onChange={setTypeKey} />
      ) : (
        <Tabs
          size="small"
          items={[
            {
              key: 'general',
              label: '常规',
              children: (
                <Form layout="vertical" size="small">
                  {dbType?.vendor && (
                    <Alert
                      type="info"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message={
                        <span>
                          <Tag
                            color={
                              dbType.vendor === 'aliyun' ? 'orange'
                              : dbType.vendor === 'tencent' ? 'blue'
                              : dbType.vendor === 'aws' ? 'volcano'
                              : dbType.vendor === 'azure' ? 'geekblue'
                              : 'default'
                            }
                            style={{ marginRight: 6 }}
                          >
                            {dbType.vendor === 'aliyun' ? '阿里云'
                              : dbType.vendor === 'tencent' ? '腾讯云'
                              : dbType.vendor === 'aws' ? 'AWS'
                              : dbType.vendor === 'azure' ? 'Azure'
                              : dbType.vendor === 'gcp' ? 'GCP'
                              : 'Oracle Cloud'}
                          </Tag>
                          {dbType.name}
                        </span>
                      }
                      description={
                        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
                          {dbType.hint && <li>{dbType.hint}</li>}
                          {(dbType.vendor === 'aliyun' || dbType.vendor === 'tencent') && (
                            <>
                              <li>
                                <b>白名单 / 安全组</b>：
                                {dbType.vendor === 'aliyun' ? '在 RDS 控制台「数据安全性」→「白名单设置」' : '在云数据库控制台「安全组」'}
                                添加你客户端公网 IP，否则会被云端拒绝建连。
                              </li>
                              <li>
                                <b>连接地址</b>：内网地址只能在同 VPC 的 ECS / 云函数访问，
                                本机调试请使用「外网地址」（需要先开启外网访问）。
                              </li>
                              <li>
                                <b>SSL/TLS</b>：建议在右侧「SSL」标签页启用，云厂商默认下发 CA；
                                自签名证书可关闭"拒绝未授权证书"。
                              </li>
                            </>
                          )}
                        </ul>
                      }
                    />
                  )}
                  <Form.Item label="连接名" required extra={isEditing ? '编辑现有连接时暂不支持修改连接名。' : undefined}>
                    <Input value={connName} onChange={(e) => setConnName(e.target.value)} disabled={isEditing} />
                  </Form.Item>
                  <Form.Item
                    label={isSnowflake ? '主机 (account 标识)' : dbType?.runtimeType === 'SQLite' ? '数据库文件路径' : '主机'}
                    required
                    tooltip={isSnowflake ? 'Snowflake account 标识，如 myorg-myacct 或 abc12345.us-east-1（无需 https://）' : undefined}
                    extra={sshEnabled ? '数据库主机请填写 SSH 服务器可访问到的地址，连接将通过 SSH 隧道转发。通常填内网地址或 localhost。' : undefined}
                  >
                    <Input
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder={isSnowflake ? 'myorg-myacct' : (dbType?.runtimeType === 'SQLite' ? '/path/to/db.sqlite' : undefined)}
                    />
                  </Form.Item>
                  <Form.Item label="端口">
                    <InputNumber
                      value={port}
                      onChange={(v) => setPort(Number(v) || 3306)}
                      style={{ width: '100%' }}
                      disabled={isSnowflake || dbType?.runtimeType === 'SQLite'}
                    />
                  </Form.Item>
                  <Form.Item label="用户名">
                    <Input value={user} onChange={(e) => setUser(e.target.value)} />
                  </Form.Item>
                  <Form.Item label="密码">
                    <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
                  </Form.Item>
                  <Form.Item label={isSnowflake ? '默认数据库 (DB 或 DB.SCHEMA)' : '默认数据库 / Schema (可选)'}>
                    <Input
                      value={database}
                      onChange={(e) => setDatabase(e.target.value)}
                      placeholder={isSnowflake ? 'MYDB 或 MYDB.PUBLIC' : (dbType?.runtimeType === 'Oracle' ? '例如 XEPDB1 或 :ORCL（SID）' : undefined)}
                    />
                  </Form.Item>
                  <Form.Item label="保存密码" valuePropName="checked">
                    <Switch checked={savePassword} onChange={setSavePassword} />
                  </Form.Item>
                </Form>
              )
            },
            {
              key: 'advanced',
              label: '高级',
              children: (
                <Form size="small" layout="vertical">
                  <Alert
                    type="info"
                    showIcon
                    message="高级选项位置"
                    description={(
                      <span>
                        编码 / 时区 / 保持连接间隔等驱动级选项已迁移到「偏好设置」与连接默认值。
                        如需为特定连接覆盖，请在 SQL 编辑器内用 <code>SET</code> / <code>ALTER SESSION</code> 等语句执行。
                      </span>
                    )}
                  />
                </Form>
              )
            },
            {
              key: 'ssl',
              label: 'SSL',
              children: (
                <Form size="small" layout="vertical">
                  <Form.Item label="启用 SSL" valuePropName="checked">
                    <Switch checked={sslEnabled} onChange={setSslEnabled} />
                  </Form.Item>
                  <Form.Item label="客户端密钥 (Key)" tooltip="可填 PEM 内容或文件路径">
                    <Input value={sslKey} onChange={(e) => setSslKey(e.target.value)} placeholder="PEM 内容或文件路径" disabled={!sslEnabled} />
                  </Form.Item>
                  <Form.Item label="客户端证书 (Cert)" tooltip="可填 PEM 内容或文件路径">
                    <Input value={sslCert} onChange={(e) => setSslCert(e.target.value)} placeholder="PEM 内容或文件路径" disabled={!sslEnabled} />
                  </Form.Item>
                  <Form.Item label="授权机构 (CA)" tooltip="可填 PEM 内容或文件路径">
                    <Input value={sslCa} onChange={(e) => setSslCa(e.target.value)} placeholder="PEM 内容或文件路径" disabled={!sslEnabled} />
                  </Form.Item>
                  <Form.Item label="服务器名 (SNI)">
                    <Input value={sslServername} onChange={(e) => setSslServername(e.target.value)} placeholder="可选；默认 = 主机名" disabled={!sslEnabled} />
                  </Form.Item>
                  <Form.Item label="拒绝未授权证书" valuePropName="checked" tooltip="自签名证书需要关闭此项">
                    <Switch checked={sslReject} onChange={setSslReject} disabled={!sslEnabled} />
                  </Form.Item>
                  <Alert
                    type="info"
                    showIcon
                    message="SSL 已生效"
                    description="MySQL/MariaDB、PostgreSQL、SQL Server、MongoDB、Redis、ClickHouse、Cassandra、Elasticsearch、Snowflake 都已支持 TLS 加密连接。SQLite 不需要 SSL。"
                    style={{ marginTop: 8 }}
                  />
                </Form>
              )
            },
            {
              key: 'ssh',
              label: 'SSH',
              children: (
                <Form size="small" layout="vertical">
                  <Form.Item label="启用 SSH 隧道" valuePropName="checked">
                    <Switch checked={sshEnabled} onChange={setSshEnabled} />
                  </Form.Item>
                  <Form.Item label="SSH 主机" required={sshEnabled}>
                    <Input value={sshHost} onChange={(e) => setSshHost(e.target.value)} disabled={!sshEnabled} />
                  </Form.Item>
                  <Form.Item label="SSH 端口">
                    <InputNumber value={sshPort} onChange={(v) => setSshPort(Number(v) || 22)} style={{ width: '100%' }} disabled={!sshEnabled} />
                  </Form.Item>
                  <Form.Item label="SSH 用户名" required={sshEnabled}>
                    <Input value={sshUser} onChange={(e) => setSshUser(e.target.value)} disabled={!sshEnabled} />
                  </Form.Item>
                  <Form.Item label="认证方式">
                    <Select
                      size="small"
                      value={sshAuth}
                      onChange={(v) => setSshAuth(v as SshAuthMethod)}
                      disabled={!sshEnabled}
                      options={[
                        { value: 'password', label: '密码' },
                        { value: 'privateKeyFile', label: '私钥文件' },
                        { value: 'privateKeyText', label: '私钥文本' }
                      ]}
                    />
                  </Form.Item>
                  {sshAuth === 'password' && (
                    <Form.Item label="SSH 密码" required={sshEnabled}>
                      <Input.Password value={sshPassword} onChange={(e) => setSshPassword(e.target.value)} disabled={!sshEnabled} />
                    </Form.Item>
                  )}
                  {sshAuth === 'privateKeyFile' && (
                    <>
                      <Form.Item label="私钥文件" required={sshEnabled}>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <Input
                            value={sshPrivateKeyPath}
                            onChange={(e) => setSshPrivateKeyPath(e.target.value)}
                            placeholder="本地私钥文件路径"
                            disabled={!sshEnabled}
                          />
                          <Button
                            icon={<FileSearchOutlined />}
                            onClick={handleChoosePrivateKeyFile}
                            disabled={!sshEnabled || !canPickNativeFile}
                          >
                            浏览
                          </Button>
                        </div>
                      </Form.Item>
                      <Form.Item label="私钥口令">
                        <Input.Password value={sshPassphrase} onChange={(e) => setSshPassphrase(e.target.value)} placeholder="加密私钥才需要" disabled={!sshEnabled} />
                      </Form.Item>
                    </>
                  )}
                  {sshAuth === 'privateKeyText' && (
                    <>
                      <Form.Item label="私钥内容" required={sshEnabled}>
                        <Input.TextArea
                          value={sshPrivateKeyText}
                          onChange={(e) => setSshPrivateKeyText(e.target.value)}
                          placeholder="粘贴 PEM 私钥内容"
                          disabled={!sshEnabled}
                          rows={6}
                        />
                      </Form.Item>
                      <Form.Item label="私钥口令">
                        <Input.Password value={sshPassphrase} onChange={(e) => setSshPassphrase(e.target.value)} placeholder="加密私钥才需要" disabled={!sshEnabled} />
                      </Form.Item>
                    </>
                  )}
                  <Form.Item label="连接超时（秒）">
                    <InputNumber
                      value={sshTimeoutSeconds}
                      onChange={(v) => setSshTimeoutSeconds(Number(v) || DEFAULT_SSH_TIMEOUT_SECONDS)}
                      style={{ width: '100%' }}
                      min={1}
                      disabled={!sshEnabled}
                    />
                  </Form.Item>
                  <Space style={{ marginBottom: 12 }}>
                    <Button onClick={handleTestSsh} loading={testingSsh} disabled={!sshEnabled}>
                      测试 SSH 连接
                    </Button>
                  </Space>
                  <Alert
                    type={sshEnabled ? 'success' : 'info'}
                    showIcon
                    message={sshEnabled ? 'SSH 隧道已启用' : 'SSH 隧道未启用'}
                    description={sshEnabled
                      ? '主进程会先建立 SSH 会话，再把数据库流量转发到 127.0.0.1 的随机端口。连接关闭或程序退出时会自动拆除隧道。'
                      : '启用后，数据库连接、查询、导入导出等操作都会透明地通过 SSH 隧道进行。'}
                    style={{ marginTop: 8 }}
                  />
                </Form>
              )
            },
            ...(isHttpNative ? [{
              key: 'http',
              label: 'HTTP',
              children: (
                <Form size="small" layout="vertical">
                  <Form.Item label="使用 HTTPS" valuePropName="checked" tooltip="ClickHouse / Elasticsearch 启用 TLS 时勾选；Snowflake 始终使用 HTTPS">
                    <Switch checked={httpHttps} onChange={setHttpHttps} />
                  </Form.Item>
                  <Form.Item label="路径前缀" tooltip="使用反向代理时填写，如 /chproxy 或 /es；Snowflake 在此填完整 accessUrl（含 https://）可覆盖默认 endpoint">
                    <Input value={httpPathPrefix} onChange={(e) => setHttpPathPrefix(e.target.value)} placeholder={isSnowflake ? 'https://myorg-myacct.privatelink.snowflakecomputing.com' : '/clickhouse'} />
                  </Form.Item>
                  <Form.Item label="自定义 HTTP 头" tooltip={isSnowflake ? 'JSON 格式；Snowflake 专用键: warehouse / role / schema / authenticator / token，会自动转换成连接选项' : 'JSON 格式，如 {\"X-Auth-Token\":\"...\"}'}>
                    <Input.TextArea
                      value={httpHeadersJson}
                      onChange={(e) => setHttpHeadersJson(e.target.value)}
                      placeholder={isSnowflake ? '{"warehouse":"COMPUTE_WH","role":"SYSADMIN","schema":"PUBLIC"}' : '{"X-Auth-Token":"abc"}'}
                      rows={3}
                    />
                  </Form.Item>
                  <Alert
                    type="info"
                    showIcon
                    message="HTTP 选项已生效"
                    description={isSnowflake
                      ? 'Snowflake 通过 HTTPS 直连云端；warehouse / role / schema 等会话参数请填在自定义 HTTP 头里。'
                      : 'ClickHouse / Elasticsearch 使用 HTTP/HTTPS 协议直连。其余数据库本选项不可见。'}
                  />
                </Form>
              )
            }] : [])
          ]}
        />
      )}
    </Modal>
  );
};

export default NewConnectionDialog;
