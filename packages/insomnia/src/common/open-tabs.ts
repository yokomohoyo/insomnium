// The requests open as tabs in a workspace, in order (WorkspaceMeta, so they
// stay on this computer): opening one adds it at the end, and the oldest go
// when there are too many.
export const MAX_OPEN_TABS = 30;

export const withTab = (open: string[], id: string, max = MAX_OPEN_TABS) =>
  open.includes(id) ? open : [...open, id].slice(-max);

export const withoutTab = (open: string[], id: string) => open.filter(other => other !== id);

// closing the others leaves this one
export const onlyTab = (open: string[], id: string) => open.filter(other => other === id);

// closing the tabs to its right leaves this one and those before it
export const withoutTabsAfter = (open: string[], id: string) => {
  const index = open.indexOf(id);
  return index === -1 ? open : open.slice(0, index + 1);
};

// the tabs that closed between two lists, each with where it was: the rightmost
// first, so that reopening them latest first puts them back from the left
export const closedTabs = (before: string[], after: string[]) =>
  before
    .map((id, index) => ({ id, index }))
    .filter(({ id }) => !after.includes(id))
    .reverse();

// a closed tab opens again where it was
export const withTabAt = (open: string[], id: string, index: number, max = MAX_OPEN_TABS) =>
  open.includes(id) ? open : [...open.slice(0, index), id, ...open.slice(index)].slice(-max);

// the next tab along (or the one before), round the ends: from no tab, the first (or the last)
export const tabAlong = (open: string[], id: string | undefined, step: 1 | -1) => {
  const index = id === undefined ? -1 : open.indexOf(id);
  if (index === -1) {
    return step === 1 ? open[0] : open[open.length - 1];
  }
  return open[(index + step + open.length) % open.length];
};

// as a browser numbers them: 1 to 8 are the first eight tabs, and 9 is the last one
export const tabNumbered = (open: string[], number: number) =>
  number === 9 ? open[open.length - 1] : open[number - 1];

// the tab to show when this one closes: the next, or else the one before
export const neighborOf = (open: string[], id: string) => {
  const index = open.indexOf(id);
  if (index === -1) {
    return undefined;
  }
  return open[index + 1] ?? open[index - 1];
};
