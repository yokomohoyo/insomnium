import { describe, expect, it } from '@jest/globals';

import {
  closedTabs,
  dragOffset,
  dragPlace,
  dragShift,
  dragSlots,
  dropPlace,
  MAX_OPEN_TABS,
  neighborOf,
  offStrip,
  onlyTab,
  tabAlong,
  tabNumbered,
  tornOffBounds,
  withoutTab,
  withoutTabsAfter,
  withoutTabsBefore,
  withTab,
  withTabAt,
  withTabBefore,
  withTabDropped,
  withTabMoved,
} from '../open-tabs';

describe('open tabs', () => {
  it('adds a request at the end, once', () => {
    expect(withTab(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(withTab(['a', 'b'], 'a')).toEqual(['a', 'b']);
  });

  it('lets the oldest go when there are too many', () => {
    const open = Array.from({ length: MAX_OPEN_TABS }, (_, index) => `req_${index}`);

    expect(withTab(open, 'new')).toEqual([...open.slice(1), 'new']);
    expect(withTab(['a', 'b', 'c'], 'd', 3)).toEqual(['b', 'c', 'd']);
  });

  it('closes one', () => {
    expect(withoutTab(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(withoutTab(['a'], 'z')).toEqual(['a']);
  });

  it('closes the others', () => {
    expect(onlyTab(['a', 'b', 'c'], 'b')).toEqual(['b']);
    expect(onlyTab(['a', 'b'], 'z')).toEqual([]);
  });

  it('closes the ones to the right', () => {
    expect(withoutTabsAfter(['a', 'b', 'c'], 'a')).toEqual(['a']);
    expect(withoutTabsAfter(['a', 'b', 'c'], 'c')).toEqual(['a', 'b', 'c']);
    expect(withoutTabsAfter(['a', 'b'], 'z')).toEqual(['a', 'b']);
  });

  it('closes the ones to the left', () => {
    expect(withoutTabsBefore(['a', 'b', 'c'], 'c')).toEqual(['c']);
    expect(withoutTabsBefore(['a', 'b', 'c'], 'a')).toEqual(['a', 'b', 'c']);
    expect(withoutTabsBefore(['a', 'b'], 'z')).toEqual(['a', 'b']);
  });

  it('moves a tab a place along, or to an end', () => {
    const open = ['a', 'b', 'c', 'd'];

    expect(withTabMoved(open, 'b', 'left')).toEqual(['b', 'a', 'c', 'd']);
    expect(withTabMoved(open, 'b', 'right')).toEqual(['a', 'c', 'b', 'd']);
    expect(withTabMoved(open, 'c', 'start')).toEqual(['c', 'a', 'b', 'd']);
    expect(withTabMoved(open, 'b', 'end')).toEqual(['a', 'c', 'd', 'b']);
    // at an end already, it stays: the same list
    expect(withTabMoved(open, 'a', 'left')).toBe(open);
    expect(withTabMoved(open, 'a', 'start')).toBe(open);
    expect(withTabMoved(open, 'd', 'right')).toBe(open);
    expect(withTabMoved(open, 'd', 'end')).toBe(open);
    expect(withTabMoved(open, 'z', 'left')).toBe(open);
  });

  it('moves a tab to before another, or to the end', () => {
    const open = ['a', 'b', 'c', 'd'];

    expect(withTabBefore(open, 'd', 'b')).toEqual(['a', 'd', 'b', 'c']);
    expect(withTabBefore(open, 'a', 'd')).toEqual(['b', 'c', 'a', 'd']);
    expect(withTabBefore(open, 'b')).toEqual(['a', 'c', 'd', 'b']);
    expect(withTabBefore(open, 'b', 'z')).toEqual(['a', 'c', 'd', 'b']);
    // where it is already: the same list
    expect(withTabBefore(open, 'b', 'c')).toBe(open);
    expect(withTabBefore(open, 'b', 'b')).toBe(open);
    expect(withTabBefore(open, 'd')).toBe(open);
    expect(withTabBefore(open, 'z', 'a')).toBe(open);
  });

  it('reopens closed tabs where they were, the latest first', () => {
    const open = ['a', 'b', 'c', 'd'];
    // b, then the others but c
    const closed = [...closedTabs(open, withoutTab(open, 'b')), ...closedTabs(['a', 'c', 'd'], ['c'])];
    expect(closed).toEqual([{ id: 'b', index: 1 }, { id: 'd', index: 2 }, { id: 'a', index: 0 }]);

    let tabs = ['c'];
    for (const { id, index } of [...closed].reverse()) {
      tabs = withTabAt(tabs, id, index);
    }
    expect(tabs).toEqual(open);

    expect(withTabAt(['a', 'b'], 'a', 1)).toEqual(['a', 'b']);
    expect(withTabAt(['a'], 'b', 5)).toEqual(['a', 'b']);
    // one too many lets the oldest of the others go, not the one reopened
    expect(withTabAt(['b', 'c', 'd'], 'a', 0, 3)).toEqual(['a', 'c', 'd']);
  });

  it('lets a deleted request go before one that still shows', () => {
    const gone = (id: string) => id.startsWith('gone');

    expect(withTab(['a', 'gone1', 'b', 'gone2'], 'c', 4, gone)).toEqual(['a', 'b', 'gone2', 'c']);
    expect(withTab(['a', 'b'], 'c', 2, gone)).toEqual(['b', 'c']);
    // (a request just made may not be in the list yet)
    expect(withTab(['a', 'b'], 'gone', 2, gone)).toEqual(['b', 'gone']);
    expect(withTabAt(['a', 'gone1'], 'c', 0, 2, gone)).toEqual(['c', 'a']);
    expect(withTabDropped(['a', 'gone1'], 'c', 'a', 2, gone)).toEqual(['c', 'a']);
  });

  describe('a tab dragged along the strip', () => {
    // side by side, of their own widths: a 100, b 60, c 140, d 100
    const boxes = [{ left: 10, width: 100 }, { left: 110, width: 60 }, { left: 170, width: 140 }, { left: 310, width: 100 }];

    it('follows the pointer between the ends of the tabs', () => {
      expect(dragOffset(boxes, 1, 37)).toBe(37);
      expect(dragOffset(boxes, 1, -37)).toBe(-37);
      // b's left edge at a's, and its right one at d's
      expect(dragOffset(boxes, 1, -500)).toBe(-100);
      expect(dragOffset(boxes, 1, 500)).toBe(240);
      expect(dragOffset(boxes, 0, -5)).toBe(0);
      expect(dragOffset(boxes, 3, 5)).toBe(0);
      expect(dragOffset([{ left: 10, width: 100 }], 0, 50)).toBe(0);
    });

    it('has a place among the others, closed up around it', () => {
      // b before a, where it is, after c, after d
      expect(dragSlots(boxes, 1)).toEqual([10, 110, 250, 350]);
      expect(dragSlots(boxes, 0)).toEqual([10, 70, 210, 310]);
      expect(dragSlots(boxes, 3)).toEqual([10, 110, 170, 310]);
    });

    it('drops at the nearest place: past half of the tab next to it', () => {
      expect(dragPlace(boxes, 1, 0)).toBe(1);
      // c is 140 wide: half of it is 70
      expect(dragPlace(boxes, 1, 69)).toBe(1);
      expect(dragPlace(boxes, 1, 71)).toBe(2);
      expect(dragPlace(boxes, 1, 240)).toBe(3);
      // a is 100 wide
      expect(dragPlace(boxes, 1, -49)).toBe(1);
      expect(dragPlace(boxes, 1, -51)).toBe(0);
      // the same from the other tabs: b is 60 wide, and c 140
      expect(dragPlace(boxes, 0, 29)).toBe(0);
      expect(dragPlace(boxes, 0, 31)).toBe(1);
      expect(dragPlace(boxes, 3, -69)).toBe(3);
      expect(dragPlace(boxes, 3, -71)).toBe(2);
    });

    it('moves the tabs between its place and where it was aside by its width', () => {
      const shifts = (index: number, place: number, width: number) => boxes.map((_, at) => dragShift(at, index, place, width));

      expect(shifts(1, 1, 60)).toEqual([0, 0, 0, 0]);
      expect(shifts(1, 3, 60)).toEqual([0, 0, -60, -60]);
      expect(shifts(1, 0, 60)).toEqual([60, 0, 0, 0]);
      expect(shifts(3, 1, 100)).toEqual([0, 100, 100, 0]);
      expect(shifts(0, 2, 100)).toEqual([0, -100, -100, 0]);
    });

    it('leaves each tab where the list then has it', () => {
      // b after c: a, c, b, d from the left
      const place = dragPlace(boxes, 1, 120);
      const lefts = boxes.map(({ left }, at) => at === 1 ? dragSlots(boxes, 1)[place] : left + dragShift(at, 1, place, 60));

      expect(place).toBe(2);
      expect(lefts).toEqual([10, 250, 110, 310]);
      expect(withTabBefore(['a', 'b', 'c', 'd'], 'b', ['a', 'c', 'd'][place])).toEqual(['a', 'c', 'b', 'd']);
    });
  });

  describe('a tab dragged off the strip', () => {
    // a window at 100, 50 on the screen, 800 wide, whose page starts 8 in and 57 down; the strip is 32 high, 40 down the page
    const window = { screenX: 100, screenY: 50, outerWidth: 800 };
    const strip = { top: 40, height: 32 };
    const at = (clientX: number, clientY: number) => ({ screenX: 108 + clientX, screenY: 107 + clientY, clientY });

    it("is off it from half a strip under it, as Firefox's", () => {
      expect(offStrip(at(300, 56), window, strip)).toBe(false);
      // under the strip, by less than half of it
      expect(offStrip(at(300, 87), window, strip)).toBe(false);
      expect(offStrip(at(300, 88), window, strip)).toBe(true);
      expect(offStrip(at(300, 400), window, strip)).toBe(true);
    });

    it("isn't off it over the strip, up to the window's top", () => {
      expect(offStrip(at(300, 0), window, strip)).toBe(false);
      // the window's menu and title bars
      expect(offStrip(at(300, -50), window, strip)).toBe(false);
      expect(offStrip(at(300, -57), window, strip)).toBe(true);
      expect(offStrip(at(300, -200), window, strip)).toBe(true);
    });

    it('is off it beside the window, at any height', () => {
      expect(offStrip(at(-7, 56), window, strip)).toBe(false);
      expect(offStrip(at(-8, 56), window, strip)).toBe(true);
      expect(offStrip(at(791, 56), window, strip)).toBe(false);
      expect(offStrip(at(792, 56), window, strip)).toBe(true);
    });

    const screen = { x: 0, y: 0, width: 1920, height: 1040 };
    const size = { width: 800, height: 600 };

    it('is a window with the pointer where it was on the tab', () => {
      // grabbed 308 across the window and 113 down, on a tab 120 along the strip: its window's first tab is 120 further left
      const grab = { x: 308 - 120, y: 113 };
      expect(tornOffBounds({ x: 1000, y: 400 }, grab, size, screen)).toEqual({ x: 812, y: 287, width: 800, height: 600 });
    });

    it('is all on the screen it was dropped on', () => {
      const grab = { x: 188, y: 113 };
      expect(tornOffBounds({ x: 1900, y: 1000 }, grab, size, screen)).toEqual({ x: 1120, y: 440, width: 800, height: 600 });
      expect(tornOffBounds({ x: 20, y: 10 }, grab, size, screen)).toEqual({ x: 0, y: 0, width: 800, height: 600 });
      // a second screen, to the left of the first and smaller than the window
      const small = { x: -1280, y: 0, width: 1280, height: 500 };
      expect(tornOffBounds({ x: -600, y: 300 }, grab, { width: 1600, height: 600 }, small)).toEqual({ x: -1280, y: 0, width: 1280, height: 500 });
      expect(tornOffBounds({ x: -900.4, y: 300.6 }, grab, size, small)).toEqual({ x: -1088, y: 0, width: 800, height: 500 });
    });
  });

  describe("a tab dropped on another window's strip", () => {
    // as the page has them: a 100, b 60, c 140
    const boxes = [{ left: 320, width: 100 }, { left: 420, width: 60 }, { left: 480, width: 140 }];

    it("has the place before the first tab whose middle the pointer isn't past", () => {
      expect(dropPlace(boxes, 320)).toBe(0);
      expect(dropPlace(boxes, 369)).toBe(0);
      expect(dropPlace(boxes, 370)).toBe(1);
      expect(dropPlace(boxes, 449)).toBe(1);
      expect(dropPlace(boxes, 451)).toBe(2);
      // past the last one's middle, and in the strip's room after it
      expect(dropPlace(boxes, 551)).toBe(3);
      expect(dropPlace(boxes, 900)).toBe(3);
      expect(dropPlace([], 400)).toBe(0);
    });

    it('is a tab there: before one of them, or the last', () => {
      expect(withTabDropped(['a', 'b', 'c'], 'x', 'b')).toEqual(['a', 'x', 'b', 'c']);
      expect(withTabDropped(['a', 'b', 'c'], 'x', 'a')).toEqual(['x', 'a', 'b', 'c']);
      expect(withTabDropped(['a', 'b', 'c'], 'x')).toEqual(['a', 'b', 'c', 'x']);
      expect(withTabDropped(['a', 'b', 'c'], 'x', 'gone')).toEqual(['a', 'b', 'c', 'x']);
      expect(withTabDropped([], 'x')).toEqual(['x']);
    });

    it("moves there when it's open in that window already", () => {
      expect(withTabDropped(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
      expect(withTabDropped(['a', 'b', 'c'], 'a')).toEqual(['b', 'c', 'a']);
      expect(withTabDropped(['a', 'b', 'c'], 'b', 'b')).toEqual(['a', 'c', 'b']);
    });

    it('lets the oldest other tab go when there are too many', () => {
      expect(withTabDropped(['a', 'b', 'c'], 'x', 'c', 3)).toEqual(['b', 'x', 'c']);
      expect(withTabDropped(['a', 'b', 'c'], 'x', 'a', 3)).toEqual(['x', 'b', 'c']);
    });
  });

  it('goes to the next tab and the one before, round the ends', () => {
    expect(tabAlong(['a', 'b', 'c'], 'a', 1)).toBe('b');
    expect(tabAlong(['a', 'b', 'c'], 'c', 1)).toBe('a');
    expect(tabAlong(['a', 'b', 'c'], 'a', -1)).toBe('c');
    expect(tabAlong(['a', 'b', 'c'], undefined, 1)).toBe('a');
    expect(tabAlong(['a', 'b', 'c'], 'z', -1)).toBe('c');
    expect(tabAlong([], 'a', 1)).toBeUndefined();
  });

  it("numbers the tabs as a browser's keys do", () => {
    const open = Array.from({ length: 12 }, (_, index) => `req_${index + 1}`);

    expect(tabNumbered(open, 1)).toBe('req_1');
    expect(tabNumbered(open, 8)).toBe('req_8');
    expect(tabNumbered(open, 9)).toBe('req_12');
    expect(tabNumbered(['a', 'b'], 5)).toBeUndefined();
    expect(tabNumbered(['a', 'b'], 9)).toBe('b');
  });

  it('shows the next tab when one closes, or else the one before', () => {
    expect(neighborOf(['a', 'b', 'c'], 'b')).toBe('c');
    expect(neighborOf(['a', 'b', 'c'], 'c')).toBe('b');
    expect(neighborOf(['a'], 'a')).toBeUndefined();
    expect(neighborOf(['a'], 'z')).toBeUndefined();
  });
});
