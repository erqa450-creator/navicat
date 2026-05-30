import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Form, Input, Select, Button, message, Space, Alert } from 'antd';
import { alterDatabase } from '../../services/dbService';
import { useConnections } from '../../store/connections';
import { isMongoLike, isNoSqlType, supportsCharset, databaseTerm } from '../../utils/dbCapability';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
  database?: string;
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

const EditDatabaseDialog: React.FC<Props> = ({ open, onClose, connection, database }) => {
  const [charset, setCharset] = useState('utf8mb4');
  const [collation, setCollation] = useState('utf8mb4_general_ci');
  const [submitting, setSubmitting] = useState(false);
  const connType = useConnections((s) => connection ? s.connections.find((c) => c.name === connection)?.type : undefined);

  const canShowCharset = useMemo(() => supportsCharset(connType as any), [connType]);
  const isMongo = isMongoLike(connType as any);
  const isNoSQL = isNoSqlType(connType as any);
  const term = databaseTerm(connType as any);

  useEffect(() => {
    if (open) {
      setCharset('utf8mb4');
      setCollation('utf8mb4_general_ci');
    }
  }, [open]);

  useEffect(() => {
    const list = COLLATIONS_BY_CHARSET[charset] ?? [];
    if (!list.includes(collation)) setCollation(list[0] ?? '');
  }, [charset]); // eslint-disable-line

  const submit = async () => {
    if (!connection || !database) { message.error(`未指定${term}`); return; }
    if (!canShowCharset) {
      message.info(`${connType} 不支持库级字符集修改`);
      return;
    }
    setSubmitting(true);
    try {
      await alterDatabase(connection, database, charset, collation);
      message.success(`${term} ${database} 已更新`);
      onClose();
    } catch (e: any) {
      message.error(`修改失败: ${e.message ?? e}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open} onCancel={onClose}
      title={`编辑${term} - ${database ?? ''}`}
      width={520}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          {canShowCharset && (
            <Button type="primary" loading={submitting} onClick={submit}>保存</Button>
          )}
        </Space>
      }
    >
      <Form layout="vertical" size="small">
        <Form.Item label={`${term}名`}>
          <Input value={database} disabled />
        </Form.Item>
        {canShowCharset ? (
          <>
            <Form.Item label="字符集">
              <Select value={charset} onChange={setCharset} options={CHARSETS.map((c) => ({ value: c }))} />
            </Form.Item>
            <Form.Item label="排序规则">
              <Select value={collation} onChange={setCollation}
                options={(COLLATIONS_BY_CHARSET[charset] ?? []).map((c) => ({ value: c }))} />
            </Form.Item>
          </>
        ) : (
          <Alert
            type="info" showIcon
            message={isMongo
              ? 'MongoDB 没有库级配置可修改'
              : isNoSQL
                ? `${connType} 是键值 / 文档型数据库，无库级 SQL 配置`
                : `${connType} 不支持库级字符集`}
            description={
              isMongo
                ? '可以通过：① 创建集合时设置 capped / timeseries / validator；② 通过 db.runCommand({ collMod }) 修改校验器；③ 在用户管理中授予角色。这些入口在主面板内分别提供。'
                : '请通过 SQL 编辑器手动修改对象级配置。'
            }
          />
        )}
      </Form>
    </Modal>
  );
};

export default EditDatabaseDialog;
