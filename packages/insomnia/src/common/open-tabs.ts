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

// closing the tabs to its left leaves this one and those after it
export const withoutTabsBefore = (open: string[], id: string) => {
  const index = open.indexOf(id);
  return index === -1 ? open : open.slice(index);
};

// a tab moved a place along, or to an end: the list as it is when it's there already
export const withTabMoved = (open: string[], id: string, to: 'left' | 'right' | 'start' | 'end') => {
  const index = open.indexOf(id);
  const target = { left: index - 1, right: index + 1, start: 0, end: open.length - 1 }[to];
  if (index === -1 || target === index || target < 0 || target >= open.length) {
    return open;
  }
  const rest = open.filter(other => other !== id);
  return [...rest.slice(0, target), id, ...rest.slice(target)];
};

// a tab moved to just before another, or to the end with none (or one that isn't
// open): the list as it is when it's there already
export const withTabBefore = (open: string[], id: string, before?: string) => {
  if (!open.includes(id) || before === id) {
    return open;
  }
  const rest = open.filter(other => other !== id);
  const index = before === undefined ? -1 : rest.indexOf(before);
  const moved = index === -1 ? [...rest, id] : [...rest.slice(0, index), id, ...rest.slice(index)];
  return moved.every((other, at) => other === open[at]) ? open : moved;
};

// A tab dragged along the strip moves as Firefox's does: it follows the pointer
// between the ends of the strip, and takes the place nearest to where it is,
// the tabs between there and where it was a tab's width aside to make room.
// The boxes are the tabs' as the drag starts, in order and side by side.
export interface TabBox {
  left: number;
  width: number;
}

// how far the dragged tab is from where it was, for a pointer that far: kept within the tabs' ends
export const dragOffset = (boxes: TabBox[], index: number, by: number) => {
  const last = boxes[boxes.length - 1];
  const { left, width } = boxes[index];
  return Math.min(Math.max(by, boxes[0].left - left), last.left + last.width - left - width);
};

// the places it could have among them, as its left edge at each: the others closed up around it
export const dragSlots = (boxes: TabBox[], index: number) => {
  const slots = [boxes[0].left];
  boxes.forEach(({ width }, at) => at !== index && slots.push(slots[slots.length - 1] + width));
  return slots;
};

// the place it'd drop at: the nearest one
export const dragPlace = (boxes: TabBox[], index: number, offset: number) => {
  const left = boxes[index].left + offset;
  return dragSlots(boxes, index).reduce(
    (nearest, slot, at, slots) => Math.abs(slot - left) < Math.abs(slots[nearest] - left) ? at : nearest,
    0,
  );
};

// how far aside another tab is, with the one from index at a place: its width, towards where it was
export const dragShift = (at: number, index: number, place: number, width: number) =>
  at < index && at >= place ? width : at > index && at <= place ? -width : 0;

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
