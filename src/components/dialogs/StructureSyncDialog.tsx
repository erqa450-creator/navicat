import React, { useMemo, useState } from 'react';
import { Modal, Card, Select, Space, Table, Button, Tag, message, Alert, Checkbox, Progress } from 'antd';
import { useConnections } from '../../store/connections';
import { listTables, getTableColumns, executeSQL } from '../../services/dbService';
import {
  buildCreateTableForDialect, buildDropTableForDialect,
  buildAlterFromDiff, diffColumns,
  ColumnSpec, ColumnDiff, DbType
} from '../../utils/sqlDialects';

interface Props { open: boolean; onClose: () => void; }

interface DiffRow {
  key: string;
  table: string;
  status: 'only-in-src' | 'only-in-tgt' | 'different' | 'identical';
  /** 计算好的 ALTER 语句序列（仅 different） */
  alters?: string[];
  /** 列差异概要（仅 different） */
  diff?: ColumnDiff;
  /** 源 / 目标列定义（仅 different / only-in-src / only-in-tgt） */
  srcColumns?: ColumnSpec[];
  tgtColumns?: ColumnSpec[];
}

const StructureSyncDialog: React.FC<Props> = ({ open, onClose }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [srcConn, setSrcConn] = useState('');
  const [srcDb, setSrcDb] = useState('');
  const [tgtConn, setTgtConn] = useState('');
  const [tgtDb, setTgtDb] = useState('');
  const [diffs, setDiffs] = useState<DiffRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [selectedRows, setSelectedRows] = useState<string[]>([]);

  // 选项
  const [createMissing, setCreateMissing] = useState(true);
  const [alterDifferent, setAlterDifferent] = useState(true);
  const [dropExtra, setDropExtra] = useState(false);
  const [allowDropColumns, setAllowDropColumns] = useState(false);

  // 详情面板
  const [detailRow, setDetailRow] = useState<DiffRow | null>(null);

  const srcType = connections.find((c) => c.name === srcConn)?.type as DbType | undefined;
  const tgtType = connections.find((c) => c.name === tgtConn)?.type as DbType | undefined;

  const srcDbs = srcConn ? (cache[srcConn]?.databases ?? []) : [];
  const tgtDbs = tgtConn ? (cache[tgtConn]?.databases ?? []) : [];

  const log = (s: string) => setLogs((l) => [...l, `[${new Date().toLocaleTimeString()}] ${s}`]);

  const compare = async () => {
    if (!srcConn || !srcDb || !tgtConn || !tgtDb) {
      message.error('请选择源和目标');
      return;
    }
    if (!tgtType) { message.error('目标连接尚未识别类型'); return; }
    setLoading(true);
    setDiffs([]);
    setLogs([]);
    setProgress(0);
    log(`比对开始: ${srcConn}(${srcType})/${srcDb} → ${tgtConn}(${tgtType})/${tgtDb}`);
    try {
      const [srcTables, tgtTables] = await Promise.all([
        listTables(srcConn, srcDb),
        listTables(tgtConn, tgtDb)
      ]);
      const srcNames = new Set(srcTables.map((t) => t.name));
      const tgtNames = new Set(tgtTables.map((t) => t.name));
      const all = Array.from(new Set([...srcNames, ...tgtNames])).sort();

      const result: DiffRow[] = [];
      for (let i = 0; i < all.length; i++) {
        const tname = all[i];
        setProgress(Math.round((i / all.length) * 100));

        const onlyInSrc = srcNames.has(tname) && !tgtNames.has(tname);
        const onlyInTgt = !srcNames.has(tname) && tgtNames.has(tname);

        if (onlyInSrc) {
          let cols: ColumnSpec[] = [];
          try {
            const c = await getTableColumns(srcConn, srcDb, tname);
            cols = c.map((x) => ({ name: x.name, type: x.type, nullable: x.nullable, pk: !!x.pk, defaultValue: x.defaultValue ?? null }));
          } catch (e: any) { log(`  ! 读 ${tname} 源列失败: ${e?.message ?? e}`); }
          result.push({ key: tname, table: tname, status: 'only-in-src', srcColumns: cols });
        } else if (onlyInTgt) {
          let cols: ColumnSpec[] = [];
          try {
            const c = await getTableColumns(tgtConn, tgtDb, tname);
            cols = c.map((x) => ({ name: x.name, type: x.type, nullable: x.nullable, pk: !!x.pk, defaultValue: x.defaultValue ?? null }));
          } catch (e: any) { log(`  ! 读 ${tname} 目标列失败: ${e?.message ?? e}`); }
          result.push({ key: tname, table: tname, status: 'only-in-tgt', tgtColumns: cols });
        } else {
          // 两端都有：拉两边列做差
          try {
            const [s, t] = await Promise.all([
              getTableColumns(srcConn, srcDb, tname),
              getTableColumns(tgtConn, tgtDb, tname)
            ]);
            const srcSpec: ColumnSpec[] = s.map((x) => ({ name: x.name, type: x.type, nullable: x.nullable, pk: !!x.pk, defaultValue: x.defaultValue ?? null }));
            const tgtSpec: ColumnSpec[] = t.map((x) => ({ name: x.name, type: x.type, nullable: x.nullable, pk: !!x.pk, defaultValue: x.defaultValue ?? null }));
            const diff = diffColumns(srcSpec, tgtSpec);
            const isIdentical = diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
            if (isIdentical) {
              result.push({ key: tname, table: tname, status: 'identical' });
            } else {
              const alters = buildAlterFromDiff({
                type: tgtType, db: tgtDb, table: tname, diff,
                allowDropColumns
              });
              result.push({
                key: tname, table: tname, status: 'different',
                diff, alters,
                srcColumns: srcSpec, tgtColumns: tgtSpec
              });
            }
          } catch (e: any) {
            log(`  ! 比对 ${tname} 失败: ${e?.message ?? e}`);
          }
        }
      }
      setProgress(100);
      setDiffs(result);
      // 默认勾选所有非 identical 的行
      setSelectedRows(result.filter((r) => r.status !== 'identical').map((r) => r.key));
      const counts = result.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {} as Record<string, number>);
      log(`✓ 比对完成: 共 ${result.length} 表 · 一致 ${counts.identical ?? 0} · 仅源 ${counts['only-in-src'] ?? 0} · 仅目标 ${counts['only-in-tgt'] ?? 0} · 不同 ${counts.different ?? 0}`);
      message.success('比对完成');
    } catch (e: any) {
      log(`✗ ${e?.message ?? e}`);
      message.error(`比对失败: ${e.message ?? e}`);
    } finally {
      setLoading(false);
    }
  };

  // 当 allowDropColumns 切换时重新计算 alters（不重新比对）
  useMemo(() => {
    if (!tgtType) return;
    setDiffs((cur) => cur.map((d) => {
      if (d.status !== 'different' || !d.diff) return d;
      const alters = buildAlterFromDiff({
        type: tgtType, db: tgtDb, table: d.table, diff: d.diff,
        allowDropColumns
      });
      return { ...d, alters };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowDropColumns, tgtType, tgtDb]);

  const apply = async () => {
    if (!tgtType) { message.error('目标方言未识别'); return; }
    if (selectedRows.length === 0) { message.info('未选择任何要应用的差异'); return; }
    setApplying(true);
    setLogs([]);
    setProgress(0);
    let okCount = 0, failCount = 0;
    const failures: string[] = [];

    try {
      const targets = diffs.filter((d) => selectedRows.includes(d.key));
      for (let i = 0; i < targets.length; i++) {
        const d = targets[i];
        setProgress(Math.round((i / targets.length) * 100));

        if (d.status === 'only-in-src') {
          if (!createMissing) { log(`· 跳过 ${d.table}（未启用"创建仅源端的表"）`); continue; }
          try {
            const ddl = buildCreateTableForDialect({
              type: tgtType, db: tgtDb, table: d.table,
              columns: d.srcColumns ?? [], ifNotExists: true
            });
            const r = await executeSQL(tgtConn, ddl, tgtDb);
            if (r.error) {
              log(`✗ 创建 ${d.table} 失败: ${r.error}`);
              failures.push(`${d.table}: CREATE - ${r.error}`);
              failCount++;
            } else {
              log(`✓ 已在目标创建 ${d.table}`);
              okCount++;
            }
          } catch (e: any) {
            log(`✗ 创建 ${d.table} 失败: ${e?.message ?? e}`);
            failures.push(`${d.table}: ${e?.message ?? e}`);
            failCount++;
          }

        } else if (d.status === 'only-in-tgt') {
          if (!dropExtra) { log(`· 跳过 ${d.table}（未启用"删除仅目标端的表"）`); continue; }
          const drop = buildDropTableForDialect(tgtType, tgtDb, d.table, true);
          const r = await executeSQL(tgtConn, drop, tgtDb);
          if (r.error) {
            log(`✗ 删除 ${d.table} 失败: ${r.error}`);
            failures.push(`${d.table}: DROP - ${r.error}`);
            failCount++;
          } else {
            log(`✓ 已删除目标表 ${d.table}`);
            okCount++;
          }

        } else if (d.status === 'different') {
          if (!alterDifferent) { log(`· 跳过 ${d.table}（未启用"修改不同结构的表"）`); continue; }
          if (!d.alters || d.alters.length === 0) { log(`· ${d.table} 无可执行的 ALTER`); continue; }
          let ok = true;
          for (const stmt of d.alters) {
            if (stmt.startsWith('--')) { log(`· ${d.table} 注释: ${stmt}`); continue; }
            const r = await executeSQL(tgtConn, stmt, tgtDb);
            if (r.error) {
              log(`✗ ${d.table}: ${r.error}`);
              failures.push(`${d.table}: ${r.error}`);
              ok = false; break;
            }
          }
          if (ok) {
            log(`✓ 已修改 ${d.table}（${d.alters.length} 条 ALTER）`);
            okCount++;
          } else failCount++;
        }
      }
      setProgress(100);

      if (failCount === 0) {
        message.success(`同步完成: 成功 ${okCount}`);
      } else {
        Modal.warning({
          title: `同步完成: 成功 ${okCount}, 失败 ${failCount}`,
          content: (
            <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap' }}>
              {failures.join('\n')}
            </pre>
          )
        });
      }

      // 重新比对
      await compare();
    } catch (e: any) {
      message.error(`同步失败: ${e.message ?? e}`);
    } finally {
      setApplying(false);
    }
  };

  const renderStatus = (s: DiffRow['status']) => {
    if (s === 'only-in-src') return <Tag color="green">仅源端</Tag>;
    if (s === 'only-in-tgt') return <Tag color="red">仅目标</Tag>;
    if (s === 'different') return <Tag color="orange">结构不同</Tag>;
    return <Tag>一致</Tag>;
  };

  const counts = diffs.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {} as Record<string, number>);

  return (
    <Modal
      open={open} onCancel={onClose} title="结构同步" width={1080}
      footer={
        <Space>
          <Button onClick={onClose}>关闭</Button>
          <Button onClick={compare} loading={loading}>重新比对</Button>
          <Button type="primary" loading={applying}
            disabled={diffs.length === 0 || selectedRows.length === 0}
            onClick={apply}>应用 {selectedRows.length} 项差异</Button>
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
          <Button size="small" type="primary" loading={loading} onClick={compare}>比对</Button>
        </Space>
      </Card>

      <Card size="small" title="同步选项" style={{ marginBottom: 8 }}>
        <Space direction="vertical">
          <Checkbox checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)}>
            创建仅源端存在的表（CREATE TABLE）
          </Checkbox>
          <Checkbox checked={alterDifferent} onChange={(e) => setAlterDifferent(e.target.checked)}>
            修改结构不同的表（ALTER：新增列 / 修改列类型）
          </Checkbox>
          <Checkbox checked={allowDropColumns} disabled={!alterDifferent}
            onChange={(e) => setAllowDropColumns(e.target.checked)}>
            <span style={{ color: '#cf222e' }}>同时允许删除目标多出来的列（破坏性）</span>
          </Checkbox>
          <Checkbox checked={dropExtra} onChange={(e) => setDropExtra(e.target.checked)}>
            <span style={{ color: '#cf222e' }}>删除仅目标端存在的表（破坏性）</span>
          </Checkbox>
        </Space>
      </Card>

      {diffs.length === 0 && !loading && (
        <Alert type="info" message="选择两端数据库后点「比对」开始检测差异" />
      )}

      {(loading || applying) && <Progress percent={progress} status="active" style={{ marginBottom: 8 }} />}

      {diffs.length > 0 && (
        <>
          <div style={{ marginBottom: 8, fontSize: 12, color: 'var(--nv-text-secondary)' }}>
            共 {diffs.length} 表 · <Tag>一致 {counts.identical ?? 0}</Tag>
            <Tag color="green">仅源 {counts['only-in-src'] ?? 0}</Tag>
            <Tag color="red">仅目标 {counts['only-in-tgt'] ?? 0}</Tag>
            <Tag color="orange">不同 {counts.different ?? 0}</Tag>
          </div>
          <Table
            size="small"
            bordered
            pagination={{ pageSize: 50 }}
            dataSource={diffs}
            rowSelection={{
              selectedRowKeys: selectedRows,
              onChange: (keys) => setSelectedRows(keys as string[]),
              getCheckboxProps: (r: DiffRow) => ({ disabled: r.status === 'identical' })
            }}
            columns={[
              { title: '表', dataIndex: 'table', width: 220 },
              { title: '状态', dataIndex: 'status', width: 110, render: (v: any) => renderStatus(v) },
              {
                title: '差异', render: (_v: unknown, r: DiffRow) => {
                  if (r.status === 'identical') return <span className="muted">-</span>;
                  if (r.status === 'only-in-src') return <span>{r.srcColumns?.length ?? 0} 列待创建</span>;
                  if (r.status === 'only-in-tgt') return <span>{r.tgtColumns?.length ?? 0} 列{dropExtra ? '将被删除' : '保留'}</span>;
                  if (r.diff) {
                    const a = r.diff.added.length, c = r.diff.changed.length, d2 = r.diff.removed.length;
                    return <span>+{a} ~{c} -{d2}</span>;
                  }
                  return null;
                }, width: 140
              },
              {
                title: '动作预览', render: (_v: unknown, r: DiffRow) => {
                  if (r.status === 'identical') return <span className="muted">无需变更</span>;
                  if (r.status === 'only-in-src') return createMissing ? '将 CREATE 表' : <span className="muted">已禁用</span>;
                  if (r.status === 'only-in-tgt') return dropExtra ? <span style={{ color: '#cf222e' }}>将 DROP 表</span> : <span className="muted">保留</span>;
                  if (r.status === 'different') return alterDifferent ? `${r.alters?.length ?? 0} 条 ALTER` : <span className="muted">已禁用</span>;
                  return null;
                }
              },
              {
                title: '操作', width: 100, render: (_v: unknown, r: DiffRow) => (
                  r.status === 'identical' ? null : <a onClick={() => setDetailRow(r)}>查看详情</a>
                )
              }
            ] as any}
          />
        </>
      )}

      {logs.length > 0 && (
        <div style={{
          marginTop: 12, maxHeight: 200, overflow: 'auto',
          background: '#1e1e1e', color: '#e6e9ef', padding: 10,
          fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
        }}>
          {logs.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      )}

      {/* 详情弹窗 */}
      <Modal
        open={detailRow != null}
        title={`差异详情: ${detailRow?.table}`}
        width={780}
        onCancel={() => setDetailRow(null)}
        footer={[
          <Button key="close" onClick={() => setDetailRow(null)}>关闭</Button>
        ]}
      >
        {detailRow && (
          <DiffDetail row={detailRow} dropExtra={dropExtra} createMissing={createMissing}
            alterDifferent={alterDifferent} tgtType={tgtType} tgtDb={tgtDb} />
        )}
      </Modal>
    </Modal>
  );
};

const DiffDetail: React.FC<{
  row: DiffRow;
  dropExtra: boolean;
  createMissing: boolean;
  alterDifferent: boolean;
  tgtType: DbType | undefined;
  tgtDb: string;
}> = ({ row, dropExtra, createMissing, alterDifferent, tgtType, tgtDb }) => {
  if (row.status === 'only-in-src' && row.srcColumns && tgtType) {
    const ddl = buildCreateTableForDialect({
      type: tgtType, db: tgtDb, table: row.table,
      columns: row.srcColumns, ifNotExists: true
    });
    return (
      <div>
        <Alert type={createMissing ? 'success' : 'info'} message={createMissing ? '将在目标创建' : '当前未启用此操作'} />
        <pre style={{ marginTop: 12, fontSize: 12, background: 'var(--nv-bg-strip)', padding: 10, borderRadius: 4, overflow: 'auto', maxHeight: 360 }}>{ddl}</pre>
      </div>
    );
  }
  if (row.status === 'only-in-tgt' && row.tgtColumns) {
    return (
      <div>
        <Alert type={dropExtra ? 'warning' : 'info'}
          message={dropExtra ? '将从目标删除（破坏性）' : '当前未启用此操作（默认保留）'} />
        <Table size="small" bordered pagination={false} style={{ marginTop: 12 }}
          columns={[
            { title: '列名', dataIndex: 'name' },
            { title: '类型', dataIndex: 'type' },
            { title: '可空', dataIndex: 'nullable', render: (v: boolean) => v ? 'YES' : 'NO' }
          ] as any}
          dataSource={row.tgtColumns.map((c, i) => ({ key: i, ...c }))} />
      </div>
    );
  }
  if (row.status === 'different' && row.diff && row.alters) {
    return (
      <div>
        <Alert type={alterDifferent ? 'warning' : 'info'}
          message={alterDifferent ? `将执行 ${row.alters.length} 条 ALTER 语句` : '当前未启用此操作'} />
        <div style={{ marginTop: 12, display: 'flex', gap: 16 }}>
          <ColumnList title={`新增 (${row.diff.added.length})`} cols={row.diff.added} color="green" />
          <ColumnList title={`修改 (${row.diff.changed.length})`}
            cols={row.diff.changed.map((x) => ({ ...x.src, _tgt: x.tgt }))} color="orange" showTgt />
          <ColumnList title={`目标多余 (${row.diff.removed.length})`} cols={row.diff.removed} color="red" />
        </div>
        <div style={{ marginTop: 16, fontSize: 12, color: 'var(--nv-text-secondary)' }}>预览 SQL:</div>
        <pre style={{ fontSize: 12, background: 'var(--nv-bg-strip)', padding: 10, borderRadius: 4, overflow: 'auto', maxHeight: 240 }}>
          {row.alters.join('\n')}
        </pre>
      </div>
    );
  }
  return null;
};

const ColumnList: React.FC<{ title: string; cols: any[]; color: string; showTgt?: boolean }> = ({ title, cols, color, showTgt }) => (
  <div style={{ flex: 1, minWidth: 0 }}>
    <div style={{ fontSize: 12, fontWeight: 600, color, marginBottom: 4 }}>{title}</div>
    {cols.length === 0 ? <div className="muted">无</div> : (
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11, fontFamily: 'Consolas, monospace' }}>
        {cols.map((c, i) => (
          <li key={i}>
            <strong>{c.name}</strong> {c.type}{c.nullable ? '' : ' NOT NULL'}
            {showTgt && c._tgt && (
              <div style={{ color: 'var(--nv-text-muted)', paddingLeft: 16 }}>
                目标: {c._tgt.type}{c._tgt.nullable ? '' : ' NOT NULL'}
              </div>
            )}
          </li>
        ))}
      </ul>
    )}
  </div>
);

export default StructureSyncDialog;
