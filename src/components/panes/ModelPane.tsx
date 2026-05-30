import React, { useEffect, useState } from 'react';
import { Tooltip, message, Spin, Empty, Modal } from 'antd';
import {
  PlusOutlined,
  DeploymentUnitOutlined,
  ExportOutlined,
  ImportOutlined,
  SyncOutlined,
  LoadingOutlined
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { listTables, getTableColumns, getCreateTableDDL, streamDumpDatabase } from '../../services/dbService';
import { createBlobAccumulator } from '../../utils/fileIO';
import { DbType } from '../../utils/sqlDialects';

interface ModelTable {
  name: string;
  columns: { name: string; type: string; pk: boolean }[];
  x: number; y: number;
}

const ModelPane: React.FC<{ tab?: WorkTab }> = ({ tab }) => {
  const conn = tab?.connection;
  const db = tab?.database;
  const cache = useConnections((s) => s.cache);
  const connections = useConnections((s) => s.connections);
  const connType = connections.find((c) => c.name === conn)?.type as DbType | undefined;

  const [tables, setTables] = useState<ModelTable[]>([]);
  const [loading, setLoading] = useState(false);
  const [tabName, setTabName] = useState('图表 1');

  // 反向工程：从真实库拉表 + 列定义
  const reverseEngineer = async () => {
    if (!conn || !db) { message.error('该模型未关联数据库'); return; }
    setLoading(true);
    try {
      const tbs = await listTables(conn, db);
      const items: ModelTable[] = [];
      for (let i = 0; i < tbs.length; i++) {
        const t = tbs[i];
        const cols = await getTableColumns(conn, db, t.name);
        items.push({
          name: t.name,
          columns: cols.map((c) => ({ name: c.name, type: c.type, pk: !!c.pk })),
          // 自动布局：网格 4 列
          x: 40 + (i % 4) * 280,
          y: 40 + Math.floor(i / 4) * 240
        });
      }
      setTables(items);
      message.success(`已加载 ${items.length} 个表`);
    } catch (e: any) {
      message.error(`加载失败: ${e.message ?? e}`);
    } finally { setLoading(false); }
  };

  // 自动加载（如果是从右键菜单"逆向"打开的）
  useEffect(() => {
    if (conn && db) reverseEngineer();
    // eslint-disable-next-line
  }, [conn, db]);

  // 正向工程：把当前模型生成 CREATE TABLE 脚本
  const forwardEngineer = async () => {
    if (tables.length === 0) { message.warning('当前模型为空'); return; }
    if (!conn || !db) { message.error('未关联数据库'); return; }
    try {
      const acc = createBlobAccumulator();
      await streamDumpDatabase(
        conn, connType, db,
        (chunk) => acc.push(chunk),
        { includeStructure: true, includeData: false, addDropTable: false, pageSize: 2000 }
      );
      const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      acc.download(`${db}_model_${ts}.sql`, 'application/sql');
      message.success('模型 SQL 已下载');
    } catch (e: any) {
      message.error(`生成失败: ${e.message ?? e}`);
    }
  };

  const exportImage = () => {
    if (tables.length === 0) { message.info('无可导出'); return; }
    // 用 SVG XML 字符串触发下载
    const svg = document.querySelector('.model-canvas-svg') as SVGElement | null;
    if (!svg) { message.error('找不到 SVG 元素'); return; }
    const xml = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([xml], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `model_${db ?? 'untitled'}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    message.success('已导出 SVG');
  };

  const showDDL = async (tableName: string) => {
    if (!conn || !db) return;
    try {
      const ddl = await getCreateTableDDL(conn, db, tableName);
      Modal.info({
        title: `${tableName} DDL`,
        width: 800,
        content: <pre style={{ maxHeight: 500, overflow: 'auto', fontFamily: 'Consolas, monospace', fontSize: 12 }}>{ddl}</pre>
      });
    } catch (e: any) {
      message.error(e.message ?? e);
    }
  };

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs"><div className="sub-tab active">{tabName}</div></div>

      <div className="designer-toolbar">
        <Tooltip title="新建图表"><span className="act-btn" onClick={() => {
          setTables([]);
          setTabName(`图表 ${Date.now() % 100}`);
        }}><PlusOutlined style={{ color: '#3aa55a' }} />新建图表</span></Tooltip>
        <span className="act-divider" />
        <Tooltip title="正向工程：生成 CREATE TABLE 脚本"><span className="act-btn" onClick={forwardEngineer}>
          <DeploymentUnitOutlined />正向工程
        </span></Tooltip>
        <Tooltip title="反向工程：从数据库重新拉取"><span className="act-btn" onClick={reverseEngineer}>
          {loading ? <LoadingOutlined spin /> : <SyncOutlined />}反向工程
        </span></Tooltip>
        <span className="act-divider" />
        <Tooltip title="导出 SVG 图片"><span className="act-btn" onClick={exportImage}><ExportOutlined />导出图片</span></Tooltip>
        <Tooltip title="导出 SQL"><span className="act-btn" onClick={forwardEngineer}><ExportOutlined />导出 SQL</span></Tooltip>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--nv-text-muted)' }}>
          {db ? `数据库: ${db}` : '未关联数据库'} · {tables.length} 个表
        </span>
      </div>

      <Spin spinning={loading} indicator={<LoadingOutlined spin />} wrapperClassName="flex-fill">
        <div style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#f7f8fa', position: 'relative' }}>
          {tables.length === 0 ? (
            <Empty
              style={{ marginTop: 80 }}
              description={
                <div>
                  <div style={{ marginBottom: 8 }}>当前模型为空</div>
                  <a onClick={reverseEngineer}>从数据库反向工程载入</a>
                </div>
              }
            />
          ) : (
            <svg
              className="model-canvas-svg"
              width={Math.max(1200, tables.length * 280)}
              height={Math.max(700, Math.ceil(tables.length / 4) * 240 + 80)}
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto">
                  <path d="M0,0 L0,6 L8,3 z" fill="#3782c8" />
                </marker>
              </defs>
              {tables.map((t) => {
                const tableHeight = 28 + t.columns.length * 22;
                return (
                  <g key={t.name} transform={`translate(${t.x},${t.y})`} style={{ cursor: 'pointer' }}
                    onClick={() => showDDL(t.name)}>
                    <rect width={240} height={tableHeight} rx={4} fill="#fff" stroke="#bcc1c8" />
                    <rect width={240} height={28} rx={4} fill="#3782c8" />
                    <text x={10} y={19} fill="#fff" fontSize={13} fontWeight={600}>{t.name}</text>
                    {t.columns.map((c, i) => (
                      <g key={i}>
                        <line x1={0} y1={28 + i * 22} x2={240} y2={28 + i * 22} stroke="#eef0f3" />
                        <text x={10} y={28 + i * 22 + 15} fontSize={11} fill="#2c2e31">
                          {c.pk ? '🔑 ' : ''}{c.name}
                        </text>
                        <text x={230} y={28 + i * 22 + 15} fontSize={10} fill="#888" textAnchor="end">
                          {c.type}
                        </text>
                      </g>
                    ))}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </Spin>
    </div>
  );
};

export default ModelPane;
