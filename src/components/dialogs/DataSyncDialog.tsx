import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Card, Select, Space, Tree, Button, Checkbox, message, Alert, Progress, Tag } from 'antd';
import { useConnections } from '../../store/connections';
import {
  listTables, streamTableRows, getTableColumns, bulkInsert, executeSQL
} from '../../services/dbService';
import { buildClearTableForDialect, DbType } from '../../utils/sqlDialects';

interface Props { open: boolean; onClose: () => void; }

const DataSyncDialog: React.FC<Props> = ({ open, onClose }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [srcConn, setSrcConn] = useState('');
  const [srcDb, setSrcDb] = useState('');
  const [tgtConn, setTgtConn] = useState('');
  const [tgtDb, setTgtDb] = useState('');
  const [tables, setTables] = useState<string[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<React.Key[]>([]);
  const [truncateBefore, setTruncateBefore] = useState(true);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);

  const srcType = connections.find((c) => c.name === srcConn)?.type as DbType | undefined;
  const tgtType = connections.find((c) => c.name === tgtConn)?.type as DbType | undefined;
  const isCrossDialect = srcType && tgtType && srcType !== tgtType;

  useEffect(() => {
    if (open) {
      setSrcConn(connections[0]?.name ?? '');
      setTgtConn(connections[0]?.name ?? '');
      setSrcDb(''); setTgtDb('');
      setTables([]); setCheckedKeys([]);
      setLogs([]); setProgress(0);
    }
    // eslint-disable-next-line
  }, [open]);

  useEffect(() => {
    if (!srcConn || !srcDb) { setTables([]); return; }
    listTables(srcConn, srcDb).then((tbs) => {
      const names = tbs.map((t) => t.name);
      setTables(names);
      setCheckedKeys(names.map((n) => `t:${n}`));
    }).catch(() => setTables([]));
  }, [srcConn, srcDb]);

  const srcDbs = srcConn ? (cache[srcConn]?.databases ?? []) : [];
  const tgtDbs = tgtConn ? (cache[tgtConn]?.databases ?? []) : [];

  const log = (s: string) => setLogs((l) => [...l, `[${new Date().toLocaleTimeString()}] ${s}`]);

  const selectedTables = useMemo(
    () => checkedKeys.map(String).filter((k) => k.startsWith('t:')).map((k) => k.slice(2)),
    [checkedKeys]
  );

  const run = async () => {
    if (!srcConn || !srcDb || !tgtConn || !tgtDb) { message.error('请选择源和目标'); return; }
    if (selectedTables.length === 0) { message.error('请勾选要同步的表'); return; }
    if (!srcType || !tgtType) { message.error('源或目标连接尚未识别类型'); return; }

    setRunning(true);
    setLogs([]);
    setProgress(0);
    log(`开始同步: ${srcConn}(${srcType})/${srcDb} → ${tgtConn}(${tgtType})/${tgtDb}`);
    if (isCrossDialect) log(`⚠ 跨方言同步：使用方言安全的 TRUNCATE/DELETE 与列名匹配`);

    let okTables = 0;
    let totalRows = 0;
    const failures: string[] = [];

    try {
      for (let i = 0; i < selectedTables.length; i++) {
        const tname = selectedTables[i];
        setProgress(Math.round((i / selectedTables.length) * 100));
        log(`同步 ${tname}...`);

        // 1) 清空目标表
        if (truncateBefore) {
          const trSql = buildClearTableForDialect(tgtType, tgtDb, tname);
          const r = await executeSQL(tgtConn, trSql, tgtDb);
          if (r.error) {
            // 退到 DELETE
            const dr = await executeSQL(tgtConn, `DELETE FROM ${tname}`, tgtDb);
            if (dr.error) {
              log(`  ! TRUNCATE/DELETE 都失败: ${r.error}`);
              failures.push(`${tname}: clear - ${r.error}`);
              continue;
            }
            log(`  · 已用 DELETE 清空（TRUNCATE 不被支持）`);
          } else {
            log(`  · 已 TRUNCATE 目标表`);
          }
        }

        // 2) 流式读取源 + 写入目标，每批立刻写，不缓存整表
        let colNames: string[] = [];
        try {
          const tgtCols = await getTableColumns(tgtConn, tgtDb, tname);
          colNames = tgtCols.map((c) => c.name);
        } catch {
          colNames = [];
        }

        let tableRows = 0;
        let firstChunk = true;
        try {
          await streamTableRows(srcConn, srcDb, tname, async (rows, info) => {
            if (firstChunk) {
              if (colNames.length === 0) colNames = Object.keys(rows[0] ?? {});
              firstChunk = false;
            }
            const colSet = new Set(colNames.map((c) => c.toLowerCase()));
            const sanitized = rows.map((r) => {
              const o: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(r)) {
                if (colSet.has(k.toLowerCase())) o[k] = v;
              }
              return o;
            });
            const r = await bulkInsert(tgtConn, tgtDb, tname, colNames, sanitized, 'append');
            tableRows += r.affectedRows;
            log(`  · ${tname}: ${info.offset + rows.length}/${info.total}（已写 ${tableRows}）`);
          }, { pageSize: 2000 });
        } catch (e: any) {
          log(`  ! 同步失败: ${e?.message ?? e}`);
          failures.push(`${tname}: stream - ${e?.message ?? e}`);
          continue;
        }
        if (tableRows === 0) log(`  · 源表为空`);
        else log(`  ✓ 已同步 ${tableRows} 行`);
        totalRows += tableRows;
        okTables++;
      }
      setProgress(100);

      if (failures.length === 0) {
        log(`✓ 全部完成: ${okTables}/${selectedTables.length} 个表 / ${totalRows} 行`);
        message.success(`数据同步完成: ${okTables} 个表 / ${totalRows} 行`);
      } else {
        log(`✗ 部分失败 (${failures.length} 项)`);
        Modal.warning({
          title: `同步完成，部分失败`,
          content: (
            <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap' }}>
              {`成功 ${okTables} / ${selectedTables.length}\n失败:\n${failures.join('\n')}`}
            </pre>
          )
        });
      }
    } catch (e: any) {
      log(`✗ 致命错误: ${e?.message ?? e}`);
      message.error(`同步中断: ${e?.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open} onCancel={onClose} title="数据同步" width={780}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button type="primary" loading={running} onClick={run}>开始同步</Button>
        </Space>
      }
    >
      <Card size="small" style={{ marginBottom: 8 }}>
        <Space wrap>
          <span>源:</span>
          <Select size="small" style={{ width: 200 }} value={srcConn} onChange={(v) => { setSrcConn(v); setSrcDb(''); }}
            options={connections.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))} />
          <Select size="small" style={{ width: 200 }} value={srcDb || undefined} onChange={setSrcDb}
            options={srcDbs.map((d) => ({ value: d }))} />
          <span>→ 目标:</span>
          <Select size="small" style={{ width: 200 }} value={tgtConn} onChange={(v) => { setTgtConn(v); setTgtDb(''); }}
            options={connections.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))} />
          <Select size="small" style={{ width: 200 }} value={tgtDb || undefined} onChange={setTgtDb}
            options={tgtDbs.map((d) => ({ value: d }))} />
        </Space>
        {isCrossDialect && (
          <Alert
            type="warning" showIcon style={{ marginTop: 12 }}
            message={`跨方言: ${srcType} → ${tgtType}`}
            description="目标表必须先存在；列名按大小写不敏感匹配，源中目标没有的列会被丢弃。如需先创建结构，请使用「数据传输」。"
          />
        )}
      </Card>

      <Card size="small" title="选择表" style={{ marginBottom: 8 }}>
        {tables.length === 0 ? <Alert type="warning" message="选择源数据库以加载表" /> : (
          <Tree
            checkable defaultExpandAll
            checkedKeys={checkedKeys}
            onCheck={(k) => setCheckedKeys(Array.isArray(k) ? k : k.checked)}
            treeData={[{ title: srcDb, key: 'root', children: tables.map((t) => ({ title: t, key: `t:${t}`, isLeaf: true })) }]}
          />
        )}
      </Card>

      <Card size="small" title="选项">
        <Checkbox checked={truncateBefore} onChange={(e) => setTruncateBefore(e.target.checked)}>
          同步前先 TRUNCATE 目标表（推荐：避免主键冲突）
          {tgtType === 'SQLite' && <Tag color="default" style={{ marginLeft: 8 }}>SQLite 无 TRUNCATE，将自动用 DELETE</Tag>}
        </Checkbox>
      </Card>

      {logs.length > 0 && (
        <div style={{
          marginTop: 12, maxHeight: 240, overflow: 'auto',
          background: '#1e1e1e', color: '#e6e9ef', padding: 10,
          fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
        }}>
          {logs.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      )}
      {running && <Progress percent={progress} status="active" style={{ marginTop: 12 }} />}
    </Modal>
  );
};

export default DataSyncDialog;
