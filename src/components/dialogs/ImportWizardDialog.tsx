import React, { useEffect, useState } from 'react';
import {
  Modal, Steps, Radio, Input, Button, Space, Card, Table, message, Select,
  Form, Tag, Progress, Alert, Switch
} from 'antd';
import {
  CheckCircleOutlined, FolderOpenOutlined, FileTextOutlined,
  FileExcelOutlined, CodeOutlined, FileMarkdownOutlined
} from '@ant-design/icons';
import { useConnections } from '../../store/connections';
import {
  listTables, getTableColumns, bulkInsert, executeScript
} from '../../services/dbService';
import {
  pickFile, parseImportFile, detectFormatByExt, ImportFormat, ParseResult
} from '../../utils/fileIO';

interface Props { open: boolean; onClose: () => void; }

const FORMATS: { key: ImportFormat; label: string; ext: string; desc: string; icon: React.ReactNode }[] = [
  { key: 'csv',  label: 'CSV',                ext: '.csv',           desc: '逗号分隔的值',                  icon: <FileTextOutlined /> },
  { key: 'tsv',  label: 'TSV',                ext: '.tsv',           desc: 'Tab 分隔（同 CSV）',            icon: <FileTextOutlined /> },
  { key: 'txt',  label: 'TXT',                ext: '.txt',           desc: '自定义分隔符',                  icon: <FileTextOutlined /> },
  { key: 'json', label: 'JSON',               ext: '.json',          desc: '行数组 [{...}, {...}]',         icon: <CodeOutlined /> },
  { key: 'xml',  label: 'XML',                ext: '.xml',           desc: '从导出 XML 还原',               icon: <FileMarkdownOutlined /> },
  { key: 'xlsx', label: 'Excel (xlsx / xls)', ext: '.xlsx,.xls',     desc: '微软 Excel 工作簿',             icon: <FileExcelOutlined /> },
  { key: 'sql',  label: 'SQL 脚本',            ext: '.sql',           desc: '直接执行整个文件（不走映射）',  icon: <CodeOutlined /> }
];

const ImportWizardDialog: React.FC<Props> = ({ open, onClose }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [step, setStep] = useState(0);
  const [format, setFormat] = useState<ImportFormat>('csv');
  const [file, setFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);

  // 解析结果
  const [parseRes, setParseRes] = useState<ParseResult | null>(null);
  const [sheetName, setSheetName] = useState<string | undefined>();
  const [encoding, setEncoding] = useState('utf-8');
  const [delimiter, setDelimiter] = useState(',');
  const [hasHeader, setHasHeader] = useState(true);

  // 目标
  const [conn, setConn] = useState<string>('');
  const [db, setDb] = useState<string>('');
  const [targetTable, setTargetTable] = useState('');
  const [targetTables, setTargetTables] = useState<string[]>([]);
  const [targetCols, setTargetCols] = useState<{ name: string; type: string }[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'append' | 'replace' | 'update' | 'copy'>('append');

  // 执行
  const [running, setRunning] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [execLog, setExecLog] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setStep(0);
      setFile(null); setParseRes(null);
      setSheetName(undefined); setHasHeader(true);
      setMapping({}); setTargetTable('');
      setResultMsg(null); setExecLog([]);
      setConn(connections[0]?.name ?? '');
      setDb('');
    }
    // eslint-disable-next-line
  }, [open]);

  const dbsForConn = conn ? (cache[conn]?.databases ?? []) : [];

  // 自动选库
  useEffect(() => {
    if (conn && !db && dbsForConn[0]) setDb(dbsForConn[0]);
    // eslint-disable-next-line
  }, [conn, dbsForConn]);

  // 切库 → 拉表
  useEffect(() => {
    if (!conn || !db) { setTargetTables([]); return; }
    listTables(conn, db).then((tbs) => setTargetTables(tbs.map((t) => t.name))).catch(() => setTargetTables([]));
  }, [conn, db]);

  // 切表 → 拉列做自动映射
  useEffect(() => {
    if (!conn || !db || !targetTable) { setTargetCols([]); return; }
    getTableColumns(conn, db, targetTable).then((cols) => {
      const minimal = cols.map((c) => ({ name: c.name, type: c.type }));
      setTargetCols(minimal);
      const m: Record<string, string> = {};
      const names = minimal.map((c) => c.name);
      (parseRes?.headers ?? []).forEach((h) => {
        // 同名匹配
        if (names.includes(h)) m[h] = h;
        else {
          // 大小写不敏感 + 下划线/驼峰互转 简单匹配
          const lower = h.toLowerCase().replace(/[_\s-]/g, '');
          const hit = names.find((n) => n.toLowerCase().replace(/[_\s-]/g, '') === lower);
          if (hit) m[h] = hit;
        }
      });
      setMapping(m);
    }).catch(() => setTargetCols([]));
  }, [conn, db, targetTable]); // eslint-disable-line

  // ========= 文件选择与解析 =========
  const fileAccept = FORMATS.find((f) => f.key === format)?.ext ?? '*';
  const choose = async () => {
    const f = await pickFile(fileAccept);
    if (!f) return;
    // 智能识别格式
    const detected = detectFormatByExt(f.name);
    if (detected && detected !== format) setFormat(detected);
    setFile(f);
    await runParse(f, detected ?? format, { encoding, sheetName, delimiter, hasHeader });
  };

  const runParse = async (
    f: File,
    fmt: ImportFormat,
    opts: { encoding?: string; sheetName?: string; delimiter?: string; hasHeader?: boolean }
  ) => {
    setParsing(true);
    setParseRes(null);
    try {
      const r = await parseImportFile(f, fmt, opts);
      setParseRes(r);
      // 解析成功后清空之前的字段映射，避免源字段名变了还沿用旧映射
      setMapping({});
      if (r.sqlScript) {
        message.success(`SQL 文件已加载 (${(f.size / 1024).toFixed(1)} KB)，将作为脚本执行`);
      } else if (r.sheets && r.sheets.length > 1 && !opts.sheetName) {
        message.info(`检测到 ${r.sheets.length} 个工作表，已选择第一个；可在下一步切换`);
      } else {
        message.success(`解析完成: ${r.rows.length} 行 / ${r.headers.length} 字段`);
      }
    } catch (e: any) {
      message.error(`解析失败: ${e.message ?? e}`);
    } finally {
      setParsing(false);
    }
  };

  // 切换 sheet 重新解析
  const onSheetChange = async (newSheet: string) => {
    setSheetName(newSheet);
    if (file) await runParse(file, format, { encoding, sheetName: newSheet, delimiter, hasHeader });
  };

  // 切换分隔符 / 编码后重新解析
  const onTextOptionsChange = async (opts: Partial<{ encoding: string; delimiter: string }>) => {
    if (opts.encoding !== undefined) setEncoding(opts.encoding);
    if (opts.delimiter !== undefined) setDelimiter(opts.delimiter);
    if (file && (format === 'csv' || format === 'tsv' || format === 'txt')) {
      await runParse(file, format, {
        encoding: opts.encoding ?? encoding,
        delimiter: opts.delimiter ?? delimiter,
        hasHeader
      });
    }
  };

  // 切换"首行作为字段名"后重新解析（CSV / TSV / TXT / Excel 都受影响）
  const onHasHeaderChange = async (v: boolean) => {
    setHasHeader(v);
    if (file && (format === 'csv' || format === 'tsv' || format === 'txt' || format === 'xlsx')) {
      await runParse(file, format, { encoding, delimiter, sheetName, hasHeader: v });
    }
  };

  // ========= 执行导入 =========
  const log = (s: string) => setExecLog((cur) => [...cur, `[${new Date().toLocaleTimeString()}] ${s}`]);

  const run = async () => {
    if (!conn) { message.error('请选择目标连接'); return; }

    setRunning(true);
    setExecLog([]);
    setResultMsg(null);

    try {
      // === SQL 脚本模式：直接整文件执行 ===
      if (format === 'sql' && parseRes?.sqlScript) {
        log(`执行 SQL 脚本 (${(file?.size ?? 0 / 1024).toFixed(1)} KB)...`);
        const r = await executeScript(conn, parseRes.sqlScript, db || undefined);
        log(`✓ ${r.totalOk} 条成功, ✗ ${r.totalFail} 条失败`);
        if (r.totalFail > 0) {
          const fails = r.results.filter((x) => !x.ok).slice(0, 10);
          for (const f of fails) log(`  ✗ ${f.error?.slice(0, 100)}`);
        }
        setResultMsg(r.totalFail === 0
          ? `✓ 脚本执行成功，共 ${r.totalOk} 条语句`
          : `⚠ 部分成功: ${r.totalOk} / ${r.totalFail + r.totalOk}`);
        message.success('SQL 脚本执行完成');
        return;
      }

      // === 表数据导入模式 ===
      if (!db || !targetTable) { message.error('请选择目标库和表'); return; }
      if (!parseRes || parseRes.rows.length === 0) { message.error('文件为空'); return; }

      const targetColumns = Object.values(mapping).filter(Boolean);
      if (targetColumns.length === 0) { message.error('未配置任何字段映射'); return; }

      log(`目标: ${conn}/${db}/${targetTable}`);
      log(`模式: ${MODE_LABEL[mode]}`);
      log(`映射字段: ${Object.entries(mapping).filter(([, v]) => v).map(([k, v]) => `${k} → ${v}`).join(', ')}`);

      const transformed = parseRes.rows.map((srcRow) => {
        const out: Record<string, unknown> = {};
        for (const [src, tgt] of Object.entries(mapping)) {
          if (tgt) out[tgt] = srcRow[src];
        }
        return out;
      });

      log(`正在写入 ${transformed.length} 行...`);
      const r = await bulkInsert(conn, db, targetTable, targetColumns, transformed, mode);
      log(`✓ 完成: ${r.affectedRows} 行受影响`);
      setResultMsg(`✓ 成功导入 ${r.affectedRows} 行`);
      message.success(`导入完成: ${r.affectedRows} 行`);
    } catch (e: any) {
      log(`✗ 错误: ${e.message ?? e}`);
      setResultMsg(`✗ 导入失败: ${e.message ?? e}`);
      message.error(`导入失败: ${e.message ?? e}`);
    } finally {
      setRunning(false);
    }
  };

  // ========= UI 步骤逻辑 =========
  const isSqlMode = format === 'sql';
  const totalSteps = isSqlMode ? 3 : 5;
  const stepItems = isSqlMode
    ? [{ title: '类型' }, { title: '文件' }, { title: '执行' }]
    : [{ title: '类型' }, { title: '文件' }, { title: '目标' }, { title: '映射' }, { title: '执行' }];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="导入向导"
      width={820}
      footer={
        <Space>
          <Button disabled={step === 0 || running} onClick={() => setStep(step - 1)}>上一步</Button>
          {step < totalSteps - 1 && (
            <Button
              type="primary"
              disabled={
                (step === 1 && !parseRes) ||
                (step === 2 && !isSqlMode && !targetTable)
              }
              onClick={() => setStep(step + 1)}
            >下一步</Button>
          )}
          {step === totalSteps - 1 && (
            <Button type="primary" loading={running} onClick={run}>开始导入</Button>
          )}
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      <Steps size="small" current={step} items={stepItems} />

      {/* === 第 0 步：选格式 === */}
      {step === 0 && (
        <Card size="small" style={{ marginTop: 12 }} title="选择文件格式">
          <Radio.Group value={format} onChange={(e) => {
            setFormat(e.target.value);
            setFile(null); setParseRes(null);
          }}>
            <Space direction="vertical" style={{ width: '100%' }}>
              {FORMATS.map((f) => (
                <Radio key={f.key} value={f.key}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    {f.icon}
                    <strong>{f.label}</strong>
                    <span style={{ color: '#888' }}>· {f.ext}</span>
                    <span style={{ color: '#888' }}>· {f.desc}</span>
                  </span>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
        </Card>
      )}

      {/* === 第 1 步：选文件 + 解析选项 === */}
      {step === 1 && (
        <Card size="small" style={{ marginTop: 12 }} title="选择源文件">
          <Space wrap>
            <Input value={file?.name ?? ''} readOnly style={{ width: 380 }} placeholder="选择文件..." />
            <Button icon={<FolderOpenOutlined />} onClick={choose}>浏览</Button>
            {file && <Tag color="blue">{(file.size / 1024).toFixed(1)} KB</Tag>}
            {parsing && <Tag color="processing">解析中...</Tag>}
          </Space>

          {/* 文本类格式选项 */}
          {(format === 'csv' || format === 'tsv' || format === 'txt') && (
            <div style={{ marginTop: 12, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <div>
                <span style={{ marginRight: 6 }}>编码:</span>
                <Select size="small" style={{ width: 130 }} value={encoding}
                  onChange={(v) => onTextOptionsChange({ encoding: v })}
                  options={['utf-8', 'gbk', 'gb18030', 'big5', 'latin1'].map((v) => ({ value: v }))}
                />
              </div>
              <div>
                <span style={{ marginRight: 6 }}>分隔符:</span>
                <Select size="small" style={{ width: 130 }} value={delimiter}
                  onChange={(v) => onTextOptionsChange({ delimiter: v })}
                  options={[
                    { value: ',', label: ', (逗号)' },
                    { value: ';', label: '; (分号)' },
                    { value: '\t', label: '\\t (Tab)' },
                    { value: '|', label: '| (竖线)' }
                  ]}
                />
              </div>
              <div>
                <Switch size="small" checked={hasHeader} onChange={onHasHeaderChange} /> 首行作为字段名
              </div>
            </div>
          )}

          {/* Excel 也支持是否把首行当字段名 */}
          {format === 'xlsx' && (
            <div style={{ marginTop: 12 }}>
              <Switch size="small" checked={hasHeader} onChange={onHasHeaderChange} /> 首行作为字段名
            </div>
          )}

          {/* Excel sheet 选择 */}
          {format === 'xlsx' && parseRes?.sheets && parseRes.sheets.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <span style={{ marginRight: 6 }}>工作表:</span>
              <Select
                size="small"
                style={{ width: 280 }}
                value={sheetName ?? parseRes.sheets[0].name}
                onChange={onSheetChange}
                options={parseRes.sheets.map((s) => ({
                  value: s.name,
                  label: `${s.name} (${s.rowCount} 行)`
                }))}
              />
            </div>
          )}

          {/* 解析预览 */}
          {parseRes && !parseRes.sqlScript && parseRes.rows.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <Tag color="green" icon={<CheckCircleOutlined />}>
                已解析 {parseRes.rows.length} 行 / {parseRes.headers.length} 字段
              </Tag>
              <div style={{
                marginTop: 8, maxHeight: 200, overflow: 'auto',
                border: '1px solid #e8e8e8', borderRadius: 4
              }}>
                <Table
                  size="small" bordered={false} pagination={false}
                  columns={parseRes.headers.slice(0, 10).map((h) => ({
                    title: h, dataIndex: h, ellipsis: true, width: 120,
                    render: (v: unknown) => v === null || v === undefined
                      ? <span style={{ color: '#999' }}>null</span>
                      : String(v)
                  }))}
                  dataSource={parseRes.rows.slice(0, 5).map((r, i) => ({ key: i, ...r }))}
                />
                <div style={{ padding: '4px 8px', color: '#888', fontSize: 11 }}>
                  仅显示前 5 行 / {Math.min(10, parseRes.headers.length)} 字段
                </div>
              </div>
            </div>
          )}

          {parseRes?.sqlScript && (
            <Alert
              style={{ marginTop: 12 }}
              type="info"
              message="SQL 脚本模式"
              description={`此模式下文件会作为整个 SQL 脚本送入数据库执行。共 ${parseRes.sqlScript.length} 字符，预计 ${parseRes.sqlScript.split(';').length - 1} 条语句。`}
            />
          )}
        </Card>
      )}

      {/* === 第 2 步：选目标 (非 SQL 模式) === */}
      {step === 2 && !isSqlMode && (
        <Card size="small" style={{ marginTop: 12 }} title="目标位置">
          <Form layout="vertical" size="small">
            <Form.Item label="连接" required>
              <Select value={conn} onChange={(v) => { setConn(v); setDb(''); }}
                options={connections.map((c) => ({ value: c.name, label: c.name }))} />
            </Form.Item>
            <Form.Item label="数据库" required>
              <Select value={db || undefined} onChange={setDb} options={dbsForConn.map((d) => ({ value: d }))} />
            </Form.Item>
            <Form.Item label="目标表" required>
              <Select
                value={targetTable || undefined}
                onChange={setTargetTable}
                showSearch
                options={targetTables.map((t) => ({ value: t }))}
                placeholder="选择已存在的表"
              />
            </Form.Item>
          </Form>
        </Card>
      )}

      {/* === 第 2 步：SQL 模式直接显示目标 === */}
      {step === 2 && isSqlMode && (
        <Card size="small" style={{ marginTop: 12 }} title="执行环境">
          <Form layout="vertical" size="small">
            <Form.Item label="连接" required>
              <Select value={conn} onChange={(v) => { setConn(v); setDb(''); }}
                options={connections.map((c) => ({ value: c.name, label: c.name }))} />
            </Form.Item>
            <Form.Item label="默认数据库（可选）" help="不选则使用脚本里的 USE 语句">
              <Select value={db || undefined} onChange={setDb} allowClear
                options={dbsForConn.map((d) => ({ value: d }))} />
            </Form.Item>
          </Form>

          {execLog.length > 0 && (
            <div style={{
              marginTop: 12, maxHeight: 220, overflow: 'auto',
              background: '#1e1e1e', color: '#e6e9ef', padding: 10,
              fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
            }}>
              {execLog.map((l, i) => <div key={i}>{l}</div>)}
            </div>
          )}
          {running && <Progress percent={50} status="active" showInfo={false} style={{ marginTop: 12 }} />}
          {resultMsg && (
            <Alert
              style={{ marginTop: 12 }}
              type={resultMsg.startsWith('✓') ? 'success' : resultMsg.startsWith('⚠') ? 'warning' : 'error'}
              message={resultMsg}
            />
          )}
        </Card>
      )}

      {/* === 第 3 步：字段映射 === */}
      {step === 3 && !isSqlMode && (
        <Card size="small" style={{ marginTop: 12 }} title={`字段映射 (${parseRes?.headers.length ?? 0} 源 → ${targetCols.length} 目标)`}>
          {targetCols.length === 0 ? <Alert type="warning" message="请先选择目标表" /> : (
            <>
              <div style={{ marginBottom: 8, display: 'flex', gap: 8 }}>
                <Button size="small" onClick={() => {
                  // 全部按同名映射
                  const m: Record<string, string> = {};
                  const names = targetCols.map((c) => c.name);
                  (parseRes?.headers ?? []).forEach((h) => { if (names.includes(h)) m[h] = h; });
                  setMapping(m);
                }}>同名自动映射</Button>
                <Button size="small" onClick={() => setMapping({})}>清空映射</Button>
              </div>
              <Table
                size="small" bordered pagination={false}
                dataSource={(parseRes?.headers ?? []).map((h) => ({
                  key: h,
                  src: h,
                  sample: String(parseRes?.rows[0]?.[h] ?? '').slice(0, 40),
                  tgt: mapping[h] ?? ''
                }))}
                columns={[
                  { title: '源字段', dataIndex: 'src', width: 200 },
                  { title: '示例值', dataIndex: 'sample', ellipsis: true },
                  {
                    title: '目标字段', dataIndex: 'tgt', width: 240,
                    render: (_, r) => (
                      <Select size="small" style={{ width: '100%' }}
                        value={mapping[r.src] || undefined}
                        onChange={(v) => setMapping((m) => ({ ...m, [r.src]: v ?? '' }))}
                        allowClear
                        showSearch
                        options={targetCols.map((c) => ({
                          value: c.name,
                          label: <span>{c.name} <span style={{ color: '#999' }}>· {c.type}</span></span>
                        }))}
                        placeholder="(忽略此列)"
                      />
                    )
                  }
                ]}
              />
              {/* 未映射的目标列提示 */}
              {(() => {
                const used = new Set(Object.values(mapping).filter(Boolean));
                const unmapped = targetCols.filter((c) => !used.has(c.name));
                if (unmapped.length === 0) return null;
                return (
                  <Alert
                    style={{ marginTop: 8 }}
                    type="info"
                    message={`未映射的目标字段 (${unmapped.length}): ${unmapped.map((c) => c.name).join(', ')}`}
                    description="这些字段会使用 NULL 或默认值"
                  />
                );
              })()}
            </>
          )}
        </Card>
      )}

      {/* === 第 4 步：模式选择 + 执行 === */}
      {step === 4 && !isSqlMode && (
        <Card size="small" style={{ marginTop: 12 }} title="导入模式">
          <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
            <Space direction="vertical">
              <Radio value="append">
                <strong>追加</strong> · 直接 INSERT 新行（主键冲突会报错）
              </Radio>
              <Radio value="copy">
                <strong>忽略冲突</strong> · INSERT IGNORE（主键冲突跳过）
              </Radio>
              <Radio value="update">
                <strong>替换冲突行</strong> · REPLACE INTO（主键冲突时覆盖）
              </Radio>
              <Radio value="replace">
                <strong>先清空再导入</strong> · TRUNCATE 后 INSERT
              </Radio>
            </Space>
          </Radio.Group>

          <div style={{ marginTop: 12, color: '#666', fontSize: 12 }}>
            将向 <Tag>{db}.{targetTable}</Tag> 写入 <Tag color="blue">{parseRes?.rows.length ?? 0}</Tag> 行，
            映射 <Tag>{Object.values(mapping).filter(Boolean).length}</Tag> 个字段。
          </div>

          {execLog.length > 0 && (
            <div style={{
              marginTop: 12, maxHeight: 220, overflow: 'auto',
              background: '#1e1e1e', color: '#e6e9ef', padding: 10,
              fontFamily: 'Consolas, monospace', fontSize: 11.5, borderRadius: 4
            }}>
              {execLog.map((l, i) => <div key={i}>{l}</div>)}
            </div>
          )}
          {running && <Progress percent={50} status="active" showInfo={false} style={{ marginTop: 12 }} />}
          {resultMsg && (
            <Alert
              style={{ marginTop: 12 }}
              type={resultMsg.startsWith('✓') ? 'success' : 'error'}
              message={resultMsg}
            />
          )}
        </Card>
      )}
    </Modal>
  );
};

const MODE_LABEL: Record<string, string> = {
  append: '追加',
  copy: '忽略冲突 (INSERT IGNORE)',
  update: '替换冲突 (REPLACE)',
  replace: '清空后导入 (TRUNCATE + INSERT)'
};

export default ImportWizardDialog;
