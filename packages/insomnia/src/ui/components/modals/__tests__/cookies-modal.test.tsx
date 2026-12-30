import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import type { Environment } from '../../../../models/environment';
import { CookiesModal } from '../cookies-modal';

const handleRender = async (value: unknown) => value;
const mockLoaded: { activeCookieJar?: unknown; activeEnvironment?: unknown } = {};
jest.mock('react-router-dom', () => ({
  useRouteLoaderData: () => mockLoaded,
  useRevalidator: () => ({ revalidate: () => {} }),
}));
jest.mock('../../../context/nunjucks/use-nunjucks', () => ({ useNunjucks: () => ({ handleRender }) }));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// (what the list is given is what matters here)
jest.mock('../../cookie-list', () => ({
  CookieList: ({ cookies, cookieJarId, handleDeleteAll }: any) => (
    <div>
      <span data-testid="jar">{cookieJarId}</span>
      <span data-testid="values">{cookies.map(({ value }: any) => value).join()}</span>
      <button onClick={handleDeleteAll}>Delete All</button>
    </div>
  ),
}));

describe('<CookiesModal />', () => {
  let workspaceId: string;
  let ana: Environment;
  let base: Environment;
  const jarOf = (id?: string) => models.cookieJar.getForSending(workspaceId, id);
  const activate = async (environment: Environment) => Object.assign(mockLoaded, { activeEnvironment: environment, activeCookieJar: await jarOf(environment._id) });
  const values = async (id?: string) => (await jarOf(id)).cookies.map(({ value }) => value);

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    base = await models.environment.getOrCreateForParentId(workspaceId);
    ana = await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } });
    for (const [id, value] of [[ana._id, 'one'], [base._id, 'shared']]) {
      await models.cookieJar.update(await jarOf(id), { cookies: [{ id: value, key: 'sid', value, domain: 'a.test', path: '/' } as any] });
    }
  });

  it("names a test user's jar, and says nothing for the collection's", async () => {
    await activate(ana);
    const { unmount } = render(<CookiesModal />);
    expect(screen.getByTestId('cookie-jar-owner').textContent).toContain('The cookies of Ana, a test user (Admin)');
    unmount();

    await activate(base);
    render(<CookiesModal />);
    expect(screen.queryByTestId('cookie-jar-owner')).toBeNull();
    expect(screen.getByTestId('values').textContent).toBe('shared');
  });

  it('stays with the jar it opened with when another environment becomes the active one', async () => {
    await activate(ana);
    const { rerender } = render(<CookiesModal />);
    await activate(base);
    rerender(<CookiesModal />);
    expect(screen.getByTestId('jar').textContent).toBe(`jar_${ana._id}`);
    expect(screen.getByTestId('values').textContent).toBe('one');

    fireEvent.click(screen.getByRole('button', { name: 'Delete All' }));
    await waitFor(async () => expect(await values(ana._id)).toEqual([]));
    expect(await values()).toEqual(['shared']);
    await waitFor(() => expect(screen.getByTestId('values').textContent).toBe(''));
  });

  it('says so when the test user it was showing is gone', async () => {
    await activate(ana);
    const { rerender } = render(<CookiesModal />);
    await models.environment.remove(ana);
    await activate(base);
    rerender(<CookiesModal />);
    expect(await screen.findByText('These cookies were deleted with their test user.')).toBeTruthy();
    expect(await values()).toEqual(['shared']);
  });
});
