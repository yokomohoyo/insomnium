import { z } from 'zod';

import * as models from '../../../models';
import { foreignEnvironment } from './util';

export const OF_ENVIRONMENT = z.string().optional().describe("Whose cookies: a test user's environment has its own, and any other the workspace's. The active environment when left out.");

/** The jar a send with the environment would use, and whose it is when it's a test user's */
export async function jarFor(workspaceId: string, environmentId?: string) {
  const foreign = await foreignEnvironment(workspaceId, environmentId);
  if (foreign) {
    return { error: foreign };
  }
  const id = environmentId ?? (await models.workspaceMeta.getByParentId(workspaceId))?.activeEnvironmentId;
  const jar = await models.cookieJar.getForSending(workspaceId, id);
  const user = jar.parentId === workspaceId ? null : await models.environment.getById(jar.parentId);
  return { jar, owner: user ? { testUser: user.name, environmentId: user._id } : {} as { testUser?: string; environmentId?: string } };
}
