import deepEqual from 'deep-equal';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { type ChangeBufferEvent, database } from '../../common/database';
import type { BaseModel } from '../../models';
import { ownEdit } from '../own-edits';

type Fields = Record<string, unknown>;

// a field changed from outside, until the loader's document has it
interface Change {
  field: string;
  value: unknown;
  modified: number;
}

/**
 * A key for the editors of an open document's fields, which changes only when
 * something other than this window's editors changed one of those fields: an
 * MCP client, another window, a pull, an older response opened. An editor keeps
 * the text it mounted with, so it's then mounted again with what's saved, once
 * the loader has it. Nothing else may do that (a response arriving, an
 * environment saved): someone may be typing in it.
 */
export function useOutsideChanges(doc: BaseModel | null | undefined) {
  const id = doc?._id;
  const known = useRef<Fields | undefined>(undefined);
  const [changes, setChanges] = useState<Change[]>([]);
  const [versions, setVersions] = useState<Record<string, number>>({});

  useEffect(() => {
    known.current = doc as unknown as Fields | undefined;
    setChanges([]);
    // the document as opened; its later versions come with the changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    let open = true;
    // one at a time, in the order they came
    let queue = Promise.resolve();
    const take = async (changed: BaseModel, fromSync: boolean) => {
      const own = !fromSync && await ownEdit(changed);
      if (!open) {
        return;
      }
      const next = changed as unknown as Fields;
      const before = known.current ?? {};
      known.current = next;
      if (own) {
        return;
      }
      const fields = [...new Set([...Object.keys(before), ...Object.keys(next)])]
        .filter(field => field !== 'modified' && !deepEqual(before[field], next[field]));
      if (fields.length) {
        setChanges(waiting => [
          ...waiting.filter(({ field }) => !fields.includes(field)),
          ...fields.map(field => ({ field, value: next[field], modified: changed.modified })),
        ]);
      }
    };
    const listener = (events: ChangeBufferEvent[]) => {
      for (const [event, changed, fromSync] of events) {
        if (changed._id === id && event !== 'remove') {
          queue = queue.then(() => take(changed, fromSync));
        }
      }
    };
    database.onChange(listener);
    return () => {
      open = false;
      database.offChange(listener);
    };
  }, [id]);

  // before it's painted, so the old text isn't shown with the new one's data
  useLayoutEffect(() => {
    const shown = doc as unknown as Fields | undefined;
    const landed = shown ? changes.filter(({ field, value, modified }) => deepEqual(shown[field], value) || Number(shown.modified) > modified) : [];
    if (landed.length) {
      setChanges(waiting => waiting.filter(change => !landed.includes(change)));
      setVersions(was => ({ ...was, ...Object.fromEntries(landed.map(({ field }) => [field, (was[field] ?? 0) + 1])) }));
    }
  }, [doc, changes]);

  return useCallback((...fields: string[]) => [id, ...fields.map(field => versions[field] ?? 0)].join('::'), [id, versions]);
}
