import React, { type FC } from 'react';

import { t } from '../../../common/i18n';
import { oneLine } from '../../../common/shown-text';

// What an insomnia://app/alert link says: anyone can make one, so it's shown
// as the link's words, apart from the app's.
export const LinkMessage: FC<{ title?: string; message?: string }> = ({ title, message }) => (
  <>
    <p className="no-margin-top">{t("A link opened Insomnium to show this. It isn't from Insomnium:")}</p>
    <div className="selectable pad-sm margin-top-sm break-words bg-[--hl-xs]" data-testid="link-message">
      {title ? <strong>{oneLine(title)}</strong> : null}
      {message ? <div className="whitespace-pre-wrap">{message}</div> : null}
    </div>
  </>
);
