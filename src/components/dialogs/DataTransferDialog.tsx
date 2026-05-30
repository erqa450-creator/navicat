import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal, Steps, Button, Space, Select, Tree, Card, message, Switch, Progress, Alert, Tag
} from 'antd';
import { useConnections } from '../../store/connections';
import {
  listTables, getTableColumns, streamTableRows,
  executeSQL, bulkInsert, listDatabases
} from '../../services/dbService';
import {
  buildCreateTableForDialect, buildDropTableForDialect, buildClearTableForDialect,
  ColumnSpec, DbType
} from '../../utils/sqlDialects';

interface Props {
  open: boolean;
  onClose: () => void;
  defaultConn?: string;
  defaultDb?: string;
}

const DataTransferDialog: React.FC<Props> = ({ open, onClose, defaultConn, defaultDb }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [step, setStep] = useState(0);
  const [srcConn, setSrcConn] = useState('');
  const [srcDb, setSrcDb] = useState('');
  const [tgtConn, setTgtConn] = useState('');
  const [tgtDb, setTgtDb] = useState('');
  const [tables, setTables] = useState<string[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<React.Key[]>([]);
  const [includeStructure, setIncludeStructure] = useState(true);
  const [includeData, setIncludeData] = useState(true);
  const [dropExisting, setDropExisting] = useState(false);
  const [truncateBefore, setTruncateBefore] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [tgtDbs, setTgtDbs] = useState<string[]>([]);

  // 当前两端的方言
  const srcType = connections.find((c) => c.name === srcConn)?.type as DbType | undefined;
  const tgtType = connections.find((c) => c.name === tgtConn)?.type as DbType | undefined;
  const isCrossDialect = srcType && tgtType && srcType !== tgtType;

  useEffect(() => {
    if (open) {
      setStep(0);
      setSrcConn(defaultConn ?? connections[0]?.name ?? '');
      setTgtConn(connections[0]?.name ?? '');
      setSrcDb(defaultDb ?? ''); setTgtDb('');
      setTables([]); setCheckedKeys([]);
      setLogs([]); setProgress(0);
      setIncludeStructure(true); setIncludeData(true);
      setDropExisting(false); setTruncateBefore(false);
    }
    // eslint-disable-next-line
  }, [open]);

  const srcDbs = srcConn ? (cache[srcConn]?.databases ?? []) : [];

  useEffect(() => {
    if (!tgtConn) { setTgtDbs([]); return; }
    const cached = cache[tgtConn]?.databases;
    if (cached && cached.length > 0) { setTgtDbs(cached); return; }
    listDatabases(tgtConn).then(setTgtDbs).catch(() => setTgtDbs([]));
  }, [tgtConn, cache]);

  useEffect(() => {
    if (!srcConn || !srcDb) { setTables([]); return; }
    listTables(srcConn, srcDb).then((tbs) => {
      const names = tbs.map((t) => t.name);
      setTables(names);
      setCheckedKeys(names.map((n) => `t:${n}`));
    }).catch(() => setTables([]));
  }, [srcConn, srcDb]);

  const log = (s: string) => setLogs((cur) => [...cur, `[${new Date().toLocaleTimeString()}] ${s}`]);

  const selectedTables = useMemo(
    () => checkedKeys.map(String).filter((k) => k.startsWith('t:')).map((k) => k.slice(2)),
    [checkedKeys]
  );

  const run = async () => {
    if (!srcConn || !srcDb || !tgtConn || !tgtDb) { message.error('请选择源和目标'); return; }
    if (selectedTables.length === 0) { message.error('请勾选要传输的表'); return; }
    if (!srcType || !tgtType) { message.error('源或目标连接尚未识别类型'); return; }

    setRunning(true);
    setLogs([]);
    setProgress(0);
    log(`开始传输: ${srcConn}(${srcType})/${srcDb} → ${tgtConn}(${tgtType})/${tgtDb}`);
    if (isCrossDialect) {
      log(`⚠ 跨方言传输：列类型将自动映射，请人工核对结果`);
    }

    let okTables = 0;
    let totalRows = 0;
    const failures: string[] = [];

    try {
      for (let i = 0; i < selectedTables.length; i++) {
        const tname = selectedTables[i];
        const pct = Math.round((i / selectedTables.length) * 100);
        setProgress(pct);
        log(`处理 ${tname}...`);

        // 1) DROP（如果用户选择）
        if (dropExisting) {
          const dropSql = buildDropTableForDialect(tgtType, tgtDb, tname, true);
          const r = await executeSQL(tgtConn, dropSql, tgtDb);
          if (r.error) {
            log(`  ! DROP 失败: ${r.error}`);
            failures.push(`${tname}: DROP - ${r.error}`);
            continue;
          }
        }

        // 2) CREATE
        if (includeStructure) {
          try {
            const cols = await getTableColumns(srcConn, srcDb, tname);
            const colSpecs: ColumnSpec[] = cols.map((c) => ({
              name: c.name, type: c.type, nullable: c.nullable, pk: !!c.pk,
              defaultValue: c.defaultValue ?? null, comment: c.comment
            }));
            const ddl = buildCreateTableForDialect({
              type: tgtType,
              db: tgtDb,
              table: tname,
              columns: colSpecs,
              ifNotExists: !dropExisting
            });
            const r = await executeSQL(tgtConn, ddl, tgtDb);
            if (r.error) {
              if (/already exists/i.test(r.error)) {
                log(`  · 表已存在，跳过结构创建`);
              } else {
                log(`  ! 结构创建失败: ${r.error}`);
                failures.push(`${tname}: CREATE - ${r.error}`);
                continue;
              }
            } else {
              log(`  ✓ 结构已创建（${colSpecs.length} 列）`);
            }
          } catch (e: any) {
            log(`  ! 读取源表结构失败: ${e?.message ?? e}`);
            failures.push(`${tname}: source columns - ${e?.message ?? e}`);
            continue;
          }
        }

        // 3) TRUNCATE 目标（避免主键冲突）
        if (truncateBefore && !dropExisting) {
          const tr = buildClearTableForDialect(tgtType, tgtDb, tname);
          const rr = await executeSQL(tgtConn, tr, tgtDb);
          if (rr.error) {
            // 退回到 DELETE
            const dr = await executeSQL(tgtConn, `DELETE FROM ${tname}`, tgtDb);
            if (dr.error) log(`  · TRUNCATE / DELETE 都失败: ${rr.error}`);
            else log(`  · 已用 DELETE 清空（TRUNCATE 不被支持）`);
          } else log(`  · 已 TRUNCATE 目标表`);
        }

        // 4) 数据
        if (includeData) {
          try {
            // 用目标表的列定义来约束 bulkInsert 列名（处理大小写差异等）
            let colNames: string[] = [];
            try {
              const tgtCols = await getTableColumns(tgtConn, tgtDb, tname);
              colNames = tgtCols.map((c) => c.name);
            } catch {
              colNames = [];
            }
            // 流式读取源 + 立即写目标
            let written = 0;
            let firstChunk = true;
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
              written += r.affectedRows;
              totalRows += r.affectedRows;
              log(`  · ${tname}: ${info.offset + rows.length}/${info.total}（已写 ${written}）`);
            }, { pageSize: 2000 });
            if (written === 0) log(`  · 无数据`);
            else log(`  ✓ 复制了 ${written} 行`);
          } catch (e: any) {
            log(`  ! 数据传输失败: ${e?.message ?? e}`);
            failures.push(`${tname}: data - ${e?.message ?? e}`);
            continue;
          }
        }

        okTables++;
      }
      setProgress(100);

      if (failures.length === 0) {
        log(`✓ 全部完成: ${okTables}/${selectedTables.length} 个表，共 ${totalRows} 行`);
        message.success(`数据传输完成: ${okTables} 个表 / ${totalRows} 行`);
      } else {
        log(`✗ 部分失败 (${failures.length} 项)`);
        Modal.warning({
          title: `传输完成，部分失败`,
          content: (
            <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap' }}>
              {`成功 ${okTables} / ${selectedTables.length}\n失败:\n${failures.join('\n')}`}
            </pre>
          )
        });
      }
    } catch (e: any) {
      log(`✗ 致命错误: ${e?.message ?? e}`);
      message.error(`传输中断: ${e?.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="数据传输"
      width={780}
      footer={
        <Space>
          <Button disabled={step === 0 || running} onClick={() => setStep(step - 1)}>上一步</Button>
          {step < 3 && <Button type="primary" onClick={() => setStep(step + 1)}>下一步</Button>}
          {step === 3 && <Button type="primary" loading={running} onClick={run}>开始传输</Button>}
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      <Steps size="small" current={step} items={[{ title: '源' }, { title: '目标' }, { title: '对象' }, { title: '执行' }]} />

      {step === 0 && (
        <Card size="small" style={{ marginTop: 12 }} title="源">
          <Space wrap>
            <span>连接:</span>
            <Select size="small" style={{ width: 220 }} value={srcConn} onChange={(v) => { setSrcConn(v); setSrcDb(''); }}
              options={connections.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))} />
            <span>数据库:</span>
            <Select size="small" style={{ width: 220 }} value={srcDb || undefined} onChange={setSrcDb}
              options={srcDbs.map((d) => ({ value: d }))} />
          </Space>
        </Card>
      )}

      {step === 1 && (
        <Card size="small" style={{ marginTop: 12 }} title="目标">
          <Space wrap>
            <span>连接:</span>
            <Select size="small" style={{ width: 220 }} value={tgtConn} onChange={(v) => { setTgtConn(v); setTgtDb(''); }}
              options={connections.map((c) => ({ value: c.name, label: `${c.name} (${c.type})` }))} />
            <span>数据库:</span>
            <Select size="small" style={{ width: 220 }} value={tgtDb || undefined} onChange={setTgtDb}
              options={tgtDbs.map((d) => ({ value: d }))} />
          </Space>
          {isCrossDialect && (
            <Alert
              type="warning" showIcon style={{ marginTop: 12 }}
              message={`跨数据库迁移: ${srcType} → ${tgtType}`}
              description="列类型会按通用映射自动转换（INT/DECIMAL/VARCHAR/TEXT/JSON/BLOB/DATETIME 等），但部分专有类型可能需要手动调整。"
            />
          )}
        </Card>
      )}

      {step === 2 && (
        <Card size="small" style={{ marginTop: 12 }} title={`选择表 (${tables.length})`}>
          {tables.length === 0 ? <Alert type="warning" message="请先在上一步选择源数据库" /> : (
            <Tree
              checkable defaultExpandAll
              checkedKeys={checkedKeys}
              onCheck={(k) => setCheckedKeys(Array.isArray(k) ? k : k.checked)}
              treeData={[{
                title: srcDb, key: 'root',
                children: tables.map((t) => ({ title: t, key: `t:${t}`, isLeaf: true }))
              }]}
            />
          )}
        </Card>
      )}

      {step === 3 && (
        <Card size="small" style={{ marginTop: 12 }} title="选项">
          <Space direction="vertical" style={{ width: '100%' }}>
            <div>
              <Switch checked={includeStructure} onChange={setIncludeStructure} /> 包含表结构
              {includeStructure && isCrossDialect && (
                <Tag color="orange" style={{ marginLeft: 8 }}>跨方言：将自动映射类型</Tag>
              )}
            </div>
            <div><Switch checked={includeData} onChange={setIncludeData} /> 包含数据</div>
            <div>
              <Switch checked={dropExisting} onChange={(v) => { setDropExisting(v); if (v) setTruncateBefore(false); }} /> 先 DROP 目标已存在的表
            </div>
            <div>
              <Switch checked={truncateBefore} disabled={dropExisting} onChange={setTruncateBefore} /> 数据传输前先 TRUNCATE 目标表
            </div>
          </Space>

          {logs.length > 0 && (
            <div style={{
              marginTop: 12, maxHeight: 240, overflow: 'auto',
              background: '#1e1e1e', color: '#e6e9ef', padding: 10,
              fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
            }}>
              {logs.map((l, i) => <div key={i} style={{ whiteSpace: 'pre-wrap' }}>{l}</div>)}
            </div>
          )}
          {running && <Progress percent={progress} status="active" style={{ marginTop: 12 }} />}
        </Card>
      )}
    </Modal>
  );
};

export default DataTransferDialog;
