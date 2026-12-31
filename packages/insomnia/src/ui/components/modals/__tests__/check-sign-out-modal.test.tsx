import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { type describeSignOut, type runSignOutCheck, SignOutChanged } from '../../../../network/sign-out-check';
import type { CheckRun } from '../../../../network/token-checks';
import { CheckSignOutModal } from '../check-sign-out-modal';

jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../../../../network/test-send', () => ({
  ...(jest.requireActual('../../../../network/test-send') as object),
  hostsOf: async () => ({ hosts: ['shop.example.com'], unknown: [] }),
}));

const RESULT: CheckRun = {
  requests: 7,
  findings: [],
  checks: [{ id: 'session-after-sign-out', title: 'With the old login, after signing out', outcome: 'passed', note: 'Refused.', shown: true }],
  evidence: new Map(),
  knownSecrets: [],
};
const LOGOUT = { method: 'POST', url: 'https://shop.example.com/logout', body: { size: 12, mimeType: 'application/json' }, is: { url: 'a', body: 'b' } };

describe('<CheckSignOutModal />', () => {
  let workspaceId: string;
  let environmentId: string;
  let me: string;
  let signOut: string;
  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    environmentId = (await models.environment.create({ parentId: workspaceId, name: 'Ana' }))._id;
    await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['shop.example.com'] });
    me = (await models.request.create({ parentId: workspaceId, name: 'Me' }))._id;
    signOut = (await models.request.create({ parentId: workspaceId, name: 'Sign out', method: 'POST' }))._id;
  });

  const open = async (run = jest.fn<typeof runSignOutCheck>().mockResolvedValue(RESULT)) => {
    const describeIt = jest.fn<typeof describeSignOut>().mockResolvedValue(LOGOUT);
    render(<CheckSignOutModal request={{ _id: me, name: 'Me', method: 'GET' }} workspaceId={workspaceId} environmentId={environmentId} run={run} describe={describeIt} onHide={jest.fn()} />);
    await screen.findByRole('option', { name: 'POST Sign out' });
    return { run, describeIt };
  };
  const button = () => screen.getByRole('button', { name: 'Sign Out and Check' }) as HTMLButtonElement;
  const agree = () => screen.getByLabelText('Sign this user out') as HTMLInputElement;
  const choose = async () => {
    fireEvent.change(screen.getByLabelText('Sign-out request:'), { target: { value: signOut } });
    await screen.findByTestId('sign-out-question');
  };

  it('says what is sent, where and as whom, and needs a yes', async () => {
    const { run } = await open();
    expect(screen.queryByRole('option', { name: 'GET Me' })).toBeNull();
    expect(button().disabled).toBe(true);

    await choose();
    const question = screen.getByTestId('sign-out-question').textContent;
    for (const said of ['POST https://shop.example.com/logout', 'Host:shop.example.com', 'Body:12 characters of application/json', 'Ana', 'ends a real session', 'test account', 'sign in again']) {
      expect(question).toContain(said);
    }
    expect(button().disabled).toBe(true);
    fireEvent.click(agree());
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Seconds it may still work:'), { target: { value: '9999' } });
    fireEvent.click(button());

    expect(await screen.findByLabelText('Sign-out checks run')).toBeTruthy();
    expect(run).toHaveBeenCalledWith(me, expect.objectContaining({ signOutRequestId: signOut, confirmed: LOGOUT, environmentId, waitSeconds: 300, checkUrl: expect.any(Function) }));
    // (the next time is asked about again)
    expect([agree().checked, button().disabled]).toEqual([false, true]);
  });

  it('asks again when the request became another', async () => {
    const other = { method: 'DELETE', url: 'https://shop.example.com/sessions', is: { url: 'c', body: 'b' } };
    const { run } = await open(jest.fn<typeof runSignOutCheck>().mockRejectedValueOnce(new SignOutChanged(other, ['method', 'URL'])).mockResolvedValue(RESULT));
    await choose();
    fireEvent.click(agree());
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());

    expect((await screen.findByRole('alert')).textContent).toMatch(/so it wasn't sent.*What changed: method, URL\./);
    expect(screen.getByTestId('sign-out-question').textContent).toContain('DELETE https://shop.example.com/sessions');
    expect([agree().checked, button().disabled]).toEqual([false, true]);
    fireEvent.click(agree());
    fireEvent.click(button());
    await waitFor(() => expect(run).toHaveBeenLastCalledWith(me, expect.objectContaining({ confirmed: other })));
  });
});
