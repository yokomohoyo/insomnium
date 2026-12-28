/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';
import { createMemoryRouter, data, redirect } from 'react-router-dom';

import { revalidateOnDatabaseChanges, waitingOn } from '../revalidate-on-changes';

type Router = ReturnType<typeof createMemoryRouter>;
type Listener = (changes: any[]) => void;

// the database's change events, as a window gets them
const fakeDatabase = () => {
  const listeners = new Set<Listener>();
  return {
    onChange: (listener: Listener) => void listeners.add(listener),
    offChange: (listener: Listener) => void listeners.delete(listener),
    emit: (type: string, doc = {}) => listeners.forEach(listener => listener([['insert', { _id: 'x', type, ...doc }, false]])),
  };
};

const settled = (router: Router) => new Promise<void>(resolve => {
  const done = () => router.state.navigation.state === 'idle'
    && router.state.revalidation === 'idle'
    && [...router.state.fetchers.values()].every(fetcher => fetcher.state === 'idle');
  const check = () => {
    if (done()) {
      unsubscribe();
      resolve();
    }
  };
  const unsubscribe = router.subscribe(() => setTimeout(check));
  setTimeout(check);
});
// gives up before the test's timeout, so that a failure doesn't leave it looking
const until = async (ready: () => unknown, milliseconds = 2000) => {
  const deadline = Date.now() + milliseconds;
  while (!ready()) {
    if (Date.now() > deadline) {
      throw new Error('never ready');
    }
    await new Promise(resolve => setTimeout(resolve, 1));
  }
};

// a window with a list, an action that creates an item and opens it (as a
// new request does), and a loader that counts its runs
const window = async () => {
  const state = {
    loads: 0,
    finishAction: undefined as (() => void) | undefined,
    finishLoad: undefined as (() => void) | undefined,
    // held loads of the root, when set
    holdLoads: false,
    releaseLoad: undefined as (() => void) | undefined,
  };
  const router = createMemoryRouter([{
    path: '/',
    id: 'root',
    loader: async () => {
      const load = ++state.loads;
      if (state.holdLoads) {
        await new Promise<void>(resolve => {
          state.releaseLoad = resolve;
        });
      }
      return load;
    },
    children: [
      { path: 'list', loader: () => null },
      { path: 'item', loader: () => null },
      {
        // a save (as a request's update is): the routes load after it
        path: 'save',
        action: async () => {
          await new Promise<void>(resolve => {
            state.finishAction = resolve;
          });
          return null;
        },
      },
      {
        // a save that fails, after which React Router doesn't load the routes
        path: 'refuse',
        action: async () => {
          await new Promise<void>(resolve => {
            state.finishAction = resolve;
          });
          return data({ error: 'no' }, { status: 400 });
        },
      },
      ...['new', 'run-all-tests'].map(path => ({
        path,
        action: async () => {
          await new Promise<void>(resolve => {
            state.finishAction = resolve;
          });
          return redirect('/item');
        },
      })),
      {
        // slow the first time (a revalidation runs it again, for the fetcher)
        path: 'slow',
        loader: () => state.finishLoad ? null : new Promise<null>(resolve => {
          state.finishLoad = () => resolve(null);
        }),
      },
    ],
  }], { initialEntries: ['/list'] });
  await settled(router);
  return { router, state };
};

describe('revalidating on database changes', () => {
  it("keeps the redirect of an action whose write's change arrives before it finishes", async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);

    router.fetch('create', 'root', '/new', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    db.emit('Request');
    state.finishAction!();
    await settled(router);

    expect(router.state.location.pathname).toBe('/item');
    stop();
  });

  it("loads the routes once for a save whose write's change arrives before it finishes", async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const before = state.loads;

    router.fetch('save', 'root', '/save', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    db.emit('Request');
    state.finishAction!();
    await settled(router);
    await new Promise(resolve => setTimeout(resolve, 20));
    await settled(router);

    // React Router's own, after the action, which read the change
    expect(state.loads).toBe(before + 1);
    stop();
  });

  it('loads again for a change that arrives while the routes load after a save', async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const before = state.loads;

    state.holdLoads = true;
    router.fetch('save', 'root', '/save', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    state.finishAction!();
    await until(() => state.loads === before + 1);
    // after the action's load began, so it may not have read it
    db.emit('Request');
    state.holdLoads = false;
    state.releaseLoad!();
    await until(() => state.loads === before + 2);
    await settled(router);
    expect(state.loads).toBe(before + 2);
    stop();
  });

  it("loads the routes for a change during a save that failed, which React Router doesn't load after", async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const before = state.loads;

    router.fetch('refuse', 'root', '/refuse', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    db.emit('Request');
    state.finishAction!();
    await until(() => state.loads === before + 1);
    await settled(router);
    expect(state.loads).toBe(before + 1);
    stop();
  });

  it('says what keeps the window busy', async () => {
    const { router, state } = await window();
    router.fetch('create', 'root', '/new', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    expect(waitingOn(router)).toEqual({ navigation: 'idle', fetchers: [{ key: 'create', state: 'submitting', formMethod: 'POST', formAction: '/new' }] });
    state.finishAction!();
    await settled(router);
    expect(waitingOn(router).fetchers).toEqual([]);
  });

  it('(which a revalidation begun meanwhile would drop)', async () => {
    const { router, state } = await window();

    router.fetch('create', 'root', '/new', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    router.revalidate();
    state.finishAction!();
    await settled(router);

    expect(router.state.location.pathname).toBe('/list');
  });

  it('revalidates at once when the window is idle, and only for what the routes show', async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const before = state.loads;

    db.emit('Response');
    await settled(router);
    expect(state.loads).toBe(before);

    db.emit('Request');
    await settled(router);
    expect(state.loads).toBe(before + 1);

    // a flow changed over MCP or by Git, which the Flows tab shows
    db.emit('Flow');
    await settled(router);
    expect(state.loads).toBe(before + 2);
    stop();
  });

  it("doesn't wait for a fetcher's load, which the revalidation loads again", async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);

    router.fetch('load', 'root', '/slow');
    await until(() => state.finishLoad);
    const during = state.loads;
    db.emit('Workspace');
    await until(() => state.loads > during);
    state.finishLoad!();
    await settled(router);

    expect(state.loads).toBe(during + 1);
    // done, and dropped from the state as finished fetchers are
    expect(router.state.fetchers.get('load')?.state).not.toBe('loading');
    stop();
  });

  it("isn't held up by a closed dialog's load that a revalidation interrupted", async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);

    // a dialog's fetcher, loading when the dialog closes, and a revalidation
    // then, which leaves it 'loading' for good (React Router 7 does)
    router.fetch('dialog', 'root', '/slow');
    await until(() => state.finishLoad);
    router.deleteFetcher('dialog');
    router.revalidate();
    await until(() => router.state.revalidation === 'idle');
    expect(router.state.fetchers.get('dialog')?.state).toBe('loading');

    const before = state.loads;
    db.emit('Request');
    await until(() => state.loads > before);
    await until(() => router.state.revalidation === 'idle');
    expect(state.loads).toBe(before + 1);
    stop();
  });
});

// a window that shows what's saved, each step run by hand: two saves (s, S
// submit them, w, W write), a dialog that closes (C), a change elsewhere that
// refreshes the window (R), and its loads, which finish in turn (1, 2)
const showsWhatWasSaved = async (order: string) => {
  let saved = 'nothing';
  let hold = true;
  const loads: (() => void)[] = [];
  const writes: Record<string, () => void> = {};
  const router = createMemoryRouter([{
    path: '/',
    id: 'root',
    loader: async () => {
      const read = saved;
      if (hold && router.state.initialized) {
        await new Promise<void>(resolve => loads.push(resolve));
      }
      return read;
    },
    action: async ({ request }) => {
      const what = String((await request.formData()).get('what'));
      await new Promise<void>(resolve => {
        writes[what] = resolve;
      });
      saved = what;
      return null;
    },
  }]);
  await settled(router);
  const db = fakeDatabase();
  const stop = revalidateOnDatabaseChanges(router, db);
  const save = (what: string) => {
    const formData = new FormData();
    formData.set('what', what);
    router.getFetcher(what);
    router.fetch(what, 'root', '/', { formMethod: 'post', formData });
  };
  const steps: Record<string, () => void> = {
    s: () => save('first'),
    S: () => save('second'),
    w: () => writes.first(),
    W: () => writes.second(),
    C: () => router.deleteFetcher('second'),
    R: () => db.emit('Request'),
    1: () => loads[0]?.(),
    2: () => loads[1]?.(),
  };
  for (const step of order) {
    steps[step]();
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  hold = false;
  loads.forEach(finish => finish());
  await settled(router);
  await new Promise(resolve => setTimeout(resolve, 5));
  await settled(router);
  const shown = router.state.loaderData.root;
  stop();
  router.dispose();
  return { order, shown, saved };
};

const orders = (steps: string): string[] => steps.length < 2
  ? [steps]
  : [...steps].flatMap((step, i) => orders(steps.slice(0, i) + steps.slice(i + 1)).map(rest => step + rest));

describe('a save while the window refreshes', () => {
  it('is shown, though the refresh read the data before it and finishes after it', async () => {
    expect(await showsWhatWasSaved('Rsw21')).toMatchObject({ shown: 'first', saved: 'first' });
  });

  it('is shown in whatever order they finish', async () => {
    const before = (order: string, a: string, b: string) => order.indexOf(a) < order.indexOf(b);
    const possible = orders('SCwWR12')
      .filter(order => before(order, 'S', 'W') && before(order, 'S', 'C') && before(order, 'w', 'W'))
      .map(order => `s${order}`);
    const results = await Promise.all(possible.map(showsWhatWasSaved));
    expect(results).toHaveLength(1050);
    expect(results.filter(({ shown, saved }) => saved !== 'second' || shown !== saved)).toEqual([]);
  });

  it('loads the routes no more than once again', async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const before = state.loads;

    state.holdLoads = true;
    db.emit('Request');
    await until(() => state.loads === before + 1);
    const finishRefresh = state.releaseLoad!;
    state.holdLoads = false;
    router.fetch('save', 'root', '/save', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    state.finishAction!();
    await until(() => state.loads === before + 2);
    finishRefresh();
    await until(() => state.loads === before + 3);
    await settled(router);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(state.loads).toBe(before + 3);
    stop();
  });

  it("loads the routes when the open collection's environment is chosen elsewhere, not for the rest of its meta", async () => {
    let stored = { _id: 'wrkm_1', activeEnvironmentId: 'env_a', activeGlobalEnvironmentId: null as string | null };
    let loads = 0;
    const router = createMemoryRouter([{
      path: '/:workspaceId',
      id: ':workspaceId',
      loader: () => {
        loads++;
        return { activeWorkspaceMeta: { ...stored } };
      },
    }], { initialEntries: ['/wrk_1'] });
    await settled(router);
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    const change = async (patch: Record<string, unknown>) => {
      const before = loads;
      const doc = { ...stored, ...patch };
      if (doc._id === stored._id) {
        stored = doc;
      }
      db.emit('WorkspaceMeta', doc);
      await new Promise(resolve => setTimeout(resolve, 20));
      await settled(router);
      return loads - before;
    };

    expect(await change({ activeRequestId: 'req_1' })).toBe(0);
    expect(await change({ _id: 'wrkm_2', activeEnvironmentId: 'env_b' })).toBe(0);
    expect(await change({ activeEnvironmentId: 'env_b' })).toBe(1);
    expect(router.state.loaderData[':workspaceId'].activeWorkspaceMeta.activeEnvironmentId).toBe('env_b');
    expect(await change({ activeGlobalEnvironmentId: 'env_g' })).toBe(1);
    stop();
  });

  it('opens the result of a test run whose write arrives before it finishes', async () => {
    const { router, state } = await window();
    const db = fakeDatabase();
    const stop = revalidateOnDatabaseChanges(router, db);
    router.fetch('run', 'root', '/run-all-tests', { formMethod: 'post', formData: new FormData() });
    await until(() => state.finishAction);
    db.emit('UnitTest');
    state.finishAction!();
    await settled(router);
    expect(router.state.location.pathname).toBe('/item');
    stop();
  });
});
