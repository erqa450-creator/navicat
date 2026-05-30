import React from 'react';
import {
  AppstoreOutlined,
  BarsOutlined,
  TableOutlined,
  DatabaseOutlined
} from '@ant-design/icons';
import { Tooltip } from 'antd';
import DolphinIcon from './common/DolphinIcon';
import { useWorkspace } from '../store/workspace';
import { useSettings } from '../store/settings';
import { useConnections } from '../store/connections';
import type { DialogKey } from '../App';

interface Props { onOpenDialog: (k: DialogKey) => void; }

const StatusBar: React.FC<Props> = () => {
  const node = useWorkspace((s) => s.selectedNode);
  const tabs = useWorkspace((s) => s.tabs);
  const activeKey = useWorkspace((s) => s.activeKey);
  const cache = useConnections((s) => s.cache);
  const { showSidebar, showInspector, toggleSidebar, toggleInspector } = useSettings();

  const activeTab = tabs.find((t) => t.key === activeKey);
  const tInfo = node?.connection && node?.database
    ? cache[node.connection]?.tablesByDb[node.database]
    : undefined;
  const tableCount = tInfo?.state === 'loaded' ? tInfo.tables.length : null;

  // 根据当前 tab 推断状态栏左侧 SQL
  let sql = '';
  if (activeTab?.kind === 'data-grid' && activeTab.connection && activeTab.database && activeTab.object) {
    sql = `SELECT * FROM \`${activeTab.database}\`.\`${activeTab.object}\` LIMIT 0,1000`;
  } else if (activeTab?.kind === 'object-list' && tableCount !== null) {
    sql = `${tableCount} 个对象`;
  }

  return (
    <div className="status-bar">
      <div className="status-sql">{sql}</div>

      <span className="status-divider" />

      {node?.connection && (
        <div className="status-item">
          <DolphinIcon color="#3aa55a" size={12} />
          我的连接
        </div>
      )}
      {node?.connection && (
        <div className="status-item">
          <DatabaseOutlined style={{ color: '#3aa55a' }} />
          {node.connection}
        </div>
      )}
      {node?.database && (
        <div className="status-item">
          <TableOutlined style={{ color: 'var(--nv-table-icon)' }} />
          {activeTab?.object ?? node.database}
        </div>
      )}

      {/* 右下角小工具图标 */}
      <Tooltip title="网格视图">
        <span className="status-icon-btn"><BarsOutlined /></span>
      </Tooltip>
      <Tooltip title="表单视图">
        <span className="status-icon-btn"><AppstoreOutlined /></span>
      </Tooltip>
      <Tooltip title="切换导航">
        <span className="status-icon-btn" onClick={toggleSidebar} style={{ color: showSidebar ? 'var(--nv-text-primary)' : 'var(--nv-text-muted)' }}>
          <BarsOutlined rotate={90} />
        </span>
      </Tooltip>
      <Tooltip title="切换信息">
        <span className="status-icon-btn" onClick={toggleInspector} style={{ color: showInspector ? 'var(--nv-text-primary)' : 'var(--nv-text-muted)' }}>
          <BarsOutlined rotate={-90} />
        </span>
      </Tooltip>
    </div>
  );
};

export default StatusBar;
