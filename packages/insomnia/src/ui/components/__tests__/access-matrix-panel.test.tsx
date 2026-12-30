import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { database as db } from '../../../common/database';
import * as models from '../../../models';
import { DEFAULT_PROJECT_ID } from '../../../models/project';
import type { Request } from '../../../models/request';
import { runAccessMatrix } from '../../../network/access-matrix-run';
import type { TestExchange } from '../../../network/test-send';
import { SecurityRunModal } from '../modals/security-run-modal';

const mockLoaded: { current: any } = { current: {} };
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useNavigate: () => () => undefined,
  useRevalidator: () => ({ revalidate: () => undefined }),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: mockLoaded.current.activeWorkspace._id }),
  useRouteLoaderData: () => mockLoaded.current,
}));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// (jsdom has none)
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as any;
const writeFile = jest.spyOn(require('fs').promises, 'writeFile').mockResolvedValue(undefined as never);
const showSaveDialog = jest.fn<() => Promise<{ canceled: boolean; filePath?: string }>>();
(window as any).dialog = { showSaveDialog };

let workspaceId: string;
const HOST = '127.0.0.1:4010';

const create = (name: string, patch: Partial<Request> = {}) =>
  models.request.create({ _id: `req_${name}`, parentId: workspaceId, name, method: 'GET', url: `http://${HOST}/${name}`, metaSortKey: Number(name.replace(/\D/g, '')) || 0, ...patch });
const accessOf = async (name: string) => (await models.request.getById(`req_${name}`))?.access;

// Ann and Ben are let in; nobody is, signed out; but `open` is for all
const answer = async (requestId: string, column: { environmentId: string | null }): Promise<TestExchange> => {
  const who = column.environmentId;
  const isIn = who || requestId === 'req_open';
  return {
    statusCode: isIn ? 200 : 401, headers: [{ name: 'X-Who', value: who || 'nobody' }], body: `body for ${who || 'nobody'}`, url: `http://${HOST}/`, method: 'GET',
    removed: who ? [] : ['Authorization'], credentials: who ? [{ kind: 'header', name: 'authorization', hash: who }] : [],
  };
};
const send = jest.fn(answer);
const runMatrix: typeof runAccessMatrix = options => runAccessMatrix({ ...options, send, open: async (_workspaceId, environmentId) => ({ environmentId, jar: { cookies: [] } as any }) });

const open = async (run = runMatrix) => {
  const onHide = jest.fn();
  const view = render(<SecurityRunModal parentId={workspaceId} name="Shop" runMatrix={run} readHosts={async () => ({ hosts: [HOST], unknown: [], changing: [] })} onHide={onHide} />);
  fireEvent.click(view.getByRole('tab', { name: 'Access' }));
  const grid = await view.findByRole('grid');
  const at = (row: number, column: number) => grid.querySelector<HTMLElement>(`[data-place="${row}:${column}"]`)!;
  const start = async () => {
    const button = await view.findByRole('button', { name: /^Run the Matrix/ }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
  };
  return { ...view, grid, at, start, onHide };
};

const load = async () => {
  const workspace = (await models.workspace.getById(workspaceId))!;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  mockLoaded.current = { activeWorkspace: workspace, activeEnvironment: base, subEnvironments: await models.environment.findByParentId(base._id) };
};

beforeEach(async () => {
  await globalBeforeEach();
  jest.clearAllMocks();
  send.mockImplementation(answer);
  workspaceId = (await models.workspace.create({ parentId: DEFAULT_PROJECT_ID, name: 'Shop' }))._id;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  await models.environment.create({ _id: 'env_ann', parentId: base._id, name: 'Ann', testUser: { role: 'Admin' } });
  await models.environment.create({ _id: 'env_ben', parentId: base._id, name: 'Ben', testUser: { role: 'Customer' } });
  await models.environment.create({ _id: 'env_plain', parentId: base._id, name: 'Staging' });
  const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
  await models.workspaceMeta.update(meta, { testHosts: [HOST] });
  await load();
});

describe('what is expected', () => {
  it('has a column for each test user and one signed out, and none for other environments', async () => {
    await create('me');
    const { getAllByRole } = await open();
    expect(getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual(['Request', 'AnnAdmin', 'BenCustomer', 'Signed outno credentials']);
  });

  it('sets one cell, and takes the mark out again without a trace', async () => {
    await create('me');
    const { at, getByRole } = await open();
    fireEvent.click(at(0, 1));
    fireEvent.click(getByRole('button', { name: 'Refused' }));
    await waitFor(async () => expect(await accessOf('me')).toEqual({ Customer: 'refused' }));
    expect(at(0, 1).textContent).toContain('Refused');

    fireEvent.click(getByRole('button', { name: 'Not set' }));
    await waitFor(async () => expect(await models.request.getById('req_me')).not.toHaveProperty('access'));
  });

  it('sets a whole column in one write, leaving out what is never sent and what is set already', async () => {
    await create('me1');
    await create('me2', { access: { Admin: 'allowed' } });
    await create('post3', { method: 'POST' });
    const { at, getByRole } = await open();
    const write = jest.spyOn(db, 'batchModifyDocs');
    fireEvent.click(at(-1, 0));
    expect(getByRole('toolbar').textContent).toContain('Every request, Ann (Admin)');
    fireEvent.click(getByRole('button', { name: 'Allowed' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][0].upsert!.map(({ _id }) => _id)).toEqual(['req_me1']);
    await waitFor(async () => expect(await accessOf('me1')).toEqual({ Admin: 'allowed' }));
    expect(await accessOf('post3')).toBeUndefined();
    write.mockRestore();
  });

  it('keeps every mark when several are set in a row', async () => {
    await create('me');
    const { at } = await open();
    fireEvent.keyDown(at(0, 0), { key: 'a' });
    fireEvent.click(at(0, 1));
    fireEvent.keyDown(at(0, 1), { key: 'r' });
    fireEvent.click(at(0, 2));
    fireEvent.keyDown(at(0, 2), { key: 'R' });
    await waitFor(async () => expect(await accessOf('me')).toEqual({ 'Admin': 'allowed', 'Customer': 'refused', '': 'refused' }));
  });

  it('keeps what changed in the request since it was listed', async () => {
    await create('me');
    const { at } = await open();
    await models.request.update((await models.request.getById('req_me'))!, { url: 'http://changed/' });
    fireEvent.keyDown(at(0, 0), { key: 'a' });
    await waitFor(async () => expect(await models.request.getById('req_me')).toMatchObject({ url: 'http://changed/', access: { Admin: 'allowed' } }));
  });

  it('lists the roles that have marks and no user', async () => {
    await create('me', { access: { Auditor: 'refused' } });
    const { findByTestId } = await open();
    expect((await findByTestId('access-matrix-unused-roles')).textContent).toContain('Auditor');
  });

  it('keeps the text that means refused, and takes an empty one out', async () => {
    await create('me');
    const { getByLabelText } = await open();
    const input = getByLabelText('Text that means refused:');
    fireEvent.change(input, { target: { value: ' not allowed ' } });
    fireEvent.blur(input);
    await waitFor(async () => expect((await models.workspace.getById(workspaceId))?.accessRefusalText).toBe('not allowed'));
    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.blur(input);
    await waitFor(async () => expect(await models.workspace.getById(workspaceId)).not.toHaveProperty('accessRefusalText'));
  });
});

describe('the grid by keyboard', () => {
  it('takes one Tab stop, and moves with the arrows, Home and End', async () => {
    await create('me1');
    await create('me2');
    const { at, grid } = await open();
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
    at(0, 0).focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(at(1, 0));
    press('ArrowDown');
    expect(document.activeElement).toBe(at(1, 0));
    press('End');
    expect(document.activeElement).toBe(at(1, 2));
    press('Home', { ctrlKey: true });
    expect(document.activeElement).toBe(at(-1, -1));
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it('draws only the rows in sight of a long collection, and still counts them all', async () => {
    const rect = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900, height: 440, top: 0, left: 0, right: 900, bottom: 440, x: 0, y: 0 } as DOMRect);
    for (let index = 0; index < 300; index++) {
      await create(`item${index}`);
    }
    const { grid } = await open();
    expect(grid.getAttribute('aria-rowcount')).toBe('301');
    await waitFor(() => expect(within(grid).getAllByRole('row').length).toBeGreaterThan(5));
    expect(within(grid).getAllByRole('row').length).toBeLessThan(100);
    rect.mockRestore();
  });

  it('sets a column for every row, drawn or not, and runs a long collection', async () => {
    const rect = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 900, height: 440, top: 0, left: 0, right: 900, bottom: 440, x: 0, y: 0 } as DOMRect);
    for (let index = 0; index < 300; index++) {
      await create(`item${index}`);
    }
    const { grid, at, start, findByTestId, getByTestId } = await open();
    await waitFor(() => expect(at(0, 2)).not.toBeNull());
    expect(at(250, 2)).toBeNull();
    fireEvent.click(at(-1, 2));
    fireEvent.keyDown(at(-1, 2), { key: 'r' });
    await waitFor(async () => expect((await models.request.findByParentId(workspaceId)).filter(({ access }) => access?.[''] === 'refused')).toHaveLength(300));

    // to the last row, which isn't drawn: the grid still takes Tab, once
    fireEvent.keyDown(at(-1, 2), { key: 'End', ctrlKey: true });
    expect(getByTestId('access-matrix-target').textContent).toContain('item299');
    expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);

    await start();
    expect((await findByTestId('access-matrix-summary', {}, { timeout: 15_000 })).textContent).toContain('0 not as expected, 300 as expected');
    // each as two users and as nobody (and the checks found for the users, if any)
    expect(send.mock.calls.length).toBeGreaterThanOrEqual(900);
    rect.mockRestore();
  }, 30_000);
});

describe('a run', () => {
  beforeEach(async () => {
    await create('me1', { access: { 'Admin': 'allowed', 'Customer': 'allowed', '': 'refused' } });
    await create('open', { metaSortKey: 2, access: { '': 'refused' } });
  });

  it('sends nothing before a host is ticked', async () => {
    await models.workspaceMeta.update((await models.workspaceMeta.getByParentId(workspaceId))!, { testHosts: [] });
    const { findByRole, findByLabelText, start } = await open();
    const host = await findByLabelText(new RegExp(`^${HOST}`));
    expect((await findByRole('button', { name: /^Run the Matrix/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(host);
    await start();
    await waitFor(() => expect(send).toHaveBeenCalled());
  });

  it('puts mismatches first, says each state in words, and holds a changed mark against the same answers', async () => {
    const { at, start, findByTestId } = await open();
    await start();
    expect((await findByTestId('access-matrix-summary')).textContent).toContain('1 not as expected');
    expect(at(0, -1).textContent).toContain('open');
    expect(at(0, 2).textContent).toContain('Not as expected');
    expect(at(1, 0).textContent).toContain('As expected');
    const sent = send.mock.calls.length;

    fireEvent.keyDown(at(0, 2), { key: 'ArrowLeft' });
    fireEvent.click(at(0, 2));
    fireEvent.keyDown(at(0, 2), { key: 'a' });
    expect((await findByTestId('access-matrix-summary')).textContent).toContain('0 not as expected');
    expect(send).toHaveBeenCalledTimes(sent);
  });

  it('opens two answers side by side with Enter, and Escape goes back to the cell', async () => {
    const { at, start, findByTestId, queryByTestId, onHide } = await open();
    await start();
    await findByTestId('access-matrix-summary');
    fireEvent.click(at(0, 2));
    at(0, 2).focus();
    fireEvent.keyDown(at(0, 2), { key: 'Enter' });
    const answers = await findByTestId('access-answers');
    expect(answers.textContent).toContain('body for nobody');
    expect(answers.textContent).toContain('body for env_ann');
    expect(answers.textContent).toContain('Authorization');

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(queryByTestId('access-answers')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(at(0, 2)));
    expect(onHide).not.toHaveBeenCalled();
  });

  it('keeps who was let in where they should not be, without the answer, and stays where it was', async () => {
    const { at, start, findByTestId, getByRole, getAllByRole, queryByTestId, onHide } = await open();
    await start();
    await findByTestId('access-matrix-summary');
    fireEvent.click(at(0, 2));
    fireEvent.keyDown(at(0, 2), { key: 'Enter' });
    await findByTestId('access-answers');
    // the other user's cell is as expected: nothing to keep of it
    expect(getAllByRole('button', { name: 'Keep as Finding…' })).toHaveLength(1);
    fireEvent.click(getByRole('button', { name: 'Keep as Finding…' }));
    await findByTestId('keep-finding-preview');
    fireEvent.click(getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(queryByTestId('keep-finding-preview')).toBeNull());
    expect(await models.securityFinding.findByWorkspaceId(workspaceId)).toEqual([expect.objectContaining({
      requestId: 'req_open', source: 'matrix', ruleId: '', severity: 'high', title: 'open is allowed for someone signed out, and should be refused', userEnvironmentId: '',
      exchange: expect.objectContaining({ statusCode: 200, headers: [], body: '' }),
    })]);
    await waitFor(() => expect(getByRole('button', { name: 'Keep Again' })).toBeTruthy());
    expect(onHide).not.toHaveBeenCalled();
  });

  it('locks what is expected and the other tab while it runs, and stops when the window closes', async () => {
    let signal: AbortSignal | undefined;
    const { at, start, getByRole, unmount } = await open(options => new Promise(() => {
      signal = options.signal;
    }));
    await start();
    await waitFor(() => expect(signal).toBeDefined());
    expect((getByRole('tab', { name: 'Checks' }) as HTMLButtonElement).disabled).toBe(true);
    expect((getByRole('button', { name: 'Refused' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(at(0, 0), { key: 'r' });
    expect(at(0, 0).textContent).toContain('Allowed');
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('saves a report with no body in it', async () => {
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: '/tmp/Shop-access.json' });
    const { start, findByRole } = await open();
    await start();
    fireEvent.click(await findByRole('button', { name: 'Save JSON' }));
    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
    const saved = String(writeFile.mock.calls[0][1]);
    expect(JSON.parse(saved).collections[0]).toMatchObject({ name: 'Shop', counts: { unexpected: 1 } });
    expect(saved).not.toContain('body for');
  });
});
