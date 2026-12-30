import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../../__jest__/before-each';
import { testUserIdentity } from '../../../../../common/test-users';
import * as models from '../../../../../models';
import type { Environment } from '../../../../../models/environment';
import type { Request } from '../../../../../models/request';
import { findToken, saveToken } from '../../../../../network/o-auth-2/token-source';
import { AuthStrategyProvider } from '../auth-strategy-context';
import { OAuth2Auth } from '../o-auth-2-auth';

const mockLoaded: { current: any } = { current: {} };
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useRouteLoaderData: () => mockLoaded.current,
}));
// the settings have no variables
const mockRender = async (value: unknown) => value;
jest.mock('../../../../context/nunjucks/use-nunjucks', () => ({ useNunjucks: () => ({ handleRender: mockRender }) }));
// the rows above the tokens are editors (CodeMirror measures text, which jsdom can't)
jest.mock('../components/auth-input-row', () => ({ AuthInputRow: () => null }));
jest.mock('../components/auth-private-key-row', () => ({ AuthPrivateKeyRow: () => null }));
jest.mock('../components/auth-select-row', () => ({ AuthSelectRow: () => null }));
jest.mock('../components/auth-toggle-row', () => ({ AuthToggleRow: () => null }));
jest.mock('../components/auth-accordion', () => ({ AuthAccordion: () => null }));

const oauth = { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'http://api.test/token', clientId: 'app', clientSecret: 's' } as any;

describe("the OAuth 2 token pane with a test user's environment", () => {
  let workspaceId: string;
  let request: Request;
  let ana: Environment;
  let ben: Environment;
  let staging: Environment;

  const show = async (activeEnvironment: Environment) => {
    mockLoaded.current = { activeRequest: request, activeEnvironment, activeCookieJar: await models.cookieJar.getForSending(workspaceId, activeEnvironment._id) };
    return <AuthStrategyProvider strategy={oauth} strategyIndex={0} patch={() => undefined}><OAuth2Auth /></AuthStrategyProvider>;
  };
  // (the label's `for` names no input, so not by its label)
  const input = () => screen.getByText(/^Access Token/).closest('label')!.querySelector('input')!;
  const accessToken = () => input().value;
  const tokenOf = async (testEnvironmentId?: string) => (await findToken(request._id, oauth, testEnvironmentId && await testUserIdentity(testEnvironmentId)))?.accessToken;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    ana = await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } });
    ben = await models.environment.create({ parentId: base._id, name: 'Ben', testUser: { role: 'Customer' } });
    staging = await models.environment.create({ parentId: base._id, name: 'Staging' });
    request = await models.request.create({ parentId: workspaceId, name: 'Orders', authentication: oauth });
    await saveToken(request._id, oauth, { accessToken: 'shared-token' });
    await saveToken(request._id, oauth, { accessToken: 'ana-token' }, await testUserIdentity(ana._id));
  });

  it("shows that user's token, and none for a user without one", async () => {
    const { rerender } = render(await show(ana));
    await waitFor(() => expect(accessToken()).toBe('ana-token'));
    rerender(await show(ben));
    await waitFor(() => expect(accessToken()).toBe(''));
    rerender(await show(staging));
    await waitFor(() => expect(accessToken()).toBe('shared-token'));
  });

  it("keeps a token typed in as that user's, and clears only that user's", async () => {
    render(await show(ben));
    await waitFor(() => expect(accessToken()).toBe(''));
    fireEvent.change(input(), { target: { value: 'ben-token' } });
    await waitFor(async () => expect(await tokenOf(ben._id)).toBe('ben-token'));
    expect([await tokenOf(ana._id), await tokenOf()]).toEqual(['ana-token', 'shared-token']);

    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    await waitFor(async () => expect(await tokenOf(ben._id)).toBeUndefined());
    expect([await tokenOf(ana._id), await tokenOf()]).toEqual(['ana-token', 'shared-token']);
  });
});
