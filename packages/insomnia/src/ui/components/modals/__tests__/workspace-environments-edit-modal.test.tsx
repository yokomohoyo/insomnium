import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import type { Environment } from '../../../../models/environment';
import { WorkspaceEnvironmentsEditModal } from '../workspace-environments-edit-modal';

const mockLoaded: { current: any } = { current: {} };
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: mockLoaded.current.baseEnvironment.parentId }),
  useRouteLoaderData: () => mockLoaded.current,
  useFetcher: () => ({ submit: () => undefined }),
  useRevalidator: () => ({ revalidate: () => undefined }),
}));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// (CodeMirror measures text, which jsdom can't)
jest.mock('../../editors/environment-editor', () => ({ EnvironmentEditor: () => null }));

describe('the Test User button in <WorkspaceEnvironmentsEditModal />', () => {
  let base: Environment;
  let ana: Environment;
  let staging: Environment;
  const load = async (activeId: string) => {
    mockLoaded.current = {
      baseEnvironment: base,
      activeEnvironment: await models.environment.getById(activeId),
      subEnvironments: await models.environment.findByParentId(base._id),
      activeWorkspaceMeta: { activeEnvironmentId: activeId },
    };
  };

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    const workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    base = await models.environment.getOrCreateForParentId(workspaceId);
    ana = await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } });
    staging = await models.environment.create({ parentId: base._id, name: 'Staging' });
  });

  it("has a user's role on it, and the list marks who is one", async () => {
    await load(ana._id);
    render(<WorkspaceEnvironmentsEditModal />);
    expect(screen.getByRole('button', { name: 'Admin' }).title).toBe('A test user has cookies and tokens of its own');
    expect(screen.getByRole('option', { name: /Ana/ }).querySelector('.fa-user')).not.toBeNull();
    expect(screen.getByRole('option', { name: /Staging/ }).querySelector('.fa-user')).toBeNull();
  });

  it("isn't there for the base environment, which can't be one", async () => {
    await load(base._id);
    render(<WorkspaceEnvironmentsEditModal />);
    expect(screen.queryByTitle('A test user has cookies and tokens of its own')).toBeNull();
  });

  it('opens the dialog for the environment shown, which marks it, and closes with another shown', async () => {
    await load(staging._id);
    const { rerender } = render(<WorkspaceEnvironmentsEditModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Test User' }));
    expect(screen.getByText('Test User: Staging')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Role:'), { target: { value: 'Tester' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as Test User' }));
    await waitFor(async () => expect((await models.environment.getById(staging._id))?.testUser).toEqual({ role: 'Tester' }));
    expect((await models.environment.getById(ana._id))?.testUser).toEqual({ role: 'Admin' });

    // (the list keeps its keys: another window can make another environment the active one)
    await load(ana._id);
    rerender(<WorkspaceEnvironmentsEditModal onHide={() => undefined} />);
    expect(screen.queryByText('Test User: Staging')).toBeNull();
    expect(screen.queryByText('Test User: Ana')).toBeNull();
  });
});
