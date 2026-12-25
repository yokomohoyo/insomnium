import { expect, it, jest } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react';
import React from 'react';

import { MarkdownPreview } from '../markdown-preview';

it('opens the link that was clicked, whatever in it was', async () => {
  const openInBrowser = jest.fn();
  window.main = { openInBrowser } as unknown as Window['main'];
  const { findByText } = render(<MarkdownPreview markdown="[**bold** plain](https://example.com/docs)" />);
  fireEvent.click(await findByText('bold'));
  expect(openInBrowser.mock.calls).toEqual([['https://example.com/docs']]);
});
