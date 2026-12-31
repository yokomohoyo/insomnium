import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import type { SecurityTestResult } from '../../../../common/security-tests';
import * as models from '../../../../models';
import type { SecurityTestOptions } from '../../../../network/security-tests';
import { securityTestFindings, SecurityTestsPanel } from '../security-tests-panel';

jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const hostsOf = jest.fn<(...args: unknown[]) => Promise<{ hosts: string[]; unknown: [] }>>();
jest.mock('../../../../network/test-send', () => ({ ...(jest.requireActual('../../../../network/test-send') as object), hostsOf: (...args: unknown[]) => hostsOf(...args) }));

let workspaceId: string;
beforeEach(async () => {
  await globalBeforeEach();
  hostsOf.mockReset().mockResolvedValue({ hosts: ['shop.example.com'], unknown: [] });
  workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  // (allowed before)
  await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['shop.example.com'] });
});
// asks for the tests, and says yes
const runTests = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Run Security Tests' }));
  await waitFor(() => expect((screen.getByRole('button', { name: 'Run the Tests' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Run the Tests' }));
};

const RESULT: SecurityTestResult = {
  requests: 9,
  findings: [{ id: 'no-credentials', severity: 'high', owasp: 'API2:2023 Broken Authentication', title: 'It answers the same without credentials', detail: 'Anyone can read this.' }],
  checks: [
    { id: 'baseline', title: 'The request as it is', outcome: 'passed', note: 'It answered 200.' },
    { id: 'no-credentials', title: 'Without its credentials', outcome: 'found', note: 'It answered 200. The answer was the same as with credentials.' },
    { id: 'other-user', title: 'As another user', outcome: 'skipped', note: 'No other environment was chosen to send it as.' },
  ],
};

type RunTests = (requestId: string, options: SecurityTestOptions) => Promise<SecurityTestResult>;
const ENVIRONMENTS = [{ _id: 'env_ben', name: 'Ben' }];
let nextId = 0;
// (a request of its own for each test: a request's last run is remembered)
const panel = (props: Partial<React.ComponentProps<typeof SecurityTestsPanel>> = {}) => {
  const run = jest.fn<RunTests>().mockResolvedValue(RESULT);
  const request = { _id: `req_${++nextId}`, name: 'Orders', method: 'GET' };
  const view = render(<SecurityTestsPanel request={request} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" {...props} />);
  return { ...view, run, request };
};

describe('<SecurityTestsPanel />', () => {
  it('asks first, saying how many and where to, and sends nothing on a no', async () => {
    const { getByRole, getByText, run, request } = panel();

    fireEvent.click(getByRole('button', { name: 'Run Security Tests' }));

    expect(getByText(/sends the request again up to 129 times/)).toBeTruthy();
    expect(await screen.findByLabelText('shop.example.com', { exact: false })).toBeTruthy();
    expect(hostsOf).toHaveBeenCalledWith([request._id], ['env_ana']);
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(run).not.toHaveBeenCalled();
  });

  it("can't run until a host that isn't listed yet is ticked, by the user", async () => {
    await models.workspaceMeta.updateByParentId(workspaceId, { testHosts: [] });
    const { getByRole, getByLabelText, run } = panel();
    fireEvent.change(getByLabelText('As another user:'), { target: { value: 'env_ben' } });
    fireEvent.click(getByRole('button', { name: 'Run Security Tests' }));
    const host = await screen.findByLabelText('shop.example.com', { exact: false }) as HTMLInputElement;
    expect([host.checked, (getByRole('button', { name: 'Run the Tests' }) as HTMLButtonElement).disabled]).toEqual([false, true]);
    // (the other user's hosts are asked about too)
    expect(hostsOf).toHaveBeenLastCalledWith([expect.any(String)], ['env_ana', 'env_ben']);

    fireEvent.click(host);
    fireEvent.click(getByRole('button', { name: 'Run the Tests' }));
    await waitFor(() => expect(run).toHaveBeenCalled());
    const { checkUrl } = run.mock.calls[0][1];
    expect(() => checkUrl!('https://shop.example.com/')).not.toThrow();
    expect(() => checkUrl!('https://elsewhere.test/')).toThrow('Not sent');
  });

  it('runs the tests, then shows what they found and what each one saw', async () => {
    const { getByTestId, getByLabelText, findByLabelText, run, request, container } = panel();

    await runTests();

    expect((await findByLabelText('Security tests run')).children).toHaveLength(3);
    expect(run).toHaveBeenCalledWith(request._id, { environmentId: 'env_ana', otherEnvironmentId: null, lowerEnvironmentId: null, rateLimitRequests: 100, signal: expect.any(AbortSignal), checkUrl: expect.any(Function), pause: 0 });
    expect(getByLabelText('Security test findings').textContent).toContain('It answers the same without credentials');
    expect(getByTestId('security-check-no-credentials').textContent).toContain('Found');
    expect(getByTestId('security-check-other-user').textContent).toContain('Not run');
    expect(container.textContent).toContain('9 requests were sent.');
  });

  it('keeps a finding as the user it was found with, masked, and only while its answers are in memory', async () => {
    const exchange = { method: 'GET', url: 'https://shop.example.com/orders', sent: new Map([['x-key', 'canary-session-1']]), statusCode: 200, headers: [], body: '{"id":1}' };
    const run = jest.fn<RunTests>().mockResolvedValue({ ...RESULT, evidence: new Map([['no-credentials', exchange]]), baseline: exchange, knownSecrets: ['canary-session-1'] } as SecurityTestResult);
    const { rerender, request } = panel({ run });
    await models.request.create({ _id: request._id, parentId: workspaceId, url: exchange.url });
    await runTests();
    await screen.findByLabelText('Security tests run');
    const keep = async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Keep It answers the same/ }));
      const dialog = await screen.findByRole('dialog', { name: /^Keep Finding/ });
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Keep' })).toHaveProperty('disabled', false));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Keep' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Keep Finding/ })).toBeNull());
      return (await models.securityFinding.findByWorkspaceId(workspaceId))[0];
    };
    // (another environment is active by now)
    rerender(<SecurityTestsPanel request={request} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_other" />);
    const kept = await keep();
    expect(kept).toMatchObject({ source: 'test', ruleId: 'no-credentials', environmentId: 'env_ana', said: RESULT.checks[1].note, exchange: { statusCode: 200, sent: [expect.objectContaining({ name: 'x-key' })] } });
    // (what a retest compares the request with)
    expect(kept.asWritten).not.toBe('');
    expect(kept.asSent).not.toBe('');
    expect(JSON.stringify(kept)).not.toContain('canary');
    await models.securityFinding.remove(kept);

    // the answers of the last ten runs are in memory
    for (let each = 0; each < 10; each++) {
      rerender(<SecurityTestsPanel request={{ ...request, _id: `req_later_${each}` }} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" />);
      await runTests();
      await screen.findByLabelText('Security tests run');
    }
    rerender(<SecurityTestsPanel request={request} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" />);
    expect(await keep()).toMatchObject({ exchange: null, baseline: null });
  });

  it('drops what was found once the request is edited', async () => {
    const { findByLabelText, queryByLabelText, rerender, run, request } = panel();
    await runTests();
    await findByLabelText('Security tests run');

    rerender(<SecurityTestsPanel request={{ ...request, modified: 2 }} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" />);

    expect(queryByLabelText('Security tests run')).toBeNull();
  });

  it('says when a run has finished, for the count on the tab, and leaves out what the collection ignores', async () => {
    const onResult = jest.fn();
    const onIgnore = jest.fn();
    const { getByRole, findByLabelText, queryByLabelText, rerender, run, request } = panel({ onResult, onIgnore });
    expect(securityTestFindings(request)).toEqual([]);

    await runTests();
    await findByLabelText('Security tests run');

    expect(onResult).toHaveBeenCalledTimes(1);
    expect(securityTestFindings(request)).toEqual(RESULT.findings);
    fireEvent.click(getByRole('button', { name: 'Ignore It answers the same without credentials' }));
    expect(onIgnore).toHaveBeenCalledWith('no-credentials');

    rerender(<SecurityTestsPanel request={request} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" ignored={['no-credentials']} />);
    expect(queryByLabelText('Security test findings')).toBeNull();
    // (the test itself is still listed)
    expect((await findByLabelText('Security tests run')).children).toHaveLength(3);
  });

  it('sends the burst asked for, says how many requests that makes, and leaves the test out at 0', async () => {
    const { getByLabelText, findByLabelText, run, request } = panel();

    fireEvent.change(getByLabelText('Rate limit burst:'), { target: { value: '500' } });
    await runTests();
    await findByLabelText('Security tests run');

    expect(run).toHaveBeenCalledWith(request._id, expect.objectContaining({ rateLimitRequests: 500 }));

    // more than the most is the most, and nothing is 0
    fireEvent.change(getByLabelText('Rate limit burst:'), { target: { value: '99999' } });
    expect((getByLabelText('Rate limit burst:') as HTMLInputElement).value).toBe('1000');
    fireEvent.change(getByLabelText('Rate limit burst:'), { target: { value: '' } });
    expect((getByLabelText('Rate limit burst:') as HTMLInputElement).value).toBe('0');
  });

  it('sends it as another user when an environment is chosen', async () => {
    const { getByLabelText, findByLabelText, run, request } = panel();

    fireEvent.change(getByLabelText('As another user:'), { target: { value: 'env_ben' } });
    await runTests();
    await findByLabelText('Security tests run');

    expect(run).toHaveBeenCalledWith(request._id, expect.objectContaining({ otherEnvironmentId: 'env_ben' }));
  });

  it('sends it with less privilege when that environment is chosen', async () => {
    const { getByLabelText, findByLabelText, run, request } = panel();

    fireEvent.change(getByLabelText('With less privilege:'), { target: { value: 'env_ben' } });
    await runTests();
    await findByLabelText('Security tests run');

    expect(run).toHaveBeenCalledWith(request._id, expect.objectContaining({ lowerEnvironmentId: 'env_ben', otherEnvironmentId: null }));
  });

  it('says when the request is marked as restricted, and what to choose for it', () => {
    const { getByTestId, getByLabelText, queryByTestId, rerender, request, run } = panel({ restricted: true });

    expect(getByTestId('security-restricted-note').textContent).toContain('Choose an environment under With less privilege');
    fireEvent.change(getByLabelText('With less privilege:'), { target: { value: 'env_ben' } });
    expect(getByTestId('security-restricted-note').textContent).toContain('it will be tried with less privilege');

    rerender(<SecurityTestsPanel request={request} environments={ENVIRONMENTS} run={run} workspaceId={workspaceId} environmentId="env_ana" />);
    expect(queryByTestId('security-restricted-note')).toBeNull();
  });

  it('says to add an environment when a restricted request has none to be tried with', () => {
    const { getByTestId } = panel({ restricted: true, environments: [] });

    expect(getByTestId('security-restricted-note').textContent).toContain('Add an environment');
  });

  it('stops a run when asked to', async () => {
    let signal: AbortSignal | undefined;
    const run = jest.fn<RunTests>((_id, options) => new Promise<SecurityTestResult>(() => {
      signal = options.signal;
    }));
    const { findByRole } = panel({ run });

    await runTests();
    fireEvent.click(await findByRole('button', { name: 'Stop' }));

    expect(signal?.aborted).toBe(true);
  });

  it('says why the tests could not run', async () => {
    const run = jest.fn<RunTests>().mockRejectedValue(new Error('The pre-request script failed: boom'));
    const { findByText } = panel({ run });

    await runTests();

    expect(await findByText('The tests could not run: The pre-request script failed: boom')).toBeTruthy();
  });

  it.each(['Check Token', 'Check Sign-Out'])('opens %s, and closes it with Escape', async name => {
    const { getByRole, findByRole, queryByRole } = panel();
    fireEvent.click(getByRole('button', { name }));
    const dialog = await findByRole('dialog', { name });
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape', keyCode: 27 });
    await waitFor(() => expect(queryByRole('dialog', { name })).toBeNull());
  });

  it("doesn't offer to test a request that changes things", () => {
    const { queryByRole, container } = panel({ request: { _id: 'req_post', name: 'Create', method: 'POST' } });

    expect(['Run Security Tests', 'Check Token', 'Check Sign-Out'].filter(name => queryByRole('button', { name }))).toEqual([]);
    expect(container.textContent).toContain('Only a GET or HEAD request is tested: a POST would change things once more for every test.');
  });
});
