import { beforeEach, describe, expect, it } from '@jest/globals';
import { renderHook, waitFor } from '@testing-library/react';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { secretValuesOf } from '../../../common/environment-secrets';
import * as models from '../../../models';
import type { Environment } from '../../../models/environment';
import { readFolder, saveEnvironmentInfo, saveFolderInfo, useEnvironmentInfo } from '../use-environment-info';

describe('useEnvironmentInfo()', () => {
  let base: Environment;
  let workspaceId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    base = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(base, { data: { host: 'before' } });
  });

  it('waits for a save that is still running, so an editor opened at once starts from it', async () => {
    const saving = saveEnvironmentInfo(base._id, { object: { host: 'after' }, propertyOrder: null });
    const seen: unknown[] = [];
    renderHook(() => {
      const info = useEnvironmentInfo(base._id);
      seen.push(info?.object);
    });
    await saving;
    await waitFor(() => expect(seen.at(-1)).toEqual({ host: 'after' }));
    expect(seen).not.toContainEqual({ host: 'before' });
  });

  it('gives the secret values saved with it', async () => {
    saveEnvironmentInfo(base._id, { object: { token: '' }, propertyOrder: null, secretKeys: ['token'], secrets: { token: 'example' } });
    const { result } = renderHook(() => useEnvironmentInfo(base._id));
    await waitFor(() => expect(result.current).toEqual(expect.objectContaining({ object: { token: '' }, secretKeys: ['token'], secrets: { token: 'example' } })));
  });

  it('reads an environment again when it is shown again', async () => {
    const other = await models.environment.create({ parentId: base._id, data: { host: 'other' } });
    const { result, rerender } = renderHook(({ id }) => useEnvironmentInfo(id), { initialProps: { id: base._id } });
    await waitFor(() => expect(result.current?.object).toEqual({ host: 'before' }));
    saveEnvironmentInfo(base._id, { object: { host: 'after' }, propertyOrder: null });
    rerender({ id: other._id });
    expect(result.current).toBeNull();
    rerender({ id: base._id });
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current?.object).toEqual({ host: 'after' }));
  });

  it('keeps the last of two saves, and only names secrets once there are some', async () => {
    saveEnvironmentInfo(base._id, { object: { host: 'first' }, propertyOrder: null, secretKeys: [], secrets: {} });
    await saveEnvironmentInfo(base._id, { object: { host: 'second' }, propertyOrder: null, secretKeys: [], secrets: {} });
    const saved = await models.environment.getById(base._id);
    expect(saved?.data).toEqual({ host: 'second' });
    expect(saved?.secretKeys).toBeUndefined();

    await saveEnvironmentInfo(base._id, { object: { token: '' }, propertyOrder: null, secretKeys: ['token'], secrets: { token: 'example' } });
    await saveEnvironmentInfo(base._id, { object: {}, propertyOrder: null, secretKeys: [], secrets: {} });
    expect((await models.environment.getById(base._id))?.secretKeys).toEqual([]);
    expect(await secretValuesOf(base._id)).toEqual({});
  });

  it("doesn't bring back an environment deleted meanwhile", async () => {
    const other = await models.environment.create({ parentId: base._id });
    await models.environment.remove(other);
    await saveEnvironmentInfo(other._id, { object: { host: 'late' }, propertyOrder: null });
    expect(await models.environment.getById(other._id)).toBeFalsy();
  });

  it("reads a folder's overrides after a save that is still running, and keeps the rest of the folder", async () => {
    const folder = await models.requestGroup.create({ parentId: workspaceId, name: 'Orders' });
    await models.requestGroup.update(folder, { name: 'Renamed' });
    saveFolderInfo(folder, { object: { host: 'after' }, propertyOrder: null });
    expect(await readFolder(folder._id)).toEqual(expect.objectContaining({ name: 'Renamed', environment: { host: 'after' } }));
  });
});
