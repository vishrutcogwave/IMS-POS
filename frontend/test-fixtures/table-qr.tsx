import React from 'react';
import { createRoot } from 'react-dom/client';
import { QrRequestsPage } from '../src/QrOrdering';
import { WorkspaceContext, type Workspace } from '../src/ui';
import '../src/styles.css';

const readOnly = new URLSearchParams(location.search).has('readOnly');
const workspace = {
  session: { outlets: [{ id: 'outlet-1', branch_id: 'branch-1', name: 'Dining' }], branches: [{ id: 'branch-1', name: 'Main' }] },
  branchId: 'branch-1', allBranches: false, can: (permission: string) => !readOnly || permission === 'QR_REQUESTS',
} as Workspace;
createRoot(document.getElementById('root')!).render(
  <WorkspaceContext.Provider value={workspace}><QrRequestsPage /></WorkspaceContext.Provider>,
);
