/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';

import { keepOwnTabs, ownTabs, startTornOff } from '../window-tabs';

const storage = () => {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};
const path = '/organization/org_1/project/proj_1/workspace/wrk_1/debug/request/req_1';
const search = `?tornOff=${encodeURIComponent(path)}`;

describe('a window torn off another', () => {
  it('starts at the request it was torn off with, its only tab', () => {
    const store = storage();
    expect(startTornOff(search, store)).toBe(path);
    expect(ownTabs('wrk_1', store)).toEqual(['req_1']);
    // another workspace's, in this window, are its own too: none yet
    expect(ownTabs('wrk_2', store)).toEqual([]);
  });

  it('keeps its tabs to itself', () => {
    const store = storage();
    startTornOff(search, store);
    expect(keepOwnTabs('wrk_1', ['req_1', 'req_2'], store)).toBe(true);
    expect(ownTabs('wrk_1', store)).toEqual(['req_1', 'req_2']);
    expect(keepOwnTabs('wrk_1', [], store)).toBe(true);
    expect(ownTabs('wrk_1', store)).toEqual([]);
  });

  it('loads again with the tabs it had, where it was', () => {
    const store = storage();
    startTornOff(search, store);
    keepOwnTabs('wrk_1', ['req_2', 'req_3'], store);
    store.setItem('locationHistoryEntry', path.replace('req_1', 'req_3'));

    expect(startTornOff(search, store)).toBe(path.replace('req_1', 'req_3'));
    expect(ownTabs('wrk_1', store)).toEqual(['req_2', 'req_3']);
  });

  it('has no tabs of its own when it is any other window', () => {
    const store = storage();
    expect(startTornOff('', store)).toBeNull();
    expect(startTornOff('?tornOff=%2Fsomewhere%2Felse', store)).toBeNull();
    // where it was isn't where it starts: that's the app's last place
    store.setItem('locationHistoryEntry', path);
    expect(startTornOff('', store)).toBeNull();
    expect(ownTabs('wrk_1', store)).toBeUndefined();
    expect(keepOwnTabs('wrk_1', ['req_1'], store)).toBe(false);
    expect([...store.items.keys()]).toEqual(['locationHistoryEntry']);
  });

  it('reads tabs that are not a list as none', () => {
    const store = storage();
    startTornOff(search, store);
    store.setItem('tabs:wrk_1', '{');
    expect(ownTabs('wrk_1', store)).toEqual([]);
    store.setItem('tabs:wrk_1', '["req_1", 2, null]');
    expect(ownTabs('wrk_1', store)).toEqual(['req_1']);
  });
});
