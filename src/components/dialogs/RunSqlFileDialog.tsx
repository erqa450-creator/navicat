import React, { useEffect, useState } from 'react';
import { Modal, Form, Input, Select, Button, message, Space, Progress, Tag } from 'antd';
import { FolderOpenOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { executeScript, ScriptResult } from '../../services/dbService';
import { useConnections } from '../../store/connections';
import { pickFile, readFileAsText } from '../../utils/fileIO';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
}

const RunSqlFileDialog: React.FC<Props> = ({ open, onClose, connection }) => {
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState('utf-8');
  const [db, setDb] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScriptResult | null>(null);
  const cache = useConnections((s) => s.cache);
  const dbsForConn = connection ? (cache[connection]?.databases ?? []) : [];

  useEffect(() => {
    if (open) { setFile(null); setResult(null); setDb(''); }
  }, [open]);

  const choose = async () => {
    const f = await pickFile('.sql,text/sql,text/plain');
    if (f) setFile(f);
  };

  const run = async () => {
    if (!connection) { message.error('未指定连接'); return; }
    if (!file) { message.error('请选择 SQL 文件'); return; }
    setRunning(true);
    setResult(null);
    try {
      const text = await readFileAsText(file, encoding);
      const r = await executeScript(connection, text, db || undefined);
      setResult(r);
      if (r.totalFail === 0) {
        message.success(`执行完成: ${r.totalOk} 条语句全部成功`);
      } else {
        message.warning(`执行完成: ${r.totalOk} 成功, ${r.totalFail} 失败`);
      }
    } catch (e: any) {
      message.error(`执行失败: ${e.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  const total = result ? result.totalOk + result.totalFail : 0;
  const percent = total > 0 ? Math.round((result!.totalOk / total) * 100) : 0;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={`运行 SQL 文件${connection ? ` @ ${connection}` : ''}`}
      width={680}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={run}>运行</Button>
        </Space>
      }
    >
      <Form layout="vertical" size="small">
        <Form.Item label="SQL 文件">
          <Space>
            <Input
              value={file?.name ?? ''}
              placeholder="选择文件..."
              readOnly
              style={{ width: 380 }}
            />
            <Button icon={<FolderOpenOutlined />} onClick={choose}>浏览</Button>
            {file && <Tag color="blue">{(file.size / 1024).toFixed(1)} KB</Tag>}
          </Space>
        </Form.Item>
        <Form.Item label="编码">
          <Select
            value={encoding}
            onChange={setEncoding}
            options={['utf-8', 'gbk', 'gb18030', 'big5', 'latin1'].map((v) => ({ value: v }))}
            style={{ width: 200 }}
          />
        </Form.Item>
        <Form.Item label="默认数据库（可选）">
          <Select
            value={db || undefined}
            onChange={setDb}
            allowClear
            placeholder="不指定时使用脚本中的 USE 语句"
            options={dbsForConn.map((d) => ({ value: d }))}
            style={{ width: 280 }}
          />
        </Form.Item>
      </Form>

      {running && (
        <div style={{ marginTop: 12 }}>
          <Progress percent={50} status="active" showInfo={false} />
          <div style={{ textAlign: 'center', color: '#666', fontSize: 12, marginTop: 4 }}>正在执行...</div>
        </div>
      )}

      {result && (
        <div style={{ marginTop: 12 }}>
          <Progress
            percent={percent}
            status={result.totalFail === 0 ? 'success' : 'exception'}
            format={() => `${result.totalOk}/${total}`}
          />
          <div style={{
            marginTop: 8, maxHeight: 220, overflow: 'auto',
            border: '1px solid #e8e8e8', borderRadius: 4, padding: 8,
            fontFamily: 'Consolas, monospace', fontSize: 11.5,
            background: '#fafafa'
          }}>
            {result.results.map((r, i) => (
              <div key={i} style={{
                padding: '3px 0',
                borderBottom: '1px dashed #eee',
                color: r.ok ? '#3aa55a' : '#cf222e'
              }}>
                <span style={{ marginRight: 6 }}>{r.ok ? '✓' : '✗'}</span>
                <span style={{ marginRight: 6, color: '#888' }}>#{i + 1}</span>
                <span>{r.sql.slice(0, 80)}{r.sql.length > 80 ? '...' : ''}</span>
                {r.ok ? (
                  <span style={{ color: '#888', marginLeft: 8 }}>
                    {r.affectedRows !== undefined ? `${r.affectedRows} 行受影响` : `返回 ${r.rowCount} 行`}
                  </span>
                ) : (
                  <span style={{ color: '#cf222e', marginLeft: 8 }}>{r.error}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
};

export default RunSqlFileDialog;
