import React, { useEffect, useState } from 'react';
import { Modal, Form, Select, Switch, Button, Space, message, Progress, Input, Card } from 'antd';
import { SaveOutlined, ImportOutlined, FolderOpenOutlined } from '@ant-design/icons';
import { useConnections } from '../../store/connections';
import { streamDumpDatabase, executeScript } from '../../services/dbService';
import { createBlobAccumulator, pickFile, readFileAsText } from '../../utils/fileIO';
import { DbType } from '../../utils/sqlDialects';

interface Props { open: boolean; onClose: () => void; }

const BackupDialog: React.FC<Props> = ({ open, onClose }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [tab, setTab] = useState<'create' | 'restore'>('create');
  const [conn, setConn] = useState('');
  const [db, setDb] = useState('');
  const [includeStructure, setIncludeStructure] = useState(true);
  const [includeData, setIncludeData] = useState(true);
  const [addDropTable, setAddDropTable] = useState(true);
  const [name, setName] = useState('');
  const [running, setRunning] = useState(false);

  // restore
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreLogs, setRestoreLogs] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setTab('create');
      setConn(connections[0]?.name ?? '');
      setDb('');
      setRestoreFile(null);
      setRestoreLogs([]);
      const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      setName(`backup_${ts}`);
    }
    // eslint-disable-next-line
  }, [open]);

  const dbs = conn ? (cache[conn]?.databases ?? []) : [];
  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;

  const [progress, setProgress] = useState({ percent: 0, msg: '' });

  const doBackup = async () => {
    if (!conn || !db) { message.error('请选择连接和数据库'); return; }
    setRunning(true);
    setProgress({ percent: 0, msg: '准备...' });
    try {
      const acc = createBlobAccumulator();
      await streamDumpDatabase(
        conn, connType, db,
        (chunk) => acc.push(chunk),
        { includeStructure, includeData, addDropTable, pageSize: 2000 },
        (info) => {
          const percent = info.totalTables > 0 ? Math.round((info.tableIndex / info.totalTables) * 100) : 0;
          setProgress({ percent, msg: `${info.tableName}: ${info.rowsDone}/${info.totalRows}` });
        }
      );
      const filename = `${name || db}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.sql`;
      acc.download(filename, 'application/sql');
      message.success(`已下载 ${filename}（~${(acc.size() / 1024).toFixed(1)} KB）`);
      onClose();
    } catch (e: any) {
      message.error(`备份失败: ${e.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  const pickBackupFile = async () => {
    const f = await pickFile('.sql,application/sql,text/plain');
    if (f) setRestoreFile(f);
  };

  const doRestore = async () => {
    if (!conn || !db) { message.error('请选择目标连接和数据库'); return; }
    if (!restoreFile) { message.error('请选择备份文件'); return; }
    setRunning(true);
    setRestoreLogs([]);
    try {
      const text = await readFileAsText(restoreFile);
      setRestoreLogs((l) => [...l, `读取文件: ${restoreFile.name} (${(restoreFile.size / 1024).toFixed(1)} KB)`]);
      const r = await executeScript(conn, text, db);
      setRestoreLogs((l) => [...l, `执行完成: ${r.totalOk} 成功, ${r.totalFail} 失败`]);
      if (r.totalFail > 0) {
        const fails = r.results.filter((x) => !x.ok).slice(0, 5);
        for (const f of fails) {
          setRestoreLogs((l) => [...l, `  ✗ ${f.error?.slice(0, 100)}`]);
        }
        message.warning(`还原完成，但有 ${r.totalFail} 条失败`);
      } else {
        message.success(`还原完成: ${r.totalOk} 条语句执行成功`);
      }
    } catch (e: any) {
      message.error(`还原失败: ${e.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open} onCancel={onClose} title="备份 / 还原" width={680}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          {tab === 'create'
            ? <Button type="primary" icon={<SaveOutlined />} loading={running} onClick={doBackup}>开始备份</Button>
            : <Button type="primary" icon={<ImportOutlined />} loading={running} onClick={doRestore}>开始还原</Button>}
        </Space>
      }
    >
      <Space style={{ marginBottom: 12 }}>
        <Button type={tab === 'create' ? 'primary' : 'default'} onClick={() => setTab('create')}>新建备份</Button>
        <Button type={tab === 'restore' ? 'primary' : 'default'} onClick={() => setTab('restore')}>还原备份</Button>
      </Space>

      <Card size="small">
        <Form layout="vertical" size="small">
          <Form.Item label="连接" required>
            <Select value={conn} onChange={(v) => { setConn(v); setDb(''); }}
              options={connections.map((c) => ({ value: c.name, label: c.name }))} />
          </Form.Item>
          <Form.Item label="数据库" required>
            <Select value={db || undefined} onChange={setDb} options={dbs.map((d) => ({ value: d }))} />
          </Form.Item>

          {tab === 'create' ? (
            <>
              <Form.Item label="备份文件名">
                <Input value={name} onChange={(e) => setName(e.target.value)} addonAfter=".sql" />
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
            </>
          ) : (
            <>
              <Form.Item label="备份文件 (.sql)" required>
                <Space>
                  <Input value={restoreFile?.name ?? ''} readOnly style={{ width: 320 }} placeholder="选择备份文件" />
                  <Button icon={<FolderOpenOutlined />} onClick={pickBackupFile}>浏览</Button>
                </Space>
              </Form.Item>
              {restoreLogs.length > 0 && (
                <div style={{
                  marginTop: 8, maxHeight: 200, overflow: 'auto',
                  background: '#1e1e1e', color: '#e6e9ef', padding: 10,
                  fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
                }}>
                  {restoreLogs.map((l, i) => <div key={i}>{l}</div>)}
                </div>
              )}
            </>
          )}
        </Form>
      </Card>

      {running && (
        <div style={{ marginTop: 12 }}>
          <Progress percent={progress.percent} status="active" />
          <div style={{ color: '#666', fontSize: 12, marginTop: 4 }}>{progress.msg}</div>
        </div>
      )}
    </Modal>
  );
};

export default BackupDialog;
