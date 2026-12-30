import React from 'react';

import { t } from '../common/i18n';
import { oneLine } from '../common/shown-text';
import { findSavedTemplates, makeSavedTemplatesText } from '../scripting/saved-templates';
import { showError, showModal } from './components/modals';
import { AskModal } from './components/modals/ask-modal';

// Asked once on this computer, at the start: closed without an answer, it's
// asked at the next one
const KEY = 'insomnium.checkedSavedTemplates';

export async function askAboutSavedTemplates() {
  if (window.localStorage.getItem(KEY)) {
    return;
  }
  const found = await findSavedTemplates();
  const answered = () => window.localStorage.setItem(KEY, 'true');
  if (!found.length) {
    answered();
    return;
  }
  showModal(AskModal, {
    title: t('Check Values Saved by Scripts'),
    message: (
      <>
        <p className="no-margin-top">{t('Earlier versions saved text from a response as it was, so {{ }} or {% %} in it is filled in or run when the variable is used. Your scripts set these, and the templates in them aren\'t in a script:')}</p>
        <ul className="selectable list-disc overflow-y-auto margin-top-sm margin-bottom-sm pl-5" style={{ maxHeight: '30vh', overflowWrap: 'anywhere' }} tabIndex={0} aria-label={t('Variables')}>
          {found.map(({ environment, parentName, key, templates }) => (
            <li key={`${environment._id} ${key}`}>
              <strong>{oneLine(key)}</strong> <span className="faint">({oneLine(parentName)} › {oneLine(environment.name)})</span>
              {templates.length ? <div className="font-mono">{oneLine(templates.join(' '))}</div> : null}
            </li>
          ))}
        </ul>
        <p className="no-margin-bottom">{t('Make them plain text, unless you wrote those templates yourself. Their values stay the same.')}</p>
      </>
    ),
    yesText: t('Make Them Text'),
    noText: t('Leave Them'),
    onDone: async (yes: boolean) => {
      try {
        if (yes) {
          await makeSavedTemplatesText(found);
        }
        answered();
      } catch (error) {
        showError({ title: t('Check Values Saved by Scripts'), error });
      }
    },
  });
}
