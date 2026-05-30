import React from 'react';
import { useDialogs } from '../store/dialogs';
import NewDatabaseDialog from './dialogs/NewDatabaseDialog';
import EditDatabaseDialog from './dialogs/EditDatabaseDialog';
import DumpSqlDialog from './dialogs/DumpSqlDialog';
import RunSqlFileDialog from './dialogs/RunSqlFileDialog';
import SaveAsDialog from './dialogs/SaveAsDialog';
import ExportWizardDialog from './dialogs/ExportWizardDialog';
import ImportWizardDialog from './dialogs/ImportWizardDialog';
import SearchInDatabaseDialog from './dialogs/SearchInDatabaseDialog';
import TableMaintenanceDialog from './dialogs/TableMaintenanceDialog';
import DataGenerateDialog from './dialogs/DataGenerateDialog';
import GroupManageDialog from './dialogs/GroupManageDialog';

const GlobalDialogs: React.FC = () => {
  const current = useDialogs((s) => s.current);
  const close = useDialogs((s) => s.close);

  return (
    <>
      <NewDatabaseDialog
        open={current?.kind === 'new-database'}
        onClose={close}
        connection={current?.kind === 'new-database' ? current.connection : undefined}
      />
      <EditDatabaseDialog
        open={current?.kind === 'edit-database'}
        onClose={close}
        connection={current?.kind === 'edit-database' ? current.connection : undefined}
        database={current?.kind === 'edit-database' ? current.database : undefined}
      />
      <SearchInDatabaseDialog
        open={current?.kind === 'search-in-database'}
        onClose={close}
        connection={current?.kind === 'search-in-database' ? current.connection : undefined}
        database={current?.kind === 'search-in-database' ? current.database : undefined}
      />
      <TableMaintenanceDialog
        open={current?.kind === 'table-maintenance'}
        onClose={close}
        connection={current?.kind === 'table-maintenance' ? current.connection : undefined}
        database={current?.kind === 'table-maintenance' ? current.database : undefined}
        table={current?.kind === 'table-maintenance' ? current.table : undefined}
      />
      <DataGenerateDialog
        open={current?.kind === 'data-generate'}
        onClose={close}
        connection={current?.kind === 'data-generate' ? current.connection : undefined}
        database={current?.kind === 'data-generate' ? current.database : undefined}
        table={current?.kind === 'data-generate' ? current.table : undefined}
      />
      <GroupManageDialog
        open={current?.kind === 'group-manage'}
        onClose={close}
      />
      <DumpSqlDialog
        open={current?.kind === 'dump-sql'}
        onClose={close}
        connection={current?.kind === 'dump-sql' ? current.connection : undefined}
        database={current?.kind === 'dump-sql' ? current.database : undefined}
      />
      <RunSqlFileDialog
        open={current?.kind === 'run-sql-file'}
        onClose={close}
        connection={current?.kind === 'run-sql-file' ? current.connection : undefined}
      />
      <ExportWizardDialog
        open={current?.kind === 'export-wizard'}
        onClose={close}
        defaultConn={current?.kind === 'export-wizard' ? current.connection : undefined}
        defaultDb={current?.kind === 'export-wizard' ? current.database : undefined}
      />
      <ImportWizardDialog
        open={current?.kind === 'import-wizard'}
        onClose={close}
      />
      {current?.kind === 'save-as' && (
        <SaveAsDialog
          open
          onClose={close}
          title={current.title}
          label={current.label}
          placeholder={current.placeholder}
          defaultName={current.initial}
          onConfirm={current.onConfirm}
        />
      )}
    </>
  );
};

export default GlobalDialogs;
