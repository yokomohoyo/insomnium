import { describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React, { type ComponentProps } from 'react';

import type { ImportResourcesActionResult, ScanForResourcesActionResult } from '../../../routes/import';
import { ImportModal } from '../import-modal';

const params = { projectId: 'proj_1', workspaceId: 'wrk_open' };
const mockNavigate = jest.fn();
const fetchers: { data?: unknown; state: string; submit: unknown }[] = [];
let mockCalls = 0;
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  // the scan's fetcher, then the import's, on each render
  useFetcher: () => fetchers[mockCalls++ % 2],
  useNavigate: () => mockNavigate,
  useParams: () => params,
}));

const show = (scan: Partial<ScanForResourcesActionResult>, result?: ImportResourcesActionResult, props: Partial<ComponentProps<typeof ImportModal>> = {}) => {
  mockCalls = 0;
  mockNavigate.mockClear();
  fetchers.splice(0, 2,
    { data: { errors: [], resources: [{ type: 'Request' }], ...scan }, state: 'idle', submit: jest.fn() },
    { data: undefined, state: 'idle', submit: jest.fn() });
  const onHide = jest.fn();
  const onOpenResult = jest.fn();
  const element = () => (
    <ImportModal
      organizationId="org_1"
      projectName="Work"
      workspaceName="Shop"
      defaultProjectId="proj_1"
      defaultWorkspaceId="wrk_open"
      from={{ type: 'clipboard' }}
      onHide={onHide}
      onOpenResult={onOpenResult}
      {...props}
    />
  );
  const view = render(element());
  if (result) {
    act(() => {
      fetchers[1].data = result;
      view.rerender(element());
    });
  }
  return { view, onHide, onOpenResult };
};
const workspace = (_id: string) => ({ _id, type: 'Workspace', scope: 'collection' }) as any;
const workspaceIdSent = () => document.querySelector<HTMLInputElement>('input[name="workspaceId"]')?.value;

describe('<ImportModal />', () => {
  it('sends the chosen destination, which its header names', () => {
    const { view } = show({});
    expect(view.getByRole('dialog', { name: 'Import to "Shop" Workspace' })).toBeTruthy();
    expect(workspaceIdSent()).toBe('wrk_open');
    fireEvent.click(view.getByRole('radio', { name: 'New Collection' }));
    expect(view.getByRole('dialog', { name: 'Import to "Work" Project' })).toBeTruthy();
    expect(workspaceIdSent()).toBe('');
  });

  it('starts with a new collection when asked to', () => {
    const { view } = show({}, undefined, { defaultDestination: 'new' });
    expect((view.getByRole('radio', { name: 'New Collection' }) as HTMLInputElement).checked).toBe(true);
    expect(workspaceIdSent()).toBe('');
  });

  it("gives no choice when there's none", () => {
    const { view } = show({ workspaces: [workspace('a'), workspace('b')] });
    expect(view.queryAllByRole('radio')).toEqual([]);
    expect(workspaceIdSent()).toBe('');
    view.unmount();
    expect(show({}, undefined, { defaultWorkspaceId: undefined }).view.queryAllByRole('radio')).toEqual([]);
  });

  it("lists what the workspace can't take only while adding to it", () => {
    const { view } = show({ apiSpecs: [{}] as any, requests: [{}] as any, notImported: [{ what: 'Mock server' }], notImportedInWorkspace: [{ what: 'API spec' }, { what: 'Cookie' }] });
    expect(view.getByRole('region').textContent).toContain('API spec');
    expect(view.queryByText('1 OpenAPI Spec')).toBeNull();
    view.unmount();
    // a cookie left out isn't a spec left out
    const { view: withCookie } = show({ apiSpecs: [{}] as any, notImportedInWorkspace: [{ what: 'Cookie' }] });
    expect(withCookie.getByText('1 OpenAPI Spec')).toBeTruthy();
  });

  it("lists a new collection's own left out items only", () => {
    const { view } = show({ apiSpecs: [{}] as any, notImported: [{ what: 'Mock server' }], notImportedInWorkspace: [{ what: 'API spec' }] });
    fireEvent.click(view.getByRole('radio', { name: 'New Collection' }));
    expect(view.getByRole('region').textContent).not.toContain('API spec');
    expect(view.getByRole('region').textContent).toContain('Mock server');
    expect(view.getByText('1 OpenAPI Spec')).toBeTruthy();
  });

  it('counts cookie jars with no environments, and folders', () => {
    const { view } = show({ cookieJars: [{}] as any, resources: [{ type: 'RequestGroup' }, { type: 'RequestGroup' }] as any });
    expect(view.getAllByRole('listitem').map(cell => cell.textContent)).toEqual(['2 Folders', '1 Cookie Jar']);
  });

  it("won't import a file with nothing in it", () => {
    const { view } = show({ resources: [] });
    expect(view.container.ownerDocument.body.textContent).toContain('Nothing to import was found.');
    expect((view.getByRole('button', { name: 'Import' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens the one workspace made', () => {
    const { onHide, onOpenResult } = show({}, { done: true, projectId: 'proj_1', workspaces: [{ _id: 'wrk_new', scope: 'design' }] });
    expect(mockNavigate.mock.calls).toEqual([['/organization/org_1/project/proj_1/workspace/wrk_new/spec']]);
    expect(onOpenResult).toHaveBeenCalledTimes(1);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('opens the requests of a document added to, when it was not open', () => {
    show({}, { done: true, projectId: 'proj_1', workspaces: [{ _id: 'wrk_card', scope: 'design' }] }, { defaultWorkspaceId: 'wrk_card' });
    expect(mockNavigate.mock.calls).toEqual([['/organization/org_1/project/proj_1/workspace/wrk_card/debug']]);
  });

  it('stays where it is when the open collection was added to', () => {
    const { onHide, onOpenResult } = show({}, { done: true, projectId: 'proj_1', workspaces: [{ _id: 'wrk_open', scope: 'collection' }] });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(onOpenResult).not.toHaveBeenCalled();
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('shows several on the dashboard', () => {
    show({}, { done: true, projectId: 'proj_1', workspaces: [{ _id: 'a', scope: 'design' }, { _id: 'b', scope: 'collection' }] });
    expect(mockNavigate.mock.calls).toEqual([['/organization/org_1/project/proj_1']]);
  });

  it('stays open with the error of an import that failed', () => {
    const { view, onHide } = show({}, { done: false, errors: ['disk full'] });
    expect(view.getByRole('dialog').textContent).toContain('disk full');
    expect(onHide).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
