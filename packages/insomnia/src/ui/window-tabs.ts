import { matchPath } from 'react-router-dom';

import { TORN_OFF } from '../common/open-tabs';

// A window torn off another (a tab dragged off its strip, or moved to a new
// window from its menu) has tabs of its own: the one it opened with, and what's
// opened in it since. They're the window's for as long as it's open, kept in
// its session storage so that they're there when it loads again. The
// workspace's (WorkspaceMeta) stay the other windows', and are the ones the
// app opens with again.
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const REQUEST = '/organization/:organizationId/project/:projectId/workspace/:workspaceId/debug/request/:requestId';
const tabsOf = (workspaceId: string) => `tabs:${workspaceId}`;

// As a window loads, where a torn-off one starts: at the request it was torn
// off with, its only tab, or where it was when it loads again. Not for another window
export function startTornOff(search: string = window.location.search, storage: Store = sessionStorage) {
  const path = new URLSearchParams(search).get(TORN_OFF);
  const match = path ? matchPath(REQUEST, path) : null;
  if (!path || !match?.params.workspaceId || !match.params.requestId) {
    return null;
  }
  if (!storage.getItem(TORN_OFF)) {
    storage.setItem(TORN_OFF, path);
    storage.setItem(tabsOf(match.params.workspaceId), JSON.stringify([match.params.requestId]));
  }
  return storage.getItem('locationHistoryEntry') || path;
}

// such a window's tabs in a workspace: none of its own for another window
export function ownTabs(workspaceId: string, storage: Store = sessionStorage): string[] | undefined {
  if (!storage.getItem(TORN_OFF)) {
    return undefined;
  }
  try {
    const ids: unknown = JSON.parse(storage.getItem(tabsOf(workspaceId)) || '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

// kept, for such a window: another one's are the workspace's to keep
export function keepOwnTabs(workspaceId: string, ids: string[], storage: Store = sessionStorage) {
  if (!storage.getItem(TORN_OFF)) {
    return false;
  }
  storage.setItem(tabsOf(workspaceId), JSON.stringify(ids));
  return true;
}
