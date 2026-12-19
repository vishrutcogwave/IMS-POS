import React from 'react';
import { createRoot } from 'react-dom/client';
import { BarCounter } from '../src/Bar';
import { WorkspaceContext, type Workspace } from '../src/ui';

const options = new URLSearchParams(location.search);
const permissions = options.has('viewOnly') ? ['BAR_VIEW'] : ['BAR_VIEW', 'BAR_COUNTER', 'BAR_ISSUE', 'BAR_EDIT'];
const workspace = { can: (permission: string) => permissions.includes(permission) } as Workspace;
createRoot(document.getElementById('root')!).render(
  <WorkspaceContext.Provider value={workspace}>
    <BarCounter branch="test-branch" businessDay="2026-12-19" issuing={options.has('issuing')} />
  </WorkspaceContext.Provider>,
);
