// Whether a refusal of another user is one: that user was signed in when it
// came. It's the access matrix's answer to that, over one request and one user:
// the user's check request answers them before and after, and not a signed out
// caller, and the request went with the login the check had.
import { proofOf } from '../common/access-matrix';
import type { RefusalProof } from '../common/security-tests';
import { testUserOf } from '../common/test-users';
import * as models from '../models';
import type { Environment } from '../models/environment';
import type { Request } from '../models/request';
import { type MatrixUser, matrixUsers, runAccessMatrix } from './access-matrix-run';
import type { TestScope } from './test-send';

/** The user to prove signed in, when its environment has a check request for that */
export const provableUser = (environment?: Environment | null): MatrixUser | undefined =>
  environment ? matrixUsers([environment]).find(({ checkRequestId }) => checkRequestId) : undefined;

/** The requests that show the users of these environments are signed in, which a run may send too */
export const checkRequestsOf = async (environmentIds: (string | null | undefined)[]): Promise<string[]> => {
  const environments = await Promise.all(environmentIds.filter((id): id is string => Boolean(id)).map(id => models.environment.getById(id)));
  return [...new Set(environments.flatMap(environment => testUserOf(environment)?.checkRequestId || []))];
};

export interface ProveOptions extends TestScope {
  pause?: number;
  // the environment the request is the first user's in
  firstEnvironmentId: string;
}

export async function proveRefusal(request: Request, workspaceId: string, user: MatrixUser, { firstEnvironmentId, ...options }: ProveOptions): Promise<RefusalProof> {
  let requests = 0;
  // (what's expected of whom is the matrix's own business)
  const { access: _access, ...asked } = request;
  const { cells: [[cell]], facts, stopped } = await runAccessMatrix({
    ...options,
    workspaceId,
    requests: [{ request: asked as Request, folders: [] }],
    users: [user],
    compareWith: [firstEnvironmentId],
    onProgress: ({ sent }) => {
      requests = sent;
    },
  });
  return cell.outcome === 'refused' && !stopped
    ? { proved: true, note: proofOf(facts, facts.columns[0]).note, requests }
    : { proved: false, note: cell.note, requests };
}
