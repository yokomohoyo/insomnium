// The requests open as tabs in a workspace, in order (WorkspaceMeta, so they
// stay on this computer): opening one adds it at the end, and the oldest go
// when there are too many: first those that no longer show, their request
// deleted, and never the one just opened.
export const MAX_OPEN_TABS = 30;

const capped = (open: string[], id: string, max: number, gone: (id: string) => boolean = () => false) => {
  const kept = [...open];
  while (kept.length > max) {
    const deleted = kept.findIndex(other => other !== id && gone(other));
    kept.splice(deleted !== -1 ? deleted : kept[0] === id ? 1 : 0, 1);
  }
  return kept;
};

export const withTab = (open: string[], id: string, max = MAX_OPEN_TABS, gone?: (id: string) => boolean) =>
  open.includes(id) ? open : capped([...open, id], id, max, gone);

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

// A tab dragged off the strip is a window of its own, again as Firefox has it.
// It's off with the pointer beside the window or over its top, or lower than
// half a strip under the strip: nearer than that, it's still along the strip.
export const offStrip = (
  pointer: { screenX: number; screenY: number; clientY: number },
  window: { screenX: number; screenY: number; outerWidth: number },
  strip: { top: number; height: number },
) =>
  pointer.screenX <= window.screenX
  || pointer.screenX >= window.screenX + window.outerWidth
  || pointer.screenY <= window.screenY
  || pointer.clientY >= strip.top + 1.5 * strip.height;

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

// What the page asks of the main process for it (main/tab-windows.ts): the
// request's path in the app, and whether it's its window's only tab, whose
// window goes instead. Dropped, it's where on the screen, with the pointer's
// place in the window as the drag began and how far along the strip the tab
// was (in the page's pixels); from the tab's menu, there's no drop.
export interface TornOffTab {
  path: string;
  only?: boolean;
  drop?: {
    at: { x: number; y: number };
    grab: { x: number; y: number };
    along: number;
  };
}

// Dropped on another window's strip, it's that window's tab instead. What that
// window's page is told of a tab over it, and then dropped on it: the path, and
// where the pointer is, from the left of the page and from its bottom, in the
// screen's pixels, with how many of those the page has to one of its own. The
// drop has a name to answer by, whether the page took the tab or not.
export interface TabOver {
  path: string;
  x: number;
  y: number;
  zoom: number;
  drop?: string;
}

// the place among a strip's tabs for one dropped there: before the first whose middle the pointer isn't past
export const dropPlace = (boxes: TabBox[], x: number) => {
  const place = boxes.findIndex(({ left, width }) => x < left + width / 2);
  return place === -1 ? boxes.length : place;
};

// a tab dropped in from another window, before one of this one's or at the
// end: moved there if it's open here already. One too many lets the oldest go
export const withTabDropped = (open: string[], id: string, before?: string, max = MAX_OPEN_TABS, gone?: (id: string) => boolean) => {
  const rest = open.filter(other => other !== id);
  const index = before === undefined ? -1 : rest.indexOf(before);
  const dropped = index === -1 ? [...rest, id] : [...rest.slice(0, index), id, ...rest.slice(index)];
  return capped(dropped, id, max, gone);
};

// in the address of the page such a window loads: that path (ui/window-tabs.ts)
export const TORN_OFF = 'tornOff';

// Where that window opens: the size of the one the tab is from, with the
// pointer over its first tab as it was over this one, and all of it on the
// screen it's dropped on. The grab is the pointer's place in the window as the
// drag began, less how far along the strip the tab was.
export const tornOffBounds = (
  pointer: { x: number; y: number },
  grab: { x: number; y: number },
  size: { width: number; height: number },
  screen: Bounds,
): Bounds => {
  const width = Math.min(size.width, screen.width);
  const height = Math.min(size.height, screen.height);
  const within = (at: number, from: number, room: number) => Math.round(Math.min(Math.max(at, from), from + room));
  return {
    x: within(pointer.x - grab.x, screen.x, screen.width - width),
    y: within(pointer.y - grab.y, screen.y, screen.height - height),
    width: Math.round(width),
    height: Math.round(height),
  };
};

// the tabs that closed between two lists, each with where it was: the rightmost
// first, so that reopening them latest first puts them back from the left
export const closedTabs = (before: string[], after: string[]) =>
  before
    .map((id, index) => ({ id, index }))
    .filter(({ id }) => !after.includes(id))
    .reverse();

// a closed tab opens again where it was
export const withTabAt = (open: string[], id: string, index: number, max = MAX_OPEN_TABS, gone?: (id: string) => boolean) =>
  open.includes(id) ? open : capped([...open.slice(0, index), id, ...open.slice(index)], id, max, gone);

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
