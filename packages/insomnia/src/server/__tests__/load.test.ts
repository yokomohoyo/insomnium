import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import { getRenderedRequestAndContext } from '../../common/render';
import * as models from '../../models';
import { applyEnvironment, leftOutLines, loadCollection } from '../load';

describe('loadCollection()', () => {
  let dir: string;
  const write = (name: string, content: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
  };

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-load-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('loads an OpenAPI file as its design document, with its requests', async () => {
    const spec = 'openapi: 3.0.0\ninfo: { title: Pets, version: 1.0.0 }\npaths:\n  /pets:\n    get: { summary: List pets }\n';
    const [workspace, ...others] = await loadCollection(write('pets.yaml', spec));
    expect(others).toEqual([]);
    expect(workspace).toMatchObject({ name: 'Pets 1.0.0', scope: 'design' });
    expect((await models.request.findByParentId(workspace._id)).map(({ name }) => name)).toEqual(['List pets']);
    expect((await models.apiSpec.getByParentId(workspace._id))?.contents).toBe(spec);
  });

  it('says what a file has that it left out', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const file = write('shop.json', JSON.stringify({ _type: 'export', __export_format: 4, resources: [
      { _id: 'wrk_a', _type: 'workspace', name: 'Shop' },
      { _id: 'req_a', _type: 'request', parentId: 'wrk_a', name: 'Orders' },
      { _id: 'mock_a', _type: 'mock_server', parentId: 'wrk_a', name: 'Shop mock' },
    ] }));
    await loadCollection(file);
    expect(warn.mock.calls).toEqual([[`[import] ${file}: not imported: Mock server: Shop mock (this version of the app does not have it)`]]);
  });

  it("has the deployment's variables win, over a spec's own server and in the environments of a collection", async () => {
    const spec = write('pets.yaml', "openapi: 3.0.0\ninfo: { title: Pets, version: 1.0.0 }\nservers: [{ url: 'https://live.example.com/v1' }]\npaths:\n  /pets:\n    get: { summary: List pets }\n");
    const collection = write('shop.json', JSON.stringify({ _type: 'export', __export_format: 4, resources: [
      { _id: 'wrk_a', _type: 'workspace', name: 'Shop' },
      { _id: 'env_base', _type: 'environment', parentId: 'wrk_a', name: 'Base', data: { host: 'base.example.com' } },
      { _id: 'env_one', _type: 'environment', parentId: 'env_base', name: 'One', data: { host: 'live.example.com' } },
      { _id: 'env_two', _type: 'environment', parentId: 'env_base', name: 'Two', data: {} },
      { _id: 'req_a', _type: 'request', parentId: 'wrk_a', name: 'Orders', url: 'https://{{ host }}/orders' },
    ] }));
    const urlOf = async (workspaceId: string, environmentId?: string) => {
      const [request] = await models.request.findByParentId(workspaceId);
      return (await getRenderedRequestAndContext({ request, environmentId: environmentId || (await models.workspaceMeta.getByParentId(workspaceId))!.activeEnvironmentId! })).request.url;
    };
    const workspaces = [...await loadCollection(spec), ...await loadCollection(collection)];
    await applyEnvironment(workspaces, undefined, { host: 'test.example.com' });
    expect(await Promise.all(workspaces.map(({ _id }) => urlOf(_id)))).toEqual(['https://test.example.com/v1/pets', 'https://test.example.com/orders']);

    // one chosen later has them from the base one
    const [, shop] = workspaces;
    const [base] = await models.environment.findByParentId(shop._id);
    const subs = await models.environment.findByParentId(base._id);
    const two = subs.find(({ name }) => name === 'Two')!;
    expect(await urlOf(shop._id, two._id)).toBe('https://test.example.com/orders');

    // an update leaves what a client chose as it is
    await models.workspaceMeta.update((await models.workspaceMeta.getByParentId(shop._id))!, { activeEnvironmentId: two._id });
    await applyEnvironment([shop], undefined, { host: 'other.example.com' }, false);
    expect((await models.environment.getById(two._id))?.data).toEqual({});

    // and with a name they go in that one only
    await applyEnvironment([shop], 'Two', { host: 'named.example.com' });
    expect(await urlOf(shop._id)).toBe('https://named.example.com/orders');
    expect((await models.environment.getById(subs.find(({ name }) => name === 'One')!._id))?.data.host).toBe('test.example.com');
  });

  it('refuses a file without requests', async () => {
    await expect(loadCollection(write('empty.json', JSON.stringify({ _type: 'export', __export_format: 4, resources: [{ _id: 'wrk_a', _type: 'workspace', name: 'Empty' }] })))).rejects.toThrow('has no requests');
  });
});

describe('leftOutLines()', () => {
  it("puts one kind on one line, whatever a file's names are", () => {
    expect(leftOutLines([
      ...['a', 'b\n[server] ok', 'c', 'd', 'e', 'f', 'g'].map(name => ({ what: 'gRPC request', name })),
      { what: 'Script', why: 'it uses require' },
    ])).toEqual(['gRPC request (7): a, b [server] ok, c, d, e, 2 more', 'Script (it uses require)']);
  });
});
