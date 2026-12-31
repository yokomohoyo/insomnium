/* eslint-disable prefer-rest-params -- don't want to change ...arguments usage for these sensitive functions without more testing */
import { env as processEnv } from 'node:process';

import electron from 'electron';
import fsPath from 'path';
import { v4 as uuidv4 } from 'uuid';

import { mustGetModel } from '../models';
import type { CookieJar } from '../models/cookie-jar';
import type { Environment } from '../models/environment';
import type { GitRepository } from '../models/git-repository';
import type { BaseModel } from '../models/index';
import * as models from '../models/index';
import type { Workspace } from '../models/workspace';
import type { CredentialGuard, GuardState, KeyWrapper } from './credential-guard';
import { generateId, nextMillisecond } from './misc';
import { createQueue } from './one-at-a-time';
import { remapTemplateIds } from './remap-template-ids';
import type { SqliteStore, StoreDoc, StoreDocStamp, StoreQuery, StoreStamp, StoreWrite } from './sqlite-store';

export interface Query {
  _id?: string | SpecificQuery;
  parentId?: string | SpecificQuery | null;
  plugin?: string;
  key?: string;
  environmentId?: string | null;
  protoFileId?: string;
}

type Sort = Record<string, any>;

export interface Operation {
  upsert?: BaseModel[];
  remove?: BaseModel[];
}

interface SpecificQuery {
  $gt?: number;
  $in?: string[];
  $nin?: string[];
}

export type ModelQuery<T extends BaseModel> = Partial<Record<keyof T, SpecificQuery>>;
type ChangeType = 'insert' | 'update' | 'remove';
const inTurn = createQueue();

export const database = {
  all: async function<T extends BaseModel>(type: string) {
    if (!store) {
      return _send<T[]>('all', ...arguments);
    }
    return database.find<T>(type);
  },

  batchModifyDocs: async function({ upsert = [], remove = [] }: Operation) {
    if (!store) {
      return _send<void>('batchModifyDocs', ...arguments);
    }
    const flushId = await database.bufferChanges();

    // Resolve async work up front (store.transaction is sync), then write the
    // batch atomically - a failure rolls it all back instead of half-applying.
    const s = store;
    const toUpsert = await Promise.all(upsert.map(async doc => ({
      doc: await models.initModel(doc.type, doc),
      existed: !!(await database.get(doc.type, doc._id)),
    })));
    await ensureCredentialKey(toUpsert.map(({ doc }) => doc));

    const emitted: ChangeBufferEvent[] = [];
    s.transaction(() => {
      for (const { doc, existed } of toUpsert) {
        const stored = s.upsert(doc) as BaseModel;
        emitted.push([existed ? 'update' : 'insert', stored, true]);
      }
      s.removeByIds(remove.map(d => d._id));
      for (const d of remove) {
        emitted.push(['remove', d, true]);
      }
    });

    for (const [event, doc, fromSync] of emitted) {
      await notifyOfChange(event, doc, fromSync);
    }
    await database.flushChanges(flushId);
  },

  /** buffers database changes and returns a buffer id */
  bufferChanges: async function(millis = 1000) {
    if (!store) {
      return _send<number>('bufferChanges', ...arguments);
    }
    const id = ++bufferChangesId;
    openBuffers.add(id);
    setTimeout(() => database.flushChanges(id), millis);
    return id;
  },

  /** buffers database changes and returns a buffer id */
  bufferChangesIndefinitely: async function() {
    if (!store) {
      return _send<number>('bufferChangesIndefinitely', ...arguments);
    }
    const id = ++bufferChangesId;
    openBuffers.add(id);
    return id;
  },

  count: async function(type: string, query: Query = {}) {
    if (!store) {
      return _send<number>('count', ...arguments);
    }
    return store.count(type, query as StoreQuery);
  },

  docCreate: async <T extends BaseModel>(type: string, ...patches: Patch<T>[]) => {
    const doc = await models.initModel<T>(
      type,
      ...patches,
      // Fields that the user can't touch
      {
        type: type,
      },
    );
    return database.insert<T>(doc);
  },

  // Changes what the patches say of a document, as it's stored now: the caller's
  // copy may be from before another save, a window's, or its own a moment ago,
  // which writing all of it back would undo. Hence here and not in the window,
  // and one at a time for each document.
  docUpdate: async function<T extends BaseModel>(originalDoc: T, ...patches: Patch<T>[]) {
    if (!store) {
      return _send<T>('docUpdate', ...arguments);
    }
    return inTurn(originalDoc._id, async () => {
      const stored = await database.get<T>(originalDoc.type, originalDoc._id);
      const doc = await models.initModel<T>(
        originalDoc.type,
        stored ?? originalDoc,

        // NOTE: This is before `patches` because we want `patch.modified` to win if it has it
        {
          modified: Date.now(),
        },
        ...patches,
      );
      return database.update<T>(doc);
    });
  },

  // The one document of a type its parent has (a request's meta, a collection's
  // cookie jar), made if there's none. Asked for twice at once, there's still one.
  // replaces: the new one takes the place of those that aren't `which`, and is
  // younger than all that was made in their time.
  getOrCreateChild: async function<T extends BaseModel>(type: string, parentId: string, patch: Patch<T> = {}, which: Partial<T> = {}, replaces = false) {
    if (!store) {
      return _send<T>('getOrCreateChild', ...arguments);
    }
    return inTurn(`${type} ${parentId}`, async () => {
      const found = await database.getWhere<T>(type, { ...which, parentId });
      if (!found && replaces && await database.count(type, { parentId })) {
        await database.removeWhere<T>(type, { parentId });
        await nextMillisecond();
      }
      return found ?? await database.docCreate<T>(type, { ...patch, ...which, parentId });
    });
  },

  duplicate: async function<T extends BaseModel>(originalDoc: T, patch: Patch<T> = {}) {
    if (!store) {
      return _send<T>('duplicate', ...arguments);
    }
    const flushId = await database.bufferChanges();
    // each copy by its original's id, for references between the docs copied
    const copies = new Map<string, BaseModel>();

    async function next<T extends BaseModel>(docToCopy: T, patch: Patch<T>) {
      const model = mustGetModel(docToCopy.type);
      const overrides = {
        _id: generateId(model.prefix),
        modified: Date.now(),
        created: Date.now(),
        type: docToCopy.type, // Ensure this is not overwritten by the patch
      };

      // 1. Copy the doc
      const newDoc = Object.assign({}, docToCopy, patch, overrides);

      // Don't initialize the model during insert, and simply duplicate
      const createdDoc = await database.insert(newDoc, false, false);
      copies.set(docToCopy._id, createdDoc);

      // 2. Get all the children
      for (const type of allTypes()) {
        // Note: We never want to duplicate a response
        if (!models.canDuplicate(type)) {
          continue;
        }

        const parentId = docToCopy._id;
        const children = await database.find(type, { parentId });

        for (const doc of children) {
          // a test user's cookies: whoever the copy is for signs in anew
          if (type === models.cookieJar.type && docToCopy.type === models.environment.type) {
            continue;
          }
          await next(doc, { parentId: createdDoc._id });
        }
      }

      return createdDoc;
    }

    const createdDoc = await next(originalDoc, patch);
    // a copied unit test's request, and a copied flow's, are the copies, as are
    // a gRPC request's proto file and the requests that response tags name
    const ids = new Map([...copies].map(([id, { _id }]) => [id, _id]));
    for (const copied of copies.values()) {
      const text = JSON.stringify(copied);
      const tagged = text.includes('{%') ? remapTemplateIds(copied, ids) : copied;
      const copy = tagged !== copied && JSON.stringify(tagged) !== text ? await database.update(tagged) : copied;
      const remapIds = (mustGetModel(copy.type) as { remapIds?: (doc: BaseModel, ids: (id: string) => string | undefined) => Partial<BaseModel> | undefined }).remapIds;
      const remapped = remapIds?.(copy, id => copies.get(id)?._id);
      if (remapped) {
        await database.update({ ...copy, ...remapped });
      }
    }
    await database.flushChanges(flushId);
    return createdDoc;
  },

  find: async function<T extends BaseModel>(
    type: string,
    query: Query | string = {},
    sort: Sort = { created: 1 },
  ) {
    if (!store) {
      return _send<T[]>('find', ...arguments);
    }
    const normalizedQuery = typeof query === 'object' && query !== null ? query : {};
    return _initKnown<T>(store.find(type, normalizedQuery as StoreQuery, sort));
  },

  // The docs written since a stamp from an earlier call, and the stamp now; the
  // docs are null when that can't be told (see SqliteStore.changesSince)
  changesSince: async function(since: StoreStamp | null): Promise<{ stamp: StoreStamp; changes: StoreWrite[] | null }> {
    if (!store) {
      return _send('changesSince', ...arguments);
    }
    return store.changesSince(since);
  },

  /** Transitive descendants of rootId, optionally filtered to types. Walks the tree in SQL. */
  findDescendants: async function<T extends BaseModel>(rootId: string, types: string[] = []) {
    if (!store) {
      return _send<T[]>('findDescendants', ...arguments);
    }
    return _initKnown<T>(store.findDescendants(rootId, { types }));
  },

  // The ids, parents and times of what a query on _id and parentId finds,
  // without the docs (see SqliteStore.findStamps)
  findStamps: async function(type: string, query: Query = {}): Promise<StoreDocStamp[]> {
    if (!store) {
      return _send<StoreDocStamp[]>('findStamps', ...arguments);
    }
    return store.findStamps(type, query as StoreQuery);
  },

  findMostRecentlyModified: async function<T extends BaseModel>(
    type: string,
    query: Query = {},
    limit: number | null = null,
  ) {
    if (!store) {
      return _send<T[]>('findMostRecentlyModified', ...arguments);
    }
    try {
      return await _initKnown<T>(store.find(type, query as StoreQuery, { modified: -1 }, limit));
    } catch (err) {
      console.warn('[db] Failed to find docs', err);
      return [];
    }
  },

  flushChanges: async function(id = 0, fake = false) {
    if (!store) {
      return _send<void>('flushChanges', ...arguments);
    }

    if (id !== 0) {
      openBuffers.delete(id);
      // Wait until every outstanding buffer has closed so overlapping buffered
      // ops coalesce into one emission instead of stranding each other.
      if (openBuffers.size > 0) {
        return;
      }
    } else {
      // A forced flush (no id) ends the whole buffering session.
      openBuffers.clear();
    }

    const changes = [...changeBuffer];
    changeBuffer = [];

    if (changes.length === 0) {
      // No work to do
      return;
    }

    if (fake) {
      console.log(`[db] Dropped ${changes.length} changes.`);
      return;
    }
    // Notify local listeners too
    for (const fn of changeListeners) {
      await fn(changes);
    }
    // Notify remote listeners
    const isMainContext = process.type === 'browser';
    if (isMainContext) {
      const windows = electron.BrowserWindow.getAllWindows();

      for (const window of windows) {
        window.webContents.send('db.changes', changes);
      }
    }
  },

  get: async function<T extends BaseModel>(type: string, id?: string) {
    if (!store) {
      return _send<T>('get', ...arguments);
    }

    // Short circuit IDs used to represent nothing
    if (!id || id === 'n/a') {
      return null;
    } else {
      return database.getWhere<T>(type, { _id: id });
    }
  },

  getMostRecentlyModified: async function<T extends BaseModel>(type: string, query: Query = {}) {
    if (!store) {
      return _send<T>('getMostRecentlyModified', ...arguments);
    }
    const docs = await database.findMostRecentlyModified<T>(type, query, 1);
    return docs.length ? docs[0] : null;
  },

  getWhere: async function<T extends BaseModel>(type: string, query: ModelQuery<T> | Query) {
    if (!store) {
      return _send<T>('getWhere', ...arguments);
    }
    const docs = await database.find<T>(type, query);
    return docs.length ? docs[0] : null;
  },

  init: async (
    types: string[],
    // credentialKeys: the OS keychain wrapper (main process); without it nothing is encrypted.
    // onCredentialStorageChange: called when a save changes how credentials are stored
    config: { inMemoryOnly?: boolean; credentialKeys?: KeyWrapper; onCredentialStorageChange?: () => void } = {},
    forceReset = false,
    consoleLog: typeof console.log = console.log,
  ) => {
    if (forceReset) {
      changeListeners = [];
      changeHooksRegistered = false;
      store?.close();
      store = null;
      credentialGuard = null;
      initializedTypes.clear();
    }

    if (store) {
      consoleLog('[db] Already initialized DB');
    } else {
      // Lazy-load so renderer bundles never evaluate node:sqlite.
      const { SqliteStore } = await import('./sqlite-store');
      store = new SqliteStore(config.inMemoryOnly ? ':memory:' : getSqliteDBFilePath());
    }

    for (const modelType of types) {
      initializedTypes.add(modelType);
    }

    // One-time legacy NeDB import; old files stay in place as a rollback path.
    if (!config.inMemoryOnly && store.isEmpty()) {
      const target = store;
      let imported = 0;
      target.transaction(() => {
        for (const modelType of types) {
          imported += target.importLegacyNeDBFile(modelType, getDBFilePath(modelType));
        }
      });
      if (imported > 0) {
        consoleLog(`[db] Imported ${imported} docs from legacy NeDB files`);
      }
    }

    // Credentials at rest. Attached after the legacy import, which then gets
    // encrypted with everything else saved before this version.
    if (!config.inMemoryOnly && config.credentialKeys && !credentialGuard) {
      const target = store;
      const { CredentialGuard } = await import('./credential-guard');
      const guard = new CredentialGuard({ get: key => target.getMeta(key), set: (key, value) => target.setMeta(key, value) }, config.credentialKeys);
      await guard.load();
      target.attachGuard(guard);
      credentialGuard = guard;
      credentialStorageChanged = config.onCredentialStorageChange || null;
      let sealed = 0;
      if (target.hasUnsealedCredentials()) {
        await guard.ensureKey();
        sealed = target.sealCredentials();
        if (sealed > 0) {
          consoleLog(`[db] Encrypted the credentials in ${sealed} docs`);
        }
      }
      // Once, and whenever old ciphertext or plaintext was replaced: earlier versions
      // left deleted and overwritten rows (credentials among them) in free pages.
      // Retried at the next launch if it fails (it needs up to twice the file's size
      // in free disk).
      if (sealed > 0 || target.getMeta(COMPACTED_META) !== '1') {
        try {
          target.compact();
          target.setMeta(COMPACTED_META, '1');
        } catch (err) {
          console.warn('[db] Could not compact the database', err);
        }
      }
      // windows ask for the startup state themselves; later changes are announced
      announcedState = guard.state;
      consoleLog(`[db] Credential storage: ${guard.state}`);
    }

    // Repeat init() calls (forceReset, tests) must not stack a second handler.
    if (!ipcHandlerRegistered) {
      ipcHandlerRegistered = true;
      electron.ipcMain.on('db.fn', async (e, fnName, replyChannel, ...args) => {
        try {
          const result = await _callFromWindow(fnName, args);
          e.sender.send(replyChannel, null, result);
        } catch (err) {
          e.sender.send(replyChannel, {
            message: err.message,
            stack: err.stack,
          });
        }
      });
    }

    // NOTE: Only repair the DB if we're not running in memory. Repairing here causes tests to hang indefinitely for some reason.
    // TODO: Figure out why this makes tests hang
    if (!config.inMemoryOnly) {
      await _fixDBShape();
      consoleLog(`[db] Initialized DB at ${getSqliteDBFilePath()}`);
    }

    // This isn't the best place for this but w/e
    // Listen for response deletions and delete corresponding response body files
    if (!changeHooksRegistered) {
      changeHooksRegistered = true;
      database.onChange(async (changes: ChangeBufferEvent[]) => {
        for (const [type, doc] of changes) {
          // TODO(TSCONVERSION) what's returned here is the entire model implementation, not just a model
          // The type definition will be a little confusing
          const m: Record<string, any> | null = models.getModel(doc.type);

          if (!m) {
            continue;
          }

          if (type === 'remove' && typeof m.hookRemove === 'function') {
            try {
              await m.hookRemove(doc, consoleLog);
            } catch (err) {
              consoleLog(`[db] Delete hook failed for ${type} ${doc._id}: ${err.message}`);
            }
          }

          if (type === 'insert' && typeof m.hookInsert === 'function') {
            try {
              await m.hookInsert(doc, consoleLog);
            } catch (err) {
              consoleLog(`[db] Insert hook failed for ${type} ${doc._id}: ${err.message}`);
            }
          }

          if (type === 'update' && typeof m.hookUpdate === 'function') {
            try {
              await m.hookUpdate(doc, consoleLog);
            } catch (err) {
              consoleLog(`[db] Update hook failed for ${type} ${doc._id}: ${err.message}`);
            }
          }
        }
      });
    }

    // (after the hooks: a removed response's body file goes with it)
    if (!config.inMemoryOnly) {
      await _pruneRemovedBySync();
    }

    for (const model of models.all()) {
      // @ts-expect-error -- TSCONVERSION optional type on response
      if (typeof model.hookDatabaseInit === 'function') {
        // @ts-expect-error -- TSCONVERSION optional type on response
        await model.hookDatabaseInit?.(consoleLog);
      }
    }
  },

  initClient: async () => {
    electron.ipcRenderer.on('db.changes', async (_e, changes) => {
      for (const fn of changeListeners) {
        await fn(changes);
      }
    });
    console.log('[db] Initialized DB client');
  },

  insert: async function<T extends BaseModel>(doc: T, fromSync = false, initializeModel = true) {
    if (!store) {
      return _send<T>('insert', ...arguments);
    }
    const docWithDefaults = initializeModel ? await models.initModel<T>(doc.type, doc) : doc;
    await ensureCredentialKey([docWithDefaults]);
    const stored = store.insert(docWithDefaults) as T;
    notifyOfChange('insert', stored, fromSync);
    return stored;
  },

  onChange: (callback: ChangeListener) => {
    changeListeners.push(callback);
  },

  offChange: (callback: ChangeListener) => {
    changeListeners = changeListeners.filter(l => l !== callback);
  },

  // fromSync: it's gone from the files (another branch checked out, a file
  // moved), and may be back. What only this computer has of it (secrets,
  // responses, tokens) is kept a while then, for when it is. The types the
  // files hold, for a sync that doesn't have all that Git Sync does.
  remove: async function<T extends BaseModel>(doc: T, fromSync: boolean | string[] = false) {
    if (!store) {
      return _send<void>('remove', ...arguments);
    }

    const flushId = await database.bufferChanges();

    const s = store;
    const docs = fromSync ? await _syncedPart(doc, Array.isArray(fromSync) ? fromSync : undefined) : await withKeptBeside(await database.withDescendants(doc));
    // (and what a newer version had under it, which would stay for good)
    const unknown = fromSync ? [] : s.findDescendants(doc._id, { rootType: doc.type }).filter(({ type }) => !models.getModel(type));
    // One transaction so a chunked multi-DELETE tree can't be left half-deleted.
    s.transaction(() => s.removeByIds([...docs, ...unknown].map(d => d._id)));

    docs.map(d => notifyOfChange('remove', d, !!fromSync));
    await database.flushChanges(flushId);
  },

  removeWhere: async function<T extends BaseModel>(type: string, query: Query) {
    if (!store) {
      return _send<void>('removeWhere', ...arguments);
    }
    const flushId = await database.bufferChanges();

    const s = store;
    const found: BaseModel[] = [];
    for (const doc of await database.find<T>(type, query)) {
      found.push(...await database.withDescendants(doc));
    }
    const toRemove = await withKeptBeside(found);
    // All matched trees in one transaction so removeWhere is atomic.
    s.transaction(() => s.removeByIds(toRemove.map(d => d._id)));
    toRemove.map(d => notifyOfChange('remove', d, false));

    await database.flushChanges(flushId);
  },

  /** Removes entries without removing their children */
  unsafeRemove: async function<T extends BaseModel>(doc: T, fromSync = false) {
    if (!store) {
      return _send<void>('unsafeRemove', ...arguments);
    }

    store.removeByIds([doc._id]);
    notifyOfChange('remove', doc, fromSync);
  },

  update: async function<T extends BaseModel>(doc: T, fromSync = false) {
    if (!store) {
      return _send<T>('update', ...arguments);
    }

    const docWithDefaults = await models.initModel<T>(doc.type, doc);
    await ensureCredentialKey([docWithDefaults]);
    const stored = store.update(docWithDefaults) as T | null;
    if (!stored) {
      // Don't emit an update event for a doc that no longer exists.
      console.warn(`[db] Skipped update of missing ${doc.type} ${doc._id}`);
      return docWithDefaults;
    }
    notifyOfChange('update', stored, fromSync);
    return stored;
  },

  upsert: async function<T extends BaseModel>(doc: T, fromSync = false) {
    if (!store) {
      return _send<T>('upsert', ...arguments);
    }
    // Atomic INSERT OR REPLACE for the write; we only read existence to pick the
    // event type. A plain get-then-insert races: two concurrent upserts of a new
    // _id both insert and the second throws a PK violation.
    const existed = !!(await database.get<T>(doc.type, doc._id));
    const docWithDefaults = await models.initModel<T>(doc.type, doc);
    await ensureCredentialKey([docWithDefaults]);
    const stored = store.upsert(docWithDefaults) as T;
    notifyOfChange(existed ? 'update' : 'insert', stored, fromSync);
    return stored;
  },

  withAncestors: async function<T extends BaseModel>(doc: T | null, types: string[] = allTypes()) {
    if (!store) {
      return _send<T[]>('withAncestors', ...arguments);
    }

    if (!doc) {
      return [];
    }

    let docsToReturn: T[] = [doc];
    // Guard against parentId cycles (e.g. a request reparented onto itself or a
    // descendant via update_request) - without this the walk recurses forever.
    const seen = new Set<string>([doc._id]);

    async function next(docs: T[]): Promise<T[]> {
      const foundDocs: T[] = [];

      for (const d of docs) {
        for (const type of types) {
          // If the doc is null, we want to search for parentId === null
          const another = await database.get<T>(type, d.parentId);
          if (another && !seen.has(another._id)) {
            seen.add(another._id);
            foundDocs.push(another);
          }
        }
      }

      if (foundDocs.length === 0) {
        // Didn't find anything. We're done
        return docsToReturn;
      }

      // Continue searching for children
      docsToReturn = [
        ...docsToReturn,
        ...foundDocs,
      ];
      return next(foundDocs);
    }

    return next([doc]);
  },

  withDescendants: async function<T extends BaseModel>(doc: T | null, stopType: string | null = null): Promise<BaseModel[]> {
    if (!store) {
      return _send<BaseModel[]>('withDescendants', ...arguments);
    }

    // Null root = "docs with parentId null"; rare, so it keeps the JS walk.
    if (!doc) {
      return _descendantsOfNullParent(stopType);
    }

    const rawDocs = store.findDescendants(doc._id, { stopType, rootType: doc.type });
    return [doc, ...await _initKnown(rawDocs)];
  },
};

// A document as this computer's own database has it
const _initStored = async <T extends BaseModel>(rawDoc: StoreDoc): Promise<T> => {
  if (rawDoc.type === models.workspace.type) {
    await models.workspace.extractClientCertificates(rawDoc as unknown as Workspace);
  }
  return models.initModel<T>(rawDoc.type, rawDoc);
};

// The stored documents this version has a model for. One made by a newer
// version is left where it is, rather than stop whatever it's found among
const _initKnown = async <T extends BaseModel>(rawDocs: StoreDoc[]): Promise<T[]> => {
  const docs: T[] = [];
  for (const rawDoc of rawDocs) {
    if (models.getModel(rawDoc.type)) {
      docs.push(await _initStored<T>(rawDoc));
    }
  }
  return docs;
};

// What's kept under an id that isn't a document's, so that its children don't
// include them: the answers to a request's OAuth 2 token requests
// (get-token.ts), and a collection's security findings
const withKeptBeside = async (docs: BaseModel[]) => {
  const beside: BaseModel[] = [];
  const add = async (type: string, parents: string[]) => {
    for (let start = 0; start < parents.length; start += 500) {
      beside.push(...await database.find(type, { parentId: { $in: parents.slice(start, start + 500) } }));
    }
  };
  const idsOf = (type: string) => docs.filter(doc => doc.type === type).map(({ _id }) => _id);
  await add(models.response.type, idsOf(models.request.type).map(id => `${id}.other`));
  await add(models.securityFinding.type, idsOf(models.workspace.type).map(models.securityFinding.parentIdOf));
  return [...docs, ...beside];
};

// What a window can have the main process's database do (db.fn): the
// functions that forward there (_send), and nothing else of it, init above all
const FORWARDED_NAMES = [
  'all', 'batchModifyDocs', 'bufferChanges', 'bufferChangesIndefinitely', 'changesSince', 'count', 'docUpdate', 'duplicate', 'find',
  'findDescendants', 'findMostRecentlyModified', 'findStamps', 'flushChanges', 'get', 'getMostRecentlyModified', 'getOrCreateChild', 'getWhere',
  'insert', 'remove', 'removeWhere', 'unsafeRemove', 'update', 'upsert', 'withAncestors', 'withDescendants',
] as const;
type Forwarded = typeof FORWARDED_NAMES[number];
const FORWARDED = new Set<string>(FORWARDED_NAMES);

// A window's call, refused unless it's one of those. Not an async function:
// that would take the reply a few ticks longer, past the change broadcast
// (notifyOfChange), whose revalidation drops an action's redirect in the
// window (a new request wouldn't open)
export const _callFromWindow = (fnName: string, args: unknown[]): Promise<unknown> => {
  if (!FORWARDED.has(fnName)) {
    return Promise.reject(new Error(`The database has no ${fnName} for the app's windows`));
  }
  // @ts-expect-error -- mapping unsoundness
  return database[fnName](...args);
};

// Null until init(); the renderer never initializes and proxies over IPC.
let store: SqliteStore | null = null;
// Not on `database`: db.fn calls any property of it on behalf of the renderer.
let credentialGuard: CredentialGuard | null = null;
let credentialStorageChanged: (() => void) | null = null;
let announcedState: GuardState = 'none';
const COMPACTED_META = 'credentials.compacted';

// The keychain is touched lazily, when the first credential is saved.
async function ensureCredentialKey(docs: BaseModel[]) {
  const guard = credentialGuard;
  if (guard && docs.some(doc => guard.needsKey(doc))) {
    await guard.ensureKey();
    // concurrent first saves share one attempt; announce its outcome once
    if (guard.state !== announcedState) {
      announcedState = guard.state;
      credentialStorageChanged?.();
    }
  }
}

// Main process only, and not on `database`, which the renderer can call: a
// consistent copy of the open database, for snapshots
export function snapshotDatabaseTo(file: string) {
  if (!store) {
    throw new Error('The database is not open');
  }
  store.snapshotTo(file);
}

// Main process only. state: none | ready | weak | locked | unavailable (see
// credential-guard.ts); unreadableKeys: saved keys this keychain can't open.
export const credentialStorageStatus = (): { state: GuardState; unreadableKeys: string[] } => ({
  state: credentialGuard?.state ?? 'none',
  unreadableKeys: credentialGuard?.unreadableKeys ?? [],
});
const initializedTypes = new Set<string>();
let ipcHandlerRegistered = false;
let changeHooksRegistered = false;

// ~~~~~~~ //
// HELPERS //
// ~~~~~~~ //
const allTypes = () => Array.from(initializedTypes);

// Legacy BFS for withDescendants(null): roots are docs with parentId null.
async function _descendantsOfNullParent(stopType: string | null): Promise<BaseModel[]> {
  let docsToReturn: BaseModel[] = [];

  async function next(parents: (BaseModel | null)[]): Promise<BaseModel[]> {
    let foundDocs: BaseModel[] = [];

    for (const parent of parents) {
      if (stopType && parent && parent.type === stopType) {
        continue;
      }
      for (const type of allTypes()) {
        foundDocs = [...foundDocs, ...await database.find(type, { parentId: parent ? parent._id : null })];
      }
    }

    if (foundDocs.length === 0) {
      return docsToReturn;
    }

    docsToReturn = [...docsToReturn, ...foundDocs];
    return next(foundDocs);
  }

  return next([null]);
}

function getDataDir() {
  return processEnv['INSOMNIA_DATA_PATH'] || electron.app.getPath('userData');
}

function getSqliteDBFilePath() {
  return fsPath.join(getDataDir(), 'insomnia.sqlite');
}

// Legacy NeDB file path, now read only by the SQLite migration.
function getDBFilePath(modelType: string) {
  // NOTE: Do not EVER change this. EVER!
  return fsPath.join(getDataDir(), `insomnia.${modelType}.db`);
}

// ~~~~~~~~~~~~~~~~ //
// Change Listeners //
// ~~~~~~~~~~~~~~~~ //
let bufferChangesId = 0;
// Outstanding buffer ids; the change buffer drains only when this empties, so
// overlapping buffered ops coalesce instead of stranding each other's events.
const openBuffers = new Set<number>();

export type ChangeBufferEvent<T extends BaseModel = BaseModel> = [
  event: ChangeType,
  doc: T,
  fromSync: boolean
];

let changeBuffer: ChangeBufferEvent[] = [];

type ChangeListener = (changes: ChangeBufferEvent[]) => void;

let changeListeners: ChangeListener[] = [];

async function notifyOfChange<T extends BaseModel>(event: ChangeType, doc: T, fromSync: boolean) {
  const updatedDoc = doc;

  changeBuffer.push([event, updatedDoc, fromSync]);

  // Flush right away if nothing is buffering
  if (openBuffers.size === 0) {
    await database.flushChanges();
  }
}

// ~~~~~~~~~~~~~~~~~~~ //
// DEFAULT MODEL STUFF //
// ~~~~~~~~~~~~~~~~~~~ //

type Patch<T> = Partial<T>;

// ~~~~~~~ //
// Helpers //
// ~~~~~~~ //
async function _send<T>(fnName: Forwarded, ...args: any[]) {
  return new Promise<T>((resolve, reject) => {
    const replyChannel = `db.fn.reply:${uuidv4()}`;
    electron.ipcRenderer.send('db.fn', fnName, replyChannel, ...args);
    electron.ipcRenderer.once(replyChannel, (_e, err, result: T) => {
      if (err) {
        reject(err);
      } else {
        resolve(result);
      }
    });
  });
}

/**
 * Run various database repair scripts
 */
export async function _fixDBShape() {
  console.log('[fix] Running database repairs');
  const workspaces = await database.find<Workspace>(models.workspace.type);
  for (const workspace of workspaces) {
    await _repairBaseEnvironments(workspace);
    await _fixMultipleCookieJars(workspace);
    await _applyApiSpecName(workspace);
  }

  for (const gitRepository of await database.find<GitRepository>(models.gitRepository.type)) {
    await _fixOldGitURIs(gitRepository);
  }
}

// The documents a sync removed that left something behind, by when
const REMOVED_BY_SYNC = 'insomnium.removed-by-sync';
const KEPT_AFTER_SYNC_MS = 30 * 24 * 60 * 60 * 1000;

// The document and those under it that sync has. The rest stay, unseen, noted
// for _pruneRemovedBySync.
async function _syncedPart(doc: BaseModel, types?: string[]) {
  const isSynced = (each: BaseModel) => models.canSync(each) && (!types || types.includes(each.type));
  const synced: BaseModel[] = [];
  const kept = new Set<string>();
  const left = new Set<string>();
  // (parents come before their children)
  for (const each of await database.withDescendants(doc)) {
    if (each._id !== doc._id && (kept.has(each.parentId) || !isSynced(each))) {
      kept.add(each._id);
      if (!kept.has(each.parentId)) {
        left.add(each.parentId);
      }
    } else {
      synced.push(each);
    }
  }
  for (const { _id, type } of synced) {
    if (type === models.workspace.type && await database.count(models.securityFinding.type, { parentId: models.securityFinding.parentIdOf(_id) })) {
      left.add(_id);
    }
  }
  for (const id of left) {
    await models.pluginData.upsertByKey(REMOVED_BY_SYNC, id, String(Date.now()));
  }
  return synced;
}

// Removes what they left, once it's been long enough and they aren't back
export async function _pruneRemovedBySync(now = Date.now()) {
  for (const { key: id, value } of await models.pluginData.all(REMOVED_BY_SYNC)) {
    const isBack = (await Promise.all(allTypes().map(type => database.get(type, id)))).some(Boolean);
    if (!isBack && now - Number(value) < KEPT_AFTER_SYNC_MS) {
      continue;
    }
    if (!isBack) {
      for (const type of allTypes()) {
        await database.removeWhere(type, { parentId: id });
      }
      await database.removeWhere(models.response.type, { parentId: `${id}.other` });
      await models.securityFinding.removeByWorkspaceId(id);
    }
    await models.pluginData.removeByKey(REMOVED_BY_SYNC, id);
  }
}

/**
 * This function ensures that apiSpec exists for each workspace
 * If the filename on the apiSpec is not set or is the default initialized name
 * It will apply the workspace name to it
 */
async function _applyApiSpecName(workspace: Workspace) {
  const apiSpec = await models.apiSpec.getByParentId(workspace._id);
  if (apiSpec === null) {
    return;
  }

  if (!apiSpec.fileName || apiSpec.fileName === models.apiSpec.init().fileName) {
    await models.apiSpec.update(apiSpec, {
      fileName: workspace.name,
    });
  }
}

/**
 * This function repairs workspaces that have multiple base environments. Since a workspace
 * can only have one, this function walks over all base environments, merges the data, and
 * moves all children as well.
 */
async function _repairBaseEnvironments(workspace: Workspace) {
  const baseEnvironments = await database.find<Environment>(models.environment.type, {
    parentId: workspace._id,
  });

  // Nothing to do here
  if (baseEnvironments.length <= 1) {
    return;
  }

  const chosenBase = baseEnvironments[0];

  for (const baseEnvironment of baseEnvironments) {
    if (baseEnvironment._id === chosenBase._id) {
      continue;
    }

    chosenBase.data = Object.assign(baseEnvironment.data, chosenBase.data);
    // and its secret variables, whose values go with it when it's removed
    if (baseEnvironment.secretKeys?.length) {
      chosenBase.secretKeys = [...new Set([...(chosenBase.secretKeys || []), ...baseEnvironment.secretKeys])];
      const [theirs, ours] = await Promise.all([baseEnvironment, chosenBase].map(({ _id }) => models.environmentSecret.getByParentId(_id)));
      await models.environmentSecret.setValues(chosenBase._id, { ...theirs?.values, ...ours?.values });
    }
    const subEnvironments = await database.find<Environment>(models.environment.type, {
      parentId: baseEnvironment._id,
    });

    for (const subEnvironment of subEnvironments) {
      await database.docUpdate(subEnvironment, {
        parentId: chosenBase._id,
      });
    }

    // Remove unnecessary base env
    await database.remove(baseEnvironment);
  }

  // Update remaining base env
  await database.update(chosenBase);
  console.log(`[fix] Merged ${baseEnvironments.length} base environments under ${workspace.name}`);
}

/**
 * This function repairs workspaces that have multiple cookie jars. Since a workspace
 * can only have one, this function walks over all jars and merges them and their cookies
 * together.
 */
async function _fixMultipleCookieJars(workspace: Workspace) {
  const cookieJars = await database.find<CookieJar>(models.cookieJar.type, {
    parentId: workspace._id,
  });

  // Nothing to do here
  if (cookieJars.length <= 1) {
    return;
  }

  const chosenJar = cookieJars[0];

  for (const cookieJar of cookieJars) {
    if (cookieJar._id === chosenJar._id) {
      continue;
    }

    for (const cookie of cookieJar.cookies) {
      if (chosenJar.cookies.find(c => c.id === cookie.id)) {
        continue;
      }

      chosenJar.cookies.push(cookie);
    }

    // Remove unnecessary jar
    await database.remove(cookieJar);
  }

  // Update remaining jar
  await database.update(chosenJar);
  console.log(`[fix] Merged ${cookieJars.length} cookie jars under ${workspace.name}`);
}

// Append .git to old git URIs to mimic previous isomorphic-git behaviour
async function _fixOldGitURIs(doc: GitRepository) {
  if (!doc.uriNeedsMigration) {
    return;
  }

  if (!doc.uri.endsWith('.git')) {
    doc.uri += '.git';
  }

  doc.uriNeedsMigration = false;
  await database.update(doc);
  console.log(`[fix] Fixed git URI for ${doc._id}`);
}
