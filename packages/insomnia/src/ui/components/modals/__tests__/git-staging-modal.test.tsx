import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react';
import React from 'react';

const changes = [
  { path: 'a.yml', type: 'Request', status: 'modified', staged: false, added: false, editable: true },
  { path: 'b.yml', type: 'Request', status: 'modified', staged: true, added: false, editable: true },
  { path: 'c.yml', type: 'Request', status: 'added', staged: false, added: true, editable: true },
];
// what the changes loader returned
const mockLoaded: { data: object } = { data: { changes, branch: 'main', statusNames: {} } };

const mockSubmit = jest.fn<(...args: unknown[]) => void>();

jest.mock('react-router-dom', () => {
  const { forwardRef } = require('react') as typeof import('react');
  const Form = forwardRef<HTMLFormElement, React.FormHTMLAttributes<HTMLFormElement>>((props, ref) => <form ref={ref} {...props} />);
  return {
    ...(jest.requireActual('react-router-dom') as object),
    useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
    useRouteLoaderData: () => ({ settings: {}, activeWorkspace: { scope: 'collection' } }),
    useFetcher: () => ({ state: 'idle', data: mockLoaded.data, load: () => {}, submit: (...args: unknown[]) => mockSubmit(...args), Form }),
  };
});
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('../../base/modal', () => {
  const { forwardRef, useImperativeHandle } = require('react') as typeof import('react');
  return { ...(jest.requireActual('../../base/modal') as object), Modal: forwardRef(({ children }: { children: React.ReactNode }, ref) => {
    useImperativeHandle(ref, () => ({ show: () => {}, hide: () => {} }));
    return <div>{children}</div>;
  }) };
});
// the one fetcher here answers for the commit too, whose errors go to an alert
jest.mock('../index', () => ({ showAlert: () => {} }));
jest.mock('../../tooltip', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const { GitStagingModal } = require('../git-staging-modal');

describe('<GitStagingModal />', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the row checkboxes controlled through select-all', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<GitStagingModal />);
    const rows = () => Array.from(container.querySelectorAll<HTMLInputElement>('input[name="paths"]'));
    const all = container.querySelector('input[name="allModified"]') as HTMLInputElement;
    expect(rows().map(row => row.checked)).toEqual([false, true, false]);

    fireEvent.click(all);
    expect(rows().map(row => [row.checked, row.disabled])).toEqual([[true, true], [true, true], [false, false]]);

    // as before, the rows stay ticked and can be unticked one by one
    fireEvent.click(all);
    expect(rows().map(row => [row.checked, row.disabled])).toEqual([[true, false], [true, false], [false, false]]);
    fireEvent.click(rows()[0]);
    fireEvent.click(rows()[2]);
    expect(rows().map(row => row.checked)).toEqual([false, true, true]);

    expect(error.mock.calls.filter(call => /uncontrolled|defaultChecked/.test(String(call[0])))).toEqual([]);
  });

  it("says why the changes couldn't be read, in place of there being none", () => {
    const loaded = mockLoaded.data;
    mockLoaded.data = { changes: [], branch: 'main', statusNames: {}, errors: ['The index is corrupt'] };
    try {
      const { getByTestId, queryByText } = render(<GitStagingModal />);
      expect(getByTestId('git-changes-error').textContent).toBe('The index is corrupt');
      expect(queryByText('No new changes to commit.')).toBeNull();
    } finally {
      mockLoaded.data = loaded;
    }
  });

  it.each([['Rollback All', 'modified'], ['Delete All', 'unversioned']])('%s is of every row, ticked or not', (label, changeType) => {
    const { getByText } = render(<GitStagingModal />);
    const button = getByText(label);
    mockSubmit.mockClear();
    fireEvent.click(button);
    fireEvent.click(button);
    const [data] = mockSubmit.mock.calls[0] as [FormData];
    // (no paths: all of them)
    expect([data.getAll('paths'), data.get('changeType')]).toEqual([[], changeType]);
  });
});
