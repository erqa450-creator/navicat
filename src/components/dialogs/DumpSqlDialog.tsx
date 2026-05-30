import React, { useEffect, useState } from 'react';
import { Modal, Form, Switch, Button, message, Space, Progress, Select } from 'antd';
import { ExportOutlined } from '@ant-design/icons';
import { streamDumpDatabase } from '../../services/dbService';
import { useConnections } from '../../store/connections';
import { createBlobAccumulator } from '../../utils/fileIO';
import { DbType } from '../../utils/sqlDialects';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
  database?: string;
}

const DumpSqlDialog: React.FC<Props> = ({ open, onClose, connection, database }) => {
  const [db, setDb] = useState(database ?? '');
  const [includeStructure, setIncludeStructure] = useState(true);
  const [includeData, setIncludeData] = useState(true);
  const [addDropTable, setAddDropTable] = useState(false);
  const [running, setRunning] = useState(false);
  const cache = useConnections((s) => s.cache);
  const connections = useConnections((s) => s.connections);
  const dbsForConn = connection ? (cache[connection]?.databases ?? []) : [];
  const connType = connections.find((c) => c.name === connection)?.type as DbType | undefined;
  const [progress, setProgress] = useState({ percent: 0, msg: '' });

  useEffect(() => {
    if (open) {
      setDb(database ?? dbsForConn[0] ?? '');
      setIncludeStructure(true); setIncludeData(true); setAddDropTable(false);
      setProgress({ percent: 0, msg: '' });
    }
    // eslint-disable-next-line
  }, [open, database]);

  const run = async () => {
    if (!connection) { message.error('未指定连接'); return; }
    if (!db) { message.error('请选择数据库'); return; }
    setRunning(true);
    setProgress({ percent: 0, msg: '准备...' });
    try {
      const acc = createBlobAccumulator();
      await streamDumpDatabase(
        connection, connType, db,
        (chunk) => acc.push(chunk),
        { includeStructure, includeData, addDropTable, pageSize: 2000 },
        (info) => {
          const percent = info.totalTables > 0 ? Math.round((info.tableIndex / info.totalTables) * 100) : 0;
          setProgress({ percent, msg: `${info.tableName}: ${info.rowsDone}/${info.totalRows}` });
        }
      );
      const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      acc.download(`${db}_${ts}.sql`, 'application/sql');
      message.success(`已下载 ${db}.sql (~${(acc.size() / 1024).toFixed(1)} KB)`);
      onClose();
    } catch (e: any) {
      message.error(`导出失败: ${e.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={`转储 SQL 文件${connection ? ` @ ${connection}` : ''}`}
      width={520}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<ExportOutlined />} loading={running} onClick={run}>导出</Button>
        </Space>
      }
    >
      <Form layout="vertical" size="small">
        <Form.Item label="数据库" required>
          <Select value={db || undefined} onChange={setDb} options={dbsForConn.map((d) => ({ value: d }))} />
        </Form.Item>
        <Form.Item label="包含结构 (CREATE TABLE)" valuePropName="checked">
          <Switch checked={includeStructure} onChange={setIncludeStructure} />
        </Form.Item>
        <Form.Item label="包含数据 (INSERT INTO)" valuePropName="checked">
          <Switch checked={includeData} onChange={setIncludeData} />
        </Form.Item>
        <Form.Item label="添加 DROP TABLE IF EXISTS" valuePropName="checked">
          <Switch checked={addDropTable} onChange={setAddDropTable} />
        </Form.Item>
      </Form>
      {running && (
        <div style={{ marginTop: 12 }}>
          <Progress percent={progress.percent} status="active" />
          <div style={{ color: '#666', fontSize: 12, marginTop: 4 }}>{progress.msg}</div>
        </div>
      )}
    </Modal>
  );
};

export default DumpSqlDialog;
