import React, { useEffect, useState } from 'react';
import { Tooltip, Card, Select, Input, Spin, message, Radio } from 'antd';
import { PlusOutlined, ReloadOutlined, DatabaseOutlined, BarChartOutlined, PieChartOutlined, LineChartOutlined, LoadingOutlined } from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { executeSQL } from '../../services/dbService';

type ChartKind = 'bar' | 'line' | 'pie';

const ChartPane: React.FC<{ tab?: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [conn, setConn] = useState<string>(tab?.connection ?? connections[0]?.name ?? '');
  const [db, setDb] = useState<string>(tab?.database ?? '');
  const [kind, setKind] = useState<ChartKind>('bar');
  const [sql, setSql] = useState(
    tab?.object
      ? `SELECT * FROM \`${tab.object}\` LIMIT 20`
      : 'SELECT 1 AS x, 1 AS y'
  );
  const [labelCol, setLabelCol] = useState('');
  const [valueCol, setValueCol] = useState('');
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);

  const dbs = conn ? (cache[conn]?.databases ?? []) : [];

  useEffect(() => {
    if (conn && !db && dbs[0]) setDb(dbs[0]);
    // eslint-disable-next-line
  }, [conn]);

  const run = async () => {
    if (!conn) { message.error('请选择连接'); return; }
    setLoading(true);
    try {
      const r = await executeSQL(conn, sql, db || undefined);
      if (r.error) message.error(r.error);
      else {
        const data = r.rows ?? [];
        setRows(data);
        // 自动猜列
        if (data.length > 0) {
          const cols = Object.keys(data[0]);
          if (!labelCol || !cols.includes(labelCol)) setLabelCol(cols[0]);
          const numericCol = cols.find((c) => typeof data[0][c] === 'number') ?? cols[1] ?? cols[0];
          if (!valueCol || !cols.includes(valueCol)) setValueCol(numericCol);
        }
      }
    } catch (e: any) {
      message.error(`查询失败: ${e.message ?? e}`);
    } finally { setLoading(false); }
  };

  // 自动跑一次
  useEffect(() => {
    if (conn && tab?.object) run();
    // eslint-disable-next-line
  }, []);

  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
  const dataPoints = rows.map((r) => ({
    label: String(r[labelCol] ?? ''),
    value: Number(r[valueCol] ?? 0)
  }));
  const maxV = Math.max(1, ...dataPoints.map((d) => d.value));
  const sumV = dataPoints.reduce((a, b) => a + b.value, 0) || 1;
  const colors = ['#3782c8', '#3aa55a', '#e5a14d', '#9b6cd6', '#3aa5b3', '#cf222e', '#7c3aed', '#0891b2'];

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs"><div className="sub-tab active">图表</div></div>

      <div className="designer-toolbar">
        <Tooltip title="运行"><span className="act-btn" onClick={run}>
          {loading ? <LoadingOutlined spin /> : <PlusOutlined style={{ color: '#3aa55a' }} />}运行
        </span></Tooltip>
        <Tooltip title="刷新"><span className="act-btn" onClick={run}><ReloadOutlined />刷新</span></Tooltip>
        <span className="act-divider" />
        <Radio.Group size="small" value={kind} onChange={(e) => setKind(e.target.value)}>
          <Radio.Button value="bar"><BarChartOutlined /> 柱</Radio.Button>
          <Radio.Button value="line"><LineChartOutlined /> 线</Radio.Button>
          <Radio.Button value="pie"><PieChartOutlined /> 饼</Radio.Button>
        </Radio.Group>
        <span className="act-divider" />
        <span style={{ fontSize: 12 }}>
          连接: <Select size="small" style={{ width: 160 }} value={conn} onChange={(v) => { setConn(v); setDb(''); }}
            options={connections.map((c) => ({ value: c.name }))} />
        </span>
        <span style={{ fontSize: 12, marginLeft: 8 }}>
          库: <Select size="small" style={{ width: 140 }} value={db || undefined} onChange={setDb}
            options={dbs.map((d) => ({ value: d }))} />
        </span>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{ width: '36%', borderRight: '1px solid var(--nv-border-regular)', padding: 12, overflow: 'auto' }}>
          <div style={{ fontSize: 12, marginBottom: 6, color: 'var(--nv-text-secondary)' }}>查询 SQL</div>
          <Input.TextArea value={sql} onChange={(e) => setSql(e.target.value)} rows={8}
            style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
          {cols.length > 0 && (
            <>
              <div style={{ marginTop: 12, fontSize: 12, marginBottom: 4 }}>X 轴 / 标签列:</div>
              <Select size="small" style={{ width: '100%' }} value={labelCol} onChange={setLabelCol}
                options={cols.map((c) => ({ value: c }))} />
              <div style={{ marginTop: 8, fontSize: 12, marginBottom: 4 }}>Y 轴 / 数值列:</div>
              <Select size="small" style={{ width: '100%' }} value={valueCol} onChange={setValueCol}
                options={cols.map((c) => ({ value: c }))} />
              <div style={{ marginTop: 12, fontSize: 11, color: 'var(--nv-text-muted)' }}>
                返回 {rows.length} 行，{cols.length} 列
              </div>
            </>
          )}
        </div>

        <div style={{ flex: 1, padding: 16, overflow: 'auto', background: '#f4f6fa' }}>
          <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
            <Card size="small" title={`${kind === 'bar' ? '柱状图' : kind === 'line' ? '折线图' : '饼图'} (${dataPoints.length} 个数据点)`}>
              {dataPoints.length === 0 ? (
                <div style={{ textAlign: 'center', color: '#999', padding: 60 }}>请先运行查询</div>
              ) : kind === 'bar' ? (
                <svg width="100%" height="320" viewBox={`0 0 ${Math.max(280, dataPoints.length * 50)} 320`}>
                  {dataPoints.map((d, i) => {
                    const w = 36;
                    const x = 20 + i * (w + 8);
                    const h = (d.value / maxV) * 250;
                    return (
                      <g key={i}>
                        <rect x={x} y={280 - h} width={w} height={h} fill={colors[i % colors.length]} rx={2}>
                          <title>{d.label}: {d.value}</title>
                        </rect>
                        <text x={x + w / 2} y={300} fontSize={10} textAnchor="middle" fill="#666">
                          {d.label.slice(0, 8)}
                        </text>
                        <text x={x + w / 2} y={280 - h - 4} fontSize={10} textAnchor="middle" fill="#333">
                          {d.value}
                        </text>
                      </g>
                    );
                  })}
                  <line x1={10} y1={280} x2={Math.max(280, dataPoints.length * 50) - 10} y2={280} stroke="#999" />
                </svg>
              ) : kind === 'line' ? (
                <svg width="100%" height="320" viewBox={`0 0 ${Math.max(280, dataPoints.length * 50)} 320`}>
                  <polyline fill="none" stroke="#3782c8" strokeWidth={2}
                    points={dataPoints.map((d, i) => {
                      const x = 20 + i * 50;
                      const y = 280 - (d.value / maxV) * 250;
                      return `${x},${y}`;
                    }).join(' ')} />
                  {dataPoints.map((d, i) => {
                    const x = 20 + i * 50;
                    const y = 280 - (d.value / maxV) * 250;
                    return (
                      <g key={i}>
                        <circle cx={x} cy={y} r={3} fill="#3782c8" />
                        <text x={x} y={300} fontSize={10} textAnchor="middle" fill="#666">{d.label.slice(0, 8)}</text>
                      </g>
                    );
                  })}
                  <line x1={10} y1={280} x2={Math.max(280, dataPoints.length * 50) - 10} y2={280} stroke="#999" />
                </svg>
              ) : (
                <svg width="100%" height="320" viewBox="0 0 320 320">
                  {(() => {
                    let acc = 0;
                    return dataPoints.map((d, i) => {
                      const start = (acc / sumV) * Math.PI * 2 - Math.PI / 2;
                      acc += d.value;
                      const end = (acc / sumV) * Math.PI * 2 - Math.PI / 2;
                      const r = 130;
                      const cx = 160, cy = 160;
                      const x1 = cx + r * Math.cos(start), y1 = cy + r * Math.sin(start);
                      const x2 = cx + r * Math.cos(end), y2 = cy + r * Math.sin(end);
                      const large = end - start > Math.PI ? 1 : 0;
                      const path = `M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large},1 ${x2},${y2} Z`;
                      const lx = cx + (r + 20) * Math.cos((start + end) / 2);
                      const ly = cy + (r + 20) * Math.sin((start + end) / 2);
                      return (
                        <g key={i}>
                          <path d={path} fill={colors[i % colors.length]}>
                            <title>{d.label}: {d.value} ({((d.value / sumV) * 100).toFixed(1)}%)</title>
                          </path>
                          <text x={lx} y={ly} fontSize={11} textAnchor="middle" fill="#333">{d.label.slice(0, 8)}</text>
                        </g>
                      );
                    });
                  })()}
                </svg>
              )}
            </Card>
          </Spin>
        </div>
      </div>
    </div>
  );
};

export default ChartPane;
