import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, createEvent, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { newDefaultRegistry } from '../../../../common/hotkeys';

const mockNavigate = jest.fn();
const mockRequest = (id: string, name: string) => ({ doc: { _id: id, type: 'Request', name, method: 'GET', url: '' }, ancestors: [] });
const mockData = {
  collection: [mockRequest('req_1', 'List pets'), mockRequest('req_2', 'Add pet')],
  settings: { hotKeyRegistry: newDefaultRegistry() },
};
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useRouteLoaderData: () => mockData,
  useNavigate: () => mockNavigate,
}));
jest.mock('../../../../models', () => ({ workspace: { findByParentId: async () => [{ _id: 'wrk_2', name: 'Orders', scope: 'collection' }] } }));
jest.mock('../../../../common/database', () => ({ database: {} }));

const { publishActions } = require('../../../actions') as typeof import('../../../actions');
const { RequestSwitcherModal } = require('../request-switcher-modal') as typeof import('../request-switcher-modal');

describe('<RequestSwitcherModal />', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    mockNavigate.mockReset();
    publishActions('test', [{ id: 'mock', label: 'Mock Server', icon: 'server', group: 'collection', run: () => {} }]);
  });
  afterEach(() => act(() => publishActions('test', [])));
  const open = async () => {
    const view = render(<RequestSwitcherModal mode="all" onHide={() => {}} />);
    await act(async () => {});
    return { ...view, input: view.getByRole('combobox', { name: 'Filter requests and actions' }) };
  };

  it("leaves the keys to an input method that's composing", async () => {
    const view = render(<RequestSwitcherModal mode="all" onHide={() => {}} />);
    await act(async () => {});
    const input = view.getByLabelText('Filter requests and actions');
    const enter = (isComposing: boolean) => fireEvent(input, createEvent.keyDown(input, { key: 'Enter', isComposing }));
    enter(true);
    await act(() => new Promise(resolve => setTimeout(resolve, 10)));
    expect(mockNavigate).not.toHaveBeenCalled();
    enter(false);
    await act(() => new Promise(resolve => setTimeout(resolve, 10)));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('tells a screen reader the selected row, the sections and when nothing matches', async () => {
    const view = await open();
    const { input } = view;
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-controls')!)).toBe(view.getByRole('listbox'));
    const active = () => document.getElementById(input.getAttribute('aria-activedescendant')!);
    expect(active()?.textContent).toContain('List pets');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(active()?.textContent).toContain('Add pet');
    expect(active()?.getAttribute('aria-selected')).toBe('true');

    expect(view.getAllByRole('group')).toHaveLength(3);
    expect(view.getByRole('group', { name: 'Requests' }).querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(view.getByRole('group', { name: 'Collections' }).textContent).toContain('Orders');
    expect(view.getByRole('group', { name: 'Actions' }).textContent).toContain('Mock Server');

    expect(view.getByRole('status').textContent).toBe('');
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(view.getByRole('status').textContent).toBe('Nothing matches.');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
  });
});
