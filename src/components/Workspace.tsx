import React from 'react';
import { Dropdown, MenuProps } from 'antd';
import {
  CloseOutlined,
  TableOutlined,
  ConsoleSqlOutlined,
  EyeOutlined,
  FunctionOutlined,
  DeploymentUnitOutlined,
  FileTextOutlined,
  PieChartOutlined,
  HomeOutlined,
  AppstoreOutlined,
  MonitorOutlined,
  TeamOutlined,
  CodeOutlined
} from '@ant-design/icons';
import { useWorkspace, TabKind, WorkTab } from '../store/workspace';
import { useConnections } from '../store/connections';
import { isMongoLike, isElasticsearchLike } from '../utils/dbCapability';
import type { DialogKey, DialogContext } from '../App';
import WelcomePane from './panes/WelcomePane';
import ObjectListPane from './panes/ObjectListPane';
import DataGridPane from './panes/DataGridPane';
import ElasticsearchPane from './panes/ElasticsearchPane';
import SqlEditorPane from './panes/SqlEditorPane';
import TableDesignerPane from './panes/TableDesignerPane';
import MongoCollectionDesignerPane from './panes/MongoCollectionDesignerPane';
import ViewDesignerPane from './panes/ViewDesignerPane';
import FunctionDesignerPane from './panes/FunctionDesignerPane';
import ErDiagramPane from './panes/ErDiagramPane';
import ModelPane from './panes/ModelPane';
import ReportPane from './panes/ReportPane';
import ChartPane from './panes/ChartPane';
import ServerMonitorPane from './panes/ServerMonitorPane';
import UserManagementPane from './panes/UserManagementPane';
import CliPane from './panes/CliPane';

interface WorkspaceProps {
  onOpenDialog?: (k: DialogKey, ctx?: DialogContext) => void;
}

const tabIcon = (kind: TabKind | 'welcome') => {
  switch (kind) {
    case 'welcome': return <HomeOutlined style={{ color: 'var(--nv-brand)', fontSize: 12 }} />;
    case 'data-grid': return <TableOutlined style={{ color: 'var(--nv-table-icon)', fontSize: 12 }} />;
    case 'sql-editor': return <ConsoleSqlOutlined style={{ color: 'var(--nv-query-icon)', fontSize: 12 }} />;
    case 'object-list': return <AppstoreOutlined style={{ color: 'var(--nv-text-secondary)', fontSize: 12 }} />;
    case 'table-designer': return <TableOutlined style={{ color: 'var(--nv-table-icon)', fontSize: 12 }} />;
    case 'view-designer': return <EyeOutlined style={{ color: 'var(--nv-view-icon)', fontSize: 12 }} />;
    case 'function-designer': return <FunctionOutlined style={{ color: 'var(--nv-func-icon)', fontSize: 12 }} />;
    case 'er-diagram':
    case 'model': return <DeploymentUnitOutlined style={{ color: 'var(--nv-brand)', fontSize: 12 }} />;
    case 'report': return <FileTextOutlined style={{ color: 'var(--nv-info)', fontSize: 12 }} />;
    case 'chart': return <PieChartOutlined style={{ color: 'var(--nv-warning)', fontSize: 12 }} />;
    case 'server-monitor': return <MonitorOutlined style={{ color: 'var(--nv-brand)', fontSize: 12 }} />;
    case 'user-management': return <TeamOutlined style={{ color: '#3aa55a', fontSize: 12 }} />;
    case 'cli': return <CodeOutlined style={{ color: '#7e6cd6', fontSize: 12 }} />;
    default: return <AppstoreOutlined style={{ fontSize: 12 }} />;
  }
};

const Workspace: React.FC<WorkspaceProps> = (_props) => {
  const { tabs, activeKey, setActive, closeTab, closeOthers, closeRight, closeAll } = useWorkspace();

  const tabRightMenu = (key: string): MenuProps['items'] => [
    { key: 'close', label: '关闭', onClick: () => closeTab(key) },
    { key: 'close-others', label: '关闭其他', onClick: () => closeOthers(key) },
    { key: 'close-right', label: '关闭右侧', onClick: () => closeRight(key) },
    { key: 'close-all', label: '关闭全部', onClick: () => closeAll() }
  ];

  const activeTab = tabs.find((t) => t.key === activeKey);

  return (
    <div className="workspace-tabs-area">
      <div className="top-tabs">
        {tabs.map((tab) => (
          <Dropdown
            key={tab.key}
            menu={{ items: tabRightMenu(tab.key) }}
            trigger={['contextMenu']}
          >
            <div
              className={`top-tab ${activeKey === tab.key ? 'active' : ''}`}
              onClick={() => setActive(tab.key)}
            >
              {tabIcon(tab.key === 'welcome' ? 'welcome' : tab.kind)}
              <span>{tab.title}</span>
              {tab.closable !== false && (
                <span
                  className="tab-close"
                  onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}
                >
                  <CloseOutlined />
                </span>
              )}
            </div>
          </Dropdown>
        ))}
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {activeTab && <Pane tab={activeTab} />}
      </div>
    </div>
  );
};

const Pane: React.FC<{ tab: WorkTab }> = ({ tab }) => {
  const connType = useConnections((s) => tab.connection ? s.connections.find((c) => c.name === tab.connection)?.type : undefined);
  if (tab.key === 'welcome') return <WelcomePane />;
  switch (tab.kind) {
    case 'object-list': return <ObjectListPane tab={tab} />;
    case 'data-grid':
      // Elasticsearch 走专用的 Kibana 风格文档面板，其余方言仍用通用数据网格
      return isElasticsearchLike(connType as any)
        ? <ElasticsearchPane tab={tab} />
        : <DataGridPane tab={tab} />;
    case 'sql-editor': return <SqlEditorPane tab={tab} />;
    case 'table-designer':
      // MongoDB 走专用集合设计器，其他方言用 SQL 表设计器
      return isMongoLike(connType as any)
        ? <MongoCollectionDesignerPane tab={tab} />
        : <TableDesignerPane tab={tab} />;
    case 'view-designer': return <ViewDesignerPane tab={tab} />;
    case 'function-designer': return <FunctionDesignerPane tab={tab} />;
    case 'er-diagram': return <ErDiagramPane tab={tab} />;
    case 'model': return <ModelPane tab={tab} />;
    case 'report': return <ReportPane tab={tab} />;
    case 'chart': return <ChartPane tab={tab} />;
    case 'server-monitor': return <ServerMonitorPane tab={tab} />;
    case 'user-management': return <UserManagementPane tab={tab} />;
    case 'cli': return <CliPane tab={tab} />;
    default: return <div className="empty-tip">该面板尚未实现</div>;
  }
};

export default Workspace;
