import React, { useEffect, useRef, useState } from 'react';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { executeSQL } from '../../services/dbService';
import { isMongoLike, isNoSqlType } from '../../utils/dbCapability';

interface Line {
  text: string;
  type: 'cmd' | 'out' | 'err' | 'sys';
}

const CliPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const connections = useConnections((s) => s.connections);
  const opened = useConnections((s) => s.opened);
  const openedList = connections.filter((c) => opened.has(c.name));

  const [conn, setConn] = useState(tab.connection ?? openedList[0]?.name ?? '');
  const [db, setDb] = useState(tab.database ?? '');
  const connType = connections.find((c) => c.name === conn)?.type;
  const isMongo = isMongoLike(connType as any);
  const isNoSQL = isNoSqlType(connType as any);
  const [history, setHistory] = useState<string[]>([]);
  const [hIdx, setHIdx] = useState(-1);
  const [input, setInput] = useState('');
  const initialBanner = useRef<Line[]>([
    { type: 'sys', text: 'Navicat CLI · 输入 help 查看说明，\\q 退出' },
    { type: 'sys', text: '' }
  ]).current;
  const [lines, setLines] = useState<Line[]>(initialBanner);
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // 切换到 Mongo 连接时把 banner 换成 mongosh 风格
  useEffect(() => {
    if (isMongo) {
      setLines([
        { type: 'sys', text: 'Navicat CLI · MongoDB · 输入 help 查看 mongosh 命令，\\q 退出' },
        { type: 'sys', text: '' }
      ]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [lines]);

  const prompt = isMongo
    ? `${db || 'admin'}> `
    : `${conn || '?'}/${db || '(none)'}> `;

  const append = (l: Line | Line[]) => setLines((cur) => [...cur, ...(Array.isArray(l) ? l : [l])]);

  /** 把行集格式化成 ASCII 表格 */
  const formatRows = (rows: Record<string, unknown>[]): Line[] => {
    if (rows.length === 0) return [{ type: 'out', text: '空结果集' }];
    const cols = Object.keys(rows[0]);
    const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? 'NULL').length)));
    const sep = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+';
    const header = '|' + cols.map((c, i) => ' ' + c.padEnd(widths[i]) + ' ').join('|') + '|';
    const body = rows.map((r) =>
      '|' + cols.map((c, i) => ' ' + String(r[c] ?? 'NULL').padEnd(widths[i]) + ' ').join('|') + '|'
    );
    return [
      { type: 'out', text: sep },
      { type: 'out', text: header },
      { type: 'out', text: sep },
      ...body.map((b) => ({ type: 'out' as const, text: b })),
      { type: 'out', text: sep },
      { type: 'out', text: `${rows.length} 行` }
    ];
  };

  const exec = async (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) {
      append({ type: 'cmd', text: prompt });
      return;
    }
    setHistory((h) => [...h, cmd]);
    setHIdx(-1);
    append({ type: 'cmd', text: prompt + cmd });

    const lower = cmd.toLowerCase();

    if (lower === 'help' || lower === '\\h') {
      if (isMongo) {
        append([
          { type: 'out', text: '内置命令:' },
          { type: 'out', text: '  help, \\h          显示帮助' },
          { type: 'out', text: '  use <database>    切换数据库' },
          { type: 'out', text: '  show dbs          列出所有数据库' },
          { type: 'out', text: '  show collections  列出当前库的集合' },
          { type: 'out', text: '  clear, cls        清空屏幕' },
          { type: 'out', text: '  exit, \\q          退出' },
          { type: 'out', text: '' },
          { type: 'out', text: 'mongosh 风格命令直接执行：' },
          { type: 'out', text: '  db.users.find({ status: "active" }).limit(10)' },
          { type: 'out', text: '  db.runCommand({ ping: 1 })' },
          { type: 'out', text: '  db.users.aggregate([{ $group: { _id: "$role", n: { $sum: 1 } } }])' },
          { type: 'out', text: '  db.users.createIndex({ email: 1 }, { unique: true })' },
          { type: 'out', text: '' },
          { type: 'out', text: 'JSON 命令直接传给 db.command：' },
          { type: 'out', text: '  { dbStats: 1 }' },
          { type: 'out', text: '  { listCollections: 1 }' },
          { type: 'out', text: '' }
        ]);
      } else if (isNoSQL) {
        append([
          { type: 'out', text: '内置命令:' },
          { type: 'out', text: '  help, \\h          显示帮助' },
          { type: 'out', text: '  use <database>    切换数据库' },
          { type: 'out', text: '  clear, cls        清空屏幕' },
          { type: 'out', text: '  exit, \\q          退出' },
          { type: 'out', text: '' },
          { type: 'out', text: '直接输入命令发送到当前连接（如 KEYS *、INFO、DBSIZE 等）' },
          { type: 'out', text: '' }
        ]);
      } else {
        append([
          { type: 'out', text: '内置命令:' },
          { type: 'out', text: '  help, \\h          显示帮助' },
          { type: 'out', text: '  use <database>    切换数据库' },
          { type: 'out', text: '  clear, cls        清空屏幕' },
          { type: 'out', text: '  exit, \\q          退出' },
          { type: 'out', text: '' },
          { type: 'out', text: '其它语句直接发送到当前连接执行（SHOW DATABASES / DESCRIBE / SELECT 等）' },
          { type: 'out', text: '' }
        ]);
      }
      return;
    }
    if (lower === 'clear' || lower === 'cls') { setLines([]); return; }
    if (lower === 'exit' || lower === '\\q') { append({ type: 'sys', text: 'Bye.' }); return; }
    if (lower.startsWith('use ')) {
      const name = cmd.slice(4).trim().replace(/[`;]/g, '');
      setDb(name);
      append([{ type: 'out', text: `Database changed to '${name}'` }, { type: 'out', text: '' }]);
      return;
    }

    // mongosh 风格的 'show dbs / show collections' 兼容
    if (isMongo && (lower === 'show dbs' || lower === 'show databases')) {
      if (!conn) { append([{ type: 'err', text: 'ERROR: 未选择连接' }, { type: 'out', text: '' }]); return; }
      try {
        const r = await executeSQL(conn, `db.adminCommand({ listDatabases: 1 })`, 'admin');
        const raw: any = r.rows?.[0]?.databases ?? [];
        const arr: any[] = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
        append([
          ...formatRows(arr.map((d: any) => ({ name: d.name, sizeOnDisk: d.sizeOnDisk, empty: !!d.empty }))),
          { type: 'out', text: '' }
        ]);
      } catch (e: any) {
        append([{ type: 'err', text: `ERROR: ${e?.message ?? e}` }, { type: 'out', text: '' }]);
      }
      return;
    }
    if (isMongo && (lower === 'show collections' || lower === 'show tables')) {
      if (!conn) { append([{ type: 'err', text: 'ERROR: 未选择连接' }, { type: 'out', text: '' }]); return; }
      if (!db) { append([{ type: 'err', text: 'ERROR: 未选择数据库（use <db>）' }, { type: 'out', text: '' }]); return; }
      try {
        const r = await executeSQL(conn, `db.getCollectionNames()`, db);
        append([...formatRows(r.rows ?? []), { type: 'out', text: '' }]);
      } catch (e: any) {
        append([{ type: 'err', text: `ERROR: ${e?.message ?? e}` }, { type: 'out', text: '' }]);
      }
      return;
    }

    if (!conn) {
      append([{ type: 'err', text: 'ERROR: 未选择连接' }, { type: 'out', text: '' }]);
      return;
    }

    setBusy(true);
    try {
      const r = await executeSQL(conn, cmd, db || undefined);
      if (r.error) {
        append([{ type: 'err', text: `ERROR: ${r.error}` }, { type: 'out', text: '' }]);
      } else if (r.rows) {
        append([...formatRows(r.rows), { type: 'out', text: '' }]);
      } else {
        append([{ type: 'out', text: `Query OK, ${r.affectedRows ?? 0} rows affected` }, { type: 'out', text: '' }]);
      }
    } catch (e: any) {
      append([{ type: 'err', text: `ERROR: ${e?.message ?? e}` }, { type: 'out', text: '' }]);
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (busy) return;
      exec(input);
      setInput('');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = hIdx === -1 ? history.length - 1 : Math.max(0, hIdx - 1);
      if (history[idx] !== undefined) { setHIdx(idx); setInput(history[idx]); }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (hIdx === -1) return;
      const idx = hIdx + 1;
      if (idx >= history.length) { setHIdx(-1); setInput(''); }
      else { setHIdx(idx); setInput(history[idx]); }
    } else if (e.key === 'l' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setLines([]);
    }
  };

  const colorOf = (t: Line['type']) => {
    switch (t) {
      case 'cmd': return '#e8f0fe';
      case 'err': return '#f08591';
      case 'sys': return '#9aa6b6';
      default: return '#e6e9ef';
    }
  };

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs"><div className="sub-tab active">命令列表界面</div></div>

      <div
        onClick={() => inputRef.current?.focus()}
        style={{ flex: 1, minHeight: 0, background: '#1e1e1e', display: 'flex', flexDirection: 'column' }}
      >
        <div ref={scroller} style={{
          flex: 1, overflow: 'auto', padding: '10px 14px',
          fontFamily: '"Cascadia Mono","Consolas",monospace',
          fontSize: 12.5, lineHeight: 1.55, color: '#e6e9ef'
        }}>
          {lines.map((l, i) => (
            <div key={i} style={{ color: colorOf(l.type), whiteSpace: 'pre' }}>{l.text}</div>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', color: '#3aa55a' }}>
            <span style={{ whiteSpace: 'pre' }}>{prompt}</span>
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKey}
              autoFocus
              disabled={busy}
              style={{
                flex: 1, background: 'transparent', border: 'none', outline: 'none',
                color: '#e6e9ef', fontFamily: 'inherit', fontSize: 'inherit'
              }}
            />
          </div>
        </div>
        <div style={{
          height: 22, background: '#0a4a89', color: '#e6f0ff', fontSize: 11,
          padding: '0 10px', display: 'flex', alignItems: 'center', gap: 12
        }}>
          <span>● {conn || '未选'}</span>
          <span>使用中: {db || '(none)'}</span>
          <span style={{ marginLeft: 'auto' }}>{busy ? '⏳ 执行中...' : `history: ${history.length}`}</span>
        </div>
      </div>
    </div>
  );
};

export default CliPane;
