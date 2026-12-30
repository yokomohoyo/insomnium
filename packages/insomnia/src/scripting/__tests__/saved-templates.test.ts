import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { unmarked } from '../../templating/literal';
import { findSavedTemplates, makeSavedTemplatesText } from '../saved-templates';

describe('values scripts saved before their templates were marked', () => {
  let workspaceId: string;
  const environmentWith = async (data: Record<string, any>) =>
    models.environment.update(await models.environment.getOrCreateForParentId(workspaceId), { data });
  const script = (afterResponseScript: string, parentId = workspaceId) => models.request.create({ parentId, afterResponseScript });

  beforeEach(async () => {
    await globalBeforeEach();
    const project = await models.project.create({ name: 'Work' });
    workspaceId = (await models.workspace.create({ name: 'Pets', parentId: project._id }))._id;
  });

  it('are found by the script that sets them, in a folder too, and made text', async () => {
    const folder = await models.requestGroup.create({ parentId: workspaceId });
    await script("insomnia.environment.set('token', insomnia.response.json().token);", folder._id);
    const { _id } = await environmentWith({ token: 'a {{ host }} {% now %}', host: '{{ base }}/x' });
    const found = await findSavedTemplates();
    expect(found).toMatchObject([{ key: 'token', parentName: 'Pets', templates: ['{{ host }}', '{% now %}'] }]);

    await makeSavedTemplatesText(found);
    const { data } = (await models.environment.getById(_id))!;
    expect(data.host).toBe('{{ base }}/x');
    expect(data.token).not.toBe('a {{ host }} {% now %}');
    expect(unmarked(data.token)).toBe('a {{ host }} {% now %}');
    expect(await findSavedTemplates()).toEqual([]);
  });

  it("aren't those with a template from a script, without one, or that no script sets", async () => {
    await script("pm.environment.set('url', '{{host}}/users'); pm.environment.set(\"plain\", 1); pm.variables.set('mine', 2);");
    await environmentWith({ url: '{{host}}/users', plain: 'text', mine: '{{ host }}', other: '{{ host }}' });
    expect(await findSavedTemplates()).toEqual([]);
  });

  it('are left alone when they changed since', async () => {
    await script("pm.collectionVariables.set('token', pm.response.text());");
    const environment = await environmentWith({ token: '{{ a }}' });
    const found = await findSavedTemplates();
    await models.environment.update(environment, { data: { token: '{{ b }}' } });
    await makeSavedTemplatesText(found);
    expect((await models.environment.getById(environment._id))!.data).toEqual({ token: '{{ b }}' });
  });

  it("don't show a secret variable's text", async () => {
    await script("pm.environment.set('token', pm.response.text());");
    const environment = await environmentWith({ token: '' });
    await models.environment.update(environment, { secretKeys: ['token'] });
    await models.environmentSecret.setValues(environment._id, { token: 'abc {{ a }}' });
    expect(await findSavedTemplates()).toMatchObject([{ key: 'token', templates: [] }]);
  });
});
