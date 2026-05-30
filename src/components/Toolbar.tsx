import React, { useState } from 'react';
import { Tooltip, Dropdown, MenuProps } from 'antd';
import {
  ApiFilled,
  TableOutlined,
  EyeFilled,
  FunctionOutlined,
  UserOutlined,
  AppstoreFilled,
  SearchOutlined,
  HddFilled,
  ScheduleFilled,
  DeploymentUnitOutlined,
  PieChartFilled
} from '@ant-design/icons';
import type { DialogKey } from '../App';
import { useWorkspace } from '../store/workspace';

interface Item {
  key: string;
  label: string;
  icon: React.ReactNode;
  color: string;
  action?: () => void;
}

interface Props { onOpenDialog: (k: DialogKey) => void; }

/** 自绘"新建查询"图标：羽毛笔 + 文档（贴近 Navicat 风） */
const NewQueryIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="4" y="3" width="13" height="17" rx="1.5" fill={color} opacity="0.18" />
    <path d="M5 4.5h11M5 8h11M5 11.5h7M5 15h6" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    <path d="M14.5 16.5l5-5 2 2-5 5h-2v-2z" fill={color} />
  </svg>
);

/** 自绘"连接"图标：插头 */
const ConnectIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <path d="M9 4v4m6-4v4M7 8h10v3a5 5 0 01-5 5h0a5 5 0 01-5-5V8z" stroke={color} strokeWidth="1.6" strokeLinejoin="round" fill={color} fillOpacity="0.18" />
    <path d="M12 16v3.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/** 自绘"表"图标：3行表格 */
const TableIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="3" y="4" width="18" height="16" rx="1.5" fill={color} opacity="0.18" stroke={color} strokeWidth="1.4" />
    <path d="M3 9h18M3 14h18M9 4v16M15 4v16" stroke={color} strokeWidth="1.2" />
  </svg>
);

/** 自绘"视图"图标：眼睛 */
const ViewIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" stroke={color} strokeWidth="1.6" fill={color} fillOpacity="0.18" />
    <circle cx="12" cy="12" r="3" fill={color} />
  </svg>
);

/** 自绘"函数 f(x)"图标 */
const FxIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <text x="2" y="17" fontSize="14" fontFamily="Georgia,serif" fontStyle="italic" fontWeight="700" fill={color}>f(x)</text>
  </svg>
);

/** 自绘"用户"图标 */
const UserIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <circle cx="12" cy="8" r="4" fill={color} opacity="0.85" />
    <path d="M4 21v-1a8 8 0 0116 0v1" fill={color} opacity="0.85" />
  </svg>
);

/** 自绘"其它"积木图标 */
const OtherIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="3" y="3" width="8" height="8" rx="1" fill={color} opacity="0.85" />
    <rect x="13" y="3" width="8" height="8" rx="1" fill={color} opacity="0.55" />
    <rect x="3" y="13" width="8" height="8" rx="1" fill={color} opacity="0.55" />
    <rect x="13" y="13" width="8" height="8" rx="1" fill={color} opacity="0.85" />
  </svg>
);

/** 自绘"查询"放大镜 */
const QueryIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <circle cx="10.5" cy="10.5" r="6" stroke={color} strokeWidth="1.8" fill={color} fillOpacity="0.18" />
    <path d="M15 15l5 5" stroke={color} strokeWidth="2" strokeLinecap="round" />
  </svg>
);

/** 自绘"备份"硬盘图标 */
const BackupIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="2" y="6" width="20" height="6" rx="1.5" fill={color} opacity="0.85" />
    <rect x="2" y="13" width="20" height="6" rx="1.5" fill={color} opacity="0.55" />
    <circle cx="6" cy="9" r="1" fill="#fff" />
    <circle cx="6" cy="16" r="1" fill="#fff" />
  </svg>
);

/** 自绘"自动运行"日历闹钟 */
const SchedIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="3" y="5" width="18" height="16" rx="2" fill={color} opacity="0.18" stroke={color} strokeWidth="1.4" />
    <path d="M3 10h18" stroke={color} strokeWidth="1.4" />
    <path d="M8 3v4M16 3v4" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="12" cy="15" r="3" stroke={color} strokeWidth="1.4" fill="#fff" />
    <path d="M12 13.5V15l1 1" stroke={color} strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

/** 自绘"模型"棱柱 */
const ModelIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <path d="M12 3l9 5v8l-9 5-9-5V8l9-5z" fill={color} opacity="0.85" stroke={color} strokeWidth="1.2" strokeLinejoin="round" />
    <path d="M12 12l9-4M12 12L3 8M12 12v9" stroke="#fff" strokeWidth="1" strokeOpacity="0.7" />
  </svg>
);

/** 自绘"图表"柱状图 */
const ChartIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
    <rect x="3" y="14" width="4" height="7" rx="0.5" fill={color} />
    <rect x="10" y="9" width="4" height="12" rx="0.5" fill={color} opacity="0.75" />
    <rect x="17" y="4" width="4" height="17" rx="0.5" fill={color} opacity="0.55" />
  </svg>
);

const Toolbar: React.FC<Props> = ({ onOpenDialog }) => {
  const openTab = useWorkspace((s) => s.openTab);
  const [active, setActive] = useState('table');

  const newTabOf = (kind: any, title: string) =>
    openTab({ key: `${kind}-${Date.now()}`, title, kind });

  const items: Item[] = [
    { key: 'conn', label: '连接', icon: <ConnectIcon color="#5b8def" />, color: '#5b8def', action: () => onOpenDialog('new-connection') },
    { key: 'newq', label: '新建查询', icon: <NewQueryIcon color="#3aa5b3" />, color: '#3aa5b3', action: () => newTabOf('sql-editor', '无标题 - 查询') },
    { key: 'table', label: '表', icon: <TableIcon color="#5a8dc4" />, color: '#5a8dc4', action: () => setActive('table') },
    { key: 'view', label: '视图', icon: <ViewIcon color="#9b6cd6" />, color: '#9b6cd6', action: () => setActive('view') },
    { key: 'func', label: '函数', icon: <FxIcon color="#e57e7e" />, color: '#e57e7e', action: () => setActive('func') },
    { key: 'user', label: '用户', icon: <UserIcon color="#5fb05f" />, color: '#5fb05f', action: () => openTab({ key: 'user-mgmt', title: '用户管理', kind: 'user-management' }) },
    { key: 'other', label: '其它', icon: <OtherIcon color="#7a86a3" />, color: '#7a86a3' },
    { key: 'query', label: '查询', icon: <QueryIcon color="#3aa5b3" />, color: '#3aa5b3', action: () => setActive('query') },
    { key: 'backup', label: '备份', icon: <BackupIcon color="#9b6cd6" />, color: '#9b6cd6', action: () => onOpenDialog('backup') },
    { key: 'sched', label: '自动运行', icon: <SchedIcon color="#e5a14d" />, color: '#e5a14d', action: () => newTabOf('object-list', '计划任务') },
    { key: 'model', label: '模型', icon: <ModelIcon color="#3782c8" />, color: '#3782c8', action: () => newTabOf('model', '模型') },
    { key: 'chart', label: '图表', icon: <ChartIcon color="#7e6cd6" />, color: '#7e6cd6', action: () => newTabOf('chart', '图表工作区') }
  ];

  const userMenu: MenuProps['items'] = [
    { key: 'profile', label: '个人中心' },
    { key: 'cloud', label: 'Navicat Cloud' },
    { type: 'divider' },
    { key: 'license', label: '许可证' },
    { key: 'logout', label: '退出登录' }
  ];

  const otherMenu: MenuProps['items'] = [
    { key: 'monitor', label: '服务器监控', onClick: () => openTab({ key: 'server-monitor', title: '服务器监控', kind: 'server-monitor' }) },
    { key: 'cli', label: '命令列表界面', onClick: () => openTab({ key: 'cli', title: '命令列表界面', kind: 'cli' }) },
    { type: 'divider' },
    { key: 'data-dict', label: '数据字典' },
    { key: 'event', label: '事件' },
    { type: 'divider' },
    { key: 'transfer', label: '数据传输...', onClick: () => onOpenDialog('data-transfer') },
    { key: 'sync', label: '数据同步...', onClick: () => onOpenDialog('data-sync') },
    { key: 'struct', label: '结构同步...', onClick: () => onOpenDialog('structure-sync') }
  ];

  /** 用 Map 把"其它"按钮的特殊渲染区分开 */
  const customDropdown: Record<string, MenuProps['items']> = {
    other: otherMenu
  };

  return (
    <div className="toolbar">
      <div className="toolbar-scroll">
        {items.map((it) => {
          const dropdown = customDropdown[it.key];
          const button = (
            <div
              className={`tool-btn ${active === it.key ? 'active' : ''}`}
              onClick={() => {
                setActive(it.key);
                it.action?.();
              }}
            >
              <span className="tool-icon">{it.icon}</span>
              <span className="tool-label">{it.label}</span>
            </div>
          );
          if (dropdown) {
            return (
              <Dropdown key={it.key} menu={{ items: dropdown }} trigger={['click']}>
                <Tooltip title={it.label} mouseEnterDelay={0.5}>
                  {button}
                </Tooltip>
              </Dropdown>
            );
          }
          return (
            <Tooltip key={it.key} title={it.label} mouseEnterDelay={0.5}>
              {button}
            </Tooltip>
          );
        })}
      </div>
      <Dropdown menu={{ items: userMenu }} trigger={['click']}>
        <div className="toolbar-user" title="账户">
          <UserOutlined />
        </div>
      </Dropdown>
    </div>
  );
};

export default Toolbar;
