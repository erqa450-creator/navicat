import React, { useEffect, useState } from 'react';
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
import { ArrowLeftOutlined, ApiOutlined, FolderOpenOutlined } from '@ant-design/icons';
import DbTypePicker from './DbTypePicker';
import { findDbType, isPickable, RuntimeType } from '../../data/dbTypes';
import { useConnections, ConnectionInfo } from '../../store/connections';
import { testConnection, testSshConnection } from '../../services/dbService';
import { canUseNativeFileExport, chooseOpenFile } from '../../services/fileService';

interface Props { open: boolean; onClose: () => void; }

type Step = 'pick' | 'config';
type SshAuthMethod = 'password' | 'privateKeyFile' | 'privateKeyText';
type AdvancedOptions = NonNullable<ConnectionInfo['advanced']>;

const MYSQL_CHARSET_OPTIONS = ['auto', 'utf8mb4', 'utf8', 'latin1', 'gbk', 'binary'];
const POSTGRES_CHARSET_OPTIONS = ['auto', 'UTF8', 'LATIN1', 'SQL_ASCII'];
const ORACLE_CHARSET_OPTIONS = ['auto', 'AL32UTF8'];

function defaultAdvancedOptions(runtimeType?: RuntimeType): AdvancedOptions {
  const common: AdvancedOptions = {
    settingsLocation: '',
    clientCharset: 'auto',
    autoConnect: false,
    keepAliveEnabled: false,
    keepAliveSeconds: 240,
    sessionLimitEnabled: false,
    sessionLimit: 10,
    clientDriver: 'default',
    connectTimeoutEnabled: true,
    connectTimeoutSeconds: 30,
    readTimeoutEnabled: false,
    readTimeoutSeconds: 30,
    writeTimeoutEnabled: true,
    writeTimeoutSeconds: 30,
    compress: false,
    socketEnabled: false,
    socketPath: '',
    compatibilityMode: 'default',
    role: 'default',
    osAuthentication: false
  };

  if (runtimeType === 'PostgreSQL') {
    return {
      ...common,
      connectTimeoutEnabled: false,
      writeTimeoutEnabled: false
    };
  }

  if (runtimeType === 'Oracle') {
    return {
      ...common,
      connectTimeoutEnabled: false,
      readTimeoutEnabled: false,
      writeTimeoutEnabled: false
    };
  }

  return common;
}

function supportsManagedAdvanced(runtimeType?: RuntimeType): runtimeType is 'MySQL' | 'PostgreSQL' | 'Oracle' {
  return runtimeType === 'MySQL' || runtimeType === 'PostgreSQL' || runtimeType === 'Oracle';
}

const NewConnectionDialog: React.FC<Props> = ({ open, onClose }) => {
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
  const [testingDb, setTestingDb] = useState(false);
  const [testingSsh, setTestingSsh] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [advanced, setAdvanced] = useState<AdvancedOptions>(defaultAdvancedOptions('MySQL'));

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
  const [sshAuth, setSshAuth] = useState<SshAuthMethod>('password');
  const [sshPassword, setSshPassword] = useState('');
  const [sshPrivateKeyFile, setSshPrivateKeyFile] = useState('');
  const [sshPrivateKeyText, setSshPrivateKeyText] = useState('');
  const [sshPassphrase, setSshPassphrase] = useState('');
  const [sshTimeoutSeconds, setSshTimeoutSeconds] = useState(10);

  // HTTP（用于 ClickHouse 等 HTTP-native 驱动）
  const [httpHttps, setHttpHttps] = useState(false);
  const [httpPathPrefix, setHttpPathPrefix] = useState('');
  const [httpHeadersJson, setHttpHeadersJson] = useState('');

  const addConnection = useConnections((s) => s.addConnection);
  const openConnectionStore = useConnections((s) => s.openConnection);

  useEffect(() => {
    if (open) {
      setStep('pick');
      setTypeKey('mysql');
      setConnName('');
      setHost('localhost');
      setPort(3306);
      setUser('root');
      setPassword('');
      setDatabase('');
      setSavePassword(true);
      setAdvanced(defaultAdvancedOptions('MySQL'));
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
      setSshAuth('password');
      setSshPassword('');
      setSshPrivateKeyFile('');
      setSshPrivateKeyText('');
      setSshPassphrase('');
      setSshTimeoutSeconds(10);
      setHttpHttps(false);
      setHttpPathPrefix('');
      setHttpHeadersJson('');
    }
  }, [open]);

  const dbType = findDbType(typeKey);
  const isHttpNative = dbType?.runtimeType === 'ClickHouse' || dbType?.runtimeType === 'Elasticsearch' || dbType?.runtimeType === 'Snowflake';
  const isSnowflake = dbType?.runtimeType === 'Snowflake';
  const runtimeType = dbType?.runtimeType as RuntimeType | undefined;
  const managedAdvanced = supportsManagedAdvanced(runtimeType);
  const sshUnsupportedReason = dbType?.runtimeType === 'SQLite'
    ? 'SQLite 不支持 SSH 隧道'
    : dbType?.runtimeType === 'Snowflake'
      ? 'Snowflake 走 HTTPS 到云端，无需 SSH 隧道'
      : null;

  useEffect(() => {
    if (dbType) {
      setPort(dbType.defaultPort || 3306);
    }
  }, [dbType]);

  useEffect(() => {
    if (!dbType?.runtimeType) return;
    setAdvanced(defaultAdvancedOptions(dbType.runtimeType));
  }, [dbType?.runtimeType]);

  useEffect(() => {
    if (dbType && !connName) {
      setConnName(`${dbType.name}@${host}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbType, host]);

  const updateAdvanced = (patch: Partial<AdvancedOptions>) => {
    setAdvanced((prev) => ({ ...prev, ...patch }));
  };

  const advancedForConnection = managedAdvanced
    ? {
        ...advanced,
        settingsLocation: advanced.settingsLocation?.trim() ?? '',
        socketPath: advanced.socketPath?.trim() ?? ''
      }
    : undefined;

  const buildConn = (overrideName?: string): Omit<ConnectionInfo, 'status'> => {
    const t = runtimeType as RuntimeType;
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
      advanced: advancedForConnection,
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
            user: sshUser,
            timeoutSeconds: sshTimeoutSeconds,
            authMethod: sshAuth,
            password: sshAuth === 'password' ? sshPassword : undefined,
            privateKeyFile: sshAuth === 'privateKeyFile' ? sshPrivateKeyFile : undefined,
            privateKeyText: sshAuth === 'privateKeyText' ? sshPrivateKeyText : undefined,
            passphrase: sshAuth !== 'password' && sshPassphrase ? sshPassphrase : undefined
          }
        : undefined,
      http: isHttpNative
        ? { https: httpHttps, pathPrefix: httpPathPrefix || undefined, headers: httpHeaders }
        : undefined
    };
  };

  const validateSshFields = (): string | null => {
    if (sshUnsupportedReason) return sshUnsupportedReason;
    if (!sshEnabled) return '请先启用 SSH 隧道';
    if (!sshHost.trim()) return 'SSH 主机不能为空';
    if (!sshUser.trim()) return 'SSH 用户名不能为空';
    if (!Number.isFinite(sshPort) || sshPort <= 0 || sshPort > 65535) return 'SSH 端口必须在 1 ~ 65535 之间';
    if (!Number.isFinite(sshTimeoutSeconds) || sshTimeoutSeconds <= 0 || sshTimeoutSeconds > 120) return '连接超时必须在 1 ~ 120 秒之间';
    if (sshAuth === 'password' && !sshPassword) return 'SSH 密码认证下密码不能为空';
    if (sshAuth === 'privateKeyFile' && !sshPrivateKeyFile.trim()) return 'SSH 私钥文件不能为空';
    if (sshAuth === 'privateKeyText' && !sshPrivateKeyText.trim()) return 'SSH 私钥内容不能为空';
    return null;
  };

  const validateAdvancedFields = (): string | null => {
    if (!managedAdvanced) return null;
    if (advanced.autoConnect && password && !savePassword && !(runtimeType === 'Oracle' && advanced.osAuthentication)) {
      return '启用自动连接时需要保存数据库密码，或改用操作系统验证';
    }
    if (advanced.keepAliveEnabled && (!Number.isFinite(advanced.keepAliveSeconds) || (advanced.keepAliveSeconds ?? 0) <= 0 || (advanced.keepAliveSeconds ?? 0) > 86400)) {
      return '保持连接间隔必须在 1 ~ 86400 秒之间';
    }
    if (advanced.sessionLimitEnabled && (!Number.isFinite(advanced.sessionLimit) || (advanced.sessionLimit ?? 0) <= 0 || (advanced.sessionLimit ?? 0) > 1000)) {
      return '限制连接会话必须在 1 ~ 1000 之间';
    }
    if (runtimeType === 'MySQL') {
      if (advanced.connectTimeoutEnabled && (!Number.isFinite(advanced.connectTimeoutSeconds) || (advanced.connectTimeoutSeconds ?? 0) <= 0 || (advanced.connectTimeoutSeconds ?? 0) > 3600)) {
        return '连接超时必须在 1 ~ 3600 秒之间';
      }
      if (advanced.readTimeoutEnabled && (!Number.isFinite(advanced.readTimeoutSeconds) || (advanced.readTimeoutSeconds ?? 0) <= 0 || (advanced.readTimeoutSeconds ?? 0) > 3600)) {
        return '读取超时必须在 1 ~ 3600 秒之间';
      }
      if (advanced.writeTimeoutEnabled && (!Number.isFinite(advanced.writeTimeoutSeconds) || (advanced.writeTimeoutSeconds ?? 0) <= 0 || (advanced.writeTimeoutSeconds ?? 0) > 3600)) {
        return '写入超时必须在 1 ~ 3600 秒之间';
      }
      if (advanced.socketEnabled && !advanced.socketPath?.trim()) {
        return '命名管道、套接字路径不能为空';
      }
    }
    return null;
  };

  const validateForm = (): string | null => {
    if (!dbType?.runtimeType) return `数据库类型 "${dbType?.name ?? '未知'}" 暂不支持`;
    if (!host.trim()) return isSnowflake ? 'account 标识不能为空' : '主机地址不能为空';
    if (dbType.runtimeType !== 'SQLite' && dbType.runtimeType !== 'Snowflake') {
      if (!Number.isFinite(port) || port <= 0 || port > 65535) return '端口必须在 1 ~ 65535 之间';
    }
    if (sshEnabled) {
      const sshErr = validateSshFields();
      if (sshErr) return sshErr;
    }
    const advancedErr = validateAdvancedFields();
    if (advancedErr) return advancedErr;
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

  const handleTestDb = async () => {
    const err = validateForm();
    if (err) { message.error(err); return; }
    setTestingDb(true);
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
        advanced: c.advanced,
        ssl: c.ssl,
        ssh: c.ssh,
        http: c.http
      });
      message.success(`数据库连接测试成功${sshEnabled ? '（已通过 SSH 隧道）' : ''}`);
    } catch (e: any) {
      message.error(`连接失败: ${e.message ?? e}`);
    } finally {
      setTestingDb(false);
    }
  };

  const handleTestSsh = async () => {
    const err = validateSshFields();
    if (err) { message.error(err); return; }
    setTestingSsh(true);
    try {
      const conn = buildConn(connName || `${dbType?.name ?? 'SSH'}@${host}`);
      await testSshConnection({ ssh: conn.ssh! });
      message.success('SSH 连接测试成功');
    } catch (e: any) {
      message.error(`SSH 连接失败: ${e.message ?? e}`);
    } finally {
      setTestingSsh(false);
    }
  };

  const handlePickPrivateKeyFile = async () => {
    if (!canUseNativeFileExport()) {
      message.warning('当前环境不支持系统文件选择器，请手动输入私钥文件路径');
      return;
    }
    try {
      const selected = await chooseOpenFile({
        title: '选择 SSH 私钥文件',
        filters: [
          { name: 'Private Keys', extensions: ['pem', 'key', 'ppk'] },
          { name: 'Text Files', extensions: ['txt'] }
        ]
      });
      if (selected) setSshPrivateKeyFile(selected);
    } catch (e: any) {
      message.error(`选择私钥文件失败: ${e.message ?? e}`);
    }
  };

  const handleSubmit = async () => {
    const err = validateForm();
    if (err) { message.error(err); return; }
    const safeName = (connName || `${dbType!.name}@${host}`).trim();
    if (useConnections.getState().connections.some((c) => c.name === safeName)) {
      message.error(`已存在同名连接: ${safeName}`);
      return;
    }
    setSubmitting(true);
    try {
      const newConn: ConnectionInfo = {
        ...buildConn(safeName),
        status: 'disconnected'
      };
      addConnection(newConn);
      await openConnectionStore(safeName);
      message.success(`已连接: ${safeName}`);
      onClose();
    } catch (e: any) {
      message.error(`连接失败: ${e.message ?? e}`);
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
      <Button onClick={handleTestDb} loading={testingDb}>测试数据库连接</Button>
      <span style={{ flex: 1 }} />
      <Button onClick={() => setStep('pick')}>上一步</Button>
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" onClick={handleSubmit} loading={submitting}>连接</Button>
    </Space>
  );

  return (
    <Modal
      title={
        step === 'pick' ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <ApiOutlined /> 新建连接 — 选择数据库类型
          </span>
        ) : (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => setStep('pick')} />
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
            }}>{dbType?.monogram}</div>
            新建连接 — {dbType?.name}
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
        )
      }
      open={open}
      onCancel={onClose}
      width={step === 'pick' ? 880 : 680}
      footer={step === 'pick' ? PickFooter : ConfigFooter}
      destroyOnClose
      styles={{
        body: step === 'pick' ? { height: 540, padding: '12px 16px' } : { padding: '8px 16px 0' }
      }}
    >
      {step === 'pick' ? (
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
                              {dbType.runtimeType === 'Redis' && (
                                <li>
                                  <b>Redis 凭证</b>：
                                  {dbType.vendor === 'aliyun' ? '阿里云 Redis 用户名通常留空，密码为实例密码（或 user:password 形式）。'
                                    : '腾讯云 Redis 用户名留空，密码即实例访问密码。'}
                                </li>
                              )}
                              {dbType.runtimeType === 'MongoDB' && (
                                <li>
                                  <b>MongoDB 副本集</b>：副本集 / 分片版本通常需要在主机字段填多个 host:port，由 mongo URI 拼接；
                                  如使用 Mongos 路由地址，端口默认 3717（阿里云）或 27017（腾讯云）。
                                </li>
                              )}
                            </>
                          )}
                        </ul>
                      }
                    />
                  )}

                  <Form.Item label="连接名" required>
                    <Input value={connName} onChange={(e) => setConnName(e.target.value)} />
                  </Form.Item>

                  <Form.Item
                    label={isSnowflake ? '主机 (account 标识)' : sshEnabled ? '数据库主机' : '主机'}
                    required
                    tooltip={isSnowflake ? 'Snowflake account 标识，如 myorg-myacct 或 abc12345.us-east-1（无需 https://）' : undefined}
                    extra={sshEnabled ? '数据库主机请填写 SSH 服务器可访问到的地址，连接将通过 SSH 隧道转发；通常填内网 IP、域名或 localhost。' : undefined}
                  >
                    <Input
                      value={host}
                      onChange={(e) => setHost(e.target.value)}
                      placeholder={isSnowflake ? 'myorg-myacct' : (sshEnabled ? '127.0.0.1 或内网地址' : undefined)}
                    />
                  </Form.Item>

                  <Form.Item label="端口">
                    <InputNumber
                      value={port}
                      onChange={(v) => setPort(Number(v) || 3306)}
                      style={{ width: '100%' }}
                      disabled={isSnowflake}
                    />
                  </Form.Item>

                  <Form.Item label="用户名">
                    <Input value={user} onChange={(e) => setUser(e.target.value)} />
                  </Form.Item>

                  <Form.Item label="密码">
                    <Input.Password
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={runtimeType === 'Oracle' && advanced.osAuthentication}
                      placeholder={runtimeType === 'Oracle' && advanced.osAuthentication ? '启用操作系统验证时可留空' : undefined}
                    />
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
                managedAdvanced ? (
                  <Form size="small" layout="vertical">
                    <Form.Item label="设置位置">
                      <Input
                        value={advanced.settingsLocation}
                        onChange={(e) => updateAdvanced({ settingsLocation: e.target.value })}
                        placeholder="保存该连接本地设置的备注位置（可选）"
                      />
                    </Form.Item>

                    {runtimeType === 'MySQL' && (
                      <>
                        <Form.Item label="客户端驱动程序">
                          <Select
                            value={advanced.clientDriver}
                            onChange={(value) => updateAdvanced({ clientDriver: value as AdvancedOptions['clientDriver'] })}
                            options={[{ value: 'default', label: '默认' }]}
                          />
                        </Form.Item>

                        <Form.Item label="客户端字符集">
                          <Select
                            value={advanced.clientCharset}
                            onChange={(value) => updateAdvanced({ clientCharset: value })}
                            options={MYSQL_CHARSET_OPTIONS.map((value) => ({ value, label: value === 'auto' ? '自动' : value }))}
                          />
                        </Form.Item>

                        <Form.Item label="保持连接间隔">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.keepAliveEnabled} onChange={(checked) => updateAdvanced({ keepAliveEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={86400}
                              value={advanced.keepAliveSeconds}
                              onChange={(value) => updateAdvanced({ keepAliveSeconds: Number(value) || 240 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.keepAliveEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="连接超时">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.connectTimeoutEnabled} onChange={(checked) => updateAdvanced({ connectTimeoutEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={3600}
                              value={advanced.connectTimeoutSeconds}
                              onChange={(value) => updateAdvanced({ connectTimeoutSeconds: Number(value) || 30 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.connectTimeoutEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="读取超时">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.readTimeoutEnabled} onChange={(checked) => updateAdvanced({ readTimeoutEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={3600}
                              value={advanced.readTimeoutSeconds}
                              onChange={(value) => updateAdvanced({ readTimeoutSeconds: Number(value) || 30 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.readTimeoutEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="写入超时">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.writeTimeoutEnabled} onChange={(checked) => updateAdvanced({ writeTimeoutEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={3600}
                              value={advanced.writeTimeoutSeconds}
                              onChange={(value) => updateAdvanced({ writeTimeoutSeconds: Number(value) || 30 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.writeTimeoutEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="使用压缩" valuePropName="checked">
                          <Switch checked={advanced.compress} onChange={(checked) => updateAdvanced({ compress: checked })} />
                        </Form.Item>

                        <Form.Item label="自动连接" valuePropName="checked">
                          <Switch checked={advanced.autoConnect} onChange={(checked) => updateAdvanced({ autoConnect: checked })} />
                        </Form.Item>

                        <Form.Item label="使用命名管道、套接字">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.socketEnabled} onChange={(checked) => updateAdvanced({ socketEnabled: checked })} />
                            <Input
                              value={advanced.socketPath}
                              onChange={(e) => updateAdvanced({ socketPath: e.target.value })}
                              placeholder="例如 /tmp/mysql.sock 或命名管道路径"
                              disabled={!advanced.socketEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="限制连接会话">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.sessionLimitEnabled} onChange={(checked) => updateAdvanced({ sessionLimitEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={1000}
                              value={advanced.sessionLimit}
                              onChange={(value) => updateAdvanced({ sessionLimit: Number(value) || 10 })}
                              style={{ width: '100%' }}
                              disabled={!advanced.sessionLimitEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="兼容性">
                          <Select
                            value={advanced.compatibilityMode}
                            onChange={(value) => updateAdvanced({ compatibilityMode: value as AdvancedOptions['compatibilityMode'] })}
                            options={[{ value: 'default', label: '默认' }]}
                          />
                        </Form.Item>
                      </>
                    )}

                    {runtimeType === 'PostgreSQL' && (
                      <>
                        <Form.Item label="客户端字符集">
                          <Select
                            value={advanced.clientCharset}
                            onChange={(value) => updateAdvanced({ clientCharset: value })}
                            options={POSTGRES_CHARSET_OPTIONS.map((value) => ({ value, label: value === 'auto' ? '自动' : value }))}
                          />
                        </Form.Item>

                        <Form.Item label="保持连接间隔">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.keepAliveEnabled} onChange={(checked) => updateAdvanced({ keepAliveEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={86400}
                              value={advanced.keepAliveSeconds}
                              onChange={(value) => updateAdvanced({ keepAliveSeconds: Number(value) || 240 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.keepAliveEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="自动连接" valuePropName="checked">
                          <Switch checked={advanced.autoConnect} onChange={(checked) => updateAdvanced({ autoConnect: checked })} />
                        </Form.Item>

                        <Form.Item label="限制连接会话">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.sessionLimitEnabled} onChange={(checked) => updateAdvanced({ sessionLimitEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={1000}
                              value={advanced.sessionLimit}
                              onChange={(value) => updateAdvanced({ sessionLimit: Number(value) || 10 })}
                              style={{ width: '100%' }}
                              disabled={!advanced.sessionLimitEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>
                      </>
                    )}

                    {runtimeType === 'Oracle' && (
                      <>
                        <Form.Item label="角色">
                          <Select
                            value={advanced.role}
                            onChange={(value) => updateAdvanced({ role: value as AdvancedOptions['role'] })}
                            options={[
                              { value: 'default', label: 'Default' },
                              { value: 'SYSDBA', label: 'SYSDBA' },
                              { value: 'SYSOPER', label: 'SYSOPER' },
                              { value: 'SYSASM', label: 'SYSASM' },
                              { value: 'SYSBACKUP', label: 'SYSBACKUP' },
                              { value: 'SYSDG', label: 'SYSDG' },
                              { value: 'SYSKM', label: 'SYSKM' },
                              { value: 'SYSRAC', label: 'SYSRAC' }
                            ]}
                          />
                        </Form.Item>

                        <Form.Item label="客户端字符集">
                          <Select
                            value={advanced.clientCharset}
                            onChange={(value) => updateAdvanced({ clientCharset: value })}
                            options={ORACLE_CHARSET_OPTIONS.map((value) => ({ value, label: value === 'auto' ? '自动' : value }))}
                          />
                        </Form.Item>

                        <Form.Item label="保持连接间隔">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.keepAliveEnabled} onChange={(checked) => updateAdvanced({ keepAliveEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={86400}
                              value={advanced.keepAliveSeconds}
                              onChange={(value) => updateAdvanced({ keepAliveSeconds: Number(value) || 240 })}
                              style={{ width: '100%' }}
                              addonAfter="秒"
                              disabled={!advanced.keepAliveEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Form.Item label="操作系统验证" valuePropName="checked">
                          <Switch checked={advanced.osAuthentication} onChange={(checked) => updateAdvanced({ osAuthentication: checked })} />
                        </Form.Item>

                        <Form.Item label="自动连接" valuePropName="checked">
                          <Switch checked={advanced.autoConnect} onChange={(checked) => updateAdvanced({ autoConnect: checked })} />
                        </Form.Item>

                        <Form.Item label="限制连接会话">
                          <Space.Compact style={{ width: '100%' }}>
                            <Switch checked={advanced.sessionLimitEnabled} onChange={(checked) => updateAdvanced({ sessionLimitEnabled: checked })} />
                            <InputNumber
                              min={1}
                              max={1000}
                              value={advanced.sessionLimit}
                              onChange={(value) => updateAdvanced({ sessionLimit: Number(value) || 10 })}
                              style={{ width: '100%' }}
                              disabled={!advanced.sessionLimitEnabled}
                            />
                          </Space.Compact>
                        </Form.Item>

                        <Alert
                          type="info"
                          showIcon
                          message="Oracle 高级连接"
                          description="角色、操作系统验证、连接池会话上限和连接 ping 间隔会直接用于 Oracle 驱动。当前驱动只支持自动/AL32UTF8 客户端字符集；启用操作系统验证时需要 Oracle Thick 模式和本地 Oracle Client。"
                        />
                      </>
                    )}
                  </Form>
                ) : (
                  <Form size="small" layout="vertical">
                    <Alert
                      type="info"
                      showIcon
                      message="当前数据库类型暂无专属高级选项"
                      description="此页仅为 MySQL、PostgreSQL 和 Oracle 提供单独的高级连接参数。"
                    />
                  </Form>
                )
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
                  {sshUnsupportedReason && (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginBottom: 12 }}
                      message={sshUnsupportedReason}
                    />
                  )}

                  <Form.Item label="启用 SSH 隧道" valuePropName="checked">
                    <Switch checked={sshEnabled} onChange={setSshEnabled} disabled={!!sshUnsupportedReason} />
                  </Form.Item>

                  <Form.Item label="SSH 主机" required={sshEnabled}>
                    <Input value={sshHost} onChange={(e) => setSshHost(e.target.value)} disabled={!sshEnabled} />
                  </Form.Item>

                  <Form.Item label="SSH 端口">
                    <InputNumber
                      value={sshPort}
                      onChange={(v) => setSshPort(Number(v) || 22)}
                      style={{ width: '100%' }}
                      disabled={!sshEnabled}
                    />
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

                  {sshAuth === 'password' ? (
                    <Form.Item label="SSH 密码" required={sshEnabled}>
                      <Input.Password value={sshPassword} onChange={(e) => setSshPassword(e.target.value)} disabled={!sshEnabled} />
                    </Form.Item>
                  ) : (
                    <>
                      {sshAuth === 'privateKeyFile' ? (
                        <Form.Item label="私钥文件" required={sshEnabled}>
                          <Space.Compact style={{ width: '100%' }}>
                            <Input
                              value={sshPrivateKeyFile}
                              onChange={(e) => setSshPrivateKeyFile(e.target.value)}
                              placeholder="选择或输入本地私钥文件路径"
                              disabled={!sshEnabled}
                            />
                            <Button
                              icon={<FolderOpenOutlined />}
                              onClick={handlePickPrivateKeyFile}
                              disabled={!sshEnabled}
                            >
                              选择
                            </Button>
                          </Space.Compact>
                        </Form.Item>
                      ) : (
                        <Form.Item label="私钥文本" required={sshEnabled}>
                          <Input.TextArea
                            value={sshPrivateKeyText}
                            onChange={(e) => setSshPrivateKeyText(e.target.value)}
                            placeholder="粘贴 PEM / OpenSSH / PPK 私钥内容"
                            rows={6}
                            disabled={!sshEnabled}
                          />
                        </Form.Item>
                      )}

                      <Form.Item label="私钥口令">
                        <Input.Password
                          value={sshPassphrase}
                          onChange={(e) => setSshPassphrase(e.target.value)}
                          placeholder="加密私钥才需要"
                          disabled={!sshEnabled}
                        />
                      </Form.Item>
                    </>
                  )}

                  <Form.Item label="连接超时（秒）">
                    <InputNumber
                      min={1}
                      max={120}
                      value={sshTimeoutSeconds}
                      onChange={(v) => setSshTimeoutSeconds(Number(v) || 10)}
                      style={{ width: '100%' }}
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
                      ? '主进程会先建立 SSH 会话，再把数据库流量转发到 127.0.0.1 的随机本地端口。数据库连接关闭或 SSH 意外断开时，会同步关闭对应连接并通知你。'
                      : '启用后，数据库连接与测试连接都会自动通过 SSH 隧道完成，无需额外操作。'}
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
