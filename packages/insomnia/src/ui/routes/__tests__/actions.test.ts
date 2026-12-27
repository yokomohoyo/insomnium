import { beforeEach, describe, expect, it } from '@jest/globals';
import type { ActionFunctionArgs } from 'react-router-dom';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { updateTestAction, updateWorkspaceAction } from '../actions';

const rename = (workspaceId: string, name: string) => updateWorkspaceAction({
  // what the action reads of the request
  request: { json: async () => ({ workspaceId, name }) },
  params: {},
} as unknown as ActionFunctionArgs);

describe('updateWorkspaceAction', () => {
  beforeEach(globalBeforeEach);

  it("renames a design document and its spec's file", async () => {
    const { _id } = await models.workspace.create({ name: 'Pets', scope: 'design' });
    await models.apiSpec.getOrCreateForParentId(_id);
    await rename(_id, 'Pet Store');
    expect((await models.workspace.getById(_id))?.name).toBe('Pet Store');
    expect((await models.apiSpec.getByParentId(_id))?.fileName).toBe('Pet Store');
  });

  it('renames a design document made without its spec, and gives it one', async () => {
    const { _id } = await models.workspace.create({ name: 'Pets', scope: 'design' });
    expect(await models.apiSpec.getByParentId(_id)).toBeNull();
    await rename(_id, 'Pet Store');
    expect((await models.workspace.getById(_id))?.name).toBe('Pet Store');
    expect((await models.apiSpec.getByParentId(_id))?.fileName).toBe('Pet Store');
  });

  it("doesn't give a collection a spec", async () => {
    const { _id } = await models.workspace.create({ name: 'Pets', scope: 'collection' });
    await rename(_id, 'Pet Store');
    expect(await models.apiSpec.getByParentId(_id)).toBeNull();
  });

  it("changes only the field of a test that's given", async () => {
    const test = await models.unitTest.create({ parentId: 'uts_1', name: 'Old', code: 'let a;', requestId: 'req_1' });
    const formData = new FormData();
    formData.append('name', 'New');
    await updateTestAction({ request: { formData: async () => formData }, params: { testId: test._id } } as unknown as ActionFunctionArgs);
    expect((await models.unitTest.all()).find(({ _id }) => _id === test._id)).toMatchObject({ name: 'New', code: 'let a;', requestId: 'req_1' });
  });
});
