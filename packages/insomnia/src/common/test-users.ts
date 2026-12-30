// A test user is a sub environment marked as one: what it sends goes with its
// own cookies and tokens, so that a request can be sent as one user and then
// another without signing in again. An unmarked environment is as it always was.
import crypto from 'node:crypto';

import * as models from '../models';
import type { Environment } from '../models/environment';

// (a type, as an interface can't be a route action's JSON)
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type TestUser = {
  // what the user is to the API: Admin, Customer
  role: string;
  // the request that signs the user in, and one that only works signed in
  signInRequestId?: string;
  checkRequestId?: string;
};

const textOf = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** The environment's mark, or null for none. It may be from a file, so anything malformed is none. */
export const testUserOf = (environment?: Pick<Environment, 'testUser'> | null): TestUser | null => {
  const mark: Record<string, unknown> | undefined = environment?.testUser as any;
  const role = mark && typeof mark === 'object' ? textOf(mark.role) : undefined;
  if (!mark || !role) {
    return null;
  }
  const signInRequestId = textOf(mark.signInRequestId);
  const checkRequestId = textOf(mark.checkRequestId);
  return { role, ...(signInRequestId ? { signInRequestId } : {}), ...(checkRequestId ? { checkRequestId } : {}) };
};

/** The collection's test users, in the order its environments are in */
export const listTestUsers = async (workspaceId: string): Promise<Environment[]> => {
  const bases = await models.environment.findByParentId(workspaceId);
  const children = await Promise.all(bases.map(({ _id }) => models.environment.findByParentId(_id)));
  return children.flat().filter(environment => testUserOf(environment));
};

/**
 * Whether what's sent with an environment goes as a test user: it's a marked
 * sub environment, of this collection. (A mark put on a base environment, or a
 * project's, by a file is none.)
 */
export const isTestUserOf = async (workspaceId: string, environmentId?: string | null): Promise<boolean> => {
  const environment = environmentId ? await models.environment.getById(environmentId) : null;
  if (!environment || !testUserOf(environment)) {
    return false;
  }
  return (await models.environment.getById(environment.parentId))?.parentId === workspaceId;
};

/**
 * Who a test user is, for what's kept of its sign-in (tokens, the sign-in
 * window's session): its environment, its role, and its cookie jar, which is
 * another once the role changed or the mark went. An environment that's marked
 * anew is another user, and signs in anew. Clearing the cookies keeps the jar.
 */
export const testUserIdentity = async (environmentId: string) => {
  const { testUserRole, created } = await models.cookieJar.getForTestUser(environmentId);
  return `${environmentId}_${crypto.createHash('sha256').update(JSON.stringify([testUserRole, created])).digest('hex').slice(0, 16)}`;
};

/**
 * For a run as a test user: whether each request rendered for it is still that
 * user's. An environment that's deleted or unmarked on the way must not leave
 * the rest of the run going out with the collection's values and cookies.
 */
export const testUserGuard = async (workspaceId: string, environmentId?: string | null) => {
  const started = await isTestUserOf(workspaceId, environmentId);
  return (rendered: { testEnvironmentId?: string }) => {
    if (started && rendered.testEnvironmentId !== environmentId) {
      throw new Error("Not sent: the test user's environment was deleted, or is no longer marked as one");
    }
  };
};
