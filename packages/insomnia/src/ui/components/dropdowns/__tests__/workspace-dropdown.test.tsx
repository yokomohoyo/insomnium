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
jest.mock('../../keydown-binder', () => ({ createKeybindingsHandler: () => () => {}, useDocBodyKeyboardShortcuts: () => {} }));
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
const { publishedActions, usePublishedActions } = require('../../../actions') as typeof import('../../../actions');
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

describe('<WorkspaceDropdown /> and the quick switcher', () => {
  beforeEach(() => {
    [showAlert, showModal, start, status].forEach(mock => mock.mockReset());
    status.mockResolvedValue(null);
    (window as any).main = { folderSync: { start, status, stop: jest.fn() } };
  });
  afterEach(async () => {
    mockWorkspace.scope = 'collection';
    cleanup();
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  const open = async () => {
    const view = render(<WorkspaceDropdown />);
    await act(async () => {});
    fireEvent.click(view.getByRole('button'));
    await view.findByRole('menu');
    await act(async () => {});
    return view;
  };

  it('have the same items, but for those that do something at once', async () => {
    const view = await open();
    const menu = view.getAllByRole('menuitem').map(item => item.getAttribute('aria-label'));
    expect(menu).toEqual([
      'Duplicate', 'Rename', 'Run Collection', 'Security Checks', 'Security Findings', 'Mock Server', 'Capture Traffic', 'Import', 'Export',
      'Convert to Design Document', 'Sync to a Folder', 'Stop Syncing to the Folder', 'Settings',
    ]);
    expect(view.getByRole('menuitem', { name: 'Stop Syncing to the Folder' }).getAttribute('aria-disabled')).toBe('true');
    // each named after the menu's, with what it's of where that alone doesn't say
    expect(publishedActions().map(({ label }) => label)).toEqual([
      'Duplicate Collection', 'Rename Collection', 'Run Collection', 'Security Checks', 'Security Findings', 'Mock Server', 'Capture Traffic', 'Import', 'Export',
      'Sync to a Folder', 'Collection Settings',
    ]);

    view.unmount();
    expect(publishedActions()).toEqual([]);
  });

  it("say what a document's are of, and where its folder is before the menu has been opened", async () => {
    mockWorkspace.scope = 'design';
    status.mockResolvedValue(synced);
    render(<WorkspaceDropdown />);
    await act(async () => {});
    const labels = publishedActions().map(({ label }) => label);
    expect(labels).toEqual(expect.arrayContaining(['Duplicate Document', 'Rename Document', 'Show the Synced Folder', 'Document Settings']));
    expect(labels).not.toContain('Sync to a Folder');
  });

  const sync = () => publishedActions().find(({ id }) => id === 'collection-sync')!;

  it('asks where the folder is when it is chosen, and shows the one a sync has started in since', async () => {
    const showItemInFolder = jest.fn();
    const showOpenDialog = jest.fn();
    (window as any).shell = { showItemInFolder };
    (window as any).dialog = { showOpenDialog };
    render(<WorkspaceDropdown />);
    await act(async () => {});
    expect(sync().label).toBe('Sync to a Folder');
    // taken up again since, or started in another window
    status.mockResolvedValue(synced);
    await act(async () => sync().run());
    expect(showItemInFolder).toHaveBeenCalledWith('/repo/api');
    expect(showOpenDialog).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("says so when it can't tell, and starts nothing", async () => {
    const showOpenDialog = jest.fn();
    (window as any).dialog = { showOpenDialog };
    status.mockRejectedValue(new Error("Error invoking remote method 'folderSync.status': Error: no answer"));
    render(<WorkspaceDropdown />);
    await act(async () => {});
    await act(async () => sync().run());
    expect(showAlert).toHaveBeenCalledWith({ title: 'Sync to a Folder', message: 'no answer' });
    expect(showOpenDialog).not.toHaveBeenCalled();
  });

  it('has the label right as the quick switcher lists it', async () => {
    const Switcher = () => <p>{usePublishedActions().map(({ label }) => label).join()}</p>;
    const view = render(<WorkspaceDropdown />);
    await act(async () => {});
    status.mockResolvedValue(synced);
    view.rerender(<><WorkspaceDropdown /><Switcher /></>);
    expect(await view.findByText(/Show the Synced Folder/)).toBeTruthy();
  });
});
