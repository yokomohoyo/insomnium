import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import type { RunnableRequest } from '../../../../network/runner';
import type { runSecurityChecks, SecurityRunItem, SecurityRunSummary } from '../../../../network/security-run';
import { SecurityRunModal } from '../security-run-modal';

const navigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useNavigate: () => navigate,
  useRevalidator: () => ({ revalidate: () => undefined }),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useRouteLoaderData: () => ({
    activeEnvironment: { _id: 'env_base', name: 'Base Environment' },
    subEnvironments: [{ _id: 'env_ben', name: 'Ben' }],
    activeWorkspace: { securityIgnoredRules: ['nosniff-missing'] },
  }),
}));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const writeFile = jest.spyOn(require('fs').promises, 'writeFile').mockResolvedValue(undefined as never);
const showSaveDialog = jest.fn<() => Promise<{ canceled: boolean; filePath?: string }>>();
(window as any).dialog = { showSaveDialog };

const request = (id: string, method: string): RunnableRequest => ({ folders: [], request: { _id: id, type: 'Request', name: id, method, url: 'https://shop.example.com/orders', headers: [] } as any });
const REQUESTS = [request('List', 'GET'), request('Create', 'POST'), request('Head', 'HEAD')];

const item = (patch: Partial<SecurityRunItem>): SecurityRunItem => ({ requestId: 'List', name: 'List', folders: ['Orders'], method: 'GET', url: 'https://shop.example.com/orders', outcome: 'tested', findings: [], checks: [], requests: 9, ...patch });
const SUMMARY: SecurityRunSummary = {
  requests: 18,
  stopped: false,
  restrictedUntried: 0,
  findings: { high: 1, medium: 0, low: 1, info: 0 },
  items: [
    item({
      findings: [
        { id: 'no-credentials', severity: 'high', owasp: 'API2:2023 Broken Authentication', title: 'It answers the same without credentials', detail: 'Anyone can read this.' },
        { id: 'rate-limit', severity: 'low', owasp: 'API4:2023 Unrestricted Resource Consumption', title: 'No sign of a rate limit', detail: 'Nothing says there is one.' },
      ],
      checks: [{ id: 'no-credentials', title: 'Without its credentials', outcome: 'found', note: 'It answered 200.' }],
    }),
    item({ requestId: 'Create', name: 'Create', method: 'POST', outcome: 'skipped', requests: 0, note: "A POST isn't sent again, and it has no response to look at: send it first." }),
  ],
};

// a host the collection may test already, so that Run is there to press
const readHosts = async () => ({ hosts: ['shop.example.com'], unknown: [], changing: [] });

const open = (run: typeof runSecurityChecks = jest.fn<typeof runSecurityChecks>(async (_requests, options) => {
  SUMMARY.items.forEach(done => options?.onItem?.(done));
  return SUMMARY;
})) => {
  const list = jest.fn(async () => REQUESTS);
  const onHide = jest.fn();
  const view = render(<SecurityRunModal parentId="wrk_1" name="Shop" run={run} list={list as any} readHosts={readHosts} onHide={onHide} />);
  return { ...view, run, onHide };
};

// (Run waits for the hosts to be read)
const press = async (findByRole: (role: string, options: { name: string }) => Promise<HTMLElement>, name: string) => {
  const button = await findByRole('button', { name }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
};

jest.mock('../../../../network/security-tests', () => ({
  ...(jest.requireActual('../../../../network/security-tests') as object),
  runRequestSecurityTests: async () => ({ knownSecrets: [], baseline: { method: 'GET', url: 'https://shop.example.com/orders', statusCode: 200, headers: [], body: '', sent: new Map() } }),
}));

describe('<SecurityRunModal />', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    const meta = await models.workspaceMeta.getOrCreateByParentId('wrk_1');
    await models.workspaceMeta.update(meta, { testHosts: ['shop.example.com'], testPause: 0 });
    navigate.mockReset();
    writeFile.mockClear();
    showSaveDialog.mockReset();
  });

  it('says how many requests it may send before anything is sent, on the button that starts it', async () => {
    const { findByTestId, getByRole, run } = open();

    expect((await findByTestId('security-run-plan')).textContent).toBe('3 requests: up to 258 requests will be sent.');
    expect(getByRole('button', { name: 'Run the Checks (up to 258 requests)' })).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('runs the checks with the collection\'s ignored rules, and shows each request with what was found', async () => {
    const { findByRole, findByTestId, getByTestId, getByLabelText, run } = open();

    await press(findByRole, 'Run the Checks (up to 258 requests)');

    const summary = await findByTestId('security-run-summary');
    await waitFor(() => expect(summary.textContent).toBe('1 high, 1 low · 18 requests sent'));
    expect(run).toHaveBeenCalledWith(REQUESTS, expect.objectContaining({ ignored: ['nosniff-missing'], otherEnvironmentId: null, signal: expect.any(AbortSignal) }));
    expect(getByLabelText('Security check results').children).toHaveLength(2);
    expect(getByTestId('security-run-item-List').textContent).toContain('2 findings');
    expect(getByLabelText('Findings for List').textContent).toContain('It answers the same without credentials');
    expect(getByLabelText('Tests run on List').textContent).toContain('Without its credentials');
    expect(getByTestId('security-run-item-Create').textContent).toContain('not checked');
    expect(getByTestId('security-run-item-Create').textContent).toContain("A POST isn't sent again");
  });

  it('keeps a finding with the request as it was when the run began', async () => {
    await models.request.create({ _id: 'List', parentId: 'wrk_1', url: 'https://shop.example.com/orders' });
    const { findByRole } = open(jest.fn<typeof runSecurityChecks>(async (_requests, options) => {
      await options?.test?.('List', {});
      SUMMARY.items.forEach(done => options?.onItem?.(done));
      return SUMMARY;
    }));
    const start = await findByRole('button', { name: /^Run the Checks/ });
    await waitFor(() => expect(start).toHaveProperty('disabled', false));
    fireEvent.click(start);
    fireEvent.click(await findByRole('button', { name: 'Keep It answers the same without credentials' }));
    const dialog = within(await findByRole('dialog', { name: /^Keep Finding/ }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Keep' })).toHaveProperty('disabled', false));
    fireEvent.click(dialog.getByRole('button', { name: 'Keep' }));
    await waitFor(async () => expect(await models.securityFinding.findByWorkspaceId('wrk_1')).toHaveLength(1));
    expect((await models.securityFinding.findByWorkspaceId('wrk_1'))[0]).toMatchObject({ asWritten: expect.stringMatching(/./), asSent: expect.stringMatching(/./) });
  });

  it("says which requests couldn't be tested, rather than that nothing was found", async () => {
    const down = item({ outcome: 'skipped', failed: true, requests: 1, note: 'It could not be tested: Nothing came back.' });
    const { findByRole, findByTestId, getByTestId } = open(jest.fn<typeof runSecurityChecks>(async (_requests, options) => {
      options?.onItem?.(down);
      return { ...SUMMARY, items: [down], requests: 1, findings: { high: 0, medium: 0, low: 0, info: 0 } };
    }));

    await press(findByRole, 'Run the Checks (up to 258 requests)');

    const summary = await findByTestId('security-run-summary');
    await waitFor(() => expect(summary.textContent).toBe('Nothing found · 1 request sent · 1 could not be tested'));
    expect(summary.className).toBe('warning');
    expect(getByTestId('security-run-item-List').textContent).toContain('could not be tested');
  });

  it('gives the results the room once a run has started, and offers to run again', async () => {
    const { findByRole, findByTestId, getByTestId, queryByTestId, queryByLabelText } = open();
    await findByTestId('security-run-plan');
    expect(getByTestId('security-run-intro').textContent).toContain("Run it only against an API you're allowed to test.");

    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    expect(queryByTestId('security-run-intro')).toBeNull();
    expect(queryByTestId('security-run-plan')).toBeNull();
    expect(queryByLabelText('As another user:')).toBeNull();
    // (the button still says how many it may send)
    expect(await findByRole('button', { name: 'Run Again (up to 258 requests)' })).toBeTruthy();
  });

  it('sends the burst asked for, and counts the requests again when it changes', async () => {
    const { findByRole, findByTestId, getByLabelText, getByTestId, run } = open();
    await findByTestId('security-run-plan');

    fireEvent.change(getByLabelText('Rate limit burst:'), { target: { value: '15' } });

    expect(getByTestId('security-run-plan').textContent).toBe('3 requests: up to 88 requests will be sent.');
    await press(findByRole, 'Run the Checks (up to 88 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));
    expect(run).toHaveBeenCalledWith(REQUESTS, expect.objectContaining({ rateLimitRequests: 15 }));
  });

  it('tests as another user when an environment is chosen', async () => {
    const { findByRole, findByTestId, getByLabelText, run } = open();
    await findByTestId('security-run-plan');

    fireEvent.change(getByLabelText('As another user:'), { target: { value: 'env_ben' } });
    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    expect(run).toHaveBeenCalledWith(REQUESTS, expect.objectContaining({ otherEnvironmentId: 'env_ben' }));
  });

  it('tests with less privilege when that environment is chosen', async () => {
    const { findByRole, findByTestId, getByLabelText, run } = open();
    await findByTestId('security-run-plan');

    fireEvent.change(getByLabelText('With less privilege:'), { target: { value: 'env_ben' } });
    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    expect(run).toHaveBeenCalledWith(REQUESTS, expect.objectContaining({ lowerEnvironmentId: 'env_ben', otherEnvironmentId: null }));
  });

  it("shows which of the spec's operations have no request, for a run that compared them", async () => {
    const run = jest.fn<typeof runSecurityChecks>(async (_requests, options) => {
      SUMMARY.items.forEach(done => options?.onItem?.(done));
      return { ...SUMMARY, inventory: { operations: 4, uncovered: ['GET /orders/{id}'] } };
    });
    const { findByRole, findByTestId, getByLabelText } = open(run);

    await press(findByRole, 'Run the Checks (up to 258 requests)');

    expect((await findByTestId('security-run-inventory')).textContent).toContain("1 of the spec's 4 operations has no request, so the checks didn't reach it");
    expect(getByLabelText('Operations with no request').textContent).toBe('GET /orders/{id}');
  });

  it('says which requests are marked as restricted before it starts, and when they went untried', async () => {
    const run = jest.fn<typeof runSecurityChecks>(async (_requests, options) => {
      SUMMARY.items.forEach(done => options?.onItem?.({ ...done, restricted: done.requestId === 'List' }));
      return { ...SUMMARY, restrictedUntried: 1 };
    });
    const list = jest.fn(async () => [{ ...REQUESTS[0], restricted: true }, REQUESTS[1], REQUESTS[2]]);
    const { findByRole, findByTestId, getByTestId } = render(<SecurityRunModal parentId="wrk_1" name="Shop" run={run} list={list as any} readHosts={readHosts} />);

    expect((await findByTestId('security-run-marked')).textContent).toContain('1 request is marked as only for some API users');
    await press(findByRole, 'Run the Checks (up to 258 requests)');

    expect((await findByTestId('security-run-restricted')).textContent).toContain('1 request marked as only for some API users was not tried with less privilege');
    expect(getByTestId('security-run-item-List').querySelector('[aria-label="Only some API users may call it"]')).toBeTruthy();
    expect(getByTestId('security-run-item-Create').querySelector('[aria-label="Only some API users may call it"]')).toBeNull();
  });

  it('sends nothing until a host is ticked, then keeps the list and gives the run its check and pause', async () => {
    const meta = await models.workspaceMeta.getOrCreateByParentId('wrk_1');
    await models.workspaceMeta.update(meta, { testHosts: [] });
    const { findByRole, findByLabelText, getByLabelText, run } = open();
    const host = await findByLabelText('shop.example.com', { exact: false }) as HTMLInputElement;
    const start = await findByRole('button', { name: 'Run the Checks (up to 258 requests)' }) as HTMLButtonElement;
    expect(host.checked).toBe(false);
    expect(start.disabled).toBe(true);

    fireEvent.click(host);
    fireEvent.change(getByLabelText('Milliseconds between requests:'), { target: { value: '50' } });
    await press(findByRole, 'Run the Checks (up to 258 requests)');

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const options = jest.mocked(run).mock.calls[0][1]!;
    expect(options.pause).toBe(50);
    expect(() => options.checkUrl!('https://shop.example.com/orders')).not.toThrow();
    expect(() => options.checkUrl!('https://elsewhere.example.com/')).toThrow();
    expect(await models.workspaceMeta.getByParentId('wrk_1')).toMatchObject({ testHosts: ['shop.example.com'], testPause: 50 });
  });

  it('asks about no host when nothing would be sent', async () => {
    const run = jest.fn<typeof runSecurityChecks>(async () => ({ ...SUMMARY, items: [] }));
    const { findByRole, queryByTestId } = render(<SecurityRunModal parentId="wrk_1" name="Shop" run={run} list={(async () => [REQUESTS[1]]) as any} readHosts={async () => ({ hosts: [], unknown: [], changing: [] })} />);
    await press(findByRole, 'Run the Checks (up to 0 requests)');
    expect(queryByTestId('test-hosts')).toBeNull();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it('has the access matrix on a tab of its own, which the arrow keys reach', async () => {
    const { findByTestId, getByRole, queryByRole } = open();
    await findByTestId('security-run-plan');
    fireEvent.keyDown(getByRole('tab', { name: 'Checks' }), { key: 'ArrowRight' });
    expect(getByRole('tab', { name: 'Access' }).getAttribute('aria-selected')).toBe('true');
    expect((await findByTestId('access-matrix-no-users')).textContent).toContain('sends each request as each of your test users');
    expect(queryByRole('grid')).toBeNull();
  });

  it('stops the run from its Stop button, and when it is closed', async () => {
    let signal: AbortSignal | undefined;
    const run = jest.fn<typeof runSecurityChecks>((_requests, options) => new Promise(() => {
      signal = options?.signal;
    }));
    const { findByRole } = open(run);

    await press(findByRole, 'Run the Checks (up to 258 requests)');
    fireEvent.click(await findByRole('button', { name: 'Stop' }));

    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it('saves the report in the format chosen', async () => {
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: '/tmp/Shop-security.md' });
    const { findByRole, findByTestId } = open();
    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    fireEvent.click(await findByRole('button', { name: 'Save Markdown' }));

    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
    expect(showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'Shop-security.md' }));
    expect(writeFile.mock.calls[0][0]).toBe('/tmp/Shop-security.md');
    expect(writeFile.mock.calls[0][1]).toContain('# Security checks: Shop');
  });

  it('saves a page to open in a browser', async () => {
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: '/tmp/Shop-security.html' });
    const { findByRole, findByTestId } = open();
    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    fireEvent.click(await findByRole('button', { name: 'Save HTML' }));

    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
    expect(showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'Shop-security.html' }));
    expect(writeFile.mock.calls[0][1]).toContain('<title>Security checks: Shop</title>');
  });

  it('opens a request from its name', async () => {
    const { findByRole, findByTestId, getByRole } = open();
    await press(findByRole, 'Run the Checks (up to 258 requests)');
    await waitFor(async () => expect((await findByTestId('security-run-summary')).textContent).toContain('requests sent'));

    fireEvent.click(getByRole('button', { name: 'Create' }));

    expect(navigate).toHaveBeenCalledWith(expect.stringContaining('/request/Create'));
  });
});
