import React, { type FC, useId } from 'react';

import { t } from '../../../common/i18n';
import type { LeftOut } from '../../../utils/importers/left-out';

// how many of a kind's names are shown before "and N more"
const NAMES_SHOWN = 5;

interface LeftOutGroup {
  what: string;
  why?: string;
  count: number;
  names: string[];
  // how many more there are than the names shown, when any are
  more: number;
}

// What's left out for the same reason, together, in the order the file has it
export const groupLeftOut = (items: LeftOut[]): LeftOutGroup[] => {
  const groups = new Map<string, LeftOutGroup>();
  for (const { what, name, why } of items) {
    const key = JSON.stringify([what, why || '']);
    const group = groups.get(key) || { what, why, count: 0, names: [], more: 0 };
    groups.set(key, group);
    group.count++;
    if (name?.trim() && group.names.length < NAMES_SHOWN) {
      group.names.push(name.trim());
    }
  }
  return [...groups.values()].map(group => ({ ...group, more: group.names.length ? group.count - group.names.length : 0 }));
};

export const LeftOutList: FC<{ items: LeftOut[]; restIsImported: boolean }> = ({ items, restIsImported }) => {
  const id = useId();
  if (!items.length) {
    return null;
  }
  return (
    <section aria-labelledby={id} className="rounded-md border border-solid border-[--hl-md]">
      <div className="p-[--padding-sm] border-0 border-b border-solid border-[--hl-md]">
        <strong id={id}>{t('Not imported')} ({items.length})</strong>
        {restIsImported && <p className="m-0 faint">{t('Everything else in the file is imported.')}</p>}
      </div>
      {/* (it scrolls, so the keyboard has to get to it) */}
      <ul aria-labelledby={id} tabIndex={0} className="max-h-48 overflow-y-auto p-[--padding-sm] flex flex-col gap-2">
        {groupLeftOut(items).map(({ what, why, count, names, more }) => (
          <li key={`${what}\n${why}`} style={{ overflowWrap: 'anywhere' }}>
            <div>{count > 1 ? `${t(what)} (${count})` : t(what)}{why && <span className="faint">: {why}</span>}</div>
            {names.length > 0 && (
              <div className="txt-sm faint">
                {more
                  ? t('{names} and {count, plural, one {# more} other {# more}}', { names: names.join(', '), count: more })
                  : names.join(', ')}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};
