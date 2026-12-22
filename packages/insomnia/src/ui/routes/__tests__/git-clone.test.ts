import { expect, it, jest } from '@jest/globals';
import type { ActionFunctionArgs } from 'react-router-dom';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { type ChangeBufferEvent, database } from '../../../common/database';
import * as models from '../../../models';
import { DEFAULT_PROJECT_ID } from '../../../models/project';
import { cloneGitRepoAction } from '../git-actions';

jest.mock('../../../sync/git/shallow-clone', () => ({
  shallowClone: async ({ fsClient }: any) => {
    await fsClient.promises.mkdir('.insomnium/Workspace', { recursive: true });
    await fsClient.promises.writeFile('.insomnium/Workspace/wrk_9.yml', '<<<<<<< HEAD\nname: a\n=======\nname: b\n');
  },
}));

it("says which file of a repository can't be read, and leaves the window up to date", async () => {
  await globalBeforeEach();
  await models.project.create({ _id: DEFAULT_PROJECT_ID, name: 'Project' });
  const formData = new FormData();
  Object.entries({ uri: 'https://git.example.invalid/acme/api.git', authorName: 'Kim', authorEmail: 'kim@example.com', token: 't', username: 'kim' })
    .forEach(([name, value]) => formData.set(name, value));
  const result = await cloneGitRepoAction({
    request: { formData: async () => formData },
    params: { organizationId: 'org_1', projectId: DEFAULT_PROJECT_ID },
  } as unknown as ActionFunctionArgs);
  expect(result).toEqual({ errors: [expect.stringContaining('.insomnium/Workspace/wrk_9.yml')] });

  // changes are told again, rather than held back for the clone
  const heard: ChangeBufferEvent[] = [];
  const listen = (changes: ChangeBufferEvent[]) => {
    heard.push(...changes);
  };
  database.onChange(listen);
  await models.workspace.create({ _id: 'wrk_1', parentId: DEFAULT_PROJECT_ID });
  database.offChange(listen);
  expect(heard.some(([, doc]) => doc._id === 'wrk_1')).toBe(true);
});
