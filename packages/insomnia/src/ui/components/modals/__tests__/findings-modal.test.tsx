import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import { type SecurityCheck, securityTestMaxRequests } from '../../../../common/security-tests';
import * as models from '../../../../models';
import { init, keep, type SecurityFinding } from '../../../../models/security-finding';
import { requestAsSent, requestAsWritten } from '../../../../network/request-as-written';
import type { runRequestSecurityTests, SecurityTestRun } from '../../../../network/security-tests';
import { FindingsModal } from '../findings-modal';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useNavigate: () => mockNavigate,
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1' }),
}));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const mockAsked: { current?: { message: string; onDone: (isYes: boolean) => Promise<void> } } = {};
jest.mock('../index', () => ({
  showModal: (_modal: unknown, options: any) => {
    mockAsked.current = options;
  },
  showError: jest.fn(),
}));
const writeFile = jest.spyOn(require('fs').promises, 'writeFile').mockResolvedValue(undefined as never);
(window as any).dialog = { showSaveDialog: async () => ({ canceled: false, filePath: '/tmp/x' }) };
const writeText = jest.fn();
(window as any).clipboard = { writeText };

const URL_SENT = 'https://api.example.com/orders/42';
const BASELINE = { method: 'GET', url: URL_SENT, statusCode: 200, headers: [], body: '', sent: new Map<string, string>() };
let workspaceId: string;
let environmentId: string;
const { state: _state, reason: _reason, ...empty } = init();
const add = async (title: string, patch: Partial<SecurityFinding> = {}) => {
  const { finding } = await keep(workspaceId, {
    ...empty, requestId: 'req_1', requestName: 'Order', source: 'test', ruleId: 'no-credentials', part: title, title, severity: 'medium', foundSeverity: 'medium', method: 'GET', origin: 'https://api.example.com', path: '/orders/42', asWritten: await requestAsWritten('req_1'), asSent: await requestAsSent('req_1', BASELINE, []),
    environmentId, userEnvironmentId: environmentId, user: 'Ana', found: 1,
  });
  return (await models.securityFinding.update(finding, patch))!;
};
const stored = async (title: string) => (await models.securityFinding.findByWorkspaceId(workspaceId)).find(finding => finding.title === title);
const run = (outcome: SecurityCheck['outcome']) => jest.fn<typeof runRequestSecurityTests>(async () => ({
  checks: [{ id: 'baseline', title: 'x', outcome: 'passed', note: '' }, { id: 'no-credentials', title: 'x', outcome, note: `Checked: ${outcome}.`, shown: true }],
  findings: [], requests: 4, responseFindings: [], url: URL_SENT, knownSecrets: [], evidence: new Map(), baseline: BASELINE,
} as SecurityTestRun));
const open = (runTests = run('passed')) => ({
  ...render(<FindingsModal workspaceId={workspaceId} name="Shop" environmentId="env_active" onHide={() => undefined} run={runTests} readHosts={async () => ({ hosts: ['api.example.com'], unknown: [] })} />), runTests,
});
const list = () => screen.findByRole('list', { name: 'Security findings' });
const titles = async () => within(await list()).queryAllByRole('button').map(button => button.textContent);

beforeEach(async () => {
  await globalBeforeEach();
  jest.clearAllMocks();
  mockAsked.current = undefined;
  workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  environmentId = (await models.environment.create({ parentId: base._id, name: 'Ana' }))._id;
  await models.request.create({ _id: 'req_1', parentId: workspaceId, name: 'Order', method: 'GET', url: URL_SENT });
  await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['api.example.com'] });
});

describe('<FindingsModal />', () => {
  it('says where findings come from when there are none', async () => {
    open();
    expect((await screen.findByTestId('findings-none')).textContent).toContain('Nothing is kept yet.');
    expect(screen.queryByRole('button', { name: 'Delete All…' })).toBeNull();
  });

  it('lists them worst first, and those of one state', async () => {
    await add('Medium one');
    await add('High one', { severity: 'high' });
    await add('Done', { state: 'fixed', fixedBy: 'you' });
    open();
    expect((await titles()).map(text => text?.split('Order')[0])).toEqual(['High one', 'Medium one', 'Done']);
    fireEvent.change(screen.getByLabelText('Show:'), { target: { value: 'fixed' } });
    expect(await titles()).toEqual([expect.stringContaining('Marked as fixed by you')]);
    fireEvent.change(screen.getByLabelText('Show:'), { target: { value: 'accepted' } });
    expect(await titles()).toEqual([]);
    expect((await list()).textContent).toBe('None of the findings is in this state.');
  });

  it('needs a reason to accept one, which it masks', async () => {
    await add('One');
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(base, { data: { password: 'collection password' } });
    open();
    fireEvent.change(await screen.findByLabelText('State:'), { target: { value: 'accepted' } });
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason:'), { target: { value: 'public, by collection password' } });
    fireEvent.click(save);
    await waitFor(async () => expect(await stored('One')).toMatchObject({ state: 'accepted', reason: 'public, by •••', acceptedSeverity: 'medium' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
  });

  it("says that it's the user who marked one as fixed", async () => {
    await add('One');
    open();
    fireEvent.change(await screen.findByLabelText('State:'), { target: { value: 'fixed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await stored('One')).toMatchObject({ state: 'fixed', fixedBy: 'you' }));
    await waitFor(async () => expect(await titles()).toEqual([expect.stringContaining('Marked as fixed by you')]));
  });

  it('deletes one once that is confirmed, and goes on to the next', async () => {
    await add('First', { severity: 'high' });
    await add('Second');
    open();
    await titles();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(mockAsked.current?.message).toContain('First');
    await act(() => mockAsked.current!.onDone(false));
    expect(await stored('First')).toBeTruthy();
    // (another window changes one as this is on its way)
    const remove = models.securityFinding.remove;
    const removing = jest.spyOn(models.securityFinding, 'remove').mockImplementation(async finding => {
      await models.securityFinding.update((await stored('Second'))!, { note: 'theirs' });
      await new Promise(resolve => setTimeout(resolve, 50));
      return remove(finding);
    });
    // (not in act(), which would draw only the end of it)
    await mockAsked.current!.onDone(true);
    removing.mockRestore();
    await waitFor(async () => expect(await titles()).toEqual([expect.stringContaining('Second')]));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /Second/ })));
  });

  it("deletes them all, this collection's alone, and says what still has them", async () => {
    await add('First');
    await keep('wrk_other', { ...empty, title: 'Theirs' });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete All…' }));
    expect(mockAsked.current?.message).toContain('Backups and snapshots');
    await act(() => mockAsked.current!.onDone(true));
    await screen.findByTestId('findings-none');
    // (what had the focus went with them)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' })));
    expect(await models.securityFinding.findByWorkspaceId('wrk_other')).toHaveLength(1);
  });

  it('shows what another window keeps', async () => {
    open();
    await screen.findByTestId('findings-none');
    await add('Later');
    await waitFor(async () => expect(await titles()).toEqual([expect.stringContaining('Later')]));
  });

  it("doesn't retest what it can't, and says why", async () => {
    await add('One', { requestId: 'req_gone' });
    open();
    expect((await screen.findByTestId('finding-no-retest')).textContent).toContain('Its request is gone');
    expect(screen.queryByRole('button', { name: 'Retest' })).toBeNull();
    expect(screen.getByText('Order (this request is gone)')).toBeTruthy();
  });

  it.each([['passed', 'Fixed: the test shows', { state: 'fixed', fixedBy: 'retest' }], ['found', 'Still there', { state: 'open' }], ['unclear', 'Could not tell', { state: 'open' }]] as [SecurityCheck['outcome'], string, object][])('retests one after asking, and says what came of it (%s)', async (outcome, said, saved) => {
    await add('One');
    const { runTests } = open(run(outcome));
    fireEvent.click(await screen.findByRole('button', { name: 'Retest' }));
    const dialogs = await screen.findAllByRole('dialog');
    const retest = within(dialogs[dialogs.length - 1]);
    expect(runTests).not.toHaveBeenCalled();
    expect(retest.getByText('Ana')).toBeTruthy();
    expect(retest.getByText(new RegExp(`up to ${securityTestMaxRequests(0, 'no-credentials')} requests`))).toBeTruthy();
    const button = retest.getByRole('button', { name: 'Retest' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(retest.getByTestId('retest-result').textContent).toContain(said));
    expect(retest.getByTestId('retest-result').textContent).toContain(`Checked: ${outcome}.`);
    expect(await stored('One')).toMatchObject({ ...saved, retestSaid: expect.stringContaining(`Checked: ${outcome}.`) });
    expect((await screen.findByTestId('finding-retested')).textContent).toContain(`Checked: ${outcome}.`);
  });

  it('shows a report of those shown before it is saved, and copies one', async () => {
    await add('Open one');
    await add('Done one', { state: 'fixed', fixedBy: 'retest' });
    open();
    fireEvent.change(await screen.findByLabelText('Show:'), { target: { value: 'open' } });
    fireEvent.click(screen.getByRole('button', { name: 'Report…' }));
    const report = (await screen.findByLabelText('Findings Report', { selector: 'pre' })).textContent;
    expect(report).toContain('Open one');
    expect(report).not.toContain('Done one');
    expect(report).toContain('Only some of those kept: Open');
    expect(writeFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save Markdown' }).pop()!);
    await waitFor(() => expect(writeFile).toHaveBeenCalledWith('/tmp/x', report));
    fireEvent.click(screen.getByRole('button', { name: 'Save HTML' }));
    await waitFor(() => expect(writeFile).toHaveBeenLastCalledWith('/tmp/x', expect.stringContaining('<!doctype html>')));
    fireEvent.click(screen.getByRole('button', { name: 'Copy as Markdown' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^## Open one/));
  });
});
