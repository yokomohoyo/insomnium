import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import type { CheckRun, runTokenChecks } from '../../../../network/token-checks';
import { CheckTokenModal } from '../check-token-modal';

jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../../../../network/test-send', () => ({
  ...(jest.requireActual('../../../../network/test-send') as object),
  hostsOf: async () => ({ hosts: ['shop.example.com'], unknown: [] }),
}));

const CANARY = 'canary-signing-key';
const RESULT: CheckRun = {
  requests: 9,
  findings: [{ id: 'token-expired', severity: 'high', owasp: 'API2:2023 Broken Authentication', title: 'It accepts an expired token', detail: 'Check exp.' }],
  checks: [
    { id: 'token-expired', title: 'With an expired token', outcome: 'found', note: 'It answered 200.' },
    { id: 'token-issuer', title: 'With a token from another issuer', outcome: 'passed', note: 'It answered 401.', shown: true },
  ],
  evidence: new Map([['token-expired', { method: 'GET', url: 'https://shop.example.com/orders', sent: new Map([['authorization', 'Bearer canary-expired-token']]), statusCode: 200, headers: [], body: '{"id":1}' }]]),
  knownSecrets: ['canary-expired-token'],
};

describe('<CheckTokenModal />', () => {
  let workspaceId: string;
  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['shop.example.com'] });
  });

  const open = (run = jest.fn<typeof runTokenChecks>().mockResolvedValue(RESULT)) => {
    const onHide = jest.fn();
    const view = render(<CheckTokenModal request={{ _id: 'req_1', name: 'Orders', method: 'GET' }} workspaceId={workspaceId} environmentId="env_ana" run={run} onHide={onHide} />);
    return { ...view, run, onHide };
  };
  const field = () => screen.getByLabelText('Signing key:') as HTMLTextAreaElement;
  const start = async (key: string) => {
    const button = screen.getByRole('button', { name: 'Run the Checks' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.change(field(), { target: { value: key } });
    fireEvent.click(button);
  };

  it('runs with the key and place given, and shows what was found', async () => {
    const { run } = open();
    fireEvent.change(screen.getByLabelText('Token in:'), { target: { value: 'cookie' } });
    await start(CANARY);

    expect((await screen.findByLabelText('Token checks run')).children).toHaveLength(2);
    expect(screen.getByLabelText('Token findings').textContent).toContain('It accepts an expired token');
    const [id, options] = run.mock.calls[0];
    expect([id, options.environmentId, options.place, options.key.kind]).toEqual(['req_1', 'env_ana', 'cookie', 'secret']);
    expect(() => options.checkUrl!('https://elsewhere.test/')).toThrow('Not sent');
  });

  it('takes the key out of its field as it starts, on an error too, and never shows it', async () => {
    const run = jest.fn<typeof runTokenChecks>().mockRejectedValue(new Error("This isn't the key that signed the request's token."));
    const { baseElement } = open(run);
    expect([field().spellcheck || field().getAttribute('spellcheck') === 'true', field().getAttribute('autocomplete')]).toEqual([false, 'off']);

    await start(CANARY);
    expect(field().value).toBe('');
    expect((await screen.findByRole('alert')).textContent).toContain("This isn't the key");
    expect(baseElement.innerHTML).not.toContain(CANARY);

    await start(`-----BEGIN PRIVATE KEY-----${CANARY}`);
    expect(field().value).toBe('');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("can't be read"));
    expect(baseElement.innerHTML).not.toContain(CANARY);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps a finding, without the token that showed it', async () => {
    open();
    await start(CANARY);
    fireEvent.click(await screen.findByRole('button', { name: /^Keep .*expired/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Keep Finding' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Keep' })).toHaveProperty('disabled', false));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep' }));
    await waitFor(async () => expect(await models.securityFinding.findByWorkspaceId(workspaceId)).toHaveLength(1));
    const [kept] = await models.securityFinding.findByWorkspaceId(workspaceId);
    expect(kept).toMatchObject({ source: 'token', ruleId: 'token-expired', said: 'It answered 200.', environmentId: 'env_ana', exchange: { statusCode: 200 } });
    expect(JSON.stringify(kept)).not.toMatch(/canary/);
  });

  it('takes the key out when it closes, and stops a run', async () => {
    let signal: AbortSignal | undefined;
    const { onHide } = open(jest.fn<typeof runTokenChecks>((_id, options) => new Promise<CheckRun>(() => {
      signal = options.signal;
    })));
    await start(CANARY);
    await waitFor(() => expect(signal).toBeDefined());
    const key = field();
    key.value = CANARY;
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect([key.value, signal?.aborted, onHide.mock.calls.length]).toEqual(['', true, 1]);
  });
});
