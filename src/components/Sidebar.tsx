import React, { useMemo, useState } from 'react';
import { Tree, Dropdown, MenuProps, Modal, message } from 'antd';
import type { DataNode } from 'antd/es/tree';
import {
  CloudOutlined,
  DesktopOutlined,
  DatabaseOutlined,
  TableOutlined,
  FolderOutlined,
  FolderOpenOutlined,
  CaretRightOutlined,
  CaretDownOutlined,
  KeyOutlined,
  LinkOutlined,
  CheckSquareOutlined,
  ThunderboltOutlined,
  EyeOutlined,
  FunctionOutlined,
  LoadingOutlined
} from '@ant-design/icons';
import DolphinIcon from './common/DolphinIcon';
import { useConnections } from '../store/connections';
import { useWorkspace } from '../store/workspace';
import { useDialogs } from '../store/dialogs';
import { useGroups, groupConnections } from '../store/groups';
import { dropDatabase, dropTable, truncateTable, duplicateTable, renameTable } from '../services/dbService';
import { isMongoLike, tableTerm } from '../utils/dbCapability';
import type { DialogContext, DialogKey } from '../App';

interface Props {
  onOpenDialog: (k: DialogKey, ctx?: DialogContext) => void;
  width: number;
}

const dbIconColor = (type: string) => {
  switch (type) {
    case 'MySQL':
    case 'MariaDB': return '#3aa55a';
    case 'PostgreSQL': return '#336791';
    case 'SQLite': return '#003b57';
    case 'SQL Server': return '#cc2927';
    case 'Oracle': return '#c74634';
    case 'MongoDB': return '#13aa52';
    case 'Redis': return '#a82e21';
    case 'ClickHouse': return '#ffcc00';
    case 'Cassandra': return '#1287b1';
    case 'Elasticsearch': return '#f9a72b';
    case 'Snowflake': return '#29b5e8';
    default: return '#5a8dc4';
  }
};

const Sidebar: React.FC<Props> = ({ onOpenDialog, width }) => {
  const openTab = useWorkspace((s) => s.openTab);
  const selectNode = useWorkspace((s) => s.selectNode);
  const [myConnExpanded, setMyConnExpanded] = useState(true);
  const openDialog = useDialogs((s) => s.open);

  const connections = useConnections((s) => s.connections);
  const opened = useConnections((s) => s.opened);
  const cache = useConnections((s) => s.cache);

  // 连接分组
  const groupNames = useGroups((s) => s.groups);
  const groupAssign = useGroups((s) => s.assign);
  const assignConnection = useGroups((s) => s.assignConnection);
  const addGroup = useGroups((s) => s.addGroup);

  const openConnection = useConnections((s) => s.openConnection);
  const closeConnection = useConnections((s) => s.closeConnection);
  const loadTables = useConnections((s) => s.loadTables);
  const loadViews = useConnections((s) => s.loadViews);
  const loadFunctions = useConnections((s) => s.loadFunctions);
  const loadColumns = useConnections((s) => s.loadColumns);
  const removeConnection = useConnections((s) => s.removeConnection);
  const refreshConnection = useConnections((s) => s.refreshConnection);
  const closeAllConnections = useConnections((s) => s.closeAllConnections);

  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>([]);

  // ==================== 上下文菜单 ====================
  const buildContextMenu = (kind: string, conn?: string, db?: string, name?: string): MenuProps['items'] => {
    if (kind === 'grp') {
      const groupName = conn || ''; // 复用 conn 形参传组名
      const isUngrouped = groupName === '__ungrouped__';
      return [
        {
          key: 'gmgr', label: '管理组...',
          onClick: () => openDialog({ kind: 'group-manage' })
        },
        {
          key: 'gnew', label: '新建组...',
          onClick: () => promptForGroupName().then((n) => { if (n) addGroup(n); })
        },
        ...(isUngrouped ? [] : [
          { type: 'divider' as const },
          {
            key: 'grename', label: '重命名组',
            onClick: () => promptForGroupName(groupName).then((n) => { if (n && n !== groupName) useGroups.getState().renameGroup(groupName, n); })
          },
          {
            key: 'gremove', label: '删除组', danger: true,
            onClick: () => Modal.confirm({
              title: `删除组 "${groupName}"？`,
              content: '组内的连接将变为"未分组"，不会删除连接本身。',
              okType: 'danger', okText: '删除',
              onOk: () => useGroups.getState().removeGroup(groupName)
            })
          }
        ])
      ];
    }

    if (kind === 'c') {
      const isOn = !!conn && opened.has(conn);
      const currentGroup = conn ? groupAssign[conn] : undefined;
      const moveSubItems: NonNullable<MenuProps['items']> = [
        {
          key: 'mvto:none', label: '(移出分组)',
          disabled: !currentGroup,
          onClick: () => conn && assignConnection(conn, null)
        },
        ...(groupNames.length > 0 ? [{ type: 'divider' as const }] : []),
        ...groupNames.map((g): NonNullable<MenuProps['items']>[number] => ({
          key: `mvto:${g}`,
          label: currentGroup === g ? `${g} ✓` : g,
          disabled: currentGroup === g,
          onClick: () => conn && assignConnection(conn, g)
        })),
        { type: 'divider' as const },
        {
          key: 'mvto:newgrp', label: '+ 新建组并移入...',
          onClick: () => promptForGroupName().then((n) => {
            if (!n || !conn) return;
            addGroup(n);
            assignConnection(conn, n);
          })
        }
      ];
      return [
        {
          key: 'newconn', label: '新建连接...',
          onClick: () => onOpenDialog('new-connection')
        },
        {
          key: 'closeAll', label: '关闭所有连接', disabled: opened.size === 0,
          onClick: () => closeAllConnections()
        },
        { type: 'divider' },
        {
          key: 'movegrp', label: '移到分组', disabled: !conn,
          children: moveSubItems
        },
        {
          key: 'newgroup', label: '管理分组...',
          onClick: () => openDialog({ kind: 'group-manage' })
        },
        { type: 'divider' },
        {
          key: 'open', label: isOn ? '关闭连接' : '打开连接',
          onClick: () => {
            if (!conn) return;
            if (isOn) {
              void closeConnection(conn);
              return;
            }
            void openConnection(conn).catch((e: any) => {
              message.error(`打开连接失败: ${e?.message ?? e}`);
            });
          }
        },
        {
          key: 'edit', label: '编辑连接...', disabled: !conn,
          onClick: () => conn && onOpenDialog('edit-connection', { conn })
        },
        {
          key: 'delete', label: '删除连接', danger: true, disabled: !conn,
          onClick: () => {
            if (!conn) return;
            Modal.confirm({
              title: '删除连接',
              content: `确定要删除连接 "${conn}"？此操作只移除连接配置。`,
              okText: '删除', okType: 'danger', cancelText: '取消',
              onOk: async () => {
                await removeConnection(conn);
                message.success(`连接 ${conn} 已删除`);
              }
            });
          }
        },
        { type: 'divider' },
        {
          key: 'flush', label: '刷新', disabled: !conn,
          onClick: async () => { if (conn) await refreshConnection(conn); }
        }
      ];
    }

    if (kind === 'd') return [
      {
        key: 'close', label: '关闭数据库',
        onClick: () => {
          if (!conn || !db) return;
          // 把该库下的 tables/views/funcs 缓存清掉，相当于"关闭"
          const c = useConnections.getState().cache[conn];
          if (c) {
            delete c.tablesByDb[db];
            delete c.viewsByDb[db];
            delete c.funcsByDb[db];
            // 清掉相关列和数据缓存
            for (const key of Object.keys(c.columnsByTable)) {
              if (key.startsWith(`${db}.`)) delete c.columnsByTable[key];
            }
            for (const key of Object.keys(c.dataByTable)) {
              if (key.startsWith(`${db}.`)) delete c.dataByTable[key];
            }
          }
          // 折叠该数据库节点
          setExpandedKeys((cur) => cur.filter((k) => !String(k).startsWith(`d:${conn}:${db}`) && !String(k).startsWith(`g:${conn}:${db}`)));
          message.success(`数据库 ${db} 已关闭`);
        }
      },
      {
        key: 'edit', label: '编辑数据库...',
        onClick: () => openDialog({ kind: 'edit-database', connection: conn, database: db })
      },
      {
        key: 'newdb', label: '新建数据库...',
        onClick: () => openDialog({ kind: 'new-database', connection: conn })
      },
      {
        key: 'delete', label: '删除数据库', danger: true,
        onClick: () => {
          if (!conn || !db) return;
          Modal.confirm({
            title: '删除数据库',
            content: `永久删除数据库 "${db}"？此操作不可恢复！`,
            okText: '删除', okType: 'danger', cancelText: '取消',
            onOk: async () => {
              try {
                await dropDatabase(conn, db);
                message.success(`数据库 ${db} 已删除`);
                await refreshConnection(conn);
              } catch (e: any) { message.error(`删除失败: ${e.message ?? e}`); }
            }
          });
        }
      },
      { type: 'divider' },
      {
        key: 'newq', label: '新建查询',
        onClick: () => conn && db && openTab({ key: `q:${conn}:${db}:${Date.now()}`, title: '无标题 - 查询', kind: 'sql-editor', connection: conn, database: db })
      },
      {
        key: 'cli', label: '命令列界面...',
        onClick: () => conn && openTab({ key: `cli:${conn}`, title: `命令行 (${conn})`, kind: 'cli', connection: conn, database: db })
      },
      {
        key: 'execfile', label: '运行 SQL 文件...',
        onClick: () => openDialog({ kind: 'run-sql-file', connection: conn })
      },
      {
        key: 'dump', label: '转储 SQL 文件',
        onClick: () => openDialog({ kind: 'dump-sql', connection: conn, database: db })
      },
      {
        key: 'print', label: '打印数据库',
        onClick: () => printDatabaseObjects(conn!, db!)
      },
      { type: 'divider' },
      {
        key: 'reverse', label: '逆向数据库到模型...',
        onClick: () => {
          if (!conn || !db) return;
          openTab({
            key: `model:${conn}:${db}`,
            title: `${db} - 模型`,
            kind: 'model',
            connection: conn,
            database: db
          });
        }
      },
      {
        key: 'find', label: '在数据库中查找',
        onClick: () => openDialog({ kind: 'search-in-database', connection: conn, database: db })
      },
      { type: 'divider' },
      {
        key: 'flush', label: '刷新',
        onClick: async () => {
          if (!conn || !db) return;
          const c = useConnections.getState().cache[conn];
          if (c) {
            delete c.tablesByDb[db];
            delete c.viewsByDb[db];
            delete c.funcsByDb[db];
          }
          await useConnections.getState().loadTables(conn, db);
        }
      }
    ];

    if (kind === 't') {
      const cType = connections.find((c) => c.name === conn)?.type;
      const isMongo = isMongoLike(cType as any);
      const isRedis = cType === 'Redis';
      const term = tableTerm(cType as any);
      return [
      {
        key: 'open', label: `打开${term}`,
        onClick: () => conn && db && name && openTab({
          key: `data:${conn}:${db}:${name}`,
          title: `${name} @${db}`,
          kind: 'data-grid',
          connection: conn, database: db, object: name
        })
      },
      ...(isRedis ? [] : [
        {
          key: 'design', label: `设计${term}`,
          onClick: () => conn && db && name && openTab({ key: `dsg:${conn}:${db}:${name}`, title: `${name} - ${term}`, kind: 'table-designer', connection: conn, database: db, object: name })
        },
        {
          key: 'newt', label: `新建${term}`,
          onClick: () => conn && db && openTab({ key: `dsg:${conn}:${db}:__new__:${Date.now()}`, title: `新建${term}`, kind: 'table-designer', connection: conn, database: db, object: '__new__' })
        }
      ]),
      ...(isMongo ? [
        { type: 'divider' as const },
        {
          key: 'mongoAgg', label: '聚合管道...',
          onClick: () => {
            if (!conn || !db || !name) return;
            const starter = `db.${name}.aggregate([\n  // { $match: { /* 过滤条件 */ } },\n  // { $group: { _id: "$field", count: { $sum: 1 } } },\n  // { $sort: { count: -1 } }\n  { $limit: 100 }\n])`;
            const key = `q:${conn}:${db}:agg:${name}:${Date.now()}`;
            openTab({ key, title: `聚合 - ${name}`, kind: 'sql-editor', connection: conn, database: db });
            // 通过 localStorage 让 SqlEditorPane 在挂载时取走初始化文本
            try { sessionStorage.setItem(`sql-init:${key}`, starter); } catch { /* ignore */ }
          }
        },
        {
          key: 'mongoIdx', label: '管理索引...',
          onClick: () => {
            if (!conn || !db || !name) return;
            openTab({ key: `dsg:${conn}:${db}:${name}`, title: `${name} - 集合`, kind: 'table-designer', connection: conn, database: db, object: name, field: '__index__' });
          }
        },
        {
          key: 'mongoStats', label: '查看集合统计 (collStats)',
          onClick: async () => {
            if (!conn || !db || !name) return;
            try {
              const { executeSQL } = await import('../services/dbService');
              const r = await executeSQL(conn, `db.runCommand({ collStats: ${JSON.stringify(name)} })`, db);
              const text = JSON.stringify(r.rows?.[0] ?? r, null, 2);
              Modal.info({ title: `${db}.${name} - collStats`, width: 720, content: <pre style={{ maxHeight: 480, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{text}</pre> });
            } catch (e: any) { message.error(`获取统计失败: ${e?.message ?? e}`); }
          }
        },
        {
          key: 'mongoExplain', label: '查询计划 (explain) ...',
          onClick: () => {
            if (!conn || !db || !name) return;
            const starter = `db.${name}.find({}).explain("executionStats")`;
            const key = `q:${conn}:${db}:exp:${name}:${Date.now()}`;
            openTab({ key, title: `查询计划 - ${name}`, kind: 'sql-editor', connection: conn, database: db });
            try { sessionStorage.setItem(`sql-init:${key}`, starter); } catch { /* ignore */ }
          }
        }
      ] : []),
      {
        key: 'delete', label: isRedis ? '删除键空间内 Keys' : `删除${term}`, danger: true,
        onClick: () => deleteTableConfirm(conn!, db!, name!)
      },
      {
        key: 'truncate', label: isRedis ? '清空键空间' : `清空${term}`, danger: true,
        onClick: () => truncateTableConfirm(conn!, db!, name!)
      },
      {
        key: 'tableTrunc', label: isRedis ? '截断键空间' : `截断${term}`, danger: true,
        onClick: () => truncateTableConfirm(conn!, db!, name!)
      },
      { type: 'divider' },
      {
        key: 'duplicate', label: `复制${term}`,
        onClick: async () => {
          if (!conn || !db || !name) return;
          const newName = await promptForName(`复制表 ${name}`, '新表名', `${name}_copy`);
          if (!newName) return;
          try {
            await duplicateTable(conn, db, name, newName, true);
            message.success(`已创建 ${newName}`);
            const c = useConnections.getState().cache[conn];
            if (c?.tablesByDb[db]) delete c.tablesByDb[db];
            await useConnections.getState().loadTables(conn, db);
          } catch (e: any) { message.error(`失败: ${e.message ?? e}`); }
        }
      },
      {
        key: 'rename', label: '重命名',
        onClick: async () => {
          if (!conn || !db || !name) return;
          const newName = await promptForName(`重命名 ${name}`, '新名称', name);
          if (!newName || newName === name) return;
          try {
            await renameTable(conn, db, name, newName);
            message.success(`已重命名为 ${newName}`);
            const c = useConnections.getState().cache[conn];
            if (c?.tablesByDb[db]) delete c.tablesByDb[db];
            await useConnections.getState().loadTables(conn, db);
          } catch (e: any) { message.error(`失败: ${e.message ?? e}`); }
        }
      },
      {
        key: 'permission', label: '设置权限',
        onClick: () => {
          if (!conn) return;
          openTab({ key: `umgmt:${conn}`, title: `用户管理 (${conn})`, kind: 'user-management', connection: conn });
        }
      },
      { type: 'divider' },
      {
        key: 'import', label: '导入向导...',
        onClick: () => openDialog({ kind: 'import-wizard', connection: conn, database: db })
      },
      {
        key: 'export', label: '导出向导...',
        onClick: () => openDialog({ kind: 'export-wizard', connection: conn, database: db })
      },
      ...(!isRedis ? [{
        key: 'datagen', label: '数据生成...',
        onClick: () => openDialog({ kind: 'data-generate', connection: conn, database: db, table: name })
      }] : []),
      ...(!isRedis ? [{
        key: 'dump', label: '转储 SQL 文件',
        onClick: () => openDialog({ kind: 'dump-sql', connection: conn, database: db })
      }] : []),
      {
        key: 'print', label: isRedis ? '打印 Key 列表' : `打印${term}`,
        onClick: () => printTable(conn!, db!, name!)
      },
      {
        key: 'maintain', label: '维护',
        onClick: () => openDialog({ kind: 'table-maintenance', connection: conn, database: db, table: name })
      },
      ...(!isRedis ? [{
        key: 'reverse', label: '逆向表到模型...',
        onClick: () => {
          if (!conn || !db) return;
          openTab({
            key: `model:${conn}:${db}`,
            title: `${db} - 模型`,
            kind: 'model',
            connection: conn, database: db
          });
        }
      }] : []),
      ...(!isRedis ? [{
        key: 'chart', label: '创建图表...',
        onClick: () => {
          if (!conn || !db || !name) return;
          openTab({
            key: `chart:${conn}:${db}:${name}`,
            title: `图表 - ${name}`,
            kind: 'chart',
            connection: conn, database: db, object: name
          });
        }
      }] : []),
      { type: 'divider' },
      {
        key: 'group', label: '管理组',
        onClick: () => openDialog({ kind: 'group-manage' })
      },
      {
        key: 'copy', label: '复制',
        onClick: () => {
          if (!name) return;
          navigator.clipboard.writeText(name).then(() => message.success(`已复制 "${name}"`));
        }
      },
      {
        key: 'rename2', label: '重命名',
        onClick: async () => {
          if (!conn || !db || !name) return;
          const newName = await promptForName(`重命名 ${name}`, '新名称', name);
          if (!newName || newName === name) return;
          try {
            await renameTable(conn, db, name, newName);
            message.success(`已重命名为 ${newName}`);
            const c = useConnections.getState().cache[conn];
            if (c?.tablesByDb[db]) delete c.tablesByDb[db];
            await useConnections.getState().loadTables(conn, db);
          } catch (e: any) { message.error(`失败: ${e.message ?? e}`); }
        }
      },
      {
        key: 'shortcut', label: '创建打开表快捷方式...',
        onClick: () => {
          if (!conn || !db || !name) return;
          // 复制一个命令行启动参数到剪贴板（伪桌面快捷方式）
          const shortcut = `navicat://open?conn=${encodeURIComponent(conn)}&db=${db}&table=${name}`;
          navigator.clipboard.writeText(shortcut);
          message.success('快捷链接已复制到剪贴板');
        }
      },
      { type: 'divider' },
      {
        key: 'flush', label: '刷新',
        onClick: async () => {
          if (!conn || !db) return;
          const c = useConnections.getState().cache[conn];
          if (c?.tablesByDb[db]) delete c.tablesByDb[db];
          await useConnections.getState().loadTables(conn, db);
        }
      }
    ];
    }

    return [{ key: 'flush', label: '刷新' }];
  };

  // ==================== 通用辅助 ====================
  const truncateTableConfirm = (conn: string, db: string, name: string) => {
    const cType = connections.find((c) => c.name === conn)?.type as any;
    const term = tableTerm(cType);
    Modal.confirm({
      title: cType === 'Redis' ? '清空键空间' : `清空${term}`,
      content: cType === 'Redis'
        ? `删除 ${db}.${name} 键空间内的所有 keys？此操作不可恢复！`
        : `清空${term} ${db}.${name} 中的所有数据？此操作不可恢复！`,
      okText: '清空', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        try {
          await truncateTable(conn, db, name);
          message.success(`已清空 ${name}`);
        } catch (e: any) { message.error(`失败: ${e.message ?? e}`); }
      }
    });
  };

  const deleteTableConfirm = (conn: string, db: string, name: string) => {
    const cType = connections.find((c) => c.name === conn)?.type as any;
    const term = tableTerm(cType);
    Modal.confirm({
      title: cType === 'Redis' ? '删除键空间内 Keys' : `删除${term}`,
      content: cType === 'Redis'
        ? `永久删除 ${db}.${name} 键空间内的所有 keys？`
        : `永久删除${term} ${db}.${name}？`,
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        try {
          await dropTable(conn, db, name);
          message.success(`${term} ${name} 已删除`);
          const c = useConnections.getState().cache[conn];
          if (c?.tablesByDb[db]) delete c.tablesByDb[db];
          useConnections.getState().loadTables(conn, db);
        } catch (e: any) { message.error(`删除失败: ${e.message ?? e}`); }
      }
    });
  };

  /** 简易 prompt：用 Modal 收集名称 */
  const promptForName = (title: string, label: string, initial: string): Promise<string | null> => {
    return new Promise((resolve) => {
      let inputVal = initial;
      Modal.confirm({
        title,
        content: (
          <div>
            <div style={{ marginBottom: 8, color: '#666' }}>{label}</div>
            <input
              defaultValue={initial}
              autoFocus
              onChange={(e) => { inputVal = e.target.value; }}
              style={{ width: '100%', padding: '4px 8px', border: '1px solid #d9d9d9', borderRadius: 3 }}
            />
          </div>
        ),
        onOk: () => resolve(inputVal),
        onCancel: () => resolve(null)
      });
    });
  };

  /** 简易 prompt：组名（带空白校验） */
  const promptForGroupName = (initial = ''): Promise<string | null> =>
    promptForName(initial ? `重命名组 "${initial}"` : '新建分组', '组名', initial);

  /** 打印数据库对象列表 */
  const printDatabaseObjects = async (conn: string, db: string) => {
    try {
      const cstate = useConnections.getState().cache[conn];
      let tables = cstate?.tablesByDb[db]?.tables;
      if (!tables) {
        await useConnections.getState().loadTables(conn, db);
        tables = useConnections.getState().cache[conn]?.tablesByDb[db]?.tables ?? [];
      }
      const w = window.open('', '_blank', 'width=900,height=700');
      if (!w) { message.error('请允许弹出窗口以打印'); return; }
      w.document.write(`<html><head><title>数据库 ${db}</title>
        <style>body{font-family:sans-serif}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px}th{background:#eee}</style></head><body>
        <h2>${conn} / ${db}</h2><h3>表 (${tables.length})</h3>
        <table><thead><tr><th>名称</th><th>行数</th><th>引擎</th><th>注释</th></tr></thead><tbody>
        ${tables.map((t) => `<tr><td>${t.name}</td><td>${t.rows}</td><td>${t.engine ?? ''}</td><td>${t.comment ?? ''}</td></tr>`).join('')}
        </tbody></table></body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 300);
    } catch (e: any) {
      message.error(`打印失败: ${e.message ?? e}`);
    }
  };

  /** 打印表数据 */
  const printTable = async (conn: string, db: string, table: string) => {
    try {
      const { getTableData } = await import('../services/dbService');
      const r = await getTableData(conn, db, table, 1, 1000);
      const w = window.open('', '_blank', 'width=1100,height=800');
      if (!w) { message.error('请允许弹出窗口以打印'); return; }
      const cols = r.rows.length > 0 ? Object.keys(r.rows[0]) : [];
      w.document.write(`<html><head><title>${table}</title>
        <style>body{font-family:sans-serif;font-size:12px}table{border-collapse:collapse}th,td{border:1px solid #999;padding:4px 8px}th{background:#eee}</style></head><body>
        <h3>${db}.${table} (${r.total} 行，仅打印前 1000)</h3>
        <table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>
        ${r.rows.map((row) => `<tr>${cols.map((c) => `<td>${row[c] ?? ''}</td>`).join('')}</tr>`).join('')}
        </tbody></table></body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 300);
    } catch (e: any) {
      message.error(`打印失败: ${e.message ?? e}`);
    }
  };

  // ==================== 树数据构建（按缓存渲染） ====================
  const treeData: DataNode[] = useMemo(() => {
    // 把连接按分组聚合
    const buckets = groupConnections(connections, { groups: groupNames, assign: groupAssign });
    // 没有任何分组且未分组桶 = 全部连接 → 直接平铺
    const skipGroupWrapping = groupNames.length === 0;

    const renderConnection = (conn: typeof connections[number]): DataNode => {
      const isOn = opened.has(conn.name);
      const c = cache[conn.name];

      let dbChildren: DataNode[] | undefined;
      if (!isOn) {
        dbChildren = undefined;
      } else if (!c || c.state === 'loading') {
        dbChildren = [{
          key: `loading:${conn.name}`,
          title: <span className="tree-node-line"><LoadingOutlined spin style={{ color: 'var(--nv-brand)', fontSize: 11 }} /><span className="muted">正在加载数据库...</span></span>,
          isLeaf: true,
          selectable: false
        }];
      } else if (c.state === 'error') {
        dbChildren = [{
          key: `err:${conn.name}`,
          title: <span className="tree-node-line muted">加载失败，右键刷新</span>,
          isLeaf: true,
          selectable: false
        }];
      } else if (c.databases.length === 0) {
        dbChildren = [{
          key: `empty:${conn.name}`,
          title: <span className="tree-node-line muted">无数据库</span>,
          isLeaf: true,
          selectable: false
        }];
      } else {
        dbChildren = c.databases.map((dbName) => buildDbNode(conn.name, dbName, c));
      }

      return {
        key: `c:${conn.name}`,
        title: (
          <Dropdown menu={{ items: buildContextMenu('c', conn.name) }} trigger={['contextMenu']}>
            <span className="tree-node-line">
              <DolphinIcon color={isOn ? dbIconColor(conn.type) : '#a8a8a8'} size={13} />
              <span style={{
                fontWeight: isOn ? 500 : 400,
                color: isOn ? 'var(--nv-text-primary)' : 'var(--nv-text-secondary)'
              }}>
                {conn.name}
              </span>
            </span>
          </Dropdown>
        ),
        isLeaf: false,
        children: dbChildren
      };
    };

    if (skipGroupWrapping) {
      return connections.map(renderConnection);
    }

    return buckets.map((b): DataNode => ({
      key: `grp:${b.isUngrouped ? '__ungrouped__' : b.name}`,
      title: (
        <Dropdown menu={{ items: buildContextMenu('grp', b.isUngrouped ? '__ungrouped__' : b.name) }} trigger={['contextMenu']}>
          <span className="tree-node-line">
            <FolderOpenOutlined style={{ color: b.isUngrouped ? '#a8a8a8' : 'var(--nv-brand)' }} />
            <span style={{ fontWeight: 500 }}>{b.name}</span>
            <span className="muted" style={{ marginLeft: 4 }}>({b.connections.length})</span>
          </span>
        </Dropdown>
      ),
      selectable: false,
      children: b.connections.length === 0
        ? [{ key: `egrp:${b.name}`, title: <span className="tree-node-line muted">空</span>, isLeaf: true, selectable: false }]
        : b.connections.map(renderConnection)
    }));

    function buildDbNode(connName: string, dbName: string, cc: typeof cache[string]): DataNode {
      const connType = connections.find((c) => c.name === connName)?.type as any;
      const isRedis = connType === 'Redis';
      const objectTerm = tableTerm(connType);
      const tInfo = cc.tablesByDb[dbName];
      const vInfo = cc.viewsByDb[dbName];
      const fInfo = cc.funcsByDb[dbName];

      const tablesGroup: DataNode = {
        key: `g:${connName}:${dbName}:tables`,
        title: <span className="tree-node-line"><FolderOutlined style={{ color: '#a8a8a8' }} /><span>{isRedis ? '键空间' : '表'}</span>{tInfo?.state === 'loaded' && <span className="muted" style={{ marginLeft: 4 }}>({tInfo.tables.length})</span>}</span>,
        children: !tInfo ? undefined
          : tInfo.state === 'loading' ? [{
              key: `lt:${connName}:${dbName}`,
              title: <span className="tree-node-line"><LoadingOutlined spin style={{ color: 'var(--nv-brand)', fontSize: 11 }} /><span className="muted">加载{objectTerm}中...</span></span>,
              isLeaf: true,
              selectable: false
            }]
          : tInfo.state === 'loaded'
            ? (tInfo.tables.length === 0
                ? [{ key: `et:${connName}:${dbName}`, title: <span className="tree-node-line muted">无{objectTerm}</span>, isLeaf: true, selectable: false }]
                : tInfo.tables.map((t) => buildTableNode(connName, dbName, t.name, cc)))
            : undefined
      };

      const viewsGroup: DataNode = {
        key: `g:${connName}:${dbName}:views`,
        title: <span className="tree-node-line"><FolderOutlined style={{ color: '#a8a8a8' }} /><span>视图</span>{vInfo?.state === 'loaded' && <span className="muted" style={{ marginLeft: 4 }}>({vInfo.views.length})</span>}</span>,
        children: !vInfo ? undefined
          : vInfo.state === 'loading' ? [{ key: `lv:${connName}:${dbName}`, title: <span className="tree-node-line"><LoadingOutlined spin /></span>, isLeaf: true, selectable: false }]
          : vInfo.views.length === 0
            ? [{ key: `ev:${connName}:${dbName}`, title: <span className="tree-node-line muted">无视图</span>, isLeaf: true, selectable: false }]
            : vInfo.views.map((v) => ({
                key: `v:${connName}:${dbName}:${v}`,
                title: <span className="tree-node-line"><EyeOutlined style={{ color: 'var(--nv-view-icon)', fontSize: 12 }} /><span>{v}</span></span>,
                isLeaf: true
              }))
      };

      const funcsGroup: DataNode = {
        key: `g:${connName}:${dbName}:functions`,
        title: <span className="tree-node-line"><FolderOutlined style={{ color: '#a8a8a8' }} /><span>函数</span>{fInfo?.state === 'loaded' && <span className="muted" style={{ marginLeft: 4 }}>({fInfo.functions.length + fInfo.procedures.length})</span>}</span>,
        children: !fInfo ? undefined
          : fInfo.state === 'loading' ? [{ key: `lf:${connName}:${dbName}`, title: <span className="tree-node-line"><LoadingOutlined spin /></span>, isLeaf: true, selectable: false }]
          : ([...fInfo.functions, ...fInfo.procedures].length === 0
              ? [{ key: `ef:${connName}:${dbName}`, title: <span className="tree-node-line muted">无函数</span>, isLeaf: true, selectable: false }]
              : [...fInfo.functions, ...fInfo.procedures].map((f) => ({
                  key: `f:${connName}:${dbName}:${f}`,
                  title: <span className="tree-node-line"><FunctionOutlined style={{ color: 'var(--nv-func-icon)', fontSize: 12 }} /><span>{f}</span></span>,
                  isLeaf: true
                })))
      };

      return {
        key: `d:${connName}:${dbName}`,
        title: (
          <Dropdown menu={{ items: buildContextMenu('d', connName, dbName) }} trigger={['contextMenu']}>
            <span className="tree-node-line">
              <DatabaseOutlined style={{ color: '#3aa55a', fontSize: 13 }} />
              <span>{dbName}</span>
            </span>
          </Dropdown>
        ),
        children: [tablesGroup, viewsGroup, funcsGroup]
      };
    }

    function buildTableNode(connName: string, dbName: string, tblName: string, cc: typeof cache[string]): DataNode {
      const connType = connections.find((c) => c.name === connName)?.type as any;
      const isRedis = connType === 'Redis';
      const colInfo = cc.columnsByTable[`${dbName}.${tblName}`];
      const fieldsChildren: DataNode[] | undefined =
        !colInfo ? undefined
        : colInfo.state === 'loading' ? [{ key: `lcol:${connName}:${dbName}:${tblName}`, title: <span className="tree-node-line"><LoadingOutlined spin /></span>, isLeaf: true, selectable: false }]
        : colInfo.columns.map((col) => ({
            key: `col:${connName}:${dbName}:${tblName}:${col.name}`,
            title: (
              <span className="tree-node-line">
                {col.pk
                  ? <KeyOutlined style={{ color: '#e5a14d', fontSize: 11 }} />
                  : <span style={{ width: 12, display: 'inline-block', textAlign: 'center', color: '#7a8694', fontSize: 10 }}>•</span>}
                <span>{col.name}</span>
              </span>
            ),
            isLeaf: true
          }));

      return {
        key: `t:${connName}:${dbName}:${tblName}`,
        title: (
          <Dropdown menu={{ items: buildContextMenu('t', connName, dbName, tblName) }} trigger={['contextMenu']}>
            <span className="tree-node-line">
              {isRedis
                ? <KeyOutlined style={{ color: '#a82e21', fontSize: 12 }} />
                : <TableOutlined style={{ color: 'var(--nv-table-icon)', fontSize: 12 }} />}
              <span>{tblName}</span>
            </span>
          </Dropdown>
        ),
        isLeaf: isRedis,
        children: isRedis ? undefined : [
          {
            key: `tg:${connName}:${dbName}:${tblName}:fields`,
            title: <span className="tree-node-line"><FolderOutlined style={{ color: '#a8a8a8', fontSize: 11 }} /><span>字段</span>{colInfo?.state === 'loaded' && <span className="muted" style={{ marginLeft: 4 }}>({colInfo.columns.length})</span>}</span>,
            children: fieldsChildren
          },
          {
            key: `tg:${connName}:${dbName}:${tblName}:indexes`,
            title: <span className="tree-node-line"><span style={{ color: '#9b6cd6', fontSize: 11, fontWeight: 600 }}>A↓Z</span><span>索引</span></span>,
            children: [{ key: `idx:${connName}:${dbName}:${tblName}:none`, title: <span className="muted">无索引</span>, isLeaf: true, selectable: false }]
          },
          {
            key: `tg:${connName}:${dbName}:${tblName}:fks`,
            title: <span className="tree-node-line"><LinkOutlined style={{ color: '#5b8def', fontSize: 11 }} /><span>外键</span></span>,
            children: [{ key: `fk:${connName}:${dbName}:${tblName}:none`, title: <span className="muted">无外键</span>, isLeaf: true, selectable: false }]
          },
          {
            key: `tg:${connName}:${dbName}:${tblName}:checks`,
            title: <span className="tree-node-line"><CheckSquareOutlined style={{ color: '#3aa5b3', fontSize: 11 }} /><span>检查</span></span>,
            children: [{ key: `chk:${connName}:${dbName}:${tblName}:none`, title: <span className="muted">无检查</span>, isLeaf: true, selectable: false }]
          },
          {
            key: `tg:${connName}:${dbName}:${tblName}:triggers`,
            title: <span className="tree-node-line"><ThunderboltOutlined style={{ color: '#e5a14d', fontSize: 11 }} /><span>触发器</span></span>,
            children: [{ key: `trg:${connName}:${dbName}:${tblName}:none`, title: <span className="muted">无触发器</span>, isLeaf: true, selectable: false }]
          }
        ]
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections, opened, cache, groupNames, groupAssign]);

  // ==================== 展开时拉取相应数据 ====================
  const onExpand = (keys: React.Key[], info: { node: DataNode; expanded: boolean }) => {
    setExpandedKeys(keys);
    if (!info.expanded) return; // 折叠时不拉
    const k = String(info.node.key);
    triggerLoadForKey(k);
  };

  const triggerLoadForKey = (k: string) => {
    const parts = k.split(':');
    const kind = parts[0];

    if (kind === 'c') {
      const conn = parts[1];
      void openConnection(conn).catch((e: any) => {
        message.error(`打开连接失败: ${e?.message ?? e}`);
      });
    } else if (kind === 'd') {
      const [, conn, db] = parts;
      // 默认拉表（最常用），其余分组节点点开时按需拉
      loadTables(conn, db);
    } else if (kind === 'g') {
      const [, conn, db, group] = parts;
      if (group === 'tables') loadTables(conn, db);
      else if (group === 'views') loadViews(conn, db);
      else if (group === 'functions') loadFunctions(conn, db);
    } else if (kind === 't') {
      // 表节点本身展开 → 加载列定义（用于左侧字段子节点）
      const [, conn, db, table] = parts;
      loadColumns(conn, db, table);
    } else if (kind === 'tg') {
      const [, conn, db, table, sub] = parts;
      if (sub === 'fields') loadColumns(conn, db, table);
    }
  };

  // ==================== 选中（点击）行为 ====================
  const handleSelect = (keys: React.Key[]) => {
    const k = String(keys[0] ?? '');
    if (!k) return;
    const parts = k.split(':');
    const kind = parts[0];
    const [, conn, db, name] = parts;
    selectNode({ connection: conn, database: db, group: kind, object: name });

    if (kind === 't' && conn && db && name) {
      // 点击表 → 同时加载列和数据，由 DataGridPane 内部触发
      openTab({
        key: `data:${conn}:${db}:${name}`,
        title: `${name} @${db}`,
        kind: 'data-grid',
        connection: conn,
        database: db,
        object: name
      });
    } else if (kind === 'v' && conn && db && name) {
      openTab({ key: `view:${conn}:${db}:${name}`, title: name, kind: 'view-designer', connection: conn, database: db, object: name });
    } else if (kind === 'f' && conn && db && name) {
      openTab({ key: `func:${conn}:${db}:${name}`, title: name, kind: 'function-designer', connection: conn, database: db, object: name });
    } else if (kind === 'col' && parts.length >= 5) {
      // col:conn:db:table:fieldName  →  打开该表的设计器并聚焦该字段
      // 字段名理论上不含冒号，但仍把后续片段全部视为字段名以稳妥处理
      const c2 = parts[1];
      const d2 = parts[2];
      const t2 = parts[3];
      const fieldName = parts.slice(4).join(':');
      if (c2 && d2 && t2) {
        openTab({
          key: `dsg:${c2}:${d2}:${t2}`,
          title: `${t2} - 表`,
          kind: 'table-designer',
          connection: c2,
          database: d2,
          object: t2,
          field: fieldName
        });
      }
    }
  };

  // ==================== 单击节点同时展开/收起 ====================
  const onSelect = (keys: React.Key[], info: { node: DataNode }) => {
    setSelectedKeys(keys);
    const k = String(keys[0] ?? '');

    // 非叶子节点：切换展开状态，并按需加载
    const isLeaf = info.node.isLeaf;
    if (!isLeaf && k) {
      let next: React.Key[];
      if (expandedKeys.includes(k)) {
        next = expandedKeys.filter((x) => x !== k);
      } else {
        next = [...expandedKeys, k];
        triggerLoadForKey(k);
      }
      setExpandedKeys(next);
    }

    handleSelect(keys);
  };

  return (
    <div className="sidebar" style={{ width }}>
      <div className="sidebar-cloud">
        <CloudOutlined style={{ color: 'var(--nv-brand)' }} />
        <span>Navicat Cloud</span>
      </div>

      <div
        className="sidebar-cloud"
        onClick={() => setMyConnExpanded((v) => !v)}
        style={{ borderTop: '1px solid var(--nv-border-subtle)' }}
      >
        {myConnExpanded ? <CaretDownOutlined style={{ fontSize: 10 }} /> : <CaretRightOutlined style={{ fontSize: 10 }} />}
        <DesktopOutlined style={{ color: 'var(--nv-text-secondary)' }} />
        <span>我的连接</span>
        {connections.length > 0 && (
          <span className="muted" style={{ marginLeft: 'auto', fontSize: 11 }}>{connections.length}</span>
        )}
      </div>

      <div className="sidebar-tree" style={{ display: myConnExpanded ? 'block' : 'none' }}>
        {connections.length === 0 ? (
          <div style={{ padding: '24px 16px', color: 'var(--nv-text-muted)', fontSize: 12, textAlign: 'center' }}>
            暂无连接<br />
            <a style={{ color: 'var(--nv-brand)' }} onClick={() => onOpenDialog('new-connection')}>
              点击新建连接
            </a>
          </div>
        ) : (
          <Tree
            treeData={treeData}
            showIcon={false}
            blockNode
            expandedKeys={expandedKeys}
            selectedKeys={selectedKeys}
            onExpand={onExpand}
            onSelect={onSelect}
            switcherIcon={({ expanded }) => (expanded
              ? <CaretDownOutlined style={{ fontSize: 9, color: '#888' }} />
              : <CaretRightOutlined style={{ fontSize: 9, color: '#888' }} />)}
          />
        )}
      </div>
    </div>
  );
};

export default Sidebar;
