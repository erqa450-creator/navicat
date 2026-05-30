import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal, Steps, Radio, Button, Space, Card, Tree, Select, message, Progress, Switch, Empty, InputNumber, Input, Alert, Tag
} from 'antd';
import type { DataNode } from 'antd/es/tree';
import { CloudDownloadOutlined, FileTextOutlined, FileExcelOutlined, DatabaseOutlined, CodeOutlined, FileImageOutlined } from '@ant-design/icons';
import { useConnections } from '../../store/connections';
import {
  getCreateTableDDL, getTableColumns, listTables, streamDumpDatabase, streamTableRows
} from '../../services/dbService';
import {
  createBlobAccumulator,
  createExcelAccumulator,
  csvHeaderLine, csvRowsChunk,
  txtHeaderLine, txtRowsChunk,
  jsonArrayBegin, jsonArrayEnd, jsonRowsChunk,
  xmlBegin, xmlEnd, xmlRowsChunk,
  htmlBegin, htmlEnd, htmlRowsChunk,
  insertSqlChunk,
  writeDBF, inferDbfFields,
  EXPORT_FORMAT_LIST, type ExportFormat,
  downloadBlob
} from '../../utils/fileIO';
import { DbType } from '../../utils/sqlDialects';
import {
  canUseNativeFileExport,
  chooseExportDirectory,
  createExportTextWriter,
  writeBinaryExportFile
} from '../../services/fileService';

interface Props {
  open: boolean;
  onClose: () => void;
  defaultConn?: string;
  defaultDb?: string;
}

/** 在 UI 里展示的格式条目（基于 fileIO.EXPORT_FORMAT_LIST 加上图标） */
const FORMAT_ICONS: Record<ExportFormat, React.ReactNode> = {
  dbf:   <DatabaseOutlined />,
  txt:   <FileTextOutlined />,
  csv:   <FileTextOutlined />,
  html:  <FileImageOutlined />,
  xls:   <FileExcelOutlined />,
  xlsx:  <FileExcelOutlined />,
  sql:   <CodeOutlined />,
  xml:   <CodeOutlined />,
  json:  <CodeOutlined />,
  accdb: <DatabaseOutlined />
};

const ExportWizardDialog: React.FC<Props> = ({ open, onClose, defaultConn, defaultDb }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [step, setStep] = useState(0);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [conn, setConn] = useState<string>('');
  const [db, setDb] = useState<string>('');
  const [tables, setTables] = useState<string[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<React.Key[]>([]);

  // 通用选项
  const [includeHeader, setIncludeHeader] = useState(true);
  const [includeBom, setIncludeBom] = useState(true);
  // CSV / TXT
  const [csvDelimiter, setCsvDelimiter] = useState(',');
  const [txtDelimiter, setTxtDelimiter] = useState('\\t');
  const [recordSep, setRecordSep] = useState<'\\n' | '\\r\\n'>('\\n');
  // SQL
  const [sqlIncludeStructure, setSqlIncludeStructure] = useState(true);
  const [sqlIncludeData, setSqlIncludeData] = useState(true);
  const [sqlAddDropTable, setSqlAddDropTable] = useState(false);
  // XML / HTML / JSON
  const [xmlRootName, setXmlRootName] = useState('records');
  const [xmlRowName, setXmlRowName] = useState('row');
  const [jsonPretty, setJsonPretty] = useState(true);
  // 流式批大小
  const [streamBatch, setStreamBatch] = useState<number>(2000);
  const [exportDir, setExportDir] = useState('');

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0, msg: '' });

  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;
  const fmtInfo = useMemo(() => EXPORT_FORMAT_LIST.find((f) => f.key === format)!, [format]);
  const nativeFileExport = canUseNativeFileExport();

  useEffect(() => {
    if (open) {
      setStep(0);
      setConn(defaultConn ?? connections[0]?.name ?? '');
      setDb(defaultDb ?? '');
      setCheckedKeys([]);
      setTables([]);
      setExportDir('');
      setProgress({ current: 0, total: 0, msg: '' });
    }
    // eslint-disable-next-line
  }, [open, defaultConn, defaultDb]);

  // 切换连接 → 重置库
  useEffect(() => {
    if (!conn) return;
    const dbs = cache[conn]?.databases ?? [];
    if (!db && dbs.length > 0) setDb(defaultDb && dbs.includes(defaultDb) ? defaultDb : dbs[0]);
  }, [conn, cache, db, defaultDb]);

  // 切换库 → 拉表列表
  useEffect(() => {
    let cancelled = false;
    if (!conn || !db) { setTables([]); setCheckedKeys([]); return; }
    listTables(conn, db).then((tbs) => {
      if (cancelled) return;
      setTables(tbs.map((t) => t.name));
      setCheckedKeys(tbs.map((t) => `t:${t.name}`));
    }).catch(() => {
      if (!cancelled) setTables([]);
    });
    return () => { cancelled = true; };
  }, [conn, db]);

  const dbsForConn = conn ? (cache[conn]?.databases ?? []) : [];

  const treeData: DataNode[] = db
    ? [{
        title: db,
        key: `db:${db}`,
        children: tables.map((t) => ({ title: t, key: `t:${t}`, isLeaf: true }))
      }]
    : [];

  const selectedTables = checkedKeys
    .map(String)
    .filter((k) => k.startsWith('t:'))
    .map((k) => k.slice(2));

  const decodeSep = (s: string) => s.replace(/\\t/g, '\t').replace(/\\n/g, '\n').replace(/\\r/g, '\r');

  const pickExportDir = async () => {
    try {
      const dir = await chooseExportDirectory();
      if (dir) setExportDir(dir);
    } catch (e: any) {
      message.error(`选择导出目录失败: ${e?.message ?? e}`);
    }
  };

  const run = async () => {
    if (!conn || !db) { message.error('请选择连接和数据库'); return; }
    if (selectedTables.length === 0) { message.error('请勾选要导出的表'); return; }
    if (!fmtInfo.supported && format !== 'accdb') {
      message.warning(`${fmtInfo.label} 暂不支持浏览器端生成；请改选其他格式或参考下方说明。`);
      return;
    }
    let targetDir = exportDir.trim();
    if (!targetDir && nativeFileExport && selectedTables.length > 1) {
      try {
        const dir = await chooseExportDirectory();
        if (!dir) return;
        targetDir = dir;
        setExportDir(dir);
      } catch (e: any) {
        message.error(`选择导出目录失败: ${e?.message ?? e}`);
        return;
      }
    }
    setRunning(true);
    setProgress({ current: 0, total: selectedTables.length, msg: '' });
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const pageSize = Math.max(100, Math.min(50000, streamBatch || 2000));
    const savedPaths: string[] = [];

    const saveTextFile = async (
      filename: string,
      mime: string,
      withBom: boolean,
      produce: (write: (chunk: string) => Promise<void>) => Promise<void>
    ) => {
      if (targetDir) {
        const writer = await createExportTextWriter(targetDir, filename, withBom);
        try {
          await produce((chunk) => writer.write(chunk));
          const path = await writer.close();
          savedPaths.push(path);
          return { size: writer.size(), path };
        } catch (e) {
          await writer.abort().catch(() => undefined);
          throw e;
        }
      }
      const acc = createBlobAccumulator();
      await produce(async (chunk) => { acc.push(chunk); });
      const size = acc.size();
      acc.download(filename, mime, withBom);
      return { size };
    };

    const saveBytesFile = async (filename: string, mime: string, bytes: Uint8Array) => {
      if (targetDir) {
        const path = await writeBinaryExportFile(targetDir, filename, bytes);
        savedPaths.push(path);
        return path;
      }
      downloadBlob(new Blob([bytes as BlobPart], { type: mime }), filename);
      return filename;
    };

    try {
      // === Redis：SQL 格式不适用 INSERT，改走驱动 dumpDatabase（Redis 命令脚本）===
      if (connType === 'Redis' && format === 'sql') {
        const out = await saveTextFile(
          `${db}_${ts}.redis.txt`,
          'text/plain',
          false,
          async (write) => {
            await streamDumpDatabase(
              conn, connType, db,
              (chunk) => write(chunk),
              { includeStructure: sqlIncludeStructure, includeData: sqlIncludeData, addDropTable: sqlAddDropTable, pageSize },
              (info) => setProgress({
                current: info.tableIndex + 1,
                total: info.totalTables,
                msg: `导出 Redis 命令脚本: ${info.rowsDone} 条`
              })
            );
          }
        );
        message.success(`已导出 Redis 命令脚本${targetDir ? `到 ${targetDir}` : ''} (~${(out.size / 1024).toFixed(1)} KB)`);
        onClose();
        return;
      }

      // === 整库 SQL：流式 dump，绝不在内存里持有整库 ===
      if (format === 'sql' && selectedTables.length === tables.length && tables.length > 0) {
        const out = await saveTextFile(
          `${db}_${ts}.sql`,
          'application/sql',
          false,
          async (write) => {
            await streamDumpDatabase(
              conn, connType, db,
              (chunk) => write(chunk),
              {
                includeStructure: sqlIncludeStructure,
                includeData: sqlIncludeData,
                addDropTable: sqlAddDropTable,
                pageSize
              },
              (info) => {
                setProgress({
                  current: info.tableIndex + 1,
                  total: info.totalTables,
                  msg: `导出 ${info.tableName}: ${info.rowsDone}/${info.totalRows} 行`
                });
              }
            );
          }
        );
        message.success(`已导出整库${targetDir ? `到 ${targetDir}` : ''} (~${(out.size / 1024).toFixed(1)} KB)`);
        onClose();
        return;
      }

      if (format === 'sql') {
        const quote: '`' | '"' = (connType === 'MySQL' || connType === 'MariaDB') ? '`' : '"';
        const out = await saveTextFile(
          `${db}_partial_${ts}.sql`,
          'application/sql',
          false,
          async (write) => {
            await write(`-- Navicat 导出 ${db}\n-- 时间: ${new Date().toLocaleString()}\n\n`);
            if (connType === 'MySQL' || connType === 'MariaDB') {
              await write(`SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n`);
            }

            let i = 0;
            for (const tname of selectedTables) {
              i++;
              setProgress({ current: i, total: selectedTables.length, msg: `导出 ${tname}...` });

              if (sqlIncludeStructure) {
                try {
                  const ddl = await getCreateTableDDL(conn, db, tname);
                  const trimmed = (ddl || '').trimEnd();
                  if (sqlAddDropTable) {
                    await write(`-- Drop & recreate ${tname}\nDROP TABLE IF EXISTS ${quote}${tname}${quote};\n`);
                  }
                  await write(`-- Structure for ${tname}\n${trimmed}${trimmed.endsWith(';') ? '' : ';'}\n\n`);
                } catch (e: any) {
                  await write(`-- ! 获取 ${tname} 结构失败: ${e?.message ?? e}\n\n`);
                }
              }

              if (sqlIncludeData) {
                await write(`-- Data for ${tname}\n`);
                let columns: string[] = [];
                await streamTableRows(conn, db, tname, async (rows, info) => {
                  if (columns.length === 0) columns = Object.keys(rows[0] ?? {});
                  if (columns.length > 0) {
                    await write(insertSqlChunk(tname, columns, rows, { quote, rowsPerStatement: 200 }));
                  }
                  setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
                }, { pageSize });
                await write('\n');
              }
            }

            if (connType === 'MySQL' || connType === 'MariaDB') {
              await write(`SET FOREIGN_KEY_CHECKS = 1;\n`);
            }
          }
        );
        message.success(`已导出 SQL 脚本${targetDir ? `到 ${targetDir}` : ''} (~${(out.size / 1024).toFixed(1)} KB)`);
        onClose();
        return;
      }

      // === 单表 / 多表分别导出 ===
      let i = 0;
      for (const tname of selectedTables) {
        i++;
        setProgress({ current: i, total: selectedTables.length, msg: `导出 ${tname}...` });

        if (format === 'csv') {
          await saveTextFile(`${db}_${tname}_${ts}.csv`, 'text/csv', includeBom, async (write) => {
            let columns: string[] = [];
            let wroteHeader = false;
            await streamTableRows(conn, db, tname, async (rows, info) => {
              if (!wroteHeader) {
                columns = Object.keys(rows[0] ?? {});
                if (includeHeader && columns.length > 0) {
                  await write(csvHeaderLine(columns, csvDelimiter || ','));
                }
                wroteHeader = true;
              }
              if (columns.length > 0) {
                await write(csvRowsChunk(columns, rows, csvDelimiter || ','));
              }
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
          });
        } else if (format === 'txt') {
          const sep = decodeSep(txtDelimiter || '\\t');
          const rec = decodeSep(recordSep || '\\n');
          await saveTextFile(`${db}_${tname}_${ts}.txt`, 'text/plain', includeBom, async (write) => {
            let columns: string[] = [];
            let wroteHeader = false;
            await streamTableRows(conn, db, tname, async (rows, info) => {
              if (!wroteHeader) {
                columns = Object.keys(rows[0] ?? {});
                if (includeHeader && columns.length > 0) await write(txtHeaderLine(columns, sep, rec));
                wroteHeader = true;
              }
              if (columns.length > 0) await write(txtRowsChunk(columns, rows, sep, rec));
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
          });
        } else if (format === 'json') {
          await saveTextFile(`${db}_${tname}_${ts}.json`, 'application/json', false, async (write) => {
            await write(jsonArrayBegin());
            let written = 0;
            await streamTableRows(conn, db, tname, async (rows, info) => {
              // jsonRowsChunk 以 leadingComma 控制是否在前置插入 ',\n'
              const text = jsonPretty
                ? jsonRowsChunk(rows, written > 0)
                : jsonRowsChunk(rows, written > 0).replace(/\n  /g, '\n').replace(/  /g, '');
              await write(text);
              written += rows.length;
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
            await write(jsonArrayEnd());
          });
        } else if (format === 'xml') {
          const root = (xmlRootName || 'records').replace(/[^A-Za-z0-9_]/g, '_');
          const row  = (xmlRowName  || 'row').replace(/[^A-Za-z0-9_]/g, '_');
          await saveTextFile(`${db}_${tname}_${ts}.xml`, 'application/xml', false, async (write) => {
            await write(xmlBegin(root));
            await streamTableRows(conn, db, tname, async (rows, info) => {
              await write(xmlRowsChunk(rows, row));
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
            await write(xmlEnd(root));
          });
        } else if (format === 'html') {
          await saveTextFile(`${db}_${tname}_${ts}.html`, 'text/html', false, async (write) => {
            let columns: string[] = [];
            let wroteHeader = false;
            await streamTableRows(conn, db, tname, async (rows, info) => {
              if (!wroteHeader) {
                columns = Object.keys(rows[0] ?? {});
                await write(htmlBegin(`${db}.${tname}`, includeHeader ? columns : []));
                wroteHeader = true;
              }
              await write(htmlRowsChunk(columns, rows));
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
            if (!wroteHeader) await write(htmlBegin(`${db}.${tname}`, []));
            await write(htmlEnd());
          });
        } else if (format === 'xls' || format === 'xlsx') {
          const acc = createExcelAccumulator();
          let columns: string[] = [];
          let wroteHeader = false;
          await streamTableRows(conn, db, tname, (rows, info) => {
            if (!wroteHeader) {
              columns = Object.keys(rows[0] ?? {});
              if (includeHeader && columns.length > 0) acc.setHeader(columns);
              wroteHeader = true;
            }
            acc.addRows(rows);
            setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
          }, { pageSize });
          if (targetDir) {
            await saveBytesFile(`${db}_${tname}_${ts}.${format}`, fmtInfo.mime, acc.toBytes(format, tname));
          } else {
            acc.download(`${db}_${tname}_${ts}.${format}`, format, tname);
          }
        } else if (format === 'dbf') {
          // DBF 没有可流式追加的格式（要在 header 里写记录数），先把行收集好再一次性写
          const collected: Record<string, unknown>[] = [];
          let columns: string[] = [];
          await streamTableRows(conn, db, tname, (rows, info) => {
            if (columns.length === 0 && rows[0]) columns = Object.keys(rows[0]);
            for (const r of rows) collected.push(r);
            setProgress((p) => ({ ...p, msg: `读取 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
          }, { pageSize });
          if (columns.length === 0) {
            // 空表：跳过但提示
            message.warning(`表 ${tname} 没有数据 / 字段，已跳过`);
            continue;
          }
          setProgress((p) => ({ ...p, msg: `生成 DBF: ${tname}（${collected.length} 行）` }));
          const fields = inferDbfFields(columns, collected);
          const buf = writeDBF(columns, collected, fields);
          await saveBytesFile(`${db}_${tname}_${ts}.dbf`, 'application/x-dbf', buf);
        } else if (format === 'accdb') {
          // accdb 不能在浏览器端真正生成；同时给出 SQL 脚本作为替代
          // 用一个 ACCDB SQL 风格脚本 + 显式说明文件
          await saveTextFile(`${db}_${tname}_${ts}.access.sql`, 'text/plain', false, async (write) => {
            await write(`-- 由 Navicat 自动生成的 Access (Jet SQL) 脚本\n`);
            await write(`-- 表: ${tname}    导出时间: ${new Date().toLocaleString()}\n`);
            await write(`-- 用法: 在 MS Access 里通过\n--   "查询设计 → SQL 视图" 粘贴执行\n--   或 OleDb / ODBC 命令工具批量导入\n\n`);
            // 1) Jet SQL 风格的 CREATE TABLE
            try {
              const cols = await getTableColumns(conn, db, tname);
              if (cols.length > 0) {
                await write(`DROP TABLE [${tname}];\n`);
                const lines = cols.map((c) => {
                  const t = mapToJetType(String(c.type ?? ''));
                  const nn = c.nullable ? '' : ' NOT NULL';
                  const pk = c.pk ? ' PRIMARY KEY' : '';
                  return `  [${c.name}] ${t}${nn}${pk}`;
                });
                await write(`CREATE TABLE [${tname}] (\n${lines.join(',\n')}\n);\n\n`);
              }
            } catch (e: any) {
              await write(`-- ! 无法生成 CREATE TABLE: ${e?.message ?? e}\n\n`);
            }
            // 2) INSERT 语句（Access 不支持多行 VALUES，所以 rowsPerStatement=1）
            let columns: string[] = [];
            await streamTableRows(conn, db, tname, async (rows, info) => {
              if (columns.length === 0) columns = Object.keys(rows[0] ?? {});
              if (columns.length > 0) {
                // Access 用方括号包裹标识符
                await write(insertSqlChunk(tname, columns, rows, { quote: '"', rowsPerStatement: 1 })
                  .replace(/INSERT INTO "([^"]+)"/g, 'INSERT INTO [$1]')
                  .replace(/\("([^"]+)"/g, '([$1]')
                  .replace(/,"([^"]+)"/g, ',[$1]'));
              }
              setProgress((p) => ({ ...p, msg: `导出 ${tname}: ${info.offset + rows.length}/${info.total} 行` }));
            }, { pageSize });
          });
          message.warning(`MS Access 数据库 (.accdb) 需要 ACE 驱动，浏览器端无法直接生成；已为表 ${tname} 导出含 CREATE TABLE + INSERT 的 Jet SQL 脚本（${db}_${tname}_${ts}.access.sql）。`);
        }
      }

      message.success(targetDir
        ? `导出完成，共 ${selectedTables.length} 个对象，已写入 ${targetDir}`
        : `导出完成，共 ${selectedTables.length} 个对象`);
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
      title="导出向导"
      width={760}
      footer={
        <Space>
          <Button disabled={step === 0 || running} onClick={() => setStep(step - 1)}>上一步</Button>
          {step < 3 && <Button type="primary" onClick={() => setStep(step + 1)}>下一步</Button>}
          {step === 3 && (
            <Button type="primary" icon={<CloudDownloadOutlined />} loading={running} onClick={run}>
              开始导出
            </Button>
          )}
          <Button onClick={onClose}>取消</Button>
        </Space>
      }
    >
      <Steps
        size="small"
        current={step}
        items={[{ title: '格式' }, { title: '源' }, { title: '对象' }, { title: '选项' }]}
      />

      {step === 0 && (
        <Card size="small" style={{ marginTop: 12 }} title="选择导出格式">
          <Radio.Group value={format} onChange={(e) => setFormat(e.target.value)} style={{ width: '100%' }}>
            <Space direction="vertical" style={{ width: '100%' }}>
              {EXPORT_FORMAT_LIST.map((f) => (
                <Radio key={f.key} value={f.key} disabled={!f.supported && f.key !== 'accdb'}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {FORMAT_ICONS[f.key]}
                    <strong>{f.label}</strong>
                    <span style={{ color: '#888' }}>· {f.desc}</span>
                    {f.binary  && <Tag color="blue" style={{ marginLeft: 4 }}>二进制</Tag>}
                    {f.streaming && <Tag color="green" style={{ marginLeft: 0 }}>流式</Tag>}
                    {!f.supported && <Tag color="orange" style={{ marginLeft: 0 }}>需驱动</Tag>}
                  </span>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
          {!fmtInfo.supported && fmtInfo.note && (
            <Alert type="warning" showIcon style={{ marginTop: 12 }}
              message={`${fmtInfo.label} 受限`}
              description={fmtInfo.note}
            />
          )}
        </Card>
      )}

      {step === 1 && (
        <Card size="small" style={{ marginTop: 12 }} title="源">
          <Space direction="vertical" style={{ width: '100%' }}>
            <div>
              <span style={{ marginRight: 8 }}>连接:</span>
              <Select size="small" style={{ width: 320 }} value={conn} onChange={(v) => { setConn(v); setDb(''); }}
                options={connections.map((c) => ({ value: c.name, label: c.name }))} />
            </div>
            <div>
              <span style={{ marginRight: 8 }}>数据库:</span>
              <Select size="small" style={{ width: 320 }} value={db || undefined} onChange={setDb}
                options={dbsForConn.map((d) => ({ value: d }))} />
            </div>
          </Space>
        </Card>
      )}

      {step === 2 && (
        <Card size="small" style={{ marginTop: 12 }} title={`选择对象 (${selectedTables.length}/${tables.length})`}>
          {tables.length === 0
            ? <Empty description={db ? '加载中或该库无表' : '请先选择数据库'} />
            : (
              <Tree
                checkable
                defaultExpandAll
                checkedKeys={checkedKeys}
                onCheck={(k) => setCheckedKeys(Array.isArray(k) ? k : k.checked)}
                treeData={treeData}
              />
            )}
        </Card>
      )}

      {step === 3 && (
        <Card size="small" style={{ marginTop: 12 }} title={`导出选项 — ${fmtInfo.label}`}>
          <Space direction="vertical" style={{ width: '100%' }} size={8}>

            {(format === 'csv' || format === 'txt' || format === 'html' || format === 'xls' || format === 'xlsx') && (
              <div><Switch checked={includeHeader} onChange={setIncludeHeader} /> 包含表头</div>
            )}

            {(format === 'csv' || format === 'txt') && (
              <div><Switch checked={includeBom} onChange={setIncludeBom} /> UTF-8 BOM (Excel 中文兼容)</div>
            )}

            {format === 'csv' && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span>字段分隔:</span>
                <Input size="small" style={{ width: 80 }} value={csvDelimiter} maxLength={2} onChange={(e) => setCsvDelimiter(e.target.value || ',')} />
                <span style={{ color: '#888', fontSize: 12 }}>常用：, 或 ;</span>
              </div>
            )}

            {format === 'txt' && (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>字段分隔:</span>
                  <Input size="small" style={{ width: 80 }} value={txtDelimiter} onChange={(e) => setTxtDelimiter(e.target.value || '\\t')} />
                  <span style={{ color: '#888', fontSize: 12 }}>支持 \t 转义；默认制表符</span>
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>行结束:</span>
                  <Select size="small" style={{ width: 120 }} value={recordSep} onChange={setRecordSep}
                    options={[{ value: '\\n', label: 'LF (\\n)' }, { value: '\\r\\n', label: 'CRLF (\\r\\n)' }]} />
                </div>
              </>
            )}

            {format === 'sql' && (
              <Space direction="vertical" size={4}>
                <div><Switch checked={sqlIncludeStructure} onChange={setSqlIncludeStructure} /> 包含结构 (CREATE TABLE)</div>
                <div><Switch checked={sqlIncludeData} onChange={setSqlIncludeData} /> 包含数据 (INSERT INTO)</div>
                <div><Switch checked={sqlAddDropTable} onChange={setSqlAddDropTable} /> 包含 DROP TABLE IF EXISTS</div>
              </Space>
            )}

            {format === 'xml' && (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>根节点:</span>
                  <Input size="small" style={{ width: 160 }} value={xmlRootName} onChange={(e) => setXmlRootName(e.target.value || 'records')} />
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>行节点:</span>
                  <Input size="small" style={{ width: 160 }} value={xmlRowName} onChange={(e) => setXmlRowName(e.target.value || 'row')} />
                </div>
              </>
            )}

            {format === 'json' && (
              <div><Switch checked={jsonPretty} onChange={setJsonPretty} /> 格式化输出 (Pretty)</div>
            )}

            {format === 'html' && (
              <div style={{ color: '#888' }}>HTML 默认带轻量样式表 (border-collapse, 字号 12px)，可直接打印。</div>
            )}

            {(format === 'xls' || format === 'xlsx') && (
              <Alert
                type="info" showIcon
                message="Excel 不能流式追加"
                description="xls / xlsx 是带索引的容器格式，导出时需要把整个表先收集到内存再写入。导出超过百万行的大表请优先选 CSV / SQL / JSON。"
              />
            )}

            {format === 'dbf' && (
              <Alert
                type="info" showIcon
                message="DBase III 兼容写入"
                description={'字段类型按样本自动推断 (C / N / D / L)；字段名将被截断到 10 字节并做 ASCII 化。和 Excel 类似，DBF 不能流式追加，需要在内存里收集后整表写入。'}
              />
            )}

            {format === 'accdb' && (
              <Alert
                type="warning" showIcon
                message="MS Access (.accdb) 受限"
                description={
                  <>
                    Access 数据库需要本地的 Microsoft ACE OLE DB 驱动 (Windows + Office) 才能创建。我们会为每个选中的表导出一份
                    <strong>用方括号引号风格的 INSERT 语句</strong>（保存为 .access.sql）；在 Access 里通过
                    <strong> 「查询设计 → SQL 视图」 </strong>粘贴执行即可写入。如需 .accdb 二进制文件，请用 Access 自带的导入向导，或安装 mdb-tools / OleDb 自行转换。
                  </>
                }
              />
            )}

            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>导出目录:</span>
              <Input
                size="small"
                readOnly
                value={exportDir || (nativeFileExport
                  ? (selectedTables.length > 1 ? '多表导出将先选择一次文件夹' : '未指定则使用浏览器下载')
                  : '当前环境仅支持浏览器下载')}
                style={{ flex: 1, minWidth: 0 }}
              />
              <Button size="small" disabled={!nativeFileExport || running} onClick={pickExportDir}>选择文件夹</Button>
              {exportDir && (
                <Button size="small" disabled={running} onClick={() => setExportDir('')}>改用下载</Button>
              )}
            </div>

            <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>流式批大小:</span>
              <InputNumber
                size="small"
                min={100}
                max={50000}
                step={500}
                value={streamBatch}
                onChange={(v) => setStreamBatch(typeof v === 'number' ? v : 2000)}
                disabled={format === 'dbf' || format === 'xls' || format === 'xlsx'}
              />
              <span style={{ color: '#888', fontSize: 12 }}>
                {fmtInfo.streaming ? '每批通过 IPC 取多少行' : '该格式整表收集后一次性写入，批大小仅影响内存增长节奏'}
              </span>
            </div>

            <div style={{ marginTop: 8, color: '#666', fontSize: 12 }}>
              将导出 {selectedTables.length} 个对象 ({format.toUpperCase()})。
              {exportDir
                ? `所有文件会直接写入该文件夹：${exportDir}`
                : nativeFileExport && selectedTables.length > 1
                  ? '多表导出会先选择一次文件夹，然后把全部文件写入同一目录。'
                  : '未指定目录时使用浏览器下载。'}
              {fmtInfo.streaming ? ' 流式格式会按批读取并写入，不会一次性加载整表。' : ''}
            </div>

            {running && (
              <div style={{ marginTop: 8 }}>
                <Progress percent={progress.total ? Math.round((progress.current / progress.total) * 100) : 0} />
                <div style={{ color: '#666', fontSize: 12, marginTop: 4 }}>{progress.msg}</div>
              </div>
            )}
          </Space>
        </Card>
      )}
    </Modal>
  );
};

export default ExportWizardDialog;

/** 把通用 SQL 类型粗略映射到 MS Access (Jet) 支持的类型。 */
function mapToJetType(t: string): string {
  const lower = t.toLowerCase();
  if (/bool|bit\b/.test(lower)) return 'YESNO';
  if (/tinyint|byte\b/.test(lower)) return 'BYTE';
  if (/smallint|int2/.test(lower)) return 'SHORT';
  if (/bigint|int8/.test(lower)) return 'LONG'; // Access 没有 BIGINT，用 LONG 兜底
  if (/int\b|integer/.test(lower)) return 'LONG';
  if (/double|float8/.test(lower)) return 'DOUBLE';
  if (/float|real/.test(lower)) return 'SINGLE';
  if (/decimal|numeric|number/.test(lower)) {
    const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
    return m ? `DECIMAL(${m[1]},${m[2]})` : 'DECIMAL(18,4)';
  }
  if (/datetime|timestamp/.test(lower)) return 'DATETIME';
  if (/date\b/.test(lower)) return 'DATETIME';
  if (/time\b/.test(lower)) return 'DATETIME';
  if (/text|clob|longtext/.test(lower)) return 'MEMO';
  if (/blob|binary|varbinary|bytea/.test(lower)) return 'LONGBINARY';
  // varchar(N) / char(N) / nvarchar(N)
  const m = lower.match(/(?:varchar|nvarchar|char|nchar|character\s+varying)\s*\(\s*(\d+)\s*\)/);
  if (m) {
    const n = Math.min(255, Math.max(1, Number(m[1])));
    return `VARCHAR(${n})`;
  }
  return 'VARCHAR(255)';
}
