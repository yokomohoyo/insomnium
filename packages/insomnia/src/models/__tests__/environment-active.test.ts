import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';

describe('removing an environment', () => {
  beforeEach(globalBeforeEach);

  it('leaves the base one active where it was the active one, and other collections alone', async () => {
    const [pets, shop] = [await models.workspace.create({ name: 'Pets' }), await models.workspace.create({ name: 'Shop' })];
    const base = await models.environment.getOrCreateForParentId(pets._id);
    const staging = await models.environment.create({ parentId: base._id, name: 'Staging' });
    await models.workspaceMeta.getOrCreateByParentId(pets._id, { activeEnvironmentId: staging._id });
    await models.workspaceMeta.getOrCreateByParentId(shop._id, { activeEnvironmentId: 'env_other' });

    await models.environment.remove(staging);

    expect((await models.workspaceMeta.getByParentId(pets._id))?.activeEnvironmentId).toBeNull();
    expect((await models.workspaceMeta.getByParentId(shop._id))?.activeEnvironmentId).toBe('env_other');
  });
});
