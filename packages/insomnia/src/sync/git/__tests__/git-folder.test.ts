import { afterEach, beforeEach, expect, it } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { removeGitRepository } from '../git-folder';

let dir: string;
const before = process.env.INSOMNIA_DATA_PATH;

beforeEach(async () => {
  await globalBeforeEach();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-git-folder-'));
  process.env.INSOMNIA_DATA_PATH = dir;
});
afterEach(() => {
  if (before === undefined) {
    delete process.env.INSOMNIA_DATA_PATH;
  } else {
    process.env.INSOMNIA_DATA_PATH = before;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

it("removes a repository and its folder once no collection uses it, and nothing that isn't one", async () => {
  const repository = await models.gitRepository.create({ uri: '' });
  const folder = path.join(dir, 'version-control/git', repository._id);
  fs.mkdirSync(folder, { recursive: true });
  const meta = await models.workspaceMeta.create({ parentId: 'wrk_1', gitRepositoryId: repository._id });

  await removeGitRepository(repository._id);
  expect(fs.existsSync(folder)).toBe(true);

  await models.workspaceMeta.update(meta, { gitRepositoryId: null });
  await removeGitRepository(repository._id);
  expect(fs.existsSync(folder)).toBe(false);
  expect(await models.gitRepository.getById(repository._id)).toBeNull();

  await removeGitRepository('../..');
  expect(fs.existsSync(dir)).toBe(true);
});
