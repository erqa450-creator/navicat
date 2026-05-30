import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Form, Input, Select, Button, message, Space, Alert } from 'antd';
import { createDatabase } from '../../services/dbService';
import { useConnections } from '../../store/connections';
import { isMongoLike, isNoSqlType, supportsCharset, databaseTerm } from '../../utils/dbCapability';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
}

const CHARSETS = ['utf8mb4', 'utf8', 'gbk', 'gb18030', 'latin1', 'ascii'];
const COLLATIONS_BY_CHARSET: Record<string, string[]> = {
  utf8mb4: ['utf8mb4_general_ci', 'utf8mb4_unicode_ci', 'utf8mb4_bin', 'utf8mb4_0900_ai_ci'],
  utf8: ['utf8_general_ci', 'utf8_unicode_ci', 'utf8_bin'],
  gbk: ['gbk_chinese_ci', 'gbk_bin'],
  gb18030: ['gb18030_chinese_ci', 'gb18030_bin'],
  latin1: ['latin1_swedish_ci', 'latin1_bin'],
  ascii: ['ascii_general_ci', 'ascii_bin']
};

const NewDatabaseDialog: React.FC<Props> = ({ open, onClose, connection }) => {
  const [name, setName] = useState('');
  const [charset, setCharset] = useState('utf8mb4');
  const [collation, setCollation] = useState('utf8mb4_general_ci');
  const [submitting, setSubmitting] = useState(false);
  const refreshConnection = useConnections((s) => s.refreshConnection);
  const connType = useConnections((s) => connection ? s.connections.find((c) => c.name === connection)?.type : undefined);

  const canShowCharset = useMemo(() => supportsCharset(connType as any), [connType]);
  const isMongo = isMongoLike(connType as any);
  const isNoSQL = isNoSqlType(connType as any);
  const term = databaseTerm(connType as any);

  useEffect(() => {
    if (open) {
      setName(''); setCharset('utf8mb4'); setCollation('utf8mb4_general_ci');
    }
  }, [open]);

  useEffect(() => {
    const list = COLLATIONS_BY_CHARSET[charset] ?? [];
    if (!list.includes(collation)) setCollation(list[0] ?? '');
  }, [charset]); // eslint-disable-line

  const submit = async () => {
    if (!connection) { message.error('未指定连接'); return; }
    if (!name.trim()) { message.error(`请输入${term}名`); return; }
    setSubmitting(true);
    try {
      // 不支持字符集的方言（含 MongoDB）传空字符串，主进程会忽略
      const cs = canShowCharset ? charset : undefined;
      const co = canShowCharset ? collation : undefined;
      await createDatabase(connection, name.trim(), cs, co);
      message.success(`${term} ${name} 已创建`);
      // 刷新该连接的数据库列表
      await refreshConnection(connection);
      onClose();
    } catch (e: any) {
      message.error(`创建失败: ${e.message ?? e}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={`新建${term}${connection ? ` @ ${connection}` : ''}`}
      width={520}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={submitting} onClick={submit}>确定</Button>
        </Space>
      }
    >
      <Form layout="vertical" size="small">
        <Form.Item label={`${term}名`} required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={isMongo ? '例如 my_database' : '例如 my_database'} autoFocus />
        </Form.Item>
        {canShowCharset && (
          <>
            <Form.Item label="字符集">
              <Select value={charset} onChange={setCharset} options={CHARSETS.map((c) => ({ value: c }))} />
            </Form.Item>
            <Form.Item label="排序规则">
              <Select
                value={collation}
                onChange={setCollation}
                options={(COLLATIONS_BY_CHARSET[charset] ?? []).map((c) => ({ value: c }))}
              />
            </Form.Item>
          </>
        )}
        {isMongo && (
          <Alert
            type="info" showIcon
            message="MongoDB 没有字符集 / 排序规则的库级配置"
            description={
              <span>
                所有 MongoDB 数据库统一使用 UTF-8。新建后会先创建一个临时占位集合 <code>__navicat_init__</code>（随后立即删除），
                以便 MongoDB 真正物化该库；之后即可在其下新建集合。
              </span>
            }
          />
        )}
        {!canShowCharset && !isMongo && (
          <Alert
            type="info" showIcon
            message={`${connType ?? '当前'} 不支持库级字符集设置`}
            description={isNoSQL ? '该数据库使用键值 / 文档结构，无 SQL 字符集概念。' : '该数据库不区分库级字符集；表 / 列级别可单独设置。'}
          />
        )}
      </Form>
    </Modal>
  );
};

export default NewDatabaseDialog;
