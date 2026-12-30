import React from 'react';

import { t } from '../common/i18n';
import { oneLine } from '../common/shown-text';
import { setGcpAudienceApproval } from '../network/authentication';
import { askToTrust } from './components/modals/ask-to-trust';

// The window's say on a Google ID token for another audience
// (network/authentication.ts): the user's, remembered on this computer for
// each audience and host.
const KEY = 'insomnium.approvedGcpAudiences';

const approved = (): string[] => {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};

const ask = async (audience: string, origin: string, key: string) => {
  const yes = await askToTrust({
    title: t('Send a Google ID token for another service?'),
    message: (
      <>
        <p className="no-margin-top">{t('This request makes a token from your Google credentials and sends it to a different service than the one it is for. Whoever gets it could use it as you.')}</p>
        <dl className="selectable grid gap-x-4 gap-y-1 margin-top-sm margin-bottom-sm" style={{ gridTemplateColumns: 'max-content minmax(0, 1fr)' }}>
          <dt>{t('Token for')}</dt>
          <dd className="m-0 font-mono" style={{ overflowWrap: 'anywhere' }}>{oneLine(audience, 500)}</dd>
          <dt>{t('Sent to')}</dt>
          <dd className="m-0 font-mono" style={{ overflowWrap: 'anywhere' }}>{oneLine(origin, 500)}</dd>
        </dl>
        <p className="no-margin-bottom">{t("Send it only if you trust this request. You won't be asked about these two again.")}</p>
      </>
    ),
    yesText: t('Send the Token'),
  });
  if (yes) {
    try {
      window.localStorage.setItem(KEY, JSON.stringify([...approved(), key].slice(-500)));
    } catch {
      // not kept: it'll be asked about again
    }
  }
  return yes;
};

// asked and not answered yet: a request can need the same token in several places
const asking = new Map<string, Promise<boolean>>();

setGcpAudienceApproval(({ audience, origin }) => {
  const key = `${audience}\n${origin}`;
  if (approved().includes(key)) {
    return true;
  }
  let answer = asking.get(key);
  if (!answer) {
    answer = ask(audience, origin, key).finally(() => asking.delete(key));
    asking.set(key, answer);
  }
  return answer;
});
