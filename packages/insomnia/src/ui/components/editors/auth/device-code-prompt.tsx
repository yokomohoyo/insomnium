import React from 'react';

import { t } from '../../../../common/i18n';
import type { DeviceAuthorization, DeviceCodePrompt } from '../../../../network/o-auth-2/device-code';
import { hideAlert, showAlert } from '../../modals';

const webPage = (address?: string) => {
  try {
    const url = new URL(address || '');
    // a name before an @ can pass for the host
    url.username = '';
    url.password = '';
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
};

// The page as it's shown, and the one its button opens: that with the code in
// it already, if the provider gave one at the same address
const pagesOf = ({ verificationUri, verificationUriComplete }: DeviceAuthorization) => {
  const shown = webPage(verificationUri);
  const complete = webPage(verificationUriComplete);
  return {
    shown: shown?.href || verificationUri,
    opens: (complete && complete.origin === shown?.origin ? complete : shown)?.href,
  };
};

// The device code grant's dialog (network/o-auth-2/device-code.ts): the code
// to enter, and the page to enter it on. Closing it cancels the sign-in; it
// closes itself when the token comes.
export const showDeviceCodePrompt = ({ authorization, cancel }: DeviceCodePrompt) => {
  const { shown, opens } = pagesOf(authorization);
  let open = true;
  showAlert({
    title: t('Sign In on Another Device'),
    message: (
      <div className="selectable">
        <p style={{ overflowWrap: 'anywhere' }}>{t('Enter this code at {page}:', { page: shown })}</p>
        <p className="txt-xl monospace" style={{ overflowWrap: 'anywhere' }} data-testid="device-user-code">{authorization.userCode}</p>
        <p>
          <button type="button" className="btn btn--clicky" onClick={() => window.clipboard.writeText(authorization.userCode)}>
            {t('Copy Code')}
          </button>{' '}
          {opens ? (
            <button type="button" className="btn btn--clicky" onClick={() => window.main.openInBrowser(opens)}>
              {t('Open the Page')}
            </button>
          ) : null}
        </p>
        <p className="faint">{t('Waiting for the sign-in to finish…')}</p>
      </div>
    ),
    okLabel: t('Cancel'),
    onHide: () => {
      if (open) {
        open = false;
        cancel();
      }
    },
  });
  return () => {
    if (open) {
      open = false;
      hideAlert();
    }
  };
};
