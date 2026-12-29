import type { createMemoryRouter } from 'react-router-dom';

import { type ChangeBufferEvent, database } from '../common/database';
import type { BaseModel } from '../models';
import { isRequestMeta, type RequestMeta } from '../models/request-meta';
import { isWorkspaceMeta, type WorkspaceMeta } from '../models/workspace-meta';

type Router = ReturnType<typeof createMemoryRouter>;

// What the routes' loaders show; Response/Stats excluded to avoid Send-loop, and
// a *Meta counts only for what shownMetaChanged looks at.
const REVALIDATE_TYPES = new Set([
  'Workspace', 'Project', 'Request', 'RequestGroup', 'Environment',
  'GrpcRequest', 'WebSocketRequest', 'McpRequest', 'ApiSpec', 'ProtoFile', 'ProtoDirectory',
  // the Flows tab's list, and an open flow changed elsewhere (over MCP, or by Git)
  'Flow',
  // shown in dialogs and tabs that save what they show, so an old copy would undo a change
  'Settings', 'UnitTest', 'UnitTestSuite',
]);

type Loaded = { activeWorkspaceMeta?: WorkspaceMeta; activeRequestMeta?: RequestMeta } | undefined;

// The environment and the response chosen are kept in the metas, which are
// written all the time (what was open last, and when). They matter when they
// aren't the ones shown: a send uses the environment that's stored.
const shownMetaChanged = (router: Router, doc: BaseModel) => {
  if (isWorkspaceMeta(doc)) {
    const shown = (router.state.loaderData?.[':workspaceId'] as Loaded)?.activeWorkspaceMeta;
    return shown?._id === doc._id
      && (shown.activeEnvironmentId !== doc.activeEnvironmentId || shown.activeGlobalEnvironmentId !== doc.activeGlobalEnvironmentId);
  }
  if (isRequestMeta(doc)) {
    const shown = (router.state.loaderData?.['request/:requestId'] as Loaded)?.activeRequestMeta;
    return shown?._id === doc._id && shown.activeResponseId !== doc.activeResponseId;
  }
  return false;
};

// what this window's own send writes, which its action loads once it's done
const writtenBySend = (router: Router, doc: BaseModel) => (isRequestMeta(doc) || doc.type === 'CookieJar')
  && [...router.state.fetchers.values()].some(({ state, formAction }) => state === 'submitting' && /\/send$/.test(formAction || ''));

const isShown = (router: Router, doc: BaseModel) =>
  (REVALIDATE_TYPES.has(doc.type) || doc.type === 'CookieJar' || shownMetaChanged(router, doc)) && !writtenBySend(router, doc);

// Actions that can take as long as a server does, and redirect nowhere: a window
// shows what others change meanwhile. Waiting for them hid it, for good when a
// connection was never answered. (Running tests takes long too, but opens the
// result: a revalidation meanwhile would drop that.)
const LONG_ACTION = /\/(send|connect)$/;
const isLong = (fetcher: { formAction?: string }) => LONG_ACTION.test((fetcher.formAction || '').split('?')[0]);

// A window's navigation, or a fetcher's action (submitting, then loading what
// it changed), under way. Not a fetcher's plain load: a revalidation loads it
// again with the rest. And a dialog's, whose component has gone, can stay
// 'loading' for good once a revalidation interrupts it, as React Router
// neither loads it again nor drops it, which would hold every change back.
const busy = (router: Router) =>
  router.state.navigation.state !== 'idle'
  || [...router.state.fetchers.values()].some(fetcher => (fetcher.state === 'submitting' && !isLong(fetcher)) || (fetcher.state === 'loading' && fetcher.formMethod !== undefined));

/**
 * Revalidates a window's routes when the database changes what they show (an
 * MCP client's write, another window's, the window's own), but not while its
 * own navigation or action is under way. React Router revalidates after an
 * action anyway, and a revalidation begun meanwhile makes it drop the action's
 * redirect: the change of a write arrives before its action finishes, so a
 * request just created (or duplicated) wouldn't open. What changes meanwhile
 * is revalidated once the window is idle, unless an action's load (which
 * began after it) has read it.
 *
 * And revalidates again after a revalidation that a save overtook: begun
 * before the save's write, it may have read what was there before, and React
 * Router shows it all the same if it finishes after the save's own load. The
 * save looked lost, and a cookie's next edit, made from what's shown, would
 * have undone it. Returns the unsubscribe.
 */
export function revalidateOnDatabaseChanges(router: Router, db: Pick<typeof database, 'onChange' | 'offChange'> = database) {
  let pending = false;
  // The actions' loads under way when the last change came, and whether one
  // has begun since: that one reads the change (an action's own writes come
  // before it finishes), so it needn't be loaded again. Every save in the
  // window used to load all the routes twice.
  let loadingThen = new Set<string>();
  let loadedSince = false;
  // what the routes had loaded then: after a failed action (4xx, 5xx) React
  // Router goes through 'loading' without loading them
  let dataThen: Router['state']['loaderData'] | undefined;
  // whether a save was under way during the revalidation under way
  let overtaken = false;
  // a revalidation waiting this long says on what, in the window's console
  let slow: ReturnType<typeof setTimeout> | undefined;
  const listener = (changes: ChangeBufferEvent[]) => {
    if (!changes.some(([, doc]) => isShown(router, doc))) {
      return;
    }
    if (busy(router)) {
      pending = true;
      loadedSince = false;
      loadingThen = actionLoads(router);
      dataThen = router.state.loaderData;
      slow ??= setTimeout(() => {
        slow = undefined;
        if (pending) {
          console.warn('[revalidate] waiting on', waitingOn(router));
        }
      }, SLOW);
      return;
    }
    router.revalidate();
  };
  const unsubscribe = router.subscribe(() => {
    if (pending && !loadedSince && [...actionLoads(router)].some(key => !loadingThen.has(key))) {
      loadedSince = true;
    }
    if (router.state.revalidation === 'loading' && submitting(router)) {
      overtaken = true;
    }
    if (busy(router)) {
      return;
    }
    let again = false;
    if (pending) {
      pending = false;
      clearTimeout(slow);
      slow = undefined;
      // not from inside the router's own state update; and not when an
      // action's load (an action that failed with a 4xx or 5xx has none) read it
      // (a route's data is new once its loader has run: the root's settings, at least)
      const reloaded = !!dataThen && Object.keys(dataThen).some(id => router.state.loaderData[id] !== dataThen![id]);
      again = !loadedSince || !reloaded;
    }
    if (overtaken && router.state.revalidation === 'idle') {
      again = true;
    }
    if (again) {
      overtaken = false;
      queueMicrotask(() => router.revalidate());
    }
  });
  db.onChange(listener);
  return () => {
    db.offChange(listener);
    unsubscribe();
    clearTimeout(slow);
  };
}

const SLOW = 5000;

// a fetcher's action under way, which may not have written yet
const submitting = (router: Router) => [...router.state.fetchers.values()].some(fetcher => fetcher.state === 'submitting' && !isLong(fetcher));

// the loads after an action (a fetcher's, or a submitting navigation's), which
// React Router makes of every route
const actionLoads = (router: Router) => {
  const keys = new Set<string>();
  for (const [key, fetcher] of router.state.fetchers) {
    if (fetcher.state === 'loading' && fetcher.formMethod !== undefined) {
      keys.add(key);
    }
  }
  const { navigation } = router.state;
  if (navigation.state === 'loading' && navigation.formMethod !== undefined) {
    keys.add(`navigation ${navigation.location.key}`);
  }
  return keys;
};

// what keeps the window busy: its navigation, and the fetchers not idle
export const waitingOn = (router: Router) => ({
  navigation: router.state.navigation.state,
  fetchers: [...router.state.fetchers]
    .filter(([, fetcher]) => fetcher.state !== 'idle')
    .map(([key, fetcher]) => ({ key, state: fetcher.state, formMethod: fetcher.formMethod, formAction: fetcher.formAction })),
});
