import React, { useEffect, useMemo, useState } from 'react';
import { Input, Table, Spin, Modal, message, Tooltip } from 'antd';
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SearchOutlined,
  FolderOpenOutlined,
  ImportOutlined,
  ExportOutlined,
  TableOutlined,
  EyeOutlined,
  FunctionOutlined,
  LoadingOutlined
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';
import { useConnections } from '../../store/connections';
import { useWorkspace } from '../../store/workspace';
import { useDialogs } from '../../store/dialogs';
import { dropTable, executeSQL } from '../../services/dbService';

type ObjKind = 'tables' | 'views' | 'functions';

const ObjectListPane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const openTab = useWorkspace((s) => s.openTab);
  const cache = useConnections((s) => s.cache);
  const loadTables = useConnections((s) => s.loadTables);
  const loadViews = useConnections((s) => s.loadViews);
  const loadFunctions = useConnections((s) => s.loadFunctions);
  const openDialog = useDialogs((s) => s.open);

  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  // 子选项卡：用户可在此面板内切换 表 / 视图 / 函数
  const initialKind: ObjKind = (tab.object === 'views' || tab.object === 'functions')
    ? (tab.object as ObjKind)
    : 'tables';
  const [objKind, setObjKind] = useState<ObjKind>(initialKind);

  const c = tab.connection ? cache[tab.connection] : undefined;

  // tab 之间切换时复用本面板，重置选择
  useEffect(() => { setSelected([]); }, [objKind]);

  // 进入面板 / 切换子选项卡时按需加载
  useEffect(() => {
    if (!tab.connection || !tab.database) return;
    if (objKind === 'tables') loadTables(tab.connection, tab.database);
    else if (objKind === 'views') loadViews(tab.connection, tab.database);
    else if (objKind === 'functions') loadFunctions(tab.connection, tab.database);
  }, [tab.connection, tab.database, objKind, loadTables, loadViews, loadFunctions]);

  const refresh = () => {
    if (!tab.connection || !tab.database) return;
    // 主动清缓存再加载
    const cs = useConnections.getState().cache[tab.connection];
    if (cs) {
      if (objKind === 'tables') delete cs.tablesByDb[tab.database];
      if (objKind === 'views') delete cs.viewsByDb[tab.database];
      if (objKind === 'functions') delete cs.funcsByDb[tab.database];
    }
    if (objKind === 'tables') loadTables(tab.connection, tab.database);
    else if (objKind === 'views') loadViews(tab.connection, tab.database);
    else if (objKind === 'functions') loadFunctions(tab.connection, tab.database);
  };

  // ============ 单行操作：打开 / 设计 ============
  const openObj = (name: string) => {
    if (!tab.connection || !tab.database) return;
    const conn = tab.connection;
    const db = tab.database;
    if (objKind === 'tables') {
      openTab({
        key: `data:${conn}:${db}:${name}`,
        title: `${name} @${db}`,
        kind: 'data-grid',
        connection: conn, database: db, object: name
      });
    } else if (objKind === 'views') {
      openTab({
        key: `view:${conn}:${db}:${name}`,
        title: name,
        kind: 'view-designer',
        connection: conn, database: db, object: name
      });
    } else {
      openTab({
        key: `func:${conn}:${db}:${name}`,
        title: name,
        kind: 'function-designer',
        connection: conn, database: db, object: name
      });
    }
  };

  const designObj = (name: string) => {
    if (!tab.connection || !tab.database) return;
    const conn = tab.connection;
    const db = tab.database;
    if (objKind === 'tables') {
      openTab({
        key: `dsg:${conn}:${db}:${name}`,
        title: `${name} - 表`,
        kind: 'table-designer',
        connection: conn, database: db, object: name
      });
    } else if (objKind === 'views') {
      openTab({
        key: `view:${conn}:${db}:${name}`,
        title: name,
        kind: 'view-designer',
        connection: conn, database: db, object: name
      });
    } else {
      openTab({
        key: `func:${conn}:${db}:${name}`,
        title: name,
        kind: 'function-designer',
        connection: conn, database: db, object: name
      });
    }
  };

  // ============ 工具栏动作 ============
  const onOpen = () => {
    const target = selected[0] ?? dataSource[0]?.name;
    if (!target) { message.info('请先选择一项'); return; }
    openObj(target);
  };

  const onDesign = () => {
    const target = selected[0] ?? dataSource[0]?.name;
    if (!target) { message.info('请先选择一项'); return; }
    designObj(target);
  };

  const onCreate = () => {
    if (!tab.connection || !tab.database) return;
    const conn = tab.connection;
    const db = tab.database;
    const ts = Date.now();
    if (objKind === 'tables') {
      // TableDesignerPane 用 '__new__' 作为新建标记
      openTab({
        key: `dsg:${conn}:${db}:__new__:${ts}`,
        title: '新建表',
        kind: 'table-designer',
        connection: conn, database: db, object: '__new__'
      });
    } else if (objKind === 'views') {
      // ViewDesignerPane 同样接受 '__new__'
      openTab({
        key: `view:${conn}:${db}:__new__:${ts}`,
        title: '新建视图',
        kind: 'view-designer',
        connection: conn, database: db, object: '__new__'
      });
    } else {
      // FunctionDesignerPane 用 !tab.object 判定新建：要让 object 为空
      openTab({
        key: `func:${conn}:${db}:__new__:${ts}`,
        title: '新建函数',
        kind: 'function-designer',
        connection: conn, database: db
      });
    }
  };

  const onDelete = () => {
    if (!tab.connection || !tab.database) return;
    if (selected.length === 0) {
      message.info('请先选择要删除的对象');
      return;
    }
    const conn = tab.connection;
    const db = tab.database;
    const targets = selected.slice();
    const objLabel = objKind === 'tables' ? '表' : objKind === 'views' ? '视图' : '函数/过程';

    Modal.confirm({
      title: `删除 ${targets.length} 个${objLabel}`,
      content: (
        <div>
          <div style={{ marginBottom: 6, color: 'var(--nv-danger)' }}>此操作不可恢复！</div>
          <pre style={{ background: 'var(--nv-bg-strip)', padding: 8, borderRadius: 4, maxHeight: 220, overflow: 'auto', fontSize: 12, margin: 0 }}>
            {targets.join('\n')}
          </pre>
        </div>
      ),
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        let okCount = 0;
        const errs: string[] = [];
        for (const name of targets) {
          try {
            if (objKind === 'tables') {
              await dropTable(conn, db, name);
            } else if (objKind === 'views') {
              const r = await executeSQL(conn, `DROP VIEW IF EXISTS \`${name.replace(/`/g, '``')}\``, db);
              if (r.error) throw new Error(r.error);
            } else {
              // 函数 + 过程：先 try function，失败再 try procedure
              const fnSql = `DROP FUNCTION IF EXISTS \`${name.replace(/`/g, '``')}\``;
              const spSql = `DROP PROCEDURE IF EXISTS \`${name.replace(/`/g, '``')}\``;
              const r1 = await executeSQL(conn, fnSql, db);
              if (r1.error) {
                const r2 = await executeSQL(conn, spSql, db);
                if (r2.error) throw new Error(r2.error);
              } else {
                // 同名过程也清掉，避免函数/过程同名残留
                await executeSQL(conn, spSql, db).catch(() => {});
              }
            }
            okCount++;
          } catch (e: any) {
            errs.push(`${name}: ${e?.message ?? e}`);
          }
        }
        if (errs.length === 0) {
          message.success(`已删除 ${okCount} 个${objLabel}`);
        } else {
          Modal.warning({
            title: `成功 ${okCount}，失败 ${errs.length}`,
            content: <pre style={{ fontSize: 12, maxHeight: 240, overflow: 'auto' }}>{errs.join('\n')}</pre>
          });
        }
        setSelected([]);
        refresh();
      }
    });
  };

  const onImport = () => {
    if (!tab.connection || !tab.database) return;
    openDialog({ kind: 'import-wizard', connection: tab.connection, database: tab.database });
  };

  const onExport = () => {
    if (!tab.connection || !tab.database) return;
    openDialog({ kind: 'export-wizard', connection: tab.connection, database: tab.database });
  };

  // ============ 数据 / 列定义 ============
  const { columns, dataSource, isLoading } = useMemo(() => {
    let columns: any[] = [];
    let dataSource: any[] = [];
    let isLoading = false;

    if (objKind === 'tables') {
      const t = tab.database ? c?.tablesByDb[tab.database] : undefined;
      isLoading = !t || t.state === 'loading';
      columns = [
        {
          title: '名称', dataIndex: 'name',
          render: (v: string) => (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <TableOutlined style={{ color: 'var(--nv-table-icon)' }} />
              <span>{v}</span>
            </span>
          )
        },
        { title: '行数', dataIndex: 'rows', width: 100, align: 'right' as const, render: (v: number) => v?.toLocaleString() },
        { title: '引擎', dataIndex: 'engine', width: 110 },
        { title: '创建时间', dataIndex: 'createdAt', width: 160 },
        { title: '注释', dataIndex: 'comment', ellipsis: true }
      ];
      dataSource = (t?.tables ?? [])
        .filter((tt) => !keyword || tt.name.toLowerCase().includes(keyword.toLowerCase()))
        .map((tt) => ({ key: tt.name, ...tt }));
    } else if (objKind === 'views') {
      const v = tab.database ? c?.viewsByDb[tab.database] : undefined;
      isLoading = !v || v.state === 'loading';
      columns = [
        {
          title: '名称', dataIndex: 'name',
          render: (v: string) => (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <EyeOutlined style={{ color: 'var(--nv-view-icon)' }} />
              <span>{v}</span>
            </span>
          )
        }
      ];
      dataSource = (v?.views ?? [])
        .filter((n) => !keyword || n.toLowerCase().includes(keyword.toLowerCase()))
        .map((n) => ({ key: n, name: n }));
    } else {
      const f = tab.database ? c?.funcsByDb[tab.database] : undefined;
      isLoading = !f || f.state === 'loading';
      columns = [
        {
          title: '名称', dataIndex: 'name',
          render: (v: string) => (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <FunctionOutlined style={{ color: 'var(--nv-func-icon)' }} />
              <span>{v}</span>
            </span>
          )
        },
        { title: '类型', dataIndex: 'type', width: 100 }
      ];
      dataSource = [
        ...(f?.functions ?? []).map((n) => ({ key: `fn-${n}`, name: n, type: '函数' })),
        ...(f?.procedures ?? []).map((n) => ({ key: `sp-${n}`, name: n, type: '过程' }))
      ].filter((r) => !keyword || r.name.toLowerCase().includes(keyword.toLowerCase()));
    }
    return { columns, dataSource, isLoading };
  }, [c, tab.database, objKind, keyword]);

  const objCount = dataSource.length;
  const hasSel = selected.length > 0;

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      {/* 子选项卡：表 / 视图 / 函数 */}
      <div className="sub-tabs">
        {([
          { key: 'tables' as const, label: '表' },
          { key: 'views' as const, label: '视图' },
          { key: 'functions' as const, label: '函数' }
        ]).map((t) => (
          <div
            key={t.key}
            className={`sub-tab ${objKind === t.key ? 'active' : ''}`}
            onClick={() => setObjKind(t.key)}
            style={{ cursor: 'pointer' }}
          >
            {t.label}
          </div>
        ))}
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--nv-text-muted)', paddingRight: 12, alignSelf: 'center' }}>
          {tab.connection} {tab.database ? `/ ${tab.database}` : ''}
        </span>
      </div>

      {/* 工具栏 */}
      <div className="action-bar">
        <Tooltip title="打开（双击行也可以）">
          <span className="act-btn" onClick={onOpen}>
            <FolderOpenOutlined />打开
          </span>
        </Tooltip>
        <Tooltip title={objKind === 'tables' ? '设计表（修改字段/索引/外键）' : objKind === 'views' ? '编辑视图' : '编辑函数 / 过程'}>
          <span className="act-btn" onClick={onDesign}><EditOutlined />设计</span>
        </Tooltip>
        <Tooltip title={objKind === 'tables' ? '新建表' : objKind === 'views' ? '新建视图' : '新建函数 / 过程'}>
          <span className="act-btn" onClick={onCreate}><PlusOutlined style={{ color: '#3aa55a' }} />新建</span>
        </Tooltip>
        <Tooltip title={hasSel ? `删除选中的 ${selected.length} 项` : '先勾选要删除的对象'}>
          <span
            className="act-btn"
            onClick={onDelete}
            style={{ opacity: hasSel ? 1 : 0.5 }}
          >
            <DeleteOutlined style={{ color: hasSel ? 'var(--nv-danger)' : undefined }} />删除
          </span>
        </Tooltip>
        <Tooltip title="刷新当前列表">
          <span className="act-btn" onClick={refresh}>
            <ReloadOutlined />刷新
          </span>
        </Tooltip>
        <Tooltip title="导入数据到表">
          <span
            className="act-btn"
            onClick={onImport}
            style={{ opacity: objKind === 'tables' ? 1 : 0.5 }}
          >
            <ImportOutlined />导入向导
          </span>
        </Tooltip>
        <Tooltip title="导出表数据">
          <span
            className="act-btn"
            onClick={onExport}
            style={{ opacity: objKind === 'tables' ? 1 : 0.5 }}
          >
            <ExportOutlined />导出向导
          </span>
        </Tooltip>
        <Input
          className="filter-input"
          size="small"
          allowClear
          placeholder="过滤"
          prefix={<SearchOutlined />}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <div style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff', position: 'relative' }}>
        <Spin spinning={isLoading} indicator={<LoadingOutlined spin style={{ fontSize: 22 }} />}>
          <Table
            size="small"
            columns={columns}
            dataSource={dataSource}
            pagination={false}
            bordered={false}
            sticky
            scroll={{ x: 'max-content' }}
            rowSelection={{
              selectedRowKeys: dataSource
                .filter((r) => selected.includes(r.name))
                .map((r) => r.key),
              onChange: (_keys, rows) => setSelected(rows.map((r: any) => r.name))
            }}
            onRow={(r) => ({ onDoubleClick: () => openObj(r.name) })}
            locale={{ emptyText: isLoading ? '加载中...' : '无对象' }}
          />
        </Spin>
      </div>

      <div className="grid-footer">
        {hasSel && <span>已选中 {selected.length} 项 · </span>}
        <span style={{ marginLeft: 'auto' }}>
          {objCount} 个对象
        </span>
      </div>
    </div>
  );
};

export default ObjectListPane;
