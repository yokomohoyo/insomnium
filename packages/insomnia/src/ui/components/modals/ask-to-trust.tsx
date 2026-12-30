import React, { type FC, type ReactNode, useEffect } from 'react';

import { t } from '../../../common/i18n';
import { AskModal } from './ask-modal';
import { showModal } from './index';

// calls back when the dialog closes or shows something else, however that came about
const Question: FC<{ children: ReactNode; onGone: () => void }> = ({ children, onGone }) => {
  useEffect(() => onGone, [onGone]);
  return <div>{children}</div>;
};

interface TrustQuestion {
  title: string;
  message: ReactNode;
  yesText: string;
}

let asked = 0;
const ask = ({ title, message, yesText }: TrustQuestion) => new Promise<boolean>(resolve => {
  const no = () => resolve(false);
  showModal(AskModal, {
    title,
    // (a key of its own: another question isn't this one with new text)
    message: <Question key={asked++} onGone={no}>{message}</Question>,
    yesText,
    noText: t('Cancel'),
    onDone: async (yes: boolean) => resolve(yes),
  });
});

let last: Promise<unknown> = Promise.resolve();

/**
 * Asks in the app for a yes to something that needs the user's trust. Only a
 * click on the yes button is one: Escape, the × and a click outside are a no,
 * and so is not being able to ask. One question at a time, in the order asked.
 */
export const askToTrust = (question: TrustQuestion): Promise<boolean> => {
  const answer = last.then(() => ask(question)).catch(err => {
    console.error('[trust] Could not ask', err);
    return false;
  });
  // (the next once this one has closed, and given the focus back)
  last = answer.then(() => new Promise(resolve => setTimeout(resolve)));
  return answer;
};
