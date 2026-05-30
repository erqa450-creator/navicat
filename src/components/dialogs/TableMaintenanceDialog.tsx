import React, { useMemo, useState } from 'react';
import { Modal, Radio, Button, Space, message, Spin, Alert } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { maintainTable } from '../../services/dbService';
import { useConnections } from '../../store/connections';
import { isMongoLike, tableTerm } from '../../utils/dbCapability';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
  database?: string;
  table?: string;
}

const TableMaintenanceDialog: React.FC<Props> = ({ open, onClose, connection, database, table }) => {
  const [op, setOp] = useState<'analyze' | 'optimize' | 'check' | 'repair'>('analyze');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connType = useConnections((s) => connection ? s.connections.find((c) => c.name === connection)?.type : undefined);
  const isMongo = isMongoLike(connType as any);
  const term = tableTerm(connType as any);

  const run = async () => {
    if (!connection || !database || !table) return;
    setRunning(true); setOutput(null); setError(null);
    try {
      const out = await maintainTable(connection, database, table, op);
      setOutput(out);
      message.success(`${op} 完成`);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setRunning(false);
    }
  };

  const ops = useMemo(() => {
    if (isMongo) {
      return [
        { value: 'analyze' as const, label: '统计 (collStats)', desc: '执行 db.runCommand({ collStats }) — 列出大小、对齐、索引耗用等' },
        { value: 'optimize' as const, label: '紧致 (compact)', desc: '回收空间；仅 standalone 副本可用，副本集需在 secondary 上手动执行' },
        { value: 'check' as const, label: '校验 (validate)', desc: '执行 db.runCommand({ validate }) — 检查文档与索引一致性' },
        { value: 'repair' as const, label: '重建索引 (reIndex)', desc: '丢弃并重建集合上所有索引' }
      ];
    }
    return [
      { value: 'analyze' as const, label: 'ANALYZE', desc: '更新表的统计信息（推荐定期执行）' },
      { value: 'optimize' as const, label: 'OPTIMIZE', desc: '重整表存储，回收空间（MySQL：OPTIMIZE TABLE；PG：VACUUM ANALYZE）' },
      { value: 'check' as const, label: 'CHECK', desc: '检查表完整性' },
      { value: 'repair' as const, label: 'REPAIR', desc: '修复损坏的表（仅 MyISAM）' }
    ];
  }, [isMongo]);

  return (
    <Modal
      open={open} onCancel={onClose}
      title={`${term}维护 - ${database}.${table}`}
      width={620}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button type="primary" loading={running} onClick={run}>执行</Button>
        </Space>
      }
    >
      <Radio.Group value={op} onChange={(e) => setOp(e.target.value)}>
        <Space direction="vertical">
          {ops.map((o) => (
            <Radio key={o.value} value={o.value}>
              <strong>{o.label}</strong> · <span style={{ color: '#888' }}>{o.desc}</span>
            </Radio>
          ))}
        </Space>
      </Radio.Group>

      {isMongo && (
        <Alert
          style={{ marginTop: 12 }}
          type="info" showIcon
          message="MongoDB 维护操作"
          description="MongoDB 没有 SQL 风格的 ANALYZE / OPTIMIZE，这里把通用维护按钮映射到对应的 mongosh 命令。"
        />
      )}

      <Spin spinning={running} indicator={<LoadingOutlined spin />}>
        {output !== null && (
          <pre style={{
            marginTop: 12, padding: 12,
            background: '#1e1e1e', color: '#e6e9ef',
            fontFamily: 'Consolas, monospace', fontSize: 11.5,
            borderRadius: 4, maxHeight: 240, overflow: 'auto'
          }}>{output || '(无输出)'}</pre>
        )}
        {error && <Alert style={{ marginTop: 12 }} type="error" message={error} />}
      </Spin>
    </Modal>
  );
};

export default TableMaintenanceDialog;
