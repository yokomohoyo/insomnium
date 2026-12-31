import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react';
import React, { type ReactElement } from 'react';

import { bugReportUrl } from '../../../common/feedback';
import { ErrorBoundary } from '../error-boundary';

const mockShown: { message: ReactElement }[] = [];
jest.mock('../modals/index', () => ({ showError: (options: { message: ReactElement }) => mockShown.push(options) }));

describe('the error boundary', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('names what failed, and links to the bug form without the error', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = () => {
      throw new Error('secret');
    };
    render(<ErrorBoundary showAlert><Broken /></ErrorBoundary>);
    expect(mockShown).toHaveLength(1);
    const view = render(mockShown[0].message);
    expect(view.container.textContent).toBe('Failed to render Broken. Please report it.');
    expect(view.getByRole('link').getAttribute('href')).toBe(bugReportUrl());
  });
});
