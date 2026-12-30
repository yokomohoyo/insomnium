import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { database as db } from '../../common/database';
import * as models from '../index';
import { WorkspaceScopeKeys } from '../workspace';

describe('migrate()', () => {
  beforeEach(globalBeforeEach);

  it('takes the client certificates out of a workspace an old version stored', async () => {
    const workspace = await models.workspace.create({ name: 'My Workspace' });
    const certificates = [{ key: 'key', passphrase: 'mypass' }, { disabled: true, cert: 'cert' }];
    // (as it is in the database, before anything reads it)
    await db.insert({ ...workspace, _id: 'wrk_old', certificates }, false, false);

    expect(await models.workspace.getById('wrk_old')).not.toHaveProperty('certificates');
    const kept = { parentId: 'wrk_old', host: '', disabled: false, isPrivate: false, pfx: null };
    const certs = await models.clientCertificate.findByParentId('wrk_old');
    expect(certs).toHaveLength(2);
    expect(certs).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...kept, cert: null, key: 'key', passphrase: 'mypass' }),
      expect.objectContaining({ ...kept, cert: 'cert', key: null, passphrase: null }),
    ]));
  });

  it("doesn't take client certificates from a document that comes from elsewhere", async () => {
    const workspace = await models.workspace.create({ name: 'My Workspace', certificates: [{ host: '*', cert: 'cert' }] });
    await db.upsert({ ...workspace, certificates: [{ host: '*', cert: 'cert' }] });

    expect(await models.workspace.getById(workspace._id)).not.toHaveProperty('certificates');
    expect(await models.clientCertificate.all()).toEqual([]);
  });

  it('translates the scope correctly', async () => {
    const specW = await models.workspace.create({
      // @ts-expect-error intentionally incorrect - old scope type
      scope: 'spec',
    });
    const debugW = await models.workspace.create({
      // @ts-expect-error intentionally incorrect - old scope type
      scope: 'debug',
    });
    const nullW = await models.workspace.create({
      // @ts-expect-error intentionally incorrect - old scope type
      scope: null,
    });
    const somethingElseW = await models.workspace.create({
      // @ts-expect-error intentionally incorrect - old scope type
      scope: 'something',
    });
    const designW = await models.workspace.create({
      scope: WorkspaceScopeKeys.design,
    });
    const collectionW = await models.workspace.create({
      scope: WorkspaceScopeKeys.collection,
    });
    await models.workspace.migrate(specW);
    await models.workspace.migrate(debugW);
    await models.workspace.migrate(nullW);
    await models.workspace.migrate(somethingElseW);
    expect(specW.scope).toBe(WorkspaceScopeKeys.design);
    expect(debugW.scope).toBe(WorkspaceScopeKeys.collection);
    expect(nullW.scope).toBe(WorkspaceScopeKeys.collection);
    expect(somethingElseW.scope).toBe(WorkspaceScopeKeys.collection);
    expect(designW.scope).toBe(WorkspaceScopeKeys.design);
    expect(collectionW.scope).toBe(WorkspaceScopeKeys.collection);
  });
});

describe('remove()', () => {
  beforeEach(globalBeforeEach);

  const withRepository = async (gitRepositoryId: string) => {
    const workspace = await models.workspace.create({ name: 'Pets' });
    await models.workspaceMeta.getOrCreateByParentId(workspace._id, { gitRepositoryId });
    return workspace;
  };

  it('removes its git repository, and the sign-in saved with it', async () => {
    const repository = await models.gitRepository.create({ uri: 'https://example.com/pets.git', credentials: { username: 'kim', password: 'token' } });
    await models.workspace.remove(await withRepository(repository._id));
    expect(await models.gitRepository.getById(repository._id)).toBeNull();
  });

  it('keeps a git repository another workspace still uses', async () => {
    const repository = await models.gitRepository.create({ uri: 'https://example.com/pets.git' });
    await withRepository(repository._id);
    await models.workspace.remove(await withRepository(repository._id));
    expect(await models.gitRepository.getById(repository._id)).not.toBeNull();
  });

  it("removes a project's git repositories with it, except one another project uses", async () => {
    const project = await models.project.create({ name: 'Leaving' });
    const own = await models.gitRepository.create({ uri: 'https://example.com/own.git', credentials: { username: 'kim', password: 'token' } });
    const shared = await models.gitRepository.create({ uri: 'https://example.com/shared.git' });
    for (const repository of [own, shared]) {
      const workspace = await models.workspace.create({ name: 'Pets', parentId: project._id });
      await models.workspaceMeta.getOrCreateByParentId(workspace._id, { gitRepositoryId: repository._id });
    }
    await withRepository(shared._id);
    await models.project.remove(project);
    expect(await models.project.getById(project._id)).toBeNull();
    expect(await models.workspace.findByParentId(project._id)).toEqual([]);
    expect(await models.gitRepository.getById(own._id)).toBeNull();
    expect(await models.gitRepository.getById(shared._id)).not.toBeNull();
  });
});
