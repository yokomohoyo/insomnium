import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import { testUserOf } from '../../../../common/test-users';
import * as models from '../../../../models';
import type { Environment } from '../../../../models/environment';
import type { signInTestUser } from '../../../../network/test-send';
import { TestUserModal } from '../test-user-modal';

jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
const signIn = jest.fn<typeof signInTestUser>();
jest.mock('../../../../network/test-send', () => ({
  hostsOf: async () => ({ hosts: ['shop.test'], unknown: [] }),
  signInTestUser: (...args: Parameters<typeof signInTestUser>) => signIn(...args),
}));

describe('<TestUserModal />', () => {
  let workspaceId: string;
  let base: Environment;
  let login: string;
  let me: string;
  const environment = (name: string, patch: Partial<Environment> = {}) => models.environment.create({ parentId: base._id, name, ...patch });
  const open = (shown: Environment) => render(<TestUserModal environment={shown} workspaceId={workspaceId} onHide={() => {}} />);
  const mark = async (shown: Environment) => testUserOf(await models.environment.getById(shown._id));
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const setRole = (role: string) => fireEvent.change(screen.getByLabelText('Role:'), { target: { value: role } });
  const giveCookie = async (shown: Environment) => models.cookieJar.update(await models.cookieJar.getForSending(workspaceId, shown._id), { cookies: [{ key: 'sid', value: 'x', domain: 'shop.test', path: '/' } as any] });
  const hasJar = async (shown: Environment) => !!await models.cookieJar.getById(`jar_${shown._id}`);

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    signIn.mockReset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    base = await models.environment.getOrCreateForParentId(workspaceId);
    login = (await models.request.create({ parentId: workspaceId, name: 'Sign in', method: 'POST', url: 'http://shop.test/login' }))._id;
    me = (await models.request.create({ parentId: workspaceId, name: 'Me', url: 'http://shop.test/me' }))._id;
  });

  it('marks an environment, with a sign-in request of any method and a check that is safe to repeat', async () => {
    const ana = await environment('Ana');
    open(ana);
    await screen.findAllByRole('option', { name: 'GET Me' });
    expect(screen.getAllByRole('option', { name: 'POST Sign in' })).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Mark as Test User' }) as HTMLButtonElement).disabled).toBe(true);
    // the warning about tokens saved by a script
    expect(document.body.textContent).toContain('unless its variable is secret');

    setRole(' Admin ');
    fireEvent.change(screen.getByLabelText('Sign-in request:'), { target: { value: login } });
    fireEvent.change(screen.getByLabelText('Check request:'), { target: { value: me } });
    press('Mark as Test User');

    await waitFor(async () => expect(await mark(ana)).toEqual({ role: 'Admin', signInRequestId: login, checkRequestId: me }));
  });

  it('deletes the cookies on unmarking only once told to', async () => {
    const ana = await environment('Ana', { testUser: { role: 'Admin' } });
    await giveCookie(ana);
    open(ana);
    press('No Longer a Test User');
    expect((await screen.findByTestId('test-user-question')).textContent).toContain("deletes the user's cookies");
    press('Cancel');
    expect([await mark(ana), await hasJar(ana)]).toEqual([{ role: 'Admin' }, true]);

    press('No Longer a Test User');
    await screen.findByTestId('test-user-question');
    press('Unmark and Delete Cookies');
    await waitFor(async () => expect([await mark(ana), await hasJar(ana)]).toEqual([null, false]));
  });

  it("asks before a role changes, and moves its requests' expectations when asked to", async () => {
    const ana = await environment('Ana', { testUser: { role: 'Admin' } });
    await giveCookie(ana);
    await models.request.update((await models.request.getById(me))!, { access: { Admin: 'allowed' } });
    open(ana);
    setRole('Owner');
    press('Save');
    expect((await screen.findByTestId('test-user-question')).textContent).toContain("Move 1 request's expectation from Admin to Owner");
    expect(await mark(ana)).toEqual({ role: 'Admin' });
    press('Change the Role');

    await waitFor(async () => expect((await models.request.getById(me))?.access).toEqual({ Owner: 'allowed' }));
    expect([await mark(ana), await hasJar(ana)]).toEqual([{ role: 'Owner' }, false]);
  });

  it('leaves the expectations of a role another user still has', async () => {
    const ana = await environment('Ana', { testUser: { role: 'Admin' } });
    await environment('Ann', { testUser: { role: 'Admin' } });
    await models.request.update((await models.request.getById(me))!, { access: { Admin: 'allowed' } });
    open(ana);
    setRole('Owner');
    press('Save');
    expect((await screen.findByTestId('test-user-question')).textContent).not.toContain('Move');
    press('Change the Role');
    await waitFor(async () => expect(await mark(ana)).toEqual({ role: 'Owner' }));
    expect((await models.request.getById(me))?.access).toEqual({ Admin: 'allowed' });
  });

  it("takes no role that only looks like another user's", async () => {
    await environment('Ann', { testUser: { role: 'Site Admin' } });
    const ana = await environment('Ana');
    open(ana);
    setRole('site  admin');
    press('Mark as Test User');
    expect((await screen.findByRole('alert')).textContent).toContain('Ann has the role Site Admin');
    expect(await mark(ana)).toBeNull();
    // the very same is fine: two users can have one role
    setRole('Site Admin');
    press('Mark as Test User');
    await waitFor(async () => expect(await mark(ana)).toEqual({ role: 'Site Admin' }));
  });

  it('signs in once the host is ticked, saying what is sent, and shows how it went', async () => {
    const ana = await environment('Ana', { testUser: { role: 'Admin', signInRequestId: login } });
    signIn.mockImplementation(async () => {
      await giveCookie(ana);
      return { statusCode: 200, headers: [], body: '', url: '', method: 'POST', credentials: [], removed: [] };
    });
    open(ana);
    expect((await screen.findByTestId('sign-in-request')).textContent).toBe('POST http://shop.test/login');
    const button = screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(await screen.findByRole('checkbox', { name: /^shop\.test/ }));
    expect(signIn).not.toHaveBeenCalled();
    fireEvent.click(button);

    expect(await screen.findByText('It answered 200. Ana now has 1 cookie.')).toBeTruthy();
    const [id, { checkUrl }] = signIn.mock.calls[0];
    expect(id).toBe(ana._id);
    expect(() => checkUrl!('http://elsewhere.test/')).toThrow('Not sent');
  });
});
