import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

import { bugReportUrl } from '../../../common/feedback';
import { ErrorRoute } from '../error';

describe('the error page', () => {
  it('links to the bug form, with nothing about the error in the link', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => {
      throw new Error('cannot read /home/someone/notes');
    };
    const view = render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <Broken />, errorElement: <ErrorRoute /> }])} />);
    expect((await view.findByRole('link', { name: 'report it' })).getAttribute('href')).toBe(bugReportUrl());
    expect(view.getByText('cannot read /home/someone/notes')).toBeTruthy();
    expect(decodeURIComponent(bugReportUrl())).not.toContain('someone');
    jest.restoreAllMocks();
  });
});
