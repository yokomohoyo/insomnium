// The writes this window's editors made to a document, by the time each was
// saved: the database tells every window of every change, and a window's editors
// have to know theirs from another's (an MCP client's, another window's, a
// restored response's), which they don't show yet.
const KEPT = 200;
const stamps = new Map<string, number[]>();
const saving = new Map<string, Set<Promise<unknown>>>();

/** Saves an editor's change, so ownEdit knows it when the database tells of it */
export async function asOwnEdit<T extends { modified: number }>(id: string, save: () => Promise<T>): Promise<T> {
  const saved = save();
  const under = saving.get(id) ?? new Set();
  under.add(saved);
  saving.set(id, under);
  try {
    const { modified } = await saved;
    stamps.set(id, [...(stamps.get(id) ?? []), modified].slice(-KEPT));
    return await saved;
  } finally {
    under.delete(saved);
    if (!under.size) {
      saving.delete(id);
    }
  }
}

/** Whether a change was one of this window's edits. It can arrive before its save has returned, so that's waited for. */
export async function ownEdit({ _id, modified }: { _id: string; modified: number }) {
  await Promise.allSettled([...(saving.get(_id) ?? [])]);
  return !!stamps.get(_id)?.includes(modified);
}
