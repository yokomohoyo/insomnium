import { database as db } from '../common/database';
import { nextMillisecond } from '../common/misc';
import { type TestUser, testUserOf } from '../common/test-users';
import type { CookieJar } from './cookie-jar';
import type { BaseModel } from './index';
import * as models from './index';

export const name = 'Environment';
export const type = 'Environment';
export const prefix = 'env';
export const canDuplicate = true;
export const canSync = true;

// left out of a document that hasn't one, so adding it isn't a change to sync
export const optionalKeys = ['secretKeys', 'testUser'];

export interface BaseEnvironment {
  name: string;
  data: Record<string, any>;
  dataPropertyOrder: Record<string, any> | null;
  color: string | null;
  metaSortKey: number;
  // For sync control
  isPrivate: boolean;
  // the variables whose values are secret: kept on this computer, encrypted,
  // and not synced or exported (common/environment-secrets.ts)
  secretKeys?: string[];
  // marks it as a test user, with cookies and tokens of its own: read with
  // testUserOf (common/test-users.ts), as a file can hold anything here
  testUser?: TestUser;
}

export type Environment = BaseModel & BaseEnvironment;

export const isEnvironment = (model: Pick<BaseModel, 'type'>): model is Environment => (
  model.type === type
);

export function init() {
  return {
    name: 'New Environment',
    data: {},
    dataPropertyOrder: null,
    color: null,
    isPrivate: false,
    metaSortKey: Date.now(),
  };
}

export function migrate(doc: Environment) {
  // unmarked: without the key, not with an empty one, so that it's as an
  // environment that never was a test user to sync, exports and Git
  if ('testUser' in doc && (doc.testUser === null || doc.testUser === undefined)) {
    delete doc.testUser;
  }
  return doc;
}

export function create(patch: Partial<Environment> = {}) {
  if (!patch.parentId) {
    throw new Error(`New Environment missing \`parentId\`: ${JSON.stringify(patch)}`);
  }

  return db.docCreate<Environment>(type, patch);
}

// (testUser: null in the patch unmarks it: undefined is lost on its way through
// a route's action)
export async function update(environment: Environment, patch: Partial<Omit<Environment, 'testUser'>> & { testUser?: TestUser | null }) {
  const before = 'testUser' in patch ? testUserOf(await getById(environment._id)) : null;
  const updated = await db.docUpdate(environment, patch as Partial<Environment>);
  // no longer that user: its cookies aren't for whoever the environment is next
  if (before && before.role !== testUserOf(updated)?.role) {
    await db.removeWhere<CookieJar>(models.cookieJar.type, { parentId: environment._id });
    // the next user's jar is younger than all this one had, which is how what
    // it signed in to is told from theirs (testUserIdentity)
    await nextMillisecond();
  }
  return updated;
}

// a copied collection's test users sign in with the copy's requests
export const remapIds = (doc: Environment, ids: (id: string) => string | undefined): Partial<Environment> | undefined => {
  const user = testUserOf(doc);
  const signInRequestId = user?.signInRequestId && ids(user.signInRequestId);
  const checkRequestId = user?.checkRequestId && ids(user.checkRequestId);
  return user && (signInRequestId || checkRequestId)
    ? { testUser: { ...user, ...(signInRequestId ? { signInRequestId } : {}), ...(checkRequestId ? { checkRequestId } : {}) } }
    : undefined;
};

export function findByParentId(parentId: string) {
  return db.find<Environment>(
    type,
    {
      parentId,
    },
    {
      metaSortKey: 1,
    },
  );
}

export async function getOrCreateForParentId(parentId: string) {
  // Deterministic base env ID (derived from parentId) so sync converges without
  // de-duplicating. parentId is already unique, so no hash is needed.
  const baseId = `${prefix}_${parentId}`;
  const environments = await db.find<Environment>(type, {
    parentId,
  });

  if (!environments.length) {
    try {
      return await create({ parentId, name: 'Base Environment', _id: baseId });
    } catch (err) {
      // A concurrent caller may have inserted it first (duplicate PK on the
      // deterministic _id); the row that won the race is the base env we want.
      const existing = await getById(baseId);
      if (existing) {
        return existing;
      }
      throw err;
    }
  }

  return environments[environments.length - 1];
}

export function getById(id: string): Promise<Environment | null> {
  return db.get(type, id);
}

export function getByParentId(parentId: string): Promise<Environment | null> {
  return db.getWhere<Environment>(type, { parentId });
}

export async function duplicate(environment: Environment) {
  const name = `${environment.name} (Copy)`;
  // Get sort key of next environment
  const q = {
    metaSortKey: {
      $gt: environment.metaSortKey,
    },
  };
  // @ts-expect-error -- TSCONVERSION appears to be a genuine error
  const [nextEnvironment] = await db.find<Environment>(type, q, { metaSortKey: 1 });
  const nextSortKey = nextEnvironment ? nextEnvironment.metaSortKey : environment.metaSortKey + 100;
  // Calculate new sort key
  const metaSortKey = (environment.metaSortKey + nextSortKey) / 2;
  return db.duplicate(environment, {
    name,
    metaSortKey,
  });
}

export async function remove(environment: Environment) {
  await db.remove(environment);
  // no longer the active one: what's sent and shown is the base environment's
  for (const meta of await models.workspaceMeta.findByActiveEnvironmentId(environment._id)) {
    await models.workspaceMeta.update(meta, { activeEnvironmentId: null });
  }
}

export function all() {
  return db.all<Environment>(type);
}
