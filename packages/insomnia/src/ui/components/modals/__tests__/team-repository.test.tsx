import { expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { TeamRepositoryFormGroup } from '../git-repository-settings-modal/team-repository-form-group';

const mockServers = ['a', 'b'].map(name => ({ url: `http://${name}.test`, username: name, token: `token-${name}` }));
jest.mock('../../../../models', () => ({
  settings: { getOrCreate: async () => ({ teamServers: mockServers }) },
  gitRepository: { all: async () => [] },
}));

it("shows the chosen server's collections, though another's answer comes later", async () => {
  const answers: Record<string, () => void> = {};
  (window as any).main = { team: { collections: ({ url }: { url: string }) => new Promise(resolve => {
    answers[url] = () => resolve([{ slug: 'shop', name: `Shop of ${url}`, role: 'owner', cloneUrl: `${url}/git/shop.git` }]);
  }) } };
  const onSubmit = jest.fn();
  const view = render(<TeamRepositoryFormGroup mode="clone" onSubmit={onSubmit} />);
  await act(async () => {});
  await act(async () => {
    fireEvent.change(view.getByTestId('team-server-select'), { target: { value: 'b@http://b.test' } });
  });
  await act(async () => answers['http://b.test']());
  await act(async () => answers['http://a.test']());
  expect(view.getByTestId('team-collection-select').textContent).toContain('Shop of http://b.test');
  expect(view.getByTestId('team-collection-select').textContent).not.toContain('a.test');

  fireEvent.change(view.getByTestId('team-collection-select'), { target: { value: 'shop' } });
  fireEvent.submit(view.container.querySelector('form')!);
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ uri: 'http://b.test/git/shop.git', credentials: { username: 'b', token: 'token-b' } }));
});
