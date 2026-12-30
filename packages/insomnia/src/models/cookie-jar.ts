import { database as db } from '../common/database';
import { isTestUserOf, testUserOf } from '../common/test-users';
import type { Environment } from './environment';
import type { BaseModel } from './index';
import * as models from './index';

export const name = 'Cookie Jar';

export const type = 'CookieJar';

export const prefix = 'jar';

export const canDuplicate = true;

export const canSync = false;

export const optionalKeys = ['testUserRole'];

export interface Cookie {
  id: string;
  key: string;
  value: string;
  expires: Date | string | number | null;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  extensions?: any[];
  creation?: Date;
  creationIndex?: number;
  hostOnly?: boolean;
  pathIsDefault?: boolean;
  lastAccessed?: Date;
}

export interface BaseCookieJar {
  name: string;
  cookies: Cookie[];
  // a test user's jar: the role its environment had when it was made (getForTestUser)
  testUserRole?: string;
}

export type CookieJar = BaseModel & BaseCookieJar;

export const isCookieJar = (model: Pick<BaseModel, 'type'>): model is CookieJar => (
  model.type === type
);

export function init() {
  return {
    name: 'Default Jar',
    cookies: [],
  };
}

export function migrate(doc: CookieJar) {
  try {
    doc = migrateCookieId(doc);
    return doc;
  } catch (e) {
    console.log('[db] Error during cookie jar migration', e);
    throw e;
  }
}

export async function create(patch: Partial<CookieJar>) {
  if (!patch.parentId) {
    throw new Error(`New CookieJar missing \`parentId\`: ${JSON.stringify(patch)}`);
  }

  return db.docCreate<CookieJar>(type, patch);
}

export async function getOrCreateForParentId(parentId: string) {
  // Deterministic ID. It helps reduce sync complexity since we won't have to
  // de-duplicate environments. parentId is already unique, so no hash is
  // needed -- this matches how models/environment.ts derives its base env ID.
  return db.getOrCreateChild<CookieJar>(type, parentId, { _id: `${prefix}_${parentId}` });
}

/**
 * The jar that what's sent with this environment uses: a test user's own
 * (common/test-users.ts), or else the collection's. One function decides, for
 * every kind of send, the cookie tag and the cookies shown.
 */
export async function getForSending(workspaceId: string, environmentId?: string | null) {
  if (environmentId && await isTestUserOf(workspaceId, environmentId)) {
    return getForTestUser(environmentId);
  }
  // unmarked by a sync or a pull: marked again, it's another user
  const environment = environmentId ? await db.get<Environment>(models.environment.type, environmentId) : null;
  if (environment && !testUserOf(environment) && await db.count(type, { parentId: environment._id })) {
    await db.removeWhere<CookieJar>(type, { parentId: environment._id });
  }
  return getOrCreateForParentId(workspaceId);
}

/**
 * A test user's own jar. One for another role than its environment has now is
 * replaced, however the role was changed (a sync or a pull writes it without
 * models.environment): another role is another user. Throws when it's no longer one.
 */
export async function getForTestUser(environmentId: string): Promise<CookieJar> {
  const roleNow = async () => {
    const user = testUserOf(await db.get<Environment>(models.environment.type, environmentId));
    if (!user) {
      throw new Error("The test user's environment was deleted, or is no longer marked as one");
    }
    return user.role;
  };
  for (;;) {
    const testUserRole = await roleNow();
    const jar = await db.getOrCreateChild<CookieJar>(type, environmentId, { _id: `${prefix}_${environmentId}` }, { testUserRole }, true);
    // (it may have changed since it was read)
    if (await roleNow() === testUserRole) {
      return jar;
    }
  }
}

export async function all() {
  return db.all<BaseModel>(type);
}

export async function getById(id: string): Promise<CookieJar | null> {
  return db.get(type, id);
}

export async function update(cookieJar: CookieJar, patch: Partial<CookieJar> = {}) {
  return db.docUpdate(cookieJar, patch);
}

/** Ensure every cookie has an ID property */
function migrateCookieId(cookieJar: CookieJar) {
  for (const cookie of cookieJar.cookies) {
    if (!cookie.id) {
      cookie.id = Math.random().toString().replace('0.', '');
    }
  }

  return cookieJar;
}
