import { env as processEnv } from 'node:process';

import fs from 'fs';
import path from 'path';

import * as models from '../../models';

const gitFolder = (gitRepositoryId: string) => path.join(
  processEnv['INSOMNIA_DATA_PATH'] || window.app.getPath('userData'),
  `version-control/git/${gitRepositoryId}`,
);

/** Removes a repository no collection is linked to any more, with its copy of the history */
export async function removeGitRepository(gitRepositoryId: string) {
  // (one that isn't an id could be another folder's path)
  if (!/^git_[\w-]+$/.test(gitRepositoryId) || await models.workspaceMeta.getByGitRepositoryId(gitRepositoryId)) {
    return;
  }
  const repository = await models.gitRepository.getById(gitRepositoryId);
  if (repository) {
    await models.gitRepository.remove(repository);
  }
  await fs.promises.rm(gitFolder(gitRepositoryId), { recursive: true, force: true })
    .catch(err => console.warn('[git] Could not remove the repository folder', err));
}
