import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { EXAMPLE_ID } from '../../../common/example-collection';
import type { Child } from '../../routes/workspace';
import { ExampleMockNotice } from '../example-mock-notice';
import { GetStarted, hasStarted } from '../get-started';

const mockNavigate = jest.fn();
const mockRevalidate = jest.fn();
let mockWorkspaceData: Record<string, unknown>;
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useRouteLoaderData: () => mockWorkspaceData,
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useNavigate: () => mockNavigate,
  useRevalidator: () => ({ revalidate: mockRevalidate }),
}));
jest.mock('../modals', () => ({ showError: jest.fn() }));
jest.mock('../modals/import-modal', () => ({
  ImportModal: ({ defaultWorkspaceId, onHide }: { defaultWorkspaceId: string; onHide: () => void }) => <button onClick={onHide}>importing into {defaultWorkspaceId}</button>,
}));
const mockOpenExample = jest.fn<(projectId: string) => Promise<{ projectId: string; requestId?: string }>>();
const mockStart = jest.fn<() => Promise<{ url: string; port: number }>>();
jest.mock('../../../common/example-collection', () => ({
  ...(jest.requireActual('../../../common/example-collection') as object),
  openExample: (projectId: string) => mockOpenExample(projectId),
  startExampleMock: () => mockStart(),
}));

const { showError } = require('../modals');

const child = (doc: object) => ({ doc }) as Child;
const blank = child({ type: 'Request', url: '' });

describe('hasStarted()', () => {
  it('is for a request that goes somewhere, of any kind', () => {
    expect(hasStarted([])).toBe(false);
    expect(hasStarted([blank, child({ type: 'Request', url: ' ' }), child({ type: 'RequestGroup', name: 'Folder' })])).toBe(false);
    expect(hasStarted([blank, child({ type: 'Request', url: 'http://localhost' })])).toBe(true);
    expect(hasStarted([child({ type: 'GrpcRequest', url: 'localhost:50051' })])).toBe(true);
    expect(hasStarted([child({ type: 'McpRequest', url: '', command: 'npx' })])).toBe(true);
    expect(hasStarted([child({ type: 'McpRequest', url: '', command: '' })])).toBe(false);
  });
});

describe('<GetStarted />', () => {
  const openInBrowser = jest.fn();

  beforeEach(() => {
    mockNavigate.mockClear();
    openInBrowser.mockClear();
    mockWorkspaceData = { collection: [blank], activeProject: { name: 'Project' }, activeWorkspace: { name: 'My Collection' } };
    window.main = { openInBrowser, mockServer: {} } as unknown as Window['main'];
  });

  it('opens the docs in the browser, and the example at its first request', async () => {
    mockOpenExample.mockResolvedValue({ projectId: 'proj_2', requestId: 'req_1' });
    render(<GetStarted />);
    fireEvent.click(screen.getByRole('button', { name: 'Documentation' }));
    expect(openInBrowser).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/github\.com\/.*README\.md$/));

    fireEvent.click(screen.getByRole('button', { name: 'Open an Example' }));
    // (in the project it's in)
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(`/organization/org_1/project/proj_2/workspace/${EXAMPLE_ID}/debug/request/req_1`));
    expect(mockOpenExample).toHaveBeenCalledWith('proj_1');
  });

  it("says why the example didn't open", async () => {
    mockOpenExample.mockRejectedValue(new Error('no port'));
    render(<GetStarted />);
    fireEvent.click(screen.getByRole('button', { name: 'Open an Example' }));
    await waitFor(() => expect(showError).toHaveBeenCalledWith(expect.objectContaining({ message: 'no port' })));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('goes once a request has a URL, but not from under its import dialog', () => {
    const { rerender } = render(<GetStarted />);
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    mockWorkspaceData = { ...mockWorkspaceData, collection: [blank, child({ type: 'Request', url: 'http://localhost' })] };
    rerender(<GetStarted />);
    expect(screen.queryByRole('group')).toBeNull();
    fireEvent.click(screen.getByText('importing into wrk_1'));
    expect(screen.queryByText('importing into wrk_1')).toBeNull();
  });
});

describe('<ExampleMockNotice />', () => {
  const url = 'http://127.0.0.1:4041';
  const status = jest.fn<() => Promise<{ url: string } | null>>();
  const environments = (base: string, active = base) => ({ baseEnvironment: { data: { base_url: base } }, activeEnvironment: { data: { base_url: active } } });

  beforeEach(() => {
    mockRevalidate.mockClear();
    mockWorkspaceData = { activeWorkspace: { _id: EXAMPLE_ID }, ...environments(url) };
    window.main = { mockServer: { status } } as unknown as Window['main'];
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows while the example's mock server isn't running, and starts it", async () => {
    status.mockResolvedValue(null);
    mockStart.mockResolvedValue({ url, port: 4041 });
    render(<ExampleMockNotice />);
    const start = await screen.findByRole('button', { name: 'Start Mock Server' });
    fireEvent.click(start);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(mockRevalidate).toHaveBeenCalled();
  });

  it('notices it being stopped elsewhere', async () => {
    jest.useFakeTimers();
    status.mockResolvedValue({ url });
    render(<ExampleMockNotice />);
    await act(async () => undefined);
    expect(screen.queryByRole('status')).toBeNull();
    status.mockResolvedValue(null);
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole('status')).not.toBeNull();
  });

  it.each([
    ['another collection', { activeWorkspace: { _id: 'wrk_1' }, ...environments(url) }],
    ["an API of the user's", { activeWorkspace: { _id: EXAMPLE_ID }, ...environments('https://api.example.com') }],
    ['an environment that sends elsewhere', { activeWorkspace: { _id: EXAMPLE_ID }, ...environments(url, 'https://api.example.com') }],
  ])('says nothing about %s', async (_, data) => {
    status.mockResolvedValue(null);
    mockWorkspaceData = data;
    render(<ExampleMockNotice />);
    await act(async () => undefined);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
