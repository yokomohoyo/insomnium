import { describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { registerModal } from '../../../modals';
import { AlertModal } from '../../../modals/alert-modal';
import { showDeviceCodePrompt } from '../device-code-prompt';

describe('showDeviceCodePrompt()', () => {
  const show = (verificationUri: string, verificationUriComplete?: string) => {
    const openInBrowser = jest.fn();
    (window as any).main = { openInBrowser };
    const view = render(<AlertModal ref={instance => registerModal(instance, 'AlertModal')} />);
    act(() => {
      showDeviceCodePrompt({ authorization: { deviceCode: 'd', userCode: 'WDJB-MJHT', verificationUri, verificationUriComplete, expiresAt: 0, intervalMs: 5000 }, cancel: () => {} });
    });
    const open = () => {
      fireEvent.click(view.getByRole('button', { name: 'Open the Page' }));
      return openInBrowser.mock.calls[0][0];
    };
    return { ...view, open };
  };

  it('opens the page with the code in it, at the address shown', () => {
    const { open } = show('https://example.com/device', 'https://example.com/device?user_code=WDJB-MJHT');
    expect(open()).toBe('https://example.com/device?user_code=WDJB-MJHT');
  });

  it('opens the page shown when the other is somewhere else', () => {
    const { open, getByText } = show('https://example.com/device', 'https://example.org/device?user_code=WDJB-MJHT');
    getByText('Enter this code at https://example.com/device:');
    expect(open()).toBe('https://example.com/device');
  });

  it('shows the host it opens, not a name before it', () => {
    const { open, getByText } = show('https://example.com@example.org/device');
    getByText('Enter this code at https://example.org/device:');
    expect(open()).toBe('https://example.org/device');
  });

  it("has no button for what isn't a web page", () => {
    const { getByText, queryByRole } = show('example.com/device');
    getByText('Enter this code at example.com/device:');
    expect(queryByRole('button', { name: 'Open the Page' })).toBeNull();
  });
});
