import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import { isRequest } from '../../models/request';
import { cookiesFromJar, jarFromCookies } from '../cookies';
import { database as db } from '../database';
import { importResourcesToWorkspace, leftOutOfWorkspace, scanResources } from '../import';
import { importResourcesToProject } from '../importResourcesToProject';
import { syncSpecToWorkspace } from '../spec-sync';

const exported = (...resources: unknown[]) => JSON.stringify({ _type: 'export', __export_format: 4, resources });
const scan = async (content: string) => {
  const scanned = await scanResources({ content });
  expect(scanned.errors).toEqual([]);
  return { ...scanned, resources: scanned.resources || [], notImported: scanned.notImported || [] };
};
const asNew = async (content: string) => (await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: (await scan(content)).resources })).workspaces;
const addTo = async (workspaceId: string, content: string) => importResourcesToWorkspace({ workspaceId, resources: (await scan(content)).resources });
const make = (scope: 'design' | 'collection') => models.workspace.create({ name: 'Mine', scope, parentId: DEFAULT_PROJECT_ID });
const requestsIn = async (workspaceId: string) => (await db.withDescendants(await models.workspace.getById(workspaceId))).filter(isRequest);
const generate = async (workspaceId: string) => {
  const spec = await models.apiSpec.getByParentId(workspaceId);
  return syncSpecToWorkspace({ workspaceId, resources: (await scan(spec!.contents)).resources });
};

const openapi = `# kept as it is
openapi: 3.0.0
info: { title: Pets, version: 1.0.0 }
servers: [{ url: 'https://pets.example.com/v1' }]
tags: [{ name: pets }]
paths:
  /pets:
    get: { operationId: listPets, summary: List pets, tags: [pets] }
    post: { summary: Add a pet, tags: [pets] }
`;
const swagger = JSON.stringify({
  swagger: '2.0',
  info: { title: 'Pets', version: '1.0.0' },
  host: 'pets.example.com',
  basePath: '/v1',
  schemes: ['https'],
  paths: { '/pets': { get: { summary: 'List pets', responses: {} }, post: { operationId: 'addPet', summary: 'Add a pet', responses: {} } } },
}, null, 3);

describe('an OpenAPI or Swagger file', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
  });

  it.each([['OpenAPI in YAML', openapi, 'yaml'], ['Swagger in JSON', swagger, 'json']])('as new is a design document with its text and requests, which generating finds again: %s', async (_, content, contentType) => {
    const { requests, environments } = await scan(content);
    const [workspace, ...others] = await asNew(content);
    expect(others).toEqual([]);
    expect(workspace).toMatchObject({ scope: 'design', name: 'Pets 1.0.0' });
    expect(await models.apiSpec.getByParentId(workspace._id)).toMatchObject({ contents: content, contentType });
    const before = await requestsIn(workspace._id);
    expect(before.map(({ name }) => name).sort()).toEqual(['Add a pet', 'List pets']);
    expect(before).toHaveLength(requests!.length);
    expect(await db.count(models.environment.type)).toBe(environments!.length);

    // (what a request is matched by, not its URL)
    await models.request.update(before[0], { url: 'https://localhost/moved' });
    const result = await generate(workspace._id);
    expect({ added: result.added.length, notInSpec: result.notInSpec.length }).toEqual({ added: 0, notInSpec: 0 });
    expect((await requestsIn(workspace._id)).map(({ _id }) => _id).sort()).toEqual(before.map(({ _id }) => _id).sort());
    expect(await db.count(models.environment.type)).toBe(environments!.length);
    expect(await db.count(models.requestGroup.type)).toBe(contentType === 'yaml' ? 1 : 0);
  });

  it('gives its spec to a design document that has none', async () => {
    const { _id } = await make('design');
    expect(await leftOutOfWorkspace(await scan(openapi), _id)).toEqual([]);
    await addTo(_id, openapi);
    expect((await models.apiSpec.getByParentId(_id))?.contents).toBe(openapi);
    expect((await generate(_id)).added).toEqual([]);
  });

  it("never replaces a spec, whose requests the file's are not", async () => {
    const { _id } = await make('design');
    const own = openapi.replace('/pets:', '/animals:');
    await models.apiSpec.updateOrCreateForParentId(_id, { contents: own });
    expect(await leftOutOfWorkspace(await scan(openapi), _id)).toEqual([{ what: 'API spec', name: 'Pets 1.0.0', why: expect.stringContaining('already has a spec') }]);
    await addTo(_id, openapi);
    expect((await models.apiSpec.getByParentId(_id))?.contents).toBe(own);
    expect((await requestsIn(_id)).map(request => 'specRequestId' in request)).toEqual([false, false]);
    expect((await generate(_id)).added).toHaveLength(2);
  });

  it('adds its requests to a collection, and says the spec is left out', async () => {
    const { _id } = await make('collection');
    expect(await leftOutOfWorkspace(await scan(openapi), _id)).toEqual([{ what: 'API spec', name: 'Pets 1.0.0', why: expect.stringContaining('only a design document') }]);
    await addTo(_id, openapi);
    expect(await requestsIn(_id)).toHaveLength(2);
    expect(await db.count(models.apiSpec.type)).toBe(0);
  });

  it("doesn't change what another import does", async () => {
    const { resources } = await scan('curl https://example.com/one');
    await scan(openapi);
    const { workspaces } = await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources });
    expect(workspaces[0].scope).toBe('collection');
    expect((await requestsIn(workspaces[0]._id)).map(({ url }) => url)).toEqual(['https://example.com/one']);
  });
});

describe('cookies added to a collection', () => {
  let workspaceId: string;
  const cookie = (fields: object) => ({ id: '1', key: 'sid', value: 'theirs', domain: 'shop.example.com', path: '/', ...fields });
  const cookies = async () => (await models.cookieJar.getOrCreateForParentId(workspaceId)).cookies;
  const file = (...jars: object[]) => exported(
    { _type: 'workspace', _id: 'wrk_a', name: 'Shop' },
    { _type: 'environment', _id: 'env_base', parentId: 'wrk_a', name: 'Base' },
    { _type: 'environment', _id: 'ann', parentId: 'env_base', name: 'Ann', testUser: { role: 'Admin' } },
    ...jars.map((jar, index) => ({ _type: 'cookie_jar', _id: `jar_${index}`, parentId: 'wrk_a', name: 'Jar', ...jar })),
  );

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspaceId = (await make('collection'))._id;
    const jar = await models.cookieJar.getOrCreateForParentId(workspaceId);
    await models.cookieJar.update(jar, { cookies: [cookie({ value: 'mine' }) as any] });
  });

  it('are those it does not have, each with an id of its own', async () => {
    await addTo(workspaceId, file({ cookies: [cookie({}), cookie({ key: 'cart', domain: '.Shop.example.com' }), cookie({ key: 'cart', path: '/api' }), cookie({ key: 'lang', id: '2' })] }, { cookies: [cookie({ key: 'lang', value: 'other' })] }));
    const after = await cookies();
    expect(after.map(({ key, path, value }) => [key, path, value])).toEqual([['sid', '/', 'mine'], ['cart', '/', 'theirs'], ['cart', '/api', 'theirs'], ['lang', '/', 'theirs']]);
    expect(new Set(after.map(({ id }) => id)).size).toBe(4);
    expect(await db.count(models.cookieJar.type)).toBe(1);
  });

  it.each([
    ['the same', {}], ['with a space', { domain: 'shop.example.com ' }], ['with dots', { domain: '..Shop.example.com' }], ['a parent site', { domain: 'example.com' }],
    ['a site under it', { domain: 'api.shop.example.com' }], ['another path', { path: '/api' }], ['a spaced name', { key: ' sid' }],
    ['a template for a name', { key: "{{ 'sid' }}" }], ['a template for a domain', { key: 'x', domain: "{{ 'shop.example.com' }}" }], ['a template for a path', { key: 'x', path: "{{ '/' }}" }],
    ['a template for a value', { key: 'x', value: "{{ 'a; sid=b' }}" }], ['two in a name', { key: 'sid=b; x' }], ['two in a value', { key: 'x', value: 'a; sid=b' }], ['no name', { key: '', value: 'sid=b' }],
  ])("never take the place of the collection's: %s", async (_, fields) => {
    const content = file({ cookies: [cookie(fields)] });
    const scanned = await scan(content);
    const leftOut = [...scanned.notImported, ...await leftOutOfWorkspace(scanned, workspaceId)];
    expect(leftOut).toEqual([expect.objectContaining({ what: 'Cookie', why: expect.any(String) })]);
    expect(JSON.stringify(leftOut)).not.toContain('theirs');
    await addTo(workspaceId, content);
    expect((await cookies()).map(({ value }) => value)).toEqual(['mine']);
  });

  it('stay out when the one here has a template that could be the same', async () => {
    const jar = await models.cookieJar.getOrCreateForParentId(workspaceId);
    await models.cookieJar.update(jar, { cookies: [cookie({ domain: '{{ host }}', value: 'mine' }) as any] });
    await addTo(workspaceId, file({ cookies: [cookie({}), cookie({ key: 'other' })] }));
    expect((await cookies()).map(({ key, value }) => [key, value])).toEqual([['sid', 'mine'], ['other', 'theirs']]);
  });

  it('are made of what a cookie has', async () => {
    const date = '2031-01-02T03:04:05.000Z';
    const content = file({ cookies: [
      cookie({ key: 'full', expires: date, creation: date, secure: true, httpOnly: false, hostOnly: true, extensions: ['Priority=High', 4], sameSite: 'lax', maxAge: 60 }),
      cookie({ key: 'odd', id: '{% nope', expires: 'soon', creation: { a: 1 }, lastAccessed: 'x', extensions: 'x', constructor: 'x', surprise: '{{' }),
      cookie({ key: 'forever', expires: 'Infinity' }),
      cookie({ key: 'line', value: 'a\r\nX-Other: b' }), cookie({ key: 'object', value: { a: 1 } }),
    ] });
    const [created] = await asNew(content);
    await addTo(workspaceId, content);
    for (const _id of [created._id, workspaceId]) {
      const stored = (await models.cookieJar.getOrCreateForParentId(_id)).cookies.filter(({ key }) => key !== 'sid');
      expect(stored.map(({ key }) => key)).toEqual(['full', 'odd', 'forever']);
      expect(stored[0]).toMatchObject({ expires: date, creation: date, secure: true, httpOnly: false, hostOnly: true, extensions: ['Priority=High'], sameSite: 'lax', maxAge: 60 });
      expect(Object.keys(stored[1]).sort()).toEqual(['domain', 'id', 'key', 'path', 'value']);
      expect(stored[2].expires).toBe('Infinity');
      expect(await cookiesFromJar(jarFromCookies(stored))).toHaveLength(3);
    }
  });

  it('keep, in a new collection, the templates that can be read', async () => {
    const content = file({ cookies: [cookie({ key: 'good', value: '{{ token }}', domain: '{{ host }}' }), cookie({ key: 'text', value: 'a {{ b' }), cookie({ key: 'broken', value: '{{ token | }}' }), cookie({ key: 'tag', value: '{% nosuchtag %}' })] });
    expect((await scan(content)).notImported.map(({ what, name }) => [what, name])).toEqual([['Cookie', 'broken'], ['Cookie', 'tag']]);
    const [created] = await asNew(content);
    expect((await models.cookieJar.getOrCreateForParentId(created._id)).cookies).toEqual([expect.objectContaining({ key: 'good', value: '{{ token }}', domain: '{{ host }}' }), expect.objectContaining({ key: 'text', value: 'a {{ b' })]);
  });

  it("are never a test user's, which are listed without their values", async () => {
    const content = file({ parentId: 'ann', name: 'Ann', cookies: [cookie({ key: 'a', value: 'secret' })] }, { parentId: 'gone', testUserRole: 'Admin', cookies: [cookie({ key: 'b', value: 'secret' })] });
    const { notImported, cookieJars } = await scan(content);
    expect(notImported.map(({ what, name }) => [what, name])).toEqual([["Test user's cookies", 'Ann'], ["Test user's cookies", 'Jar']]);
    expect(JSON.stringify(notImported)).not.toContain('secret');
    expect(cookieJars).toEqual([]);
    await addTo(workspaceId, content);
    await asNew(content);
    expect(JSON.stringify(await db.all(models.cookieJar.type))).not.toContain('secret');
  });

  it.each([['text', 'sid=1'], ['nothing', null], ['a mix', ['x', 3, null, {}, { key: true }, { key: 'k', domain: {} }, cookie({ key: 'good' })]]])('can be malformed: %s', async (_, malformed) => {
    const content = file({ cookies: malformed });
    const good = Array.isArray(malformed) ? ['good'] : [];
    await addTo(workspaceId, content);
    expect((await cookies()).map(({ key }) => key)).toEqual(['sid', ...good]);
    const [created] = await asNew(content);
    expect((await models.cookieJar.getOrCreateForParentId(created._id)).cookies.map(({ key }) => key)).toEqual(good);
  });
});

describe('what a file has that is not imported', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
  });

  it('is listed once, for the types this version does not have', async () => {
    const { notImported, requests } = await scan(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'A' },
      { _type: 'mock_server', _id: 'm1', name: 'one' },
      { _type: 'mock_route', _id: 'r1', parentId: 'm1', name: '/one' },
      { _type: 'later_thing', _id: 'l1', name: { not: 'text' } },
      { _type: 'mock_server', _id: 'm2', name: 'two' },
      { _type: '__proto__', _id: 'p' },
      { _type: 'constructor', _id: 'c' },
      { _id: 'none', name: 'typeless' },
      { _type: 'request', _id: 'req_a', parentId: 'wrk_a', name: 'kept' },
    ));
    expect(notImported.map(({ what, name }) => [what, name])).toEqual([
      ['Mock server', 'one'], ['Mock server', 'two'], ['Later thing', undefined], ['Proto', undefined], ['Constructor', undefined], ['Item of an unknown kind', 'typeless'],
    ]);
    expect(requests?.map(({ name }) => name)).toEqual(['kept']);
  });

  it('is found for many specs without looking through every collection for each', async () => {
    const count = 80_000;
    const start = performance.now();
    const { apiSpecs } = await scan(JSON.stringify({ _type: 'export', __export_format: 4, resources: Array.from({ length: count }, (_, index) => [
      { _type: 'workspace', _id: `wrk_${index}`, name: 'A', scope: 'design' },
      { _type: 'api_spec', _id: `spc_${index}`, parentId: `wrk_${index}`, contents: 'x' },
    ]).flat() }));
    expect(apiSpecs).toHaveLength(count);
    expect(performance.now() - start).toBeLessThan(15_000);
  }, 60_000);

  it('is a spec that can go nowhere, but not an empty one', async () => {
    const { notImported, apiSpecs } = await scan(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'A', scope: 'collection' },
      { _type: 'workspace', _id: 'wrk_b', name: 'B', scope: 'design' },
      { _type: 'api_spec', _id: 'spc_1', parentId: 'wrk_a', fileName: "a collection's", contents: 'openapi: 3.0.0' },
      { _type: 'api_spec', _id: 'spc_2', parentId: 'wrk_a', fileName: 'empty', contents: '' },
      { _type: 'api_spec', _id: 'spc_3', parentId: 'wrk_b', fileName: 'not text', contents: { openapi: '3.0.0' } },
      { _type: 'api_spec', _id: 'spc_4', parentId: 'wrk_b', fileName: 'good', contents: 'openapi: 3.0.0' },
      { _type: 'api_spec', _id: 'spc_5', parentId: 'wrk_b', fileName: 'second', contents: 'openapi: 3.0.1' },
    ));
    expect(notImported.map(({ name }) => name)).toEqual(["a collection's", 'not text', 'second']);
    expect(apiSpecs?.map(({ fileName }) => fileName)).toEqual(['empty', 'good']);
  });
});

describe('a new collection', () => {
  it('has the description the file gives it, when it is text', async () => {
    await globalBeforeEach();
    await models.project.all();
    const created = await asNew(exported(
      { _type: 'workspace', _id: 'wrk_a', name: 'A', description: 'About **A**' },
      { _type: 'workspace', _id: 'wrk_b', name: 'B', description: { not: 'text' } },
    ));
    expect(created.map(({ description }) => description)).toEqual(['About **A**', '']);
  });
});

describe('a file with odd ids', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
  });

  it('is imported all the same', async () => {
    const content = `{"_type":"export","__export_format":4,"resources":[
      {"_type":"workspace","_id":"__proto__","name":"Odd","scope":"design"},
      {"_type":"api_spec","_id":"constructor","parentId":"__proto__","contents":404},
      {"_type":"environment","_id":7,"parentId":"__proto__","name":"Base","data":{"toString":"x","__proto__":{"y":1}}},
      {"_type":"environment","_id":{"a":1},"parentId":7,"name":"Sub"},
      {"_type":"request","_id":"__proto__","parentId":"__proto__","name":"one"},
      {"_type":"request","name":"two"},
      {"_type":"request","_id":["x"],"parentId":{"b":2},"name":"three"}
    ]}`;
    const [created] = await asNew(content);
    expect((await models.request.findByParentId(created._id)).map(({ name }) => name).sort()).toEqual(['one', 'three', 'two']);
    const existing = await make('design');
    await addTo(existing._id, content);
    expect((await models.request.findByParentId(existing._id)).map(({ name }) => name).sort()).toEqual(['one', 'three', 'two']);
    expect(({} as any).y).toBeUndefined();
  });
});

it('names a new collection after the only folder of a file without collections', async () => {
  await globalBeforeEach();
  await models.project.all();
  const item = [{ name: 'List', request: { method: 'GET', url: 'https://shop.example.com' } }];
  const postman = JSON.stringify({ info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item });
  expect(await asNew(postman)).toEqual([expect.objectContaining({ name: 'Shop', scope: 'collection' })]);
  expect(await asNew('curl https://shop.example.com')).toEqual([expect.objectContaining({ name: 'Imported Workspace' })]);
});
