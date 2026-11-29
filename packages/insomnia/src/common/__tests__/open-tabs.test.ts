import { describe, expect, it } from '@jest/globals';

import {
  closedTabs,
  MAX_OPEN_TABS,
  neighborOf,
  onlyTab,
  tabAlong,
  tabNumbered,
  withoutTab,
  withoutTabsAfter,
  withoutTabsBefore,
  withTab,
  withTabAt,
  withTabBefore,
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
