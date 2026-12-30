import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import { testUserIdentity } from '../../common/test-users';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { matrixUsers, runAccessMatrix } from '../access-matrix-run';
import { saveToken } from '../o-auth-2/token-source';
import { listRunnableRequests } from '../runner';

// The matrix through the real send, but for libcurl: which credentials each
// request has, and so what its refusal shows

window.app = electron.app;
// (the tests' own IDs are too few)
jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));
interface Hop { url: string; headers: Record<string, string>; cookies: Record<string, string> }
interface Answer { status?: number; headers?: [string, string][]; body?: string }
let api: (hop: Hop) => Answer;
let dir: string;
let files = 0;

const mockCurl = async ({ finalUrl, req }: any) => {
  const jar = req.settingSendCookies ? req.cookieJar.cookies.filter(({ domain, path: at }: any) => domain === new URL(finalUrl).hostname && new URL(finalUrl).pathname.startsWith(at || '/')) : [];
  const { status = 200, headers = [], body = '' } = api({
    url: finalUrl,
    headers: Object.fromEntries(req.headers.map(({ name, value }: any) => [name.toLowerCase(), value])),
    cookies: Object.fromEntries(jar.map(({ key, value }: any) => [key, value])),
  });
  const responseBodyPath = path.join(dir, `${files++}.body`);
  fs.writeFileSync(responseBodyPath, body);
  return {
    patch: { url: finalUrl, elapsedTime: 1, bytesRead: body.length }, debugTimeline: [], responseBodyPath,
    headerResults: [{ headers: headers.map(([name, value]) => ({ name, value })), version: 'HTTP/1.1', code: status, reason: '' }],
  };
};
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => mockCurl(options),
}));

const HOST = 'http://api.test';
const BEARER = { headers: [{ name: 'Authorization', value: 'Bearer {{ _.token }}' }] };
const REFUSED = { Viewer: 'refused', Support: 'refused' } as const;
let workspaceId: string;
let baseId: string;
let me: Request;

const request = (name: string, patch: Partial<Request> = {}) => models.request.create({ parentId: workspaceId, name, url: `${HOST}/${name}`, ...patch });
const user = async (role: string, data: object = {}, cookies: Record<string, string> = {}, at = '/') => {
  const environment = await models.environment.create({ parentId: baseId, name: role, data, testUser: { role, checkRequestId: me._id } });
  const jar = await models.cookieJar.getForSending(workspaceId, environment._id);
  await models.cookieJar.update(jar, { cookies: Object.entries(cookies).map(([key, value]) => ({ id: key, key, value, domain: 'api.test', path: at, hostOnly: true })) as any });
  return environment;
};
const run = async () => runAccessMatrix({ workspaceId, requests: await listRunnableRequests(workspaceId), users: matrixUsers(await models.environment.findByParentId(baseId)) });
const states = async () => {
  const { rows, columns, cells } = await run();
  const row = cells[rows.findIndex(({ name }) => name === 'admin')];
  return Object.fromEntries(columns.map(({ name }, index) => [name, row[index].state]));
};
// a load balancer's cookie, another on each answer
const balanced = (answer: Answer): Answer => ({ ...answer, headers: [...answer.headers || [], ['Set-Cookie', `AWSALB=lb${files}; Path=/`]] });
const isAdmin = (url: string) => url.includes('/admin');

beforeEach(async () => {
  await globalBeforeEach();
  await models.project.all();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-login-'));
  workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  baseId = (await models.environment.getOrCreateForParentId(workspaceId))._id;
  me = await request('me', BEARER);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('an ordinary API comes out as expected', () => {
  it('with a Bearer token from the environment, behind a load balancer', async () => {
    api = ({ url, headers }) => balanced({ status: !headers.authorization ? 401 : isAdmin(url) ? 403 : 200 });
    await request('admin', { ...BEARER, access: { ...REFUSED, '': 'refused' } });
    await user('Viewer', { token: 'v' });
    await user('Support', { token: 's' });
    expect(await states()).toEqual({ 'Viewer': 'expected', 'Support': 'expected', 'Signed out': 'expected' });
  });

  it.each(['the same', 'another'])('with a session cookie that is %s each time, and one for a signed out caller too', async kind => {
    const session = (value?: string): [string, string][] => value && kind === 'the same' ? [] : [['Set-Cookie', `session=${value ? `${value.split('-')[0]}-${files}` : `anonymous-${files}`}; Path=/`]];
    api = ({ url, cookies }) => balanced({ status: !/^[vs]-/.test(cookies.session || '') ? 401 : isAdmin(url) ? 403 : 200, headers: session(cookies.session) });
    await models.request.update(me, { headers: [] });
    await request('admin', { access: { ...REFUSED, '': 'refused' } });
    await user('Viewer', {}, { session: 'v-0' });
    await user('Support', {}, { session: 's-0' });
    expect(await states()).toEqual({ 'Viewer': 'expected', 'Support': 'expected', 'Signed out': 'expected' });
  });

  it("with each user's own API key, in a header or in the URL", async () => {
    api = ({ url, headers }) => ({ status: !headers['x-api-key'] && !/key=\w/.test(url) ? 401 : isAdmin(url) ? 403 : 200 });
    for (const patch of [{ headers: [{ name: 'X-API-Key', value: '{{ _.key }}' }] }, { headers: [], parameters: [{ name: 'api_key', value: '{{ _.key }}' }] }]) {
      await models.request.update(me, patch);
      const admin = await request('admin', { ...patch, access: { ...REFUSED } });
      const users = [await user('Viewer', { key: 'v1' }), await user('Support', { key: 's1' })];
      expect(await states()).toMatchObject({ Viewer: 'expected', Support: 'expected' });
      await Promise.all([admin].map(models.request.remove));
      await Promise.all(users.map(models.environment.remove));
      me = (await models.request.getById(me._id))!;
    }
  });
});

describe("a login only the API's own names carry", () => {
  it.each(['with', 'without'])("is as good as any, %s a tenant's header beside it", async tenant => {
    api = ({ url, headers }) => balanced({ status: !headers['x-session'] ? 401 : isAdmin(url) ? 403 : 200 });
    const headers = [{ name: 'X-Session', value: '{{ _.session }}' }, ...tenant === 'with' ? [{ name: 'X-Tenant', value: '{{ _.tenant }}' }] : []];
    await models.request.update(me, { headers });
    await request('admin', { headers, access: { ...REFUSED, '': 'refused' } });
    await user('Viewer', { session: 'v', tenant: 'one' });
    await user('Support', { session: 's', tenant: 'two' });
    expect(await states()).toEqual({ 'Viewer': 'expected', 'Support': 'expected', 'Signed out': 'expected' });
  });

  it('is so with a session cookie beside a tenant of the user, and an ID for each request', async () => {
    api = ({ url, cookies }) => balanced({ status: !cookies.sid ? 401 : isAdmin(url) ? 403 : 200 });
    const headers = [{ name: 'X-Tenant', value: '{{ _.tenant }}' }, { name: 'X-Request-Id', value: "{% uuid 'v4' %}" }];
    await models.request.update(me, { headers });
    await request('admin', { headers, access: { ...REFUSED } });
    await user('Viewer', { tenant: 'one' }, { sid: 'v' });
    await user('Support', { tenant: 'two' }, { sid: 's' });
    expect(await states()).toMatchObject({ Viewer: 'expected', Support: 'expected' });
  });
});

describe('a login that a script puts in', () => {
  const script = (value: string) => ({ headers: [], preRequestScript: `insomnia.request.headers.add({ key: 'X-Session', value: ${value} });` });
  const sent = async (value: string) => {
    api = ({ url, headers }) => ({ status: !headers['x-session'] ? 401 : isAdmin(url) ? 403 : 200 });
    await models.request.update(me, script(value));
    await request('admin', { ...script(value), access: { ...REFUSED, '': 'refused' } });
    await user('Viewer', { id: 'user-one' });
    await user('Support', { id: 'user-two' });
    return states();
  };
  it("is the user's when it's the same each time", async () => {
    expect(await sent("'s-' + insomnia.environment.get('id')")).toEqual({ 'Viewer': 'expected', 'Support': 'expected', 'Signed out': 'expected' });
  });
  it("isn't known to be when it's another each time", async () => {
    expect(await sent("'s-' + Math.random()")).toMatchObject({ Viewer: 'untested', Support: 'untested' });
  });
});

describe("a signed out caller without the user's tenant", () => {
  const TENANT = { name: 'X-Tenant', value: '{{ _.tenant }}' };
  // open to anyone who names a tenant
  const open = ({ headers }: Hop): Answer => ({ status: headers['x-tenant'] ? 200 : 403 });
  const signedOut = async (patch: Partial<Request>, users: [object, Record<string, string>?][]) => {
    api = open;
    await request('admin', { ...patch, access: { '': 'refused' } });
    for (const [index, [data, cookies]] of users.entries()) {
      await user(['Viewer', 'Support'][index], data, cookies);
    }
    return (await states())['Signed out'];
  };
  const both = [...BEARER.headers, TENANT];
  it.each<[string, Partial<Request>, [object, Record<string, string>?][], string]>([
    ['a token', { headers: both }, [[{ token: 'v', tenant: 'one' }], [{ token: 's', tenant: 'two' }]], 'unclear'],
    ['the one user\'s token', { headers: both }, [[{ token: 'v', tenant: 'one' }]], 'unclear'],
    ['a token in the auth', { headers: [TENANT], authentication: { type: 'bearer', token: '{{ _.token }}' } }, [[{ token: 'v', tenant: 'one' }], [{ token: 's', tenant: 'two' }]], 'unclear'],
    ['a session', { headers: [TENANT] }, [[{ tenant: 'one' }, { sid: 'v' }], [{ tenant: 'two' }, { sid: 's' }]], 'unclear'],
    // which may be the login itself
    ["a load balancer's cookie", { headers: [TENANT] }, [[{ tenant: 'one' }, { AWSALB: 'v' }], [{ tenant: 'two' }, { AWSALB: 's' }]], 'expected'],
    ['nothing else', { headers: [TENANT] }, [[{ tenant: 'one' }], [{ tenant: 'two' }]], 'expected'],
    ['an ID for each request', { headers: [TENANT, { name: 'X-Request-Id', value: "{% uuid 'v4' %}" }] }, [[{ tenant: 'one' }], [{ tenant: 'two' }]], 'expected'],
  ])('that went with %s', async (_with, patch, users, expected) => {
    expect(await signedOut(patch, users)).toBe(expected);
  });
  it('is refused as expected with a token and an ID for each request, or the tenant all have', async () => {
    api = ({ headers }) => ({ status: headers.authorization ? 200 : 401 });
    const headers = [...both, { name: 'X-Request-Id', value: "{% uuid 'v4' %}" }];
    await request('admin', { headers, access: { '': 'refused' } });
    await user('Viewer', { token: 'v', tenant: 'one' });
    await user('Support', { token: 's', tenant: 'one' });
    expect((await states())['Signed out']).toBe('expected');
  });
  it("doesn't show that a user with no check request is signed in", async () => {
    api = hop => isAdmin(hop.url) ? { status: 401 } : open(hop);
    await models.request.update(me, { headers: both, access: { Viewer: 'allowed' } });
    await request('admin', { headers: both, access: { Viewer: 'refused' } });
    const viewer = await user('Viewer', { token: 'dead', tenant: 'one' });
    await models.environment.update(viewer, { testUser: { role: 'Viewer' } });
    expect((await states()).Viewer).toBe('unclear');
  });
});

describe('a refusal that shows nothing about the user', () => {
  it("isn't as expected with a second login that the check didn't have", async () => {
    api = ({ url, headers, cookies }) => ({ status: url.endsWith('/me') && (cookies.sid || headers.authorization) ? 200 : 401 });
    const key = { name: 'X-API-Key', value: '{{ _.key }}' };
    const admin = await request('admin', { headers: [...BEARER.headers, key], access: { ...REFUSED } });
    await user('Viewer', { token: 'v', key: 'dead-one' }, { sid: 'v' });
    await user('Support', { token: 's', key: 'dead-two' }, { sid: 's' });
    expect(await states()).toMatchObject({ Viewer: 'unclear', Support: 'unclear' });
    await models.request.update(me, { headers: [] });
    await models.request.update(admin, BEARER);
    expect(await states()).toMatchObject({ Viewer: 'unclear', Support: 'unclear' });
    // and is with a key that everyone sends
    await models.request.update(admin, { headers: [{ name: 'X-API-Key', value: 'gateway' }] });
    expect(await states()).toMatchObject({ Viewer: 'expected', Support: 'expected' });
  });

  it.each([['path', '/shop', `${HOST}/admin`], ['host', '/', 'http://other.test/admin']])("isn't as expected with an anonymous session of the same name, from another %s", async (_what, at, url) => {
    let given = 0;
    api = hop => hop.url.endsWith('/me')
      ? { status: hop.cookies.sid === 'viewer' ? 200 : 401 }
      : { status: 401, headers: hop.cookies.sid ? [] : [['Set-Cookie', `sid=anonymous-${given++}; Path=${at === '/' ? '/' : '/admin'}`]] };
    await models.request.update(me, { headers: [], url: `${HOST}/shop/me` });
    // (whichever goes first gets the session, and the other has it)
    await request('admin', { url: `${url}/a`, access: { Viewer: 'refused' } });
    await request('admin2', { url: `${url}/b`, access: { Viewer: 'refused' } });
    await user('Viewer', {}, { sid: 'viewer' }, at);
    const { cells } = await run();
    expect(cells.flat().filter(({ expectation, state }) => expectation && state === 'expected')).toEqual([]);
    expect(cells.flat().filter(({ expectation }) => expectation)).toHaveLength(2);
  });

  it("isn't when only the user's tenant went, and not the session", async () => {
    api = ({ cookies }) => ({ status: cookies.sid ? 200 : 401 });
    const headers = [{ name: 'X-Tenant', value: '{{ _.tenant }}' }];
    await models.request.update(me, { headers });
    await request('admin', { url: 'http://other.test/admin', headers, access: { ...REFUSED } });
    await user('Viewer', { tenant: 'one' }, { sid: 'v' });
    await user('Support', { tenant: 'two' }, { sid: 's' });
    expect(await states()).toMatchObject({ Viewer: 'unclear', Support: 'unclear' });
  });

  it("isn't when two roles have one token, and an ID each in the query", async () => {
    api = ({ url, headers }) => ({ status: !headers.authorization ? 401 : isAdmin(url) ? 403 : 200 });
    await request('admin', { ...BEARER, parameters: [{ name: 'user', value: '{{ _.id }}' }], access: { ...REFUSED } });
    await user('Viewer', { token: 'same', id: 'u-1' });
    await user('Support', { token: 'same', id: 'u-2' });
    expect(await states()).toMatchObject({ Viewer: 'untested', Support: 'untested' });
  });

  it("isn't as expected when the request has no login, only a load balancer's cookie", async () => {
    api = ({ headers }) => balanced({ status: headers.authorization ? 200 : 401 });
    await request('admin', { access: { Viewer: 'refused' } });
    await user('Viewer', { token: 'v' });
    expect((await states()).Viewer).toBe('unclear');
  });

  it.each(['with', 'without'])("isn't when two roles have one token, %s a load balancer's cookies", async cookies => {
    api = ({ url, headers }) => (cookies === 'with' ? balanced : (answer: Answer) => answer)({ status: !headers.authorization ? 401 : isAdmin(url) ? 403 : 200 });
    await request('admin', { ...BEARER, access: { ...REFUSED } });
    await user('Viewer', { token: 'same' });
    await user('Support', { token: 'same' });
    expect(await states()).toMatchObject({ Viewer: 'untested', Support: 'untested' });
  });

  it("isn't when the check was only down for a signed out caller", async () => {
    let asked = 0;
    api = ({ url }) => ({ status: isAdmin(url) ? 401 : asked++ ? 200 : 503 });
    await request('admin', { ...BEARER, access: { Viewer: 'refused' } });
    await user('Viewer', { token: 'expired' });
    expect((await states()).Viewer).toBe('unclear');
  });

  it("isn't when two roles get a token each from the same client credentials", async () => {
    let tokens = 0;
    api = ({ url, headers }) => url.endsWith('/token')
      ? { body: JSON.stringify({ access_token: `t${tokens++}`, expires_in: 3600 }), headers: [['Content-Type', 'application/json']] }
      : { status: !headers.authorization ? 401 : isAdmin(url) ? 403 : 200 };
    const authentication = { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: `${HOST}/token`, clientId: '{{ _.app }}', clientSecret: 'secret' };
    await models.request.update(me, { authentication, headers: [] });
    await request('admin', { authentication, access: { ...REFUSED } });
    await user('Viewer', { app: 'one' });
    const support = await user('Support', { app: 'one' });
    expect(await states()).toMatchObject({ Viewer: 'untested', Support: 'untested' });
    // and is when each has its own
    await models.environment.update(support, { data: { app: 'two' } });
    expect(await states()).toMatchObject({ Viewer: 'expected', Support: 'expected' });
  });

  it("isn't when the request's own OAuth token is dead, unless it answers 403", async () => {
    let status = 401;
    api = ({ headers }) => ({ status: headers.authorization === 'Bearer live' ? 200 : headers.authorization ? status : 401 });
    const authentication = { type: 'oauth2', grantType: 'authorization_code', accessTokenUrl: `${HOST}/token`, authorizationUrl: `${HOST}/auth`, clientId: 'app' };
    await models.request.update(me, { authentication, headers: [] });
    const admin = await request('admin', { authentication, access: { Viewer: 'refused' } });
    const viewer = await user('Viewer');
    await saveToken(me._id, authentication as any, { accessToken: 'live' }, await testUserIdentity(viewer._id));
    await saveToken(admin._id, authentication as any, { accessToken: 'revoked' }, await testUserIdentity(viewer._id));
    expect((await states()).Viewer).toBe('unclear');
    status = 403;
    expect((await states()).Viewer).toBe('expected');
  });
});
