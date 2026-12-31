import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import type { BaseModel } from '../../models';
import * as models from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import { database as db } from '../database';
import { fetchImportContentFromURI, importResourcesToWorkspace, leftOutOfWorkspace, scanResources } from '../import';
import { importResourcesToProject } from '../importResourcesToProject';

const exported = (...resources: object[]) => JSON.stringify({ _type: 'export', __export_format: 4, resources });
const scan = async (content: string) => (await scanResources({ content })).resources as BaseModel[];

describe('an import', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
  });

  it('takes a file with the same id twice, and requests whose parent is not in it', async () => {
    const requests = [
      { _type: 'request', _id: 'req_same', parentId: 'wrk_a', name: 'one' },
      { _type: 'request', _id: 'req_same', parentId: 'wrk_a', name: 'two' },
      { _type: 'request', _id: 'req_lost', parentId: 'fld_gone', name: 'lost' },
      { _type: 'request', _id: 'req_none', parentId: null, name: 'no parent' },
    ];
    const workspace = await models.workspace.create({ name: 'Here', parentId: DEFAULT_PROJECT_ID });
    await importResourcesToWorkspace({ workspaceId: workspace._id, resources: await scan(exported({ _type: 'workspace', _id: 'wrk_a', name: 'A' }, ...requests)) });
    const names = async (parentId: string) => (await models.request.findByParentId(parentId)).map(({ name }) => name).sort();
    expect(await names(workspace._id)).toEqual(['lost', 'no parent', 'one', 'two']);

    await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: await scan(exported({ _type: 'workspace', _id: 'wrk_a', name: 'New' }, ...requests)) });
    const created = (await models.workspace.all()).find(({ name }) => name === 'New');
    expect(await names(created!._id)).toEqual(['lost', 'no parent', 'one', 'two']);
  });

  it('puts an environment with no parent under the base one', async () => {
    await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: await scan(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'New' },
      { _type: 'environment', _id: 'env_base', parentId: 'wrk_a', name: 'Base' },
      { _type: 'environment', _id: 'env_lost', parentId: 'env_gone', name: 'staging' },
    )) });
    const created = (await models.workspace.all()).find(({ name }) => name === 'New');
    const bases = await models.environment.findByParentId(created!._id);
    expect(bases.map(({ name }) => name)).toEqual(['Base']);
    expect((await models.environment.findByParentId(bases[0]._id)).map(({ name }) => name)).toEqual(['staging']);
  });

  it("keeps a base environment's secret variables secret in a collection that is there", async () => {
    const workspace = await models.workspace.create({ parentId: DEFAULT_PROJECT_ID });
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    await models.environment.update(base, { data: { host: 'mine', plain: 'x' } });
    await importResourcesToWorkspace({ workspaceId: workspace._id, resources: await scan(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'A' },
      { _type: 'environment', _id: 'env_a', parentId: 'wrk_a', data: { token: '', plain: '' }, secretKeys: ['token', 'plain'] },
    )) });
    const after = await models.environment.getById(base._id);
    expect(after?.data).toEqual({ host: 'mine', plain: 'x', token: '' });
    // (plain was here, and wasn't one)
    expect(after?.secretKeys).toEqual(['token']);
  });

  describe('of a collection with test users', () => {
    const file = () => scan(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'New', accessRefusalText: 'not allowed' },
      { _type: 'environment', _id: 'env_base', parentId: 'wrk_a', name: 'Base' },
      { _type: 'environment', _id: 'env_admin', parentId: 'env_base', name: 'Ann', testUser: { role: 'Admin', signInRequestId: 'req_login', checkRequestId: 'req_elsewhere' } },
      { _type: 'environment', _id: 'env_plain', parentId: 'env_base', name: 'Staging' },
      { _type: 'request', _id: 'req_login', parentId: 'wrk_a', name: 'Login', access: { '': 'allowed', Admin: 'refused' } },
      { _type: 'cookie_jar', _id: 'jar_a', parentId: 'wrk_a', name: 'Default Jar' },
      { _type: 'cookie_jar', _id: 'jar_admin', parentId: 'env_admin', name: 'Ann', cookies: [{ key: 'sid', value: 'secret' }] },
    ));
    const expectImported = async (workspaceId: string) => {
      const [base] = await models.environment.findByParentId(workspaceId);
      const [login] = await models.request.findByParentId(workspaceId);
      const environments = await models.environment.findByParentId(base._id);
      expect(login.access).toEqual({ '': 'allowed', Admin: 'refused' });
      // its sign-in is the request that came with it; its check isn't in the file
      expect(environments.find(({ name }) => name === 'Ann')?.testUser).toEqual({ role: 'Admin', signInRequestId: login._id });
      expect(environments.find(({ name }) => name === 'Staging')).not.toHaveProperty('testUser');
      expect(JSON.stringify(await db.all(models.cookieJar.type))).not.toContain('secret');
      return environments;
    };

    it('points them at its own requests, and leaves their cookies out', async () => {
      await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: await file() });
      const created = (await models.workspace.all()).find(({ name }) => name === 'New')!;
      const environments = await expectImported(created._id);
      expect(created.accessRefusalText).toBe('not allowed');
      expect(await db.find(models.cookieJar.type, { parentId: created._id })).toHaveLength(1);
      // the first environment that isn't a user is the active one
      expect((await models.workspaceMeta.getByParentId(created._id))?.activeEnvironmentId).toBe(environments.find(({ name }) => name === 'Staging')?._id);
    });

    it.each([['a name of its own', 'admin'], ['the prefix', 'env_admin']])("leaves out a user's cookies whatever its id is written like (%s)", async (_how, id) => {
      const { resources } = JSON.parse(exported(
        { _type: 'workspace', _id: 'wrk_a', name: 'Written by hand' },
        { _type: 'environment', _id: 'base', parentId: 'wrk_a', name: 'Base' },
        { _type: 'environment', _id: id, parentId: 'base', name: 'Ann', testUser: { role: 'Admin' } },
        { _type: 'request', _id: 'me', parentId: 'wrk_a', name: 'Me' },
        { _type: 'cookie_jar', _id: 'jar', parentId: id, name: 'Ann', cookies: [{ key: 'sid', value: 'planted' }] },
      ));
      await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: await scan(exported(...resources)) });
      const created = (await models.workspace.all()).find(({ name }) => name === 'Written by hand')!;
      const [base] = await models.environment.findByParentId(created._id);
      const ann = (await models.environment.findByParentId(base._id)).find(({ name }) => name === 'Ann')!;
      expect((await models.cookieJar.getForSending(created._id, ann._id)).cookies).toEqual([]);
    });

    it('does so in a collection that is there, whose refusal text is not changed', async () => {
      const [without, withText] = [await models.workspace.create({ parentId: DEFAULT_PROJECT_ID }), await models.workspace.create({ parentId: DEFAULT_PROJECT_ID, accessRefusalText: 'mine' })];
      for (const { _id: workspaceId } of [without, withText]) {
        await importResourcesToWorkspace({ workspaceId, resources: await file() });
        await expectImported(workspaceId);
      }
      expect(await models.workspace.getById(without._id)).not.toHaveProperty('accessRefusalText');
      const { workspaces } = await scanResources({ content: exported({ _type: 'workspace', _id: 'wrk_a', name: 'New', accessRefusalText: 'not allowed' }) });
      expect(await leftOutOfWorkspace({ workspaces }, without._id)).toEqual([expect.objectContaining({ what: 'Refusal text' })]);
      expect((await models.workspace.getById(withText._id))?.accessRefusalText).toBe('mine');
    });
  });

  it("doesn't import the page of a server's error", async () => {
    // (jsdom has none)
    const fetched = jest.fn<typeof fetch>().mockResolvedValue({ ok: false, status: 500, statusText: 'Oops', text: async () => 'curl https://x.example.com' } as Response);
    globalThis.fetch = fetched;
    await expect(fetchImportContentFromURI({ uri: 'https://example.com/a.json' })).rejects.toThrow('the server answered 500 Oops');
    // @ts-expect-error -- as it was
    delete globalThis.fetch;
  });
});

describe('a copied collection', () => {
  it('has its gRPC requests use the copied proto file, and its response tags the copied requests', async () => {
    await globalBeforeEach();
    await models.project.all();
    const workspace = await models.workspace.create({ name: 'A', parentId: DEFAULT_PROJECT_ID });
    const proto = await models.protoFile.create({ parentId: workspace._id, name: 'a.proto' });
    await models.grpcRequest.create({ parentId: workspace._id, protoFileId: proto._id });
    const login = await models.request.create({ parentId: workspace._id, name: 'login' });
    await models.request.create({ parentId: workspace._id, name: 'use', url: `{% response 'body', '${login._id}', '$.token' %}` });

    const copy = await db.duplicate(workspace, { name: 'B' });
    const [copiedProto] = await models.protoFile.findByParentId(copy._id);
    const [grpc] = await models.grpcRequest.findByParentId(copy._id);
    expect(copiedProto._id).not.toBe(proto._id);
    expect(grpc.protoFileId).toBe(copiedProto._id);
    const requests = await models.request.findByParentId(copy._id);
    const copiedLogin = requests.find(({ name }) => name === 'login')!;
    expect(copiedLogin._id).not.toBe(login._id);
    expect(requests.find(({ name }) => name === 'use')?.url).toBe(`{% response 'body', '${copiedLogin._id}', '$.token' %}`);
  });
});
