import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Request } from '../../models/request';
import type { RequestGroup } from '../../models/request-group';
import { requestAsSent, requestAsWritten } from '../request-as-written';

describe('requestAsWritten()', () => {
  let workspaceId: string;
  let before: string;
  const edit = async (patch: Partial<Request>) => {
    await models.request.update((await models.request.getById('req_1'))!, patch);
    return requestAsWritten('req_1');
  };
  const editFolder = async (patch: Partial<RequestGroup>) => {
    await models.requestGroup.update((await models.requestGroup.getById('fld_1'))!, patch);
    return requestAsWritten('req_1');
  };

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    await models.requestGroup.create({ _id: 'fld_1', parentId: workspaceId, name: 'Admin', headers: [{ name: 'X-Tenant', value: 'one' }] });
    await models.request.create({
      _id: 'req_1', parentId: 'fld_1', name: 'Users', method: 'GET', url: 'https://api.example.com/rpc?action=listUsers', parameters: [{ name: 'page', value: '1' }],
      headers: [{ name: 'X-Pin', value: '4711' }], body: { mimeType: 'application/json', text: '{"a":1}' }, authentication: [{ type: 'bearer', token: '{{ token }}' }],
    });
    before = await requestAsWritten('req_1');
  });

  it('changes with what is sent', async () => {
    const edits: Partial<Request>[] = [
      { url: 'https://api.example.com/rpc?action=me' }, { method: 'HEAD' }, { parameters: [{ name: 'page', value: '2' }] }, { headers: [] }, { body: { mimeType: 'application/json', text: '{"a":2}' } },
      { authentication: [] }, { settingSendCookies: false }, { preRequestScript: 'x' }, { segmentParams: [{ name: 'id', value: '1' }] as Request['segmentParams'] },
    ];
    const seen = new Set([before]);
    for (const patch of edits) {
      seen.add(await edit(patch));
    }
    expect(seen.size).toBe(edits.length + 1);
    const folder = new Set([await requestAsWritten('req_1'), await editFolder({ headers: [{ name: 'X-Tenant', value: 'two' }] }), await editFolder({ authentication: [{ type: 'bearer', token: 'x' }] }), await editFolder({ environment: { a: 1 } })]);
    expect(folder.size).toBe(4);
    expect(await edit({ parentId: workspaceId })).not.toBe([...folder].pop());
  });

  it("doesn't with its name, its place, an environment, or an edit that's undone", async () => {
    expect(before).toMatch(/^[\da-f]{64}$/);
    expect(await edit({ name: 'All users', description: 'x', metaSortKey: 5, access: { admin: 'allowed' }, assertions: [] })).toBe(before);
    expect(await editFolder({ name: 'Staff', metaSortKey: 9, description: 'x' })).toBe(before);
    const plain = await models.requestGroup.create({ parentId: 'fld_1', name: 'Plain' });
    expect(await edit({ parentId: plain._id })).toBe(before);
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(base, { data: { token: 'new' } });
    expect(await requestAsWritten('req_1')).toBe(before);
    await edit({ method: 'HEAD' });
    expect(await edit({ method: 'GET' })).toBe(before);
  });

  it("isn't known for one that's gone, or changed since", async () => {
    expect(await requestAsWritten('req_gone')).toBe('');
    const { modified } = (await models.request.getById('req_1'))!;
    expect(await requestAsWritten('req_1', modified + 1000)).toBe(before);
    expect(await requestAsWritten('req_1', modified - 1)).toBe('');
  });

  it("can't be worked out from the request alone", async () => {
    window.localStorage.clear();
    expect(await requestAsWritten('req_1')).not.toBe(before);
  });
});

describe('requestAsSent()', () => {
  const SENT = {
    method: 'GET', url: 'https://api.example.com/users/7?action=list&api_key=k1&t=tenant-token-0001', statusCode: 200, headers: [], body: '', sent: new Map<string, string>(),
    sentHeaders: [{ name: 'Accept', value: '*/*' }, { name: 'X-Tenant', value: 'one' }, { name: 'Authorization', value: 'Bearer a' }, { name: 'X-Mine', value: 'b' }, { name: 'Cookie', value: 'sid=1' }],
    authHeaders: ['x-mine'], sentInUrl: 'api_key=k1',
  };
  const digest = (patch: object = {}, secrets = ['tenant-token-0001']) => requestAsSent('req_1', { ...SENT, ...patch }, secrets);
  const withHeader = (name: string, value: string) => ({ sentHeaders: SENT.sentHeaders.map(header => header.name === name ? { name, value } : header) });

  beforeEach(async () => {
    await globalBeforeEach();
    await models.request.create({ _id: 'req_1', parentId: 'wrk_1', method: 'GET', url: 'https://api.example.com' });
  });

  it('changes with what is asked for', async () => {
    const same = await digest();
    expect(same).toMatch(/^[\da-f]{64}$/);
    for (const patch of [{ method: 'HEAD' }, { url: SENT.url.replace('api.', 'api2.') }, { url: SENT.url.replace('/7', '/8') }, { url: SENT.url.replace('list', 'me') }, { url: SENT.url.replace('action', 'do') }, { url: `${SENT.url}&x` }, withHeader('X-Tenant', 'two'), { sentHeaders: SENT.sentHeaders.slice(1) }]) {
      expect(await digest(patch)).not.toBe(same);
    }
  });

  it('changes with a value that can say what is asked for, though its name is like a credential\'s', async () => {
    const vague = (tenant: string, key = 'a', cookie = 'one', host = 'api.example.com') => digest({
      url: `https://api.example.com/users?key=${key}&user_key=${key}`, sentInUrl: `key=${key}\nuser_key=${key}`,
      sentHeaders: [{ name: 'Host', value: host }, { name: 'X-Auth-Tenant', value: tenant }, { name: 'Cookie', value: `sid=${Math.random()}; tenant=${cookie}; XSRF-TOKEN=${Math.random()}` }],
    }, ['one-tenant-0001', 'two-tenant-0002', 'key-value-0001', 'key-value-0002']);
    const same = await vague('one-tenant-0001', 'key-value-0001');
    expect(await vague('one-tenant-0001', 'key-value-0001')).toBe(same);
    expect(await vague('two-tenant-0002', 'key-value-0001')).not.toBe(same);
    expect(await vague('one-tenant-0001', 'key-value-0002')).not.toBe(same);
    expect(await vague('one-tenant-0001', 'key-value-0001', 'two')).not.toBe(same);
    expect(await vague('one-tenant-0001', 'key-value-0001', 'one', 'other.example.com')).not.toBe(same);
  });

  it("doesn't with a credential's value", async () => {
    const same = await digest();
    for (const patch of [{ url: SENT.url.replace('k1', 'k2') }, { url: SENT.url.replace('https://', 'https://ana:pw@') }, withHeader('Authorization', 'Bearer z'), withHeader('X-Mine', 'z'), withHeader('Cookie', 'sid=2')]) {
      expect(await digest(patch)).toBe(same);
    }
    expect(await digest({ url: SENT.url.replace('tenant-token-0001', 'tenant-token-0002') }, ['tenant-token-0002'])).toBe(same);
    // (by its name alone, and inside something longer; a short one can be a part of anything)
    expect(await digest({ sentInUrl: undefined, url: SENT.url.replace('k1', 'k2') })).toBe(await digest({ sentInUrl: undefined }));
    const inside = (secret: string) => digest({ url: SENT.url.replace('=list', `=a-${secret}`) }, [secret]);
    expect(await inside('long-secret-1')).toBe(await inside('long-secret-2'));
    expect(await inside('k9')).not.toBe(await inside('k8'));
    // (called what nobody would take for one)
    const own = { url: SENT.url.replace('api_key', 'mine'), sentInUrl: 'mine=k1' };
    expect(await digest({ url: own.url.replace('k1', 'k2'), sentInUrl: 'mine=k2' })).toBe(await digest(own));
  });

  it("isn't known without the exchange, or with a body that can go otherwise than it's written", async () => {
    const withBody = async (patch: Partial<Request>, sent: object = {}) => {
      await models.request.update((await models.request.getById('req_1'))!, { body: {}, preRequestScript: '', ...patch });
      return digest(sent);
    };
    const same = await digest();
    expect(await requestAsSent('req_1', undefined, [])).toBe('');
    expect(await digest({ url: 'nothing' })).toBe('');
    expect(await withBody({ body: { mimeType: 'application/json', text: '{"a":1}' } })).toBe(same);
    expect(await withBody({ body: { mimeType: 'application/json', text: '{"a":"{{ _.a }}"}' } })).toBe('');
    expect(await withBody({ body: { mimeType: 'application/octet-stream', fileName: '/tmp/a' } })).toBe('');
    expect(await withBody({ body: { mimeType: 'text/plain', text: 'a' }, preRequestScript: 'x' })).toBe('');
    expect(await withBody({ preRequestScript: 'x' })).toBe(same);
    expect(await withBody({ preRequestScript: 'x' }, { sentHeaders: [...SENT.sentHeaders, { name: 'Content-Length', value: '3' }] })).toBe('');
  });
});
