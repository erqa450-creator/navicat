import React, { useEffect, useState } from 'react';
import { message } from 'antd';
import MenuBar from './components/MenuBar';
import Toolbar from './components/Toolbar';
import Sidebar from './components/Sidebar';
import Workspace from './components/Workspace';
import Inspector from './components/Inspector';
import StatusBar from './components/StatusBar';
import Splitter from './components/common/Splitter';
import GlobalDialogs from './components/GlobalDialogs';
import { useSettings } from './store/settings';
import { useConnections } from './store/connections';
import { useSavedQueries } from './store/savedQueries';
import { usePreferences, bindAutoThemeListener } from './store/preferences';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import NewConnectionDialog from './components/dialogs/NewConnectionDialog';
import DataTransferDialog from './components/dialogs/DataTransferDialog';
import StructureSyncDialog from './components/dialogs/StructureSyncDialog';
import DataSyncDialog from './components/dialogs/DataSyncDialog';
import ImportWizardDialog from './components/dialogs/ImportWizardDialog';
import ExportWizardDialog from './components/dialogs/ExportWizardDialog';
import BackupDialog from './components/dialogs/BackupDialog';
import PreferencesDialog from './components/dialogs/PreferencesDialog';
import AboutDialog from './components/dialogs/AboutDialog';
import { subscribeConnectionEvents } from './services/dbService';

export type DialogKey =
  | 'new-connection'
  | 'edit-connection'
  | 'data-transfer'
  | 'structure-sync'
  | 'data-sync'
  | 'import-wizard'
  | 'export-wizard'
  | 'backup'
  | 'preferences'
  | 'about'
  | null;

export interface DialogContext {
  conn?: string;
  db?: string;
}

interface DialogState {
  key: DialogKey;
  ctx?: DialogContext;
}

const App: React.FC = () => {
  const [dialog, setDialog] = useState<DialogState>({ key: null });
  const { sizes, setSize, showSidebar, showInspector } = useSettings();
  const hydrateSettings = useSettings((s) => s.hydrate);
  const hydrateConnections = useConnections((s) => s.hydrate);
  const handleConnectionClosed = useConnections((s) => s.handleConnectionClosed);
  const hydrateQueries = useSavedQueries((s) => s.hydrate);
  const hydratePrefs = usePreferences((s) => s.hydrate);

  // 启动时把本地保存的设置 / 连接 / 已保存查询 / 偏好全部加载回来
  useEffect(() => {
    void hydrateSettings();
    void hydrateConnections();
    void hydrateQueries();
    void hydratePrefs();
    const unbind = bindAutoThemeListener();
    return unbind;
  }, [hydrateSettings, hydrateConnections, hydrateQueries, hydratePrefs]);

  useEffect(() => {
    return subscribeConnectionEvents((event) => {
      if (event.type !== 'closed') return;
      handleConnectionClosed(event.name);
      message.warning(event.message);
    });
  }, [handleConnectionClosed]);

  const openDialog = (k: DialogKey, ctx?: DialogContext) => setDialog({ key: k, ctx });
  const closeDialog = () => setDialog({ key: null });

  useGlobalShortcuts(openDialog);

  return (
    <div className="app-shell">
      <MenuBar onOpenDialog={openDialog} />
      <Toolbar onOpenDialog={openDialog} />
      <div className="main-body">
        {showSidebar && (
          <>
            <Sidebar onOpenDialog={openDialog} width={sizes.sidebar} />
            <Splitter
              size={sizes.sidebar}
              onChange={(v) => setSize('sidebar', v)}
              min={180}
              max={520}
            />
          </>
        )}

        <div className="workspace" style={{ flex: 1, minWidth: 0 }}>
          <Workspace onOpenDialog={openDialog} />
        </div>

        {showInspector && (
          <>
            <Splitter
              size={sizes.inspector}
              onChange={(v) => setSize('inspector', v)}
              min={200}
              max={520}
              reverse
            />
            <Inspector width={sizes.inspector} />
          </>
        )}
      </div>
      <StatusBar onOpenDialog={openDialog} />

      <NewConnectionDialog open={dialog.key === 'new-connection'} onClose={closeDialog} />
      <NewConnectionDialog
        open={dialog.key === 'edit-connection'}
        onClose={closeDialog}
        mode="edit"
        connectionName={dialog.ctx?.conn}
      />
      <DataTransferDialog open={dialog.key === 'data-transfer'} onClose={closeDialog} />
      <StructureSyncDialog open={dialog.key === 'structure-sync'} onClose={closeDialog} />
      <DataSyncDialog open={dialog.key === 'data-sync'} onClose={closeDialog} />
      <ImportWizardDialog open={dialog.key === 'import-wizard'} onClose={closeDialog} />
      <ExportWizardDialog
        open={dialog.key === 'export-wizard'}
        onClose={closeDialog}
        defaultConn={dialog.ctx?.conn}
        defaultDb={dialog.ctx?.db}
      />
      <BackupDialog open={dialog.key === 'backup'} onClose={closeDialog} />
      <PreferencesDialog open={dialog.key === 'preferences'} onClose={closeDialog} />
      <AboutDialog open={dialog.key === 'about'} onClose={closeDialog} />
      <GlobalDialogs />
    </div>
  );
};

export default App;
