import React from 'react';
import { createRoot } from 'react-dom/client';
import { BarCounter, BarReports } from '../src/Bar';
import { WorkspaceContext, type Workspace } from '../src/ui';

const options = new URLSearchParams(location.search);
const permissions = options.has('viewOnly') ? ['BAR_VIEW'] : ['BAR_VIEW', 'BAR_COUNTER', 'BAR_ISSUE', 'BAR_EDIT', 'BAR_CONSUME', 'BAR_CONFIRM', ...(options.has('stockImport') ? ['BAR_STOCK_IMPORT'] : []), ...(options.has('noWaste') ? [] : ['BAR_WASTE'])];
const workspace = { can: (permission: string) => permissions.includes(permission) } as Workspace;
createRoot(document.getElementById('root')!).render(
  <WorkspaceContext.Provider value={workspace}>
    {options.has('reports')
      ? <BarReports branch="test-branch" from="2026-12-19" to="2026-12-19" scope="Test branch" />
      : <BarCounter branch="test-branch" businessDay="2026-12-19" issuing={options.has('issuing')} />}
  </WorkspaceContext.Provider>,
);
