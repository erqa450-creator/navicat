import React, { useEffect, useState } from 'react';
import { Tooltip, Select, Input, Spin, message } from 'antd';
import { PrinterOutlined, EyeOutlined, ReloadOutlined, LoadingOutlined } from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { executeSQL } from '../../services/dbService';

const ReportPane: React.FC<{ tab?: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const cache = useConnections((s) => s.cache);

  const [conn, setConn] = useState<string>(tab?.connection ?? connections[0]?.name ?? '');
  const [db, setDb] = useState<string>(tab?.database ?? '');
  const [sql, setSql] = useState('SELECT 1 AS demo, NOW() AS now, USER() AS user');
  const [title, setTitle] = useState('查询报表');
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
      else setRows(r.rows ?? []);
    } catch (e: any) {
      message.error(`查询失败: ${e.message ?? e}`);
    } finally { setLoading(false); }
  };

  const printNow = () => {
    const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) { message.error('请允许弹出窗口'); return; }
    w.document.write(`<html><head><title>${title}</title>
      <style>body{font-family:sans-serif}h2{text-align:center}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border:1px solid #999;padding:6px}th{background:#eee}</style>
      </head><body><h2>${title}</h2><p style="text-align:center;color:#666">${new Date().toLocaleString()}</p>
      <table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => `<tr>${cols.map((c) => `<td>${r[c] ?? ''}</td>`).join('')}</tr>`).join('')}
      </tbody></table></body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 300);
  };

  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs"><div className="sub-tab active">报表</div></div>

      <div className="designer-toolbar">
        <Tooltip title="预览/运行"><span className="act-btn" onClick={run}>
          {loading ? <LoadingOutlined spin /> : <EyeOutlined style={{ color: '#3aa55a' }} />}运行
        </span></Tooltip>
        <Tooltip title="刷新"><span className="act-btn" onClick={run}><ReloadOutlined />刷新</span></Tooltip>
        <Tooltip title="打印"><span className="act-btn" onClick={printNow}><PrinterOutlined />打印</span></Tooltip>
        <span className="act-divider" />
        <span style={{ fontSize: 12 }}>
          标题: <Input size="small" value={title} onChange={(e) => setTitle(e.target.value)} style={{ width: 180 }} />
        </span>
        <span style={{ fontSize: 12, marginLeft: 8 }}>
          连接: <Select size="small" style={{ width: 180 }} value={conn} onChange={(v) => { setConn(v); setDb(''); }}
            options={connections.map((c) => ({ value: c.name }))} />
        </span>
        <span style={{ fontSize: 12, marginLeft: 8 }}>
          数据库: <Select size="small" style={{ width: 160 }} value={db || undefined} onChange={setDb}
            options={dbs.map((d) => ({ value: d }))} />
        </span>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div style={{ width: '40%', borderRight: '1px solid var(--nv-border-regular)', padding: 12, overflow: 'auto' }}>
          <div style={{ fontSize: 12, marginBottom: 6, color: 'var(--nv-text-secondary)' }}>查询 SQL（输入后点"运行"生成报表）</div>
          <Input.TextArea value={sql} onChange={(e) => setSql(e.target.value)}
            rows={10} style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }} />
        </div>
        <div style={{ flex: 1, background: '#e6e7eb', padding: 24, overflow: 'auto' }}>
          <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
            <div style={{ width: 794, minHeight: 1000, background: '#fff', margin: '0 auto', padding: 32, boxShadow: '0 1px 6px rgba(0,0,0,.1)' }}>
              <h2 style={{ textAlign: 'center', margin: 0 }}>{title}</h2>
              <p style={{ textAlign: 'center', color: '#666', marginTop: 4 }}>
                {db ? `${conn}.${db}` : conn} · {new Date().toLocaleString()}
              </p>
              <hr />
              {rows.length === 0 ? (
                <p style={{ textAlign: 'center', color: '#999', marginTop: 60 }}>
                  在左侧输入查询 SQL，点击"运行"生成报表
                </p>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 16, fontSize: 12 }}>
                  <thead>
                    <tr>{cols.map((c) => <th key={c} style={{ border: '1px solid #999', padding: 6, background: '#eee' }}>{c}</th>)}</tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i}>
                        {cols.map((c) => <td key={c} style={{ border: '1px solid #999', padding: 6 }}>{String(r[c] ?? '')}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p style={{ textAlign: 'right', color: '#999', fontSize: 11, marginTop: 24 }}>
                共 {rows.length} 条记录
              </p>
            </div>
          </Spin>
        </div>
      </div>
    </div>
  );
};

export default ReportPane;
