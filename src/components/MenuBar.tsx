import React, { useState } from 'react';
import { Dropdown, MenuProps } from 'antd';
import type { DialogKey } from '../App';
import { useWorkspace } from '../store/workspace';
import { useSettings } from '../store/settings';

interface Props {
  onOpenDialog: (k: DialogKey) => void;
}

/** 用 React 元素生成带快捷键提示的菜单 label */
const item = (label: string, shortcut?: string) => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 24, minWidth: 180 }}>
    <span>{label}</span>
    {shortcut && <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>{shortcut}</span>}
  </div>
);

const MenuBar: React.FC<Props> = ({ onOpenDialog }) => {
  const openTab = useWorkspace((s) => s.openTab);
  const { showSidebar, showInspector, toggleSidebar, toggleInspector, toggleTheme, theme } = useSettings();
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const fileMenu: MenuProps['items'] = [
    {
      key: 'new',
      label: item('新建', '▸'),
      children: [
        { key: 'new-conn', label: item('连接...', 'Ctrl+N'), onClick: () => onOpenDialog('new-connection') },
        { key: 'new-query', label: item('查询', 'Ctrl+Q'), onClick: () => openTab({ key: `q-${Date.now()}`, title: '未命名查询', kind: 'sql-editor' }) },
        { key: 'new-table', label: item('表'), onClick: () => openTab({ key: `t-${Date.now()}`, title: '新建表', kind: 'table-designer' }) },
        { key: 'new-view', label: item('视图'), onClick: () => openTab({ key: `v-${Date.now()}`, title: '新建视图', kind: 'view-designer' }) },
        { key: 'new-func', label: item('函数'), onClick: () => openTab({ key: `f-${Date.now()}`, title: '新建函数', kind: 'function-designer' }) },
        { key: 'new-model', label: item('模型'), onClick: () => openTab({ key: `m-${Date.now()}`, title: '新建模型', kind: 'model' }) },
        { key: 'new-report', label: item('报表'), onClick: () => openTab({ key: `r-${Date.now()}`, title: '新建报表', kind: 'report' }) },
        { key: 'new-chart', label: item('图表'), onClick: () => openTab({ key: `c-${Date.now()}`, title: '新建图表', kind: 'chart' }) }
      ]
    },
    { type: 'divider' },
    { key: 'open', label: item('打开外部文件...', 'Ctrl+O') },
    {
      key: 'recent',
      label: item('最近的查询', '▸'),
      children: [
        { key: 'r1', label: '查询_top10_用户.sql' },
        { key: 'r2', label: '查询_月度GMV.sql' },
        { type: 'divider' },
        { key: 'rclear', label: '清除最近列表' }
      ]
    },
    { type: 'divider' },
    { key: 'import', label: item('导入向导...'), onClick: () => onOpenDialog('import-wizard') },
    { key: 'export', label: item('导出向导...'), onClick: () => onOpenDialog('export-wizard') },
    { type: 'divider' },
    { key: 'close', label: item('关闭窗口', 'Ctrl+W') },
    { key: 'exit', label: item('退出', 'Alt+F4'), onClick: () => window.close() }
  ];

  const editMenu: MenuProps['items'] = [
    { key: 'undo', label: item('撤销', 'Ctrl+Z') },
    { key: 'redo', label: item('重做', 'Ctrl+Y') },
    { type: 'divider' },
    { key: 'cut', label: item('剪切', 'Ctrl+X') },
    { key: 'copy', label: item('复制', 'Ctrl+C') },
    { key: 'paste', label: item('粘贴', 'Ctrl+V') },
    { key: 'selectAll', label: item('全选', 'Ctrl+A') },
    { type: 'divider' },
    { key: 'find', label: item('查找', 'Ctrl+F') },
    { key: 'replace', label: item('替换', 'Ctrl+H') },
    { key: 'goto', label: item('转到行', 'Ctrl+G') },
    { type: 'divider' },
    { key: 'pref', label: item('选项...'), onClick: () => onOpenDialog('preferences') }
  ];

  const viewMenu: MenuProps['items'] = [
    { key: 'sidebar', label: item(`${showSidebar ? '✓ ' : ''}导航窗格`, 'F10'), onClick: toggleSidebar },
    { key: 'inspector', label: item(`${showInspector ? '✓ ' : ''}信息窗格`, 'F11'), onClick: toggleInspector },
    { type: 'divider' },
    { key: 'theme', label: item(theme === 'dark' ? '✓ 深色主题' : '深色主题'), onClick: toggleTheme },
    { type: 'divider' },
    { key: 'cmd-list', label: item('命令列表界面') },
    { key: 'fullscreen', label: item('全屏', 'F11') }
  ];

  const favMenu: MenuProps['items'] = [
    { key: 'add-fav', label: item('添加到收藏夹', 'Ctrl+D') },
    { key: 'mng-fav', label: item('管理收藏夹...') },
    { type: 'divider' },
    { key: 'fav-1', label: item('★ shop.users') },
    { key: 'fav-2', label: item('★ 月度GMV.sql') }
  ];

  const toolsMenu: MenuProps['items'] = [
    { key: 'sql-builder', label: item('SQL Builder'), onClick: () => openTab({ key: 'sql-builder', title: 'SQL Builder', kind: 'sql-editor' }) },
    { key: 'er-diagram', label: item('ER 图表'), onClick: () => openTab({ key: 'er-diagram', title: 'ER 图表', kind: 'er-diagram' }) },
    { type: 'divider' },
    { key: 'data-transfer', label: item('数据传输...'), onClick: () => onOpenDialog('data-transfer') },
    { key: 'data-sync', label: item('数据同步...'), onClick: () => onOpenDialog('data-sync') },
    { key: 'struct-sync', label: item('结构同步...'), onClick: () => onOpenDialog('structure-sync') },
    { key: 'backup', label: item('备份...'), onClick: () => onOpenDialog('backup') },
    { key: 'sched', label: item('计划任务') },
    { type: 'divider' },
    { key: 'data-dict', label: item('数据字典') },
    { key: 'cmd-line', label: item('命令行界面', 'F6') },
    { key: 'server-mon', label: item('服务器监控') },
    { key: 'user-mng', label: item('用户管理') }
  ];

  const winMenu: MenuProps['items'] = [
    { key: 'cascade', label: item('层叠') },
    { key: 'tile-h', label: item('水平平铺') },
    { key: 'tile-v', label: item('垂直平铺') },
    { type: 'divider' },
    { key: 'next-tab', label: item('下一个标签', 'Ctrl+Tab') },
    { key: 'prev-tab', label: item('上一个标签', 'Ctrl+Shift+Tab') }
  ];

  const helpMenu: MenuProps['items'] = [
    { key: 'docs', label: item('文档', 'F1') },
    { key: 'shortcuts', label: item('快捷键') },
    { key: 'check-update', label: item('检查更新') },
    { type: 'divider' },
    { key: 'about', label: item('关于 Navicat...'), onClick: () => onOpenDialog('about') }
  ];

  const groups: { key: string; label: React.ReactNode; items: MenuProps['items'] }[] = [
    { key: 'file', label: <span><u>文</u>件</span>, items: fileMenu },
    { key: 'edit', label: <span><u>编</u>辑</span>, items: editMenu },
    { key: 'view', label: <span><u>查</u>看</span>, items: viewMenu },
    { key: 'fav', label: <span><u>收</u>藏夹</span>, items: favMenu },
    { key: 'tools', label: <span><u>工</u>具</span>, items: toolsMenu },
    { key: 'window', label: <span><u>窗</u>口</span>, items: winMenu },
    { key: 'help', label: <span>帮<u>助</u></span>, items: helpMenu }
  ];

  return (
    <div className="menu-bar">
      {groups.map((g) => (
        <Dropdown
          key={g.key}
          menu={{ items: g.items }}
          trigger={['click']}
          onOpenChange={(open) => setActiveKey(open ? g.key : null)}
        >
          <div className={`menu-item${activeKey === g.key ? ' active' : ''}`}>{g.label}</div>
        </Dropdown>
      ))}
    </div>
  );
};

export default MenuBar;
