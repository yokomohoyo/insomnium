import { beforeEach, describe, expect, it } from '@jest/globals';
import fs from 'fs';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import { environment, request, requestGroup, workspace, workspaceMeta } from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import * as importUtil from '../import';
import * as importResourcesToProject from '../importResourcesToProject';

describe('isApiSpecImport()', () => {
  it.each(['swagger2', 'openapi3'])(
    'should return true if spec id is %o',
    (id: string) => {
      expect(importUtil.isApiSpecImport({ id })).toBe(true);
    }
  );

  it('should return false if spec id is not valid', () => {
    const id = 'invalid-id';
    expect(importUtil.isApiSpecImport({ id })).toBe(false);
  });
});

describe('importRaw()', () => {
  beforeEach(globalBeforeEach);

  it('leaves out a type it does not know, as a later version may export, and imports the rest', async () => {
    const content = JSON.stringify({
      _type: 'export',
      __export_format: 4,
      resources: [
        { _id: 'wrk_1', _type: 'workspace', parentId: null, name: 'Later', scope: 'collection' },
        { _id: 'req_1', _type: 'request', parentId: 'wrk_1', name: 'pet', method: 'GET', url: 'http://127.0.0.1/pets/1' },
        { _id: 'xyz_1', _type: 'something_from_later', parentId: 'wrk_1', name: 'unknown' },
      ],
    });
    const scanResult = await importUtil.scanResources({ content });
    expect(scanResult.errors).toEqual([]);
    expect(scanResult.requests?.map(({ name }) => name)).toEqual(['pet']);
  });

  it('should import a curl request to a new workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'curl', 'complex-input.sh');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const scanResult = await importUtil.scanResources({
      content,
    });

    expect(scanResult.type?.id).toBe('curl');
    expect(scanResult.errors.length).toBe(0);

    await importResourcesToProject.importResourcesToProject({
      projectId: DEFAULT_PROJECT_ID,
      _resources: scanResult.resources || [],
    });

    const workspacesCount = await workspace.count();
    const projectWorkspaces = await workspace.findByParentId(
      DEFAULT_PROJECT_ID
    );
    const curlRequests = await request.findByParentId(projectWorkspaces[0]._id);

    expect(workspacesCount).toBe(1);

    expect(curlRequests[0]).toMatchObject({
      body: {
        'text': '{\"email_id\": \"tem_123\"}',
      },
    });
  });

  it('should import a curl request to an existing workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'curl', 'complex-input.sh');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await workspace.create();

    const scanResult = await importUtil.scanResources({
      content,
    });

    expect(scanResult.type?.id).toBe('curl');
    expect(scanResult.errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
      resources: scanResult.resources || [],
    });

    const workspacesCount = await workspace.count();
    expect(workspacesCount).toBe(1);

    const curlRequests = await request.findByParentId(existingWorkspace._id);

    expect(curlRequests[0]).toMatchObject({
      body: {
        'text': '{\"email_id\": \"tem_123\"}',
      },
    });
  });

  it('should import a postman collection to a new workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'postman', 'aws-signature-auth-v2_0-input.json');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const scanResult = await importUtil.scanResources({
      content,
    });

    expect(scanResult.type?.id).toBe('postman');
    expect(scanResult.errors.length).toBe(0);

    await importResourcesToProject.importResourcesToProject({
      projectId: DEFAULT_PROJECT_ID,
      _resources: scanResult.resources || [],
    });

    const workspacesCount = await workspace.count();
    const projectWorkspaces = await workspace.findByParentId(
      DEFAULT_PROJECT_ID
    );

    const requestGroups = await requestGroup.findByParentId(projectWorkspaces[0]._id);
    const requests = await request.findByParentId(requestGroups[0]._id);

    expect(workspacesCount).toBe(1);

    expect(requests[0]).toMatchObject({
      url: 'https://insomnia.rest',
    });
  });

  it('should import a postman collection to an existing workspace', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'postman', 'aws-signature-auth-v2_0-input.json');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await workspace.create();

    const scanResult = await importUtil.scanResources({
      content,
    });

    expect(scanResult.type?.id).toBe('postman');
    expect(scanResult.errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
      resources: scanResult.resources || [],
    });

    const workspacesCount = await workspace.count();

    const requestGroups = await requestGroup.findByParentId(existingWorkspace._id);
    const requests = await request.findByParentId(requestGroups[0]._id);

    expect(workspacesCount).toBe(1);

    expect(requests[0]).toMatchObject({
      url: 'https://insomnia.rest',
    });
  });

  it('should import an openapi collection to an existing workspace with scope design', async () => {
    const fixturePath = path.join(__dirname, '..', '__fixtures__', 'openapi', 'endpoint-security-input.yaml');
    const content = fs.readFileSync(fixturePath, 'utf8').toString();

    const existingWorkspace = await workspace.create({ scope: 'design' });

    const scanResult = await importUtil.scanResources({
      content,
    });

    expect(scanResult.type?.id).toBe('openapi3');
    expect(scanResult.errors.length).toBe(0);

    await importUtil.importResourcesToWorkspace({
      workspaceId: existingWorkspace._id,
      resources: scanResult.resources || [],
    });

    const workspacesCount = await workspace.count();

    expect(workspacesCount).toBe(1);

    const requests = await request.findByParentId(existingWorkspace._id);
    expect(requests.length).toBe(12);
  });

});

describe('fetchImportContentFromURI()', () => {
  it.each([
    'file:///etc/passwd',
    'file:///Users/victim/.ssh/id_rsa',
    'file://localhost/etc/passwd',
  ])('rejects file:// by default - %p', async uri => {
    await expect(importUtil.fetchImportContentFromURI({ uri })).rejects.toThrow(
      /Unsupported import URI scheme/,
    );
  });

  it.each(['ftp://attacker.com/x', 'gopher://attacker.com/x'])(
    'rejects other non-http(s) schemes — %p',
    async uri => {
      await expect(importUtil.fetchImportContentFromURI({ uri })).rejects.toThrow(
        /Unsupported import URI scheme/,
      );
      // Also rejected even when local files are explicitly allowed:
      await expect(
        importUtil.fetchImportContentFromURI({ uri, allowLocalFiles: true }),
      ).rejects.toThrow(/Unsupported import URI scheme/);
    },
  );
});

describe('importing as a new collection', () => {
  beforeEach(globalBeforeEach);

  it('gives environments made for the base one (as Bruno and Postman files have them) a base to be under', async () => {
    const { resources = [] } = await importUtil.scanResources({ content: JSON.stringify({ name: 'dev', _postman_variable_scope: 'environment', values: [{ key: 'base_url', value: 'https://dev.example.com', enabled: true }] }) });
    await importResourcesToProject.importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources });

    const [created] = await workspace.findByParentId(DEFAULT_PROJECT_ID);
    const base = await environment.getOrCreateForParentId(created._id);
    const subs = await environment.findByParentId(base._id);
    expect(subs.map(({ name, data }) => ({ name, data }))).toEqual([{ name: 'dev', data: { base_url: 'https://dev.example.com' } }]);
  });

  it("keeps a format's order when it gives no sort keys, as a Postman collection or hand-written export doesn't", async () => {
    const names = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
    const { resources = [] } = await importUtil.scanResources({
      content: JSON.stringify({
        info: { name: 'Ordered', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        item: names.map(name => ({ name, request: { method: 'GET', url: `https://example.com/${name}` } })),
      }),
    });
    await importResourcesToProject.importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources });

    const imported = await request.all();
    // no ties, which the sidebar and the runner break by id
    expect(new Set(imported.map(({ metaSortKey }) => metaSortKey)).size).toBe(names.length);
    expect(imported.sort((a, b) => a.metaSortKey - b.metaSortKey).map(({ name }) => name)).toEqual(names);
  });
});

describe('response tags', () => {
  beforeEach(globalBeforeEach);

  // one request's body chained into another's URL, a header and a sub environment
  const chained = `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Chained, scope: collection }
  - { _id: env_1, _type: environment, parentId: wrk_1, name: Base Environment, data: { first: "{% response 'body', 'req_login', 'b64::JC50b2tlbg==::46b', 'never', 60 %}" } }
  - { _id: env_2, _type: environment, parentId: env_1, name: dev, data: { again: "{% response 'header', 'req_login', 'b64::WC1JZA==::46b', 'never', 60 %}" } }
  - { _id: req_login, _type: request, parentId: wrk_1, name: login, method: POST, url: 'https://example.com/login' }
  - _id: req_use
    _type: request
    parentId: wrk_1
    name: use
    method: GET
    url: "https://example.com/{% response 'body', 'req_login', 'b64::JC5pZA==::46b', 'never', 60 %}"
    headers: [{ name: X-Other, value: "{% response 'body', \\"req_elsewhere\\", '', 'never', 60 %} req_login" }]
`;

  const check = async (workspaceId: string) => {
    const requests = await request.all();
    const login = requests.find(({ name }) => name === 'login')!;
    const use = requests.find(({ name }) => name === 'use')!;
    expect(login._id).not.toBe('req_login');
    expect(use.url).toBe(`https://example.com/{% response 'body', '${login._id}', 'b64::JC5pZA==::46b', 'never', 60 %}`);
    // an id the import doesn't have, and one outside a tag, are left alone
    expect(use.headers[0].value).toBe('{% response \'body\', "req_elsewhere", \'\', \'never\', 60 %} req_login');
    const base = await environment.getOrCreateForParentId(workspaceId);
    expect(base.data.first).toContain(`'${login._id}'`);
    const [dev] = await environment.findByParentId(base._id);
    expect(dev.data.again).toContain(`'${login._id}'`);
  };

  it('point at the imported requests when imported as a new collection', async () => {
    const { resources = [] } = await importUtil.scanResources({ content: chained });
    await importResourcesToProject.importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources });
    const [created] = await workspace.findByParentId(DEFAULT_PROJECT_ID);
    await check(created._id);
  });

  it('point at the imported requests when imported into an existing collection', async () => {
    const existing = await workspace.create({ name: 'Mine', parentId: DEFAULT_PROJECT_ID });
    const { resources = [] } = await importUtil.scanResources({ content: chained });
    await importUtil.importResourcesToWorkspace({ workspaceId: existing._id, resources });
    await check(existing._id);
  });
});

describe('importing into an existing collection', () => {
  beforeEach(globalBeforeEach);

  // an Insomnium export, whose variables are its base environment's
  const exported = `_type: export
__export_format: 4
resources:
  - { _id: wrk_1, _type: workspace, parentId: null, name: Shop, scope: collection }
  - { _id: env_1, _type: environment, parentId: wrk_1, name: Base Environment, data: { base_url: 'https://shop.example.com', token: abc } }
  - { _id: req_1, _type: request, parentId: wrk_1, name: orders, method: GET, url: '{{ base_url }}/orders' }
`;

  it("adds the collection's variables it doesn't have, and keeps the ones it does", async () => {
    const existing = await workspace.create({ name: 'Mine', parentId: DEFAULT_PROJECT_ID });
    const base = await environment.getOrCreateForParentId(existing._id);
    await environment.update(base, { data: { token: 'mine' }, dataPropertyOrder: { '&': ['token'] } });

    const { resources = [] } = await importUtil.scanResources({ content: exported });
    await importUtil.importResourcesToWorkspace({ workspaceId: existing._id, resources });

    const after = await environment.getOrCreateForParentId(existing._id);
    expect(after.data).toEqual({ token: 'mine', base_url: 'https://shop.example.com' });
    expect(after.dataPropertyOrder).toEqual({ '&': ['token', 'base_url'] });
    expect((await request.findByParentId(existing._id)).map(({ url }) => url)).toEqual(['{{ base_url }}/orders']);
  });

  it("keeps a format's order when it gives no sort keys, as a curl list or Postman collection doesn't", async () => {
    const existing = await workspace.create({ name: 'Mine', parentId: DEFAULT_PROJECT_ID });
    const names = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
    const { resources = [] } = await importUtil.scanResources({
      content: JSON.stringify({
        info: { name: 'Ordered', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        item: names.map(name => ({ name, request: { method: 'GET', url: `https://example.com/${name}` } })),
      }),
    });
    await importUtil.importResourcesToWorkspace({ workspaceId: existing._id, resources });

    // wherever the importer put them
    const imported = (await request.all()).filter(({ url }) => url.startsWith('https://example.com/'));
    // no ties, which the sidebar breaks by id
    expect(new Set(imported.map(({ metaSortKey }) => metaSortKey)).size).toBe(names.length);
    expect(imported.sort((a, b) => a.metaSortKey - b.metaSortKey).map(({ name }) => name)).toEqual(names);
  });

  it("keeps an export's own sort keys", async () => {
    const existing = await workspace.create({ name: 'Mine', parentId: DEFAULT_PROJECT_ID });
    const { resources = [] } = await importUtil.scanResources({ content: exported.replace("url: '{{ base_url }}/orders' }", "url: '{{ base_url }}/orders', metaSortKey: -42 }") });
    await importUtil.importResourcesToWorkspace({ workspaceId: existing._id, resources });
    expect((await request.findByParentId(existing._id))[0].metaSortKey).toBe(-42);
  });
});

describe('importing several collections at once', () => {
  beforeEach(globalBeforeEach);

  const resources = () => ['a', 'b'].flatMap(name => [
    { _id: `wrk_${name}`, type: 'Workspace', parentId: null, name, scope: 'collection' },
    { _id: `env_${name}`, type: 'Environment', parentId: `wrk_${name}`, name: 'Base', data: { [name]: name, who: name } },
    { _id: `env_sub_${name}`, type: 'Environment', parentId: `env_${name}`, name: `Sub ${name}`, data: {} },
    { _id: `fld_${name}`, type: 'RequestGroup', parentId: `wrk_${name}`, name: `Folder ${name}` },
    { _id: `req_${name}`, type: 'Request', parentId: `fld_${name}`, name: `Request ${name}`, url: "{% response 'body', 'req_a', '', 'never' %}" },
  ]) as any[];

  it("gives each its own resources and environment, and follows a tag to another's request", async () => {
    await importResourcesToProject.importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources() });
    const requests = await request.all();
    expect(requests).toHaveLength(2);
    expect(await requestGroup.all()).toHaveLength(2);
    expect(await environment.all()).toHaveLength(4);
    for (const { name, _id } of (await workspace.all()).filter(({ name }) => name === 'a' || name === 'b')) {
      const [folder] = await requestGroup.findByParentId(_id);
      expect(folder.name).toBe(`Folder ${name}`);
      expect(requests.find(({ parentId }) => parentId === folder._id)?.name).toBe(`Request ${name}`);
      const active = (await workspaceMeta.getByParentId(_id))?.activeEnvironmentId;
      expect((await environment.getById(active!))?.name).toBe(`Sub ${name}`);
    }
    const target = requests.find(({ name }) => name === 'Request a')!._id;
    expect(requests.every(({ url }) => url.includes(target))).toBe(true);
  });

  it('puts them all in the collection open, with the variables of each', async () => {
    const existing = await workspace.create({ name: 'Open', parentId: DEFAULT_PROJECT_ID });
    await importUtil.importResourcesToWorkspace({ workspaceId: existing._id, resources: resources() });
    expect((await requestGroup.findByParentId(existing._id)).map(({ name }) => name).sort()).toEqual(['Folder a', 'Folder b']);
    expect((await environment.getOrCreateForParentId(existing._id)).data).toEqual({ a: 'a', b: 'b', who: 'a' });
  });
});
