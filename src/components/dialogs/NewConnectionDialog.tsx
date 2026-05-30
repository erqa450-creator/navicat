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
import { ArrowLeftOutlined, ApiOutlined } from '@ant-design/icons';
import DbTypePicker from './DbTypePicker';
import { findDbType, isPickable, RuntimeType } from '../../data/dbTypes';
import { useConnections, ConnectionInfo } from '../../store/connections';
import { testConnection } from '../../services/dbService';

interface Props { open: boolean; onClose: () => void; }

type Step = 'pick' | 'config';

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
  const [testing, setTesting] = useState(false);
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
  const [sshAuth, setSshAuth] = useState<'password' | 'key'>('password');
  const [sshPassword, setSshPassword] = useState('');
  const [sshKey, setSshKey] = useState('');
  const [sshPassphrase, setSshPassphrase] = useState('');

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
      // 重置高级
      setSslEnabled(false); setSslKey(''); setSslCert(''); setSslCa(''); setSslReject(true); setSslServername('');
      setSshEnabled(false); setSshHost(''); setSshPort(22); setSshUser(''); setSshAuth('password'); setSshPassword(''); setSshKey(''); setSshPassphrase('');
      setHttpHttps(false); setHttpPathPrefix(''); setHttpHeadersJson('');
    }
  }, [open]);

  const dbType = findDbType(typeKey);
  const isHttpNative = dbType?.runtimeType === 'ClickHouse' || dbType?.runtimeType === 'Elasticsearch' || dbType?.runtimeType === 'Snowflake';
  const isSnowflake = dbType?.runtimeType === 'Snowflake';

  // 切换数据库类型时重置端口和默认连接名
  useEffect(() => {
    if (dbType) {
      setPort(dbType.defaultPort || 3306);
    }
  }, [dbType]);

  // 默认连接名跟随类型 + 主机
  useEffect(() => {
    if (dbType && !connName) {
      setConnName(`${dbType.name}@${host}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbType, host]);

  /** 把表单字段拼成 ConnectionInfo 形态 */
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
      host, port, user,
      password: savePassword ? password : '',
      database: database || undefined,
      ssl: sslEnabled
        ? { enabled: true, key: sslKey || undefined, cert: sslCert || undefined, ca: sslCa || undefined, rejectUnauthorized: sslReject, servername: sslServername || undefined }
        : undefined,
      ssh: sshEnabled
        ? {
            enabled: true,
            host: sshHost, port: sshPort, user: sshUser,
            authMethod: sshAuth,
            password: sshAuth === 'password' ? sshPassword : undefined,
            privateKey: sshAuth === 'key' ? sshKey : undefined,
            passphrase: sshAuth === 'key' && sshPassphrase ? sshPassphrase : undefined
          }
        : undefined,
      http: isHttpNative
        ? { https: httpHttps, pathPrefix: httpPathPrefix || undefined, headers: httpHeaders }
        : undefined
    };
  };

  /**
   * 表单级校验，返回错误信息或 null。
   * 提交 / 测试前都要先过一遍，避免无效数据流到主进程。
   */
  const validateForm = (): string | null => {
    if (!dbType?.runtimeType) return `数据库类型 "${dbType?.name ?? '未知'}" 暂不支持`;
    if (!host.trim()) return '主机地址不能为空';
    // SQLite 例外：用 host 字段当做文件路径
    // Snowflake 例外：host 是 account 标识，端口固定 443，不需要校验端口
    if (dbType.runtimeType !== 'SQLite' && dbType.runtimeType !== 'Snowflake') {
      if (!Number.isFinite(port) || port <= 0 || port > 65535) return '端口必须在 1 ~ 65535 之间';
    }
    if (sshEnabled) {
      if (dbType.runtimeType === 'SQLite') return 'SQLite 不支持 SSH 隧道';
      if (dbType.runtimeType === 'Snowflake') return 'Snowflake 走 HTTPS 到云端，无需 SSH 隧道';
      if (!sshHost.trim()) return 'SSH 主机不能为空';
      if (!sshUser.trim()) return 'SSH 用户名不能为空';
      if (!Number.isFinite(sshPort) || sshPort <= 0 || sshPort > 65535) return 'SSH 端口必须在 1 ~ 65535 之间';
      if (sshAuth === 'password' && !sshPassword) return 'SSH 密码认证下密码不能为空';
      if (sshAuth === 'key' && !sshKey.trim()) return 'SSH 私钥认证下私钥不能为空（PEM 内容或文件路径）';
    }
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
      // testConnection 也走 SSL/SSH/HTTP，主进程负责按需建立隧道
      await testConnection({
        name: c.name,
        type: c.type,
        host: c.host, port: c.port,
        user: c.user, password: password,
        database: c.database,
        ssl: c.ssl, ssh: c.ssh, http: c.http
      });
      message.success('连接测试成功' + (sshEnabled ? '（已通过 SSH 隧道）' : ''));
    } catch (e: any) {
      message.error(`连接失败: ${e.message ?? e}`);
    } finally {
      setTesting(false);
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
    <Space>
      <Button onClick={handleTest} loading={testing}>测试连接</Button>
      <span style={{ flex: 1 }} />
      <Button onClick={() => setStep('pick')}>上一步</Button>
      <Button onClick={onClose}>取消</Button>
      <Button type="primary" onClick={handleSubmit} loading={submitting}>确定</Button>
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
              width: 22, height: 22, borderRadius: 4,
              background: dbType?.color, color: '#fff',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 11, fontWeight: 600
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
      width={step === 'pick' ? 880 : 640}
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
              key: 'general', label: '常规',
              children: (
                <Form layout="vertical" size="small">
                  {/* 云厂商提醒：阿里云 / 腾讯云 / AWS / Azure 等卡片选中时给出针对性的提示 */}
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
                  <Form.Item label={isSnowflake ? '主机 (account 标识)' : '主机'} required tooltip={isSnowflake ? 'Snowflake account 标识，如 myorg-myacct 或 abc12345.us-east-1（无需 https://）' : undefined}>
                    <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={isSnowflake ? 'myorg-myacct' : undefined} />
                  </Form.Item>
                  <Form.Item label="端口">
                    <InputNumber value={port} onChange={(v) => setPort(Number(v) || 3306)} style={{ width: '100%' }} disabled={isSnowflake} />
                  </Form.Item>
                  <Form.Item label="用户名">
                    <Input value={user} onChange={(e) => setUser(e.target.value)} />
                  </Form.Item>
                  <Form.Item label="密码">
                    <Input.Password value={password} onChange={(e) => setPassword(e.target.value)} />
                  </Form.Item>
                  <Form.Item label={isSnowflake ? '默认数据库 (DB 或 DB.SCHEMA)' : '默认数据库 / Schema (可选)'}>
                    <Input value={database} onChange={(e) => setDatabase(e.target.value)} placeholder={isSnowflake ? 'MYDB 或 MYDB.PUBLIC' : (dbType?.runtimeType === 'Oracle' ? '例如 XEPDB1 或 :ORCL（SID）' : undefined)} />
                  </Form.Item>
                  <Form.Item label="保存密码" valuePropName="checked">
                    <Switch checked={savePassword} onChange={setSavePassword} />
                  </Form.Item>
                </Form>
              )
            },
            {
              key: 'advanced', label: '高级',
              children: (
                <Form size="small" layout="vertical">
                  <Alert
                    type="info" showIcon
                    message="高级选项位置"
                    description={
                      <span>
                        编码 / 时区 / 保持连接间隔等驱动级选项已迁移到「偏好设置」与连接默认值。
                        如需为特定连接覆盖，请在 SQL 编辑器内用 <code>SET</code> / <code>ALTER SESSION</code> 等语句执行。
                      </span>
                    }
                  />
                </Form>
              )
            },
            {
              key: 'ssl', label: 'SSL',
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
                    type="info" showIcon
                    message="SSL 已生效"
                    description="MySQL/MariaDB、PostgreSQL、SQL Server、MongoDB、Redis、ClickHouse、Cassandra、Elasticsearch、Snowflake 都已支持 TLS 加密连接。SQLite 不需要 SSL。"
                    style={{ marginTop: 8 }}
                  />
                </Form>
              )
            },
            {
              key: 'ssh', label: 'SSH',
              children: (
                <Form size="small" layout="vertical">
                  <Form.Item label="启用 SSH 通道" valuePropName="checked">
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
                    <Select size="small" value={sshAuth} onChange={(v) => setSshAuth(v as any)} disabled={!sshEnabled}
                      options={[{ value: 'password', label: '密码' }, { value: 'key', label: '私钥文件' }]} />
                  </Form.Item>
                  {sshAuth === 'password' ? (
                    <Form.Item label="SSH 密码" required={sshEnabled}>
                      <Input.Password value={sshPassword} onChange={(e) => setSshPassword(e.target.value)} disabled={!sshEnabled} />
                    </Form.Item>
                  ) : (
                    <>
                      <Form.Item label="SSH 私钥" tooltip="可填 PEM 内容或私钥文件路径" required={sshEnabled}>
                        <Input value={sshKey} onChange={(e) => setSshKey(e.target.value)} placeholder="PEM 内容或文件路径" disabled={!sshEnabled} />
                      </Form.Item>
                      <Form.Item label="私钥口令">
                        <Input.Password value={sshPassphrase} onChange={(e) => setSshPassphrase(e.target.value)} placeholder="加密私钥才需要" disabled={!sshEnabled} />
                      </Form.Item>
                    </>
                  )}
                  <Alert
                    type="success" showIcon
                    message="SSH 隧道已生效"
                    description="主进程会建立 SSH 隧道（ssh2 模块），并把数据库流量转发到本地随机端口。关闭连接时自动拆除隧道。"
                    style={{ marginTop: 8 }}
                  />
                </Form>
              )
            },
            ...(isHttpNative ? [{
              key: 'http', label: 'HTTP',
              children: (
                <Form size="small" layout="vertical">
                  <Form.Item label="使用 HTTPS" valuePropName="checked" tooltip="ClickHouse / Elasticsearch 启用 TLS 时勾选；Snowflake 始终使用 HTTPS">
                    <Switch checked={httpHttps} onChange={setHttpHttps} />
                  </Form.Item>
                  <Form.Item label="路径前缀" tooltip="使用反向代理时填写，如 /chproxy 或 /es；Snowflake 在此填完整 accessUrl（含 https://）可覆盖默认 endpoint">
                    <Input value={httpPathPrefix} onChange={(e) => setHttpPathPrefix(e.target.value)} placeholder={isSnowflake ? 'https://myorg-myacct.privatelink.snowflakecomputing.com' : '/clickhouse'} />
                  </Form.Item>
                  <Form.Item label="自定义 HTTP 头" tooltip={isSnowflake ? 'JSON 格式；Snowflake 专用键: warehouse / role / schema / authenticator / token，会自动转换成连接选项' : 'JSON 格式，如 {"X-Auth-Token":"..."}'}>
                    <Input.TextArea
                      value={httpHeadersJson} onChange={(e) => setHttpHeadersJson(e.target.value)}
                      placeholder={isSnowflake ? '{"warehouse":"COMPUTE_WH","role":"SYSADMIN","schema":"PUBLIC"}' : '{"X-Auth-Token":"abc"}'} rows={3}
                    />
                  </Form.Item>
                  <Alert
                    type="info" showIcon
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
