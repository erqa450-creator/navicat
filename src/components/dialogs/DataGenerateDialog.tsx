import React, { useEffect, useState } from 'react';
import { Modal, Table, Input, Select, Button, Space, message, InputNumber, Spin, Alert } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { getTableColumns, bulkInsert, RemoteColumn } from '../../services/dbService';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
  database?: string;
  table?: string;
}

type GenStrategy = 'sequence' | 'random_int' | 'random_float' | 'random_string' | 'random_email' | 'random_name' | 'random_phone' | 'random_date' | 'fixed' | 'null';

interface FieldSpec {
  name: string;
  type: string;
  strategy: GenStrategy;
  fixedValue?: string;
  prefix?: string;
}

const STRATEGIES: { v: GenStrategy; label: string }[] = [
  { v: 'sequence', label: '序列 (1, 2, 3...)' },
  { v: 'random_int', label: '随机整数' },
  { v: 'random_float', label: '随机小数' },
  { v: 'random_string', label: '随机字符串' },
  { v: 'random_email', label: '随机邮箱' },
  { v: 'random_name', label: '随机姓名' },
  { v: 'random_phone', label: '随机手机号' },
  { v: 'random_date', label: '随机日期' },
  { v: 'fixed', label: '固定值' },
  { v: 'null', label: 'NULL' }
];

const NAMES = ['张三', '李四', '王五', '赵六', '孙七', '周八', '吴九', '郑十', '陈一', '林二', 'Alice', 'Bob', 'Charlie', 'David', 'Eve'];

function genValue(spec: FieldSpec, i: number): unknown {
  switch (spec.strategy) {
    case 'sequence': return i + 1;
    case 'random_int': return Math.floor(Math.random() * 10000);
    case 'random_float': return Number((Math.random() * 1000).toFixed(2));
    case 'random_string': return (spec.prefix ?? 'str_') + Math.random().toString(36).slice(2, 10);
    case 'random_email': return `${Math.random().toString(36).slice(2, 8)}@example.com`;
    case 'random_name': return NAMES[Math.floor(Math.random() * NAMES.length)];
    case 'random_phone': return `1${30 + Math.floor(Math.random() * 60)}${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    case 'random_date': {
      const d = new Date(2020 + Math.floor(Math.random() * 6), Math.floor(Math.random() * 12), 1 + Math.floor(Math.random() * 28));
      return d.toISOString().slice(0, 10);
    }
    case 'fixed': return spec.fixedValue ?? '';
    case 'null': return null;
  }
}

function defaultStrategy(type: string): GenStrategy {
  const t = type.toLowerCase();
  if (/int|bigint/.test(t)) return 'random_int';
  if (/decimal|float|double/.test(t)) return 'random_float';
  if (/datetime|timestamp|date|time/.test(t)) return 'random_date';
  return 'random_string';
}

const DataGenerateDialog: React.FC<Props> = ({ open, onClose, connection, database, table }) => {
  const [columns, setColumns] = useState<RemoteColumn[]>([]);
  const [specs, setSpecs] = useState<FieldSpec[]>([]);
  const [count, setCount] = useState(100);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!open || !connection || !database || !table) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const cols = await getTableColumns(connection, database, table);
        if (cancelled) return;
        setColumns(cols);
        // 默认跳过自增主键（让 DB 自己生成）
        setSpecs(
          cols
            .filter((c) => !(c.pk && /int/.test(c.type.toLowerCase()))) // 自增主键不填
            .map((c) => ({
              name: c.name,
              type: c.type,
              strategy: defaultStrategy(c.type)
            }))
        );
      } catch (e: any) {
        message.error(`加载列失败: ${e.message ?? e}`);
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [open, connection, database, table]);

  const updateSpec = (idx: number, patch: Partial<FieldSpec>) => {
    setSpecs((cur) => cur.map((s, i) => i === idx ? { ...s, ...patch } : s));
  };

  const run = async () => {
    if (!connection || !database || !table) return;
    if (specs.length === 0) { message.error('没有可填充的字段'); return; }
    setRunning(true);
    try {
      const rows = Array.from({ length: count }).map((_, i) => {
        const r: Record<string, unknown> = {};
        for (const s of specs) r[s.name] = genValue(s, i);
        return r;
      });
      const cols = specs.map((s) => s.name);
      const result = await bulkInsert(connection, database, table, cols, rows, 'append');
      message.success(`成功插入 ${result.affectedRows} 行`);
      onClose();
    } catch (e: any) {
      message.error(`生成失败: ${e.message ?? e}`);
    } finally { setRunning(false); }
  };

  return (
    <Modal
      open={open} onCancel={onClose}
      title={`数据生成 - ${database}.${table}`}
      width={780}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={running} onClick={run}>生成 {count} 行</Button>
        </Space>
      }
    >
      <Alert
        type="info"
        message="为每个字段选择生成策略，然后点击「生成」批量插入测试数据"
        style={{ marginBottom: 12 }}
      />
      <Space style={{ marginBottom: 12 }}>
        <span>生成行数:</span>
        <InputNumber value={count} onChange={(v) => setCount(Number(v) || 100)} min={1} max={100000} />
      </Space>

      <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
        <Table
          size="small" bordered pagination={false} sticky
          scroll={{ y: 360 }}
          columns={[
            { title: '字段', dataIndex: 'name', width: 180 },
            { title: '类型', dataIndex: 'type', width: 130, render: (v) => <span style={{ fontFamily: 'Consolas, monospace', color: 'var(--nv-brand)' }}>{v}</span> },
            {
              title: '策略', dataIndex: 'strategy', width: 200,
              render: (v, _, i) => (
                <Select size="small" style={{ width: '100%' }} value={v}
                  options={STRATEGIES.map((s) => ({ value: s.v, label: s.label }))}
                  onChange={(val) => updateSpec(i, { strategy: val as GenStrategy })}
                />
              )
            },
            {
              title: '参数', dataIndex: 'fixedValue',
              render: (v, r, i) => {
                if (r.strategy === 'fixed') {
                  return <Input size="small" value={v} placeholder="固定值"
                    onChange={(e) => updateSpec(i, { fixedValue: e.target.value })} />;
                }
                if (r.strategy === 'random_string') {
                  return <Input size="small" value={r.prefix ?? ''} placeholder="前缀（可选）"
                    onChange={(e) => updateSpec(i, { prefix: e.target.value })} />;
                }
                return null;
              }
            }
          ]}
          dataSource={specs.map((s, i) => ({ ...s, key: i }))}
          locale={{ emptyText: loading ? '加载中...' : '无字段' }}
        />
      </Spin>
      <div style={{ marginTop: 8, color: '#666', fontSize: 11 }}>
        提示：自增主键已自动跳过，由数据库生成
      </div>
    </Modal>
  );
};

export default DataGenerateDialog;
