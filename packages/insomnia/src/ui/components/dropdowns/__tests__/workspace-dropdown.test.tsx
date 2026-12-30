import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import React from 'react';

import type { FolderSyncBridgeAPI } from '../../../../main/folder-sync';

const mockWorkspace = { _id: 'wrk_1', type: 'Workspace', name: 'Shop', parentId: 'proj_1', scope: 'collection' };
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useRouteLoaderData: () => ({ activeWorkspace: mockWorkspace, activeProject: { _id: 'proj_1', name: 'Project' }, projects: [] }),
  useFetcher: () => ({ state: 'idle', submit: () => {} }),
  useNavigate: () => () => {},
}));
jest.mock('../../../../plugins', () => ({ getWorkspaceActions: async () => [] }));
jest.mock('../../../../plugins/context', () => ({}));
jest.mock('../../../../models', () => ({ workspace: { findByParentId: async () => [] } }));
jest.mock('../../../../common/database', () => ({ database: {} }));
jest.mock('../../../../common/render', () => ({}));
jest.mock('../../modals', () => ({ showAlert: jest.fn(), showError: jest.fn(), showModal: jest.fn(), showPrompt: jest.fn() }));
// the dialogs of the menu's other items
jest.mock('../../modals/capture-modal', () => ({}));
jest.mock('../../modals/export-requests-modal', () => ({}));
jest.mock('../../modals/generate-config-modal', () => ({}));
jest.mock('../../modals/import-modal', () => ({}));
jest.mock('../../modals/mock-server-modal', () => ({}));
jest.mock('../../modals/runner-modal', () => ({}));
jest.mock('../../modals/security-run-modal', () => ({}));
jest.mock('../../modals/workspace-duplicate-modal', () => ({}));
jest.mock('../../modals/workspace-settings-modal', () => ({}));

const { WorkspaceDropdown } = require('../workspace-dropdown');
const { showAlert, showModal } = require('../../modals') as { showAlert: jest.Mock; showModal: jest.Mock };

const start = jest.fn<FolderSyncBridgeAPI['start']>();
const status = jest.fn<FolderSyncBridgeAPI['status']>();
const synced = { folder: '/repo/api', synced: true, problems: [] };
const textOf = (message: unknown) => render(<>{message as React.ReactNode}</>).container.textContent;

describe('<WorkspaceDropdown /> folder sync', () => {
  beforeEach(() => {
    [showAlert, showModal, start, status].forEach(mock => mock.mockReset());
    status.mockResolvedValue(null);
    (window as any).main = { folderSync: { start, status, stop: jest.fn() } };
    (window as any).dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: ['/repo/api'] }) };
  });
  // (an open menu moves the focus a moment later)
  afterEach(async () => {
    cleanup();
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  const openMenu = async () => {
    const view = render(<WorkspaceDropdown />);
    fireEvent.click(view.getByRole('button'));
    await waitFor(() => expect(status).toHaveBeenCalled());
    await act(async () => {});
    return view;
  };

  it('starts at once in a folder with nothing to take in', async () => {
    start.mockResolvedValue(synced);
    const { findByText } = await openMenu();
    fireEvent.click(await findByText('Sync to a Folder…'));

    await waitFor(() => expect(start).toHaveBeenCalledWith({ workspaceId: 'wrk_1', folder: '/repo/api', confirmed: false }));
    expect(showModal).not.toHaveBeenCalled();
    expect(showAlert).not.toHaveBeenCalled();
  });

  it('asks first when the folder has collection files, and starts only on a yes', async () => {
    start.mockResolvedValueOnce(null).mockResolvedValueOnce(synced);
    const { findByText } = await openMenu();
    fireEvent.click(await findByText('Sync to a Folder…'));

    await waitFor(() => expect(showModal).toHaveBeenCalled());
    const options = showModal.mock.calls[0][1] as { message: unknown; onDone: (yes: boolean) => Promise<void> };
    expect(textOf(options.message)).toContain('"/repo/api" already has collection files');
    await act(() => options.onDone(false));
    expect(start).toHaveBeenCalledTimes(1);
    await act(() => options.onDone(true));
    expect(start).toHaveBeenLastCalledWith({ workspaceId: 'wrk_1', folder: '/repo/api', confirmed: true });
  });

  it("shows what isn't in step, and nothing of it when all is", async () => {
    status.mockResolvedValue(synced);
    const first = await openMenu();
    await first.findByText('Show the Synced Folder');
    expect(first.queryByText('Folder Sync Problems…')).toBeNull();
    first.unmount();

    status.mockResolvedValue({ ...synced, problems: ['Orders/Pay.yaml is a link'] });
    const { findByText } = await openMenu();
    fireEvent.click(await findByText('Folder Sync Problems…'));

    expect(textOf((showAlert.mock.calls[0][0] as { message: unknown }).message)).toContain('Orders/Pay.yaml is a link');
  });

  it("lets a sync that couldn't be taken up again be stopped, or started again", async () => {
    status.mockResolvedValue({ folder: '/repo/api', synced: false, problems: ["/repo/api isn't there"] });
    const { findByText, getByRole } = await openMenu();

    await findByText('Folder Sync Problems…');
    await findByText('Sync to a Folder…');
    expect(getByRole('menuitem', { name: 'Stop Syncing to the Folder' }).getAttribute('aria-disabled')).not.toBe('true');
  });
});
