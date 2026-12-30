import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import { checkTestHosts } from '../../common/test-hosts';
import { testUserIdentity } from '../../common/test-users';
import * as models from '../../models';
import type { Environment } from '../../models/environment';
import type { Request } from '../../models/request';
import * as plugins from '../../plugins';
import { runFuzz } from '../fuzz-run';
import { runLoadTest } from '../load-test';
import { setMetadataGuard } from '../metadata-hosts';
import { saveToken } from '../o-auth-2/token-source';
import { setRequestPolicy } from '../request-policy';
import { runRequests, sendForRun } from '../runner';
import { runRequestSecurityTests } from '../security-tests';
import { changeCookies } from '../set-cookie-util';
import { hostsOf, openTestUser, sendAsTestUser, signInTestUser } from '../test-send';

window.app = electron.app;

// (the mocked ones run out)
jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));

// an API in place of libcurl: each hop is one call to it
interface Hop { url: string; method: string; headers: Record<string, string>; cookies: Record<string, string>; certificates: number; fresh: boolean }
interface Answer { status?: number; headers?: [string, string][]; body?: string }
let api: (hop: Hop) => Answer | Promise<Answer>;
let hops: Hop[];
let dir: string;
const mockCurl = async ({ finalUrl, req, certificates }: any) => {
  const host = new URL(finalUrl).hostname;
  const jar = req.settingSendCookies ? req.cookieJar.cookies.filter(({ domain }: any) => domain === host) : [];
  const hop: Hop = {
    url: finalUrl, method: req.method, certificates: certificates.length, fresh: !!req.freshConnection,
    headers: Object.fromEntries(req.headers.map(({ name, value }: any) => [name.toLowerCase(), value])),
    cookies: Object.fromEntries(jar.map(({ key, value }: any) => [key, value])),
  };
  hops.push(hop);
  const { status = 200, headers = [], body = '' } = await api(hop);
  const responseBodyPath = path.join(dir, `${hops.length}.body`);
  fs.writeFileSync(responseBodyPath, body);
  return {
    patch: { url: finalUrl, elapsedTime: 1, bytesRead: body.length },
    debugTimeline: [],
    headerResults: [{ headers: headers.map(([name, value]) => ({ name, value })), version: 'HTTP/1.1', code: status, reason: '' }],
    responseBodyPath,
  };
};
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => mockCurl(options),
}));

const HOST = 'http://api.test';
const onlyApi = checkTestHosts(['api.test']);
const cookieValues = async (jarOf: string) => Object.fromEntries((await models.cookieJar.getById(`jar_${jarOf}`))?.cookies.map(({ key, value }) => [key, value]) || []);
const cookie = (key: string, value: string) => ({ id: key, key, value, domain: 'api.test', path: '/', secure: false, httpOnly: false, expires: null });

describe('sending as test users', () => {
  let workspaceId: string;
  let base: Environment;
  let ana: Environment;
  let ben: Environment;
  let plain: Environment;
  let signIn: Request;
  let me: Request;

  const request = (patch: object = {}) => models.request.create({ parentId: workspaceId, name: 'Orders', url: `${HOST}/orders`, ...patch });

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-send-'));
    hops = [];
    // signs in whoever the X-User header says, and knows them by their cookie
    api = ({ url, headers, cookies }) => {
      if (new URL(url).pathname === '/login') {
        return { status: 302, headers: [['Set-Cookie', `sid=${headers['x-user']}-session; Path=/`], ['Location', '/home']] };
      }
      return cookies.sid ? { body: `{"user":"${cookies.sid.split('-')[0]}"}` } : { status: 401 };
    };
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    base = await models.environment.getOrCreateForParentId(workspaceId);
    signIn = await request({ name: 'Sign in', url: `${HOST}/login`, method: 'POST', settingFollowRedirects: 'on', headers: [{ name: 'X-User', value: '{{ _.user }}' }] });
    me = await request({ name: 'Me', url: `${HOST}/me` });
    const user = (name: string) => models.environment.create({ parentId: base._id, name, data: { user: name.toLowerCase(), token: `${name}-token-1` }, testUser: { role: name, signInRequestId: signIn._id, checkRequestId: me._id } });
    [ana, ben] = [await user('Ana'), await user('Ben')];
    plain = await models.environment.create({ parentId: base._id, name: 'Staging', data: { user: 'staging' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setMetadataGuard(() => false);
    setRequestPolicy(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const send = async (requestId: string, environmentId: string | null, options: Parameters<typeof sendAsTestUser>[3] = {}) =>
    sendAsTestUser(requestId, await openTestUser(workspaceId, environmentId), { checkUrl: onlyApi }, options);

  describe('signing in', () => {
    it('goes on a connection of its own, as does all that is sent for a user', async () => {
      await signInTestUser(ana._id, { checkUrl: onlyApi });
      const usual = api;
      api = hop => new URL(hop.url).pathname === '/token' ? { body: '{"access_token":"made-token-0001"}', headers: [['Content-Type', 'application/json']] } : usual(hop);
      const orders = await request({ authentication: { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: `${HOST}/token`, clientId: 'app', clientSecret: 's' } });
      await send(orders._id, ana._id);
      expect(hops.map(({ url, fresh }) => [new URL(url).pathname, fresh])).toEqual([['/login', true], ['/home', true], ['/token', true], ['/orders', true]]);
    });

    it("keeps each user's cookies apart, and the collection's alone", async () => {
      expect(await signInTestUser(ana._id, { checkUrl: onlyApi })).toMatchObject({ statusCode: 200, url: `${HOST}/login`, method: 'POST' });
      await signInTestUser(ben._id, {});

      expect([await cookieValues(ana._id), await cookieValues(ben._id), await cookieValues(workspaceId)]).toEqual([{ sid: 'ana-session' }, { sid: 'ben-session' }, {}]);
      expect((await send(me._id, ana._id)).body).toBe('{"user":"ana"}');
      expect((await send(me._id, ben._id)).body).toBe('{"user":"ben"}');
    });

    it('starts from no cookies, and keeps the old ones when nothing answers', async () => {
      const jar = await models.cookieJar.getForSending(workspaceId, ana._id);
      await models.cookieJar.update(jar, { cookies: [cookie('old', 'x')] });

      expect((await signInTestUser(ana._id, { checkUrl: checkTestHosts(['other.test']) })).error).toMatch(/api\.test isn't one of the hosts/);
      expect(await cookieValues(ana._id)).toEqual({ old: 'x' });

      await signInTestUser(ana._id, {});
      expect(hops[0].cookies).toEqual({});
      expect(await cookieValues(ana._id)).toEqual({ sid: 'ana-session' });
    });

    it("fills only the column's jar when it's for one", async () => {
      const column = await openTestUser(workspaceId, ana._id);
      await signInTestUser(ana._id, {}, column);

      expect(column.jar.cookies.map(({ value }) => value)).toEqual(['ana-session']);
      expect(await cookieValues(ana._id)).toEqual({});
      expect((await sendAsTestUser(me._id, column, {})).statusCode).toBe(200);
    });

    it('says why it was not sent', async () => {
      await models.environment.update(ana, { testUser: { role: 'Ana' } });
      expect((await signInTestUser(ana._id, {})).error).toMatch(/No sign-in request/);

      const elsewhere = await models.request.create({ parentId: (await models.workspace.create({ name: 'Other' }))._id, url: `${HOST}/login` });
      await models.environment.update(ana, { testUser: { role: 'Ana', signInRequestId: elsewhere._id } });
      expect((await signInTestUser(ana._id, {})).error).toMatch(/isn't in the test user's collection/);

      await models.request.remove(elsewhere);
      expect((await signInTestUser(ana._id, {})).error).toMatch(/was deleted/);
      expect(hops).toHaveLength(0);
    });
  });

  describe('every kind of send', () => {
    beforeEach(async () => {
      await signInTestUser(ana._id, {});
      await signInTestUser(ben._id, {});
      hops = [];
    });

    it("goes with the environment's own cookies when it's a test user", async () => {
      await sendForRun(me, { environmentId: ana._id });
      await sendForRun(me, { environmentId: plain._id });
      await sendForRun(me, {});
      expect(hops.map(({ cookies }) => cookies)).toEqual([{ sid: 'ana-session' }, {}, {}]);
    });

    it('stores what an answer sets in the jar it was sent with', async () => {
      api = () => ({ headers: [['Set-Cookie', 'sid=new; Path=/']] });
      await sendForRun(me, { environmentId: ana._id });
      expect([await cookieValues(ana._id), await cookieValues(ben._id), await cookieValues(workspaceId)]).toEqual([{ sid: 'new' }, { sid: 'ben-session' }, {}]);

      await sendForRun(me, { environmentId: plain._id });
      expect([await cookieValues(ben._id), await cookieValues(workspaceId)]).toEqual([{ sid: 'ben-session' }, { sid: 'new' }]);
      expect(await models.cookieJar.getById(`jar_${plain._id}`)).toBeNull();
    });

    it('makes no jar, and changes none, for a user deleted while its request is on the way', async () => {
      api = async () => {
        await models.environment.remove(ana);
        return { headers: [['Set-Cookie', 'sid=late; Path=/']] };
      };
      expect((await sendForRun(me, { environmentId: ana._id })).stored.statusCode).toBe(200);
      expect([await models.cookieJar.getById(`jar_${ana._id}`), await cookieValues(workspaceId)]).toEqual([null, {}]);
    });

    it("ends a user's run when it's deleted, rather than going on as nobody", async () => {
      api = async () => {
        await models.environment.remove(ana);
        return {};
      };
      const { results } = await runRequests([{ request: me, folders: [] }, { request: me, folders: [] }], { environmentId: ana._id });
      expect(hops).toHaveLength(1);
      expect(results[1].error).toMatch(/test user's environment was deleted/);
    });

    it("ends a load test's sends when its user is deleted, and says why", async () => {
      api = async () => {
        await models.environment.remove(ana);
        return {};
      };
      const { requests, failed, failures } = await runLoadTest([{ request: me, folders: [] }], { virtualUsers: 1, durationMs: 1000, thinkTimeMs: 100, environmentId: ana._id });
      expect(hops.map(({ cookies }) => cookies)).toEqual([{ sid: 'ana-session' }]);
      expect(failed).toBe(requests - 1);
      expect(failures).toEqual([{ reason: expect.stringMatching(/test user's environment was deleted/), count: failed }]);
    });

    it("renders the cookie and response tags with the user's own", async () => {
      const tagged = await request({
        headers: [
          { name: 'X-Cookie', value: `{% cookie '${HOST}/', 'sid' %}` },
          { name: 'X-Who', value: `{% response 'body', '${me._id}', 'b64::JC51c2Vy::46b', 'never', 60 %}` },
        ],
      });
      await sendForRun(me, { environmentId: ana._id });
      // the newest response is ana's: ben has none, and doesn't get hers
      await expect(sendForRun(tagged, { environmentId: ben._id })).rejects.toThrow('No responses for request');
      await sendForRun(me, { environmentId: ben._id });
      hops = [];
      await sendForRun(tagged, { environmentId: ana._id });
      await sendForRun(tagged, { environmentId: ben._id });
      expect(hops.map(({ headers }) => [headers['x-cookie'], headers['x-who']])).toEqual([['ana-session', 'ana'], ['ben-session', 'ben']]);
    });
  });

  it("a response tag doesn't read what the environment's last user got", async () => {
    const who = `{% response 'body', '${me._id}', 'b64::JC51c2Vy::46b', 'never', 60 %}`;
    const tagged = await request({ headers: [{ name: 'X-Who', value: who }] });
    const signInAndRead = async () => {
      await signInTestUser(ana._id, {});
      await sendForRun(me, { environmentId: ana._id });
      hops = [];
      await sendForRun(tagged, { environmentId: ana._id });
      return hops[0].headers['x-who'];
    };
    expect(await signInAndRead()).toBe('ana');
    for (const testUser of [{ role: 'Viewer', signInRequestId: signIn._id }, null, { role: 'Viewer', signInRequestId: signIn._id }]) {
      await models.environment.update(ana, { testUser });
      if (testUser) {
        await expect(sendForRun(tagged, { environmentId: ana._id })).rejects.toThrow('No responses for request');
        expect(await signInAndRead()).toBe('ana');
      }
    }
  });

  describe('OAuth 2.0 tokens', () => {
    const oauth = { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: `${HOST}/token`, clientId: 'app', clientSecret: 's' } as const;
    let given: number;

    beforeEach(() => {
      given = 0;
      api = ({ url }) => url.endsWith('/token') ? { body: `{"access_token":"token-${++given}"}` } : {};
    });
    const tokensSent = () => hops.filter(({ url }) => !url.endsWith('/token')).map(({ headers }) => headers.authorization);

    it('are one for each test user, and shared by the other environments', async () => {
      const orders = await request({ authentication: oauth });
      for (const id of [plain._id, ana._id, ben._id, ana._id, base._id]) {
        await sendForRun(orders, { environmentId: id });
      }
      expect(tokensSent()).toEqual(['Bearer token-1', 'Bearer token-2', 'Bearer token-3', 'Bearer token-2', 'Bearer token-1']);
    });

    it("are asked for with the user's environment and cookies", async () => {
      const jar = await models.cookieJar.getForSending(workspaceId, ana._id);
      await models.cookieJar.update(jar, { cookies: [cookie('sid', 'ana-session')] });
      const orders = await request({ authentication: oauth });
      await sendForRun(orders, { environmentId: ana._id });
      expect(hops[0]).toMatchObject({ url: `${HOST}/token`, cookies: { sid: 'ana-session' } });
      expect((await models.response.getLatestByParentId(`${orders._id}.other`))?.environmentId).toBe(ana._id);
    });

    it("aren't the next user's once the role changes, or it's marked anew, and stay when the cookies are cleared", async () => {
      const orders = await request({ authentication: oauth });
      const sendAs = async () => {
        hops = [];
        await sendForRun(orders, { environmentId: ana._id });
        return tokensSent()[0];
      };
      expect([await sendAs(), await sendAs()]).toEqual(['Bearer token-1', 'Bearer token-1']);
      await changeCookies(`jar_${ana._id}`, () => []);
      await models.environment.update(ana, { name: 'Ana 2', testUser: { role: 'Ana', checkRequestId: me._id } });
      expect(await sendAs()).toBe('Bearer token-1');

      await models.environment.update(ana, { testUser: { role: 'Viewer' } });
      expect([await sendAs(), await sendAs()]).toEqual(['Bearer token-2', 'Bearer token-2']);
      await models.environment.update(ana, { testUser: null });
      await models.environment.update(ana, { testUser: { role: 'Viewer' } });
      expect(await sendAs()).toBe('Bearer token-3');
    });

    it('that fail are an error in a test, not a request without one', async () => {
      api = ({ url }) => url.endsWith('/token') ? { status: 500 } : {};
      const orders = await request({ authentication: oauth });
      expect((await send(orders._id, ana._id)).error).toMatch(/token could not be fetched/);
      expect(tokensSent()).toEqual([]);

      // an ordinary send goes without, as it does
      await sendForRun(orders, { environmentId: ana._id });
      expect(tokensSent()).toEqual([undefined]);
    });
  });

  describe('the hosts it may send to', () => {
    it('hold for the request, and each redirect of a sign-in', async () => {
      const other = await request({ url: 'http://other.test/orders' });
      expect((await send(other._id, ana._id)).error).toBe("Not sent: other.test isn't one of the hosts this may test");
      expect(hops).toHaveLength(0);

      api = () => ({ status: 302, headers: [['Location', 'http://other.test/home']] });
      expect((await signInTestUser(ana._id, { checkUrl: onlyApi })).error).toMatch(/other\.test/);
      expect(hops.map(({ url }) => url)).toEqual([`${HOST}/login`]);
    });

    it("refuse a host that isn't written plainly, and an ordinary send goes as it's written", async () => {
      const odd = await request({ url: 'http://api.test\\@other.test/x', settingEncodeUrl: false });
      expect((await send(odd._id, ana._id)).error).toMatch(/^Not sent/);
      setMetadataGuard(() => true);
      await expect(sendForRun(odd, {})).rejects.toThrow(/isn't written plainly/);
      setMetadataGuard(() => false);
      setRequestPolicy(() => {});
      await expect(sendForRun(odd, {})).rejects.toThrow(/isn't written plainly/);
      setRequestPolicy(null);
      expect(hops).toHaveLength(0);

      await sendForRun(odd, {});
      expect(hops.map(({ url }) => url)).toEqual(['http://api.test\\@other.test/x']);
    });

    it('hold for token requests', async () => {
      const orders = await request({ authentication: { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'http://auth.test/token', clientId: 'app', clientSecret: 's' } });
      expect((await send(orders._id, ana._id)).error).toMatch(/auth\.test isn't one of the hosts/);
      expect(hops).toHaveLength(0);
    });

    it('hold for the requests that response tags send', async () => {
      const token = await request({ url: 'http://auth.test/token' });
      const orders = await request({ headers: [{ name: 'X-Token', value: `{% response 'body', '${token._id}', 'b64::JC51c2Vy::46b', 'always', 60 %}` }] });
      expect((await send(orders._id, ana._id)).error).toMatch(/auth\.test isn't one of the hosts/);
      expect(hops).toHaveLength(0);
    });

    it('hold for what a plugin sends on the way', async () => {
      const other = await request({ url: 'http://other.test/orders' });
      jest.spyOn(plugins, 'getRequestHooks').mockResolvedValue([{ plugin: { name: 'p' }, hook: async ({ network, request }: any) => {
        if (request.getId() === me._id) {
          await network.sendRequest(other);
        }
      } }] as any);
      expect((await send(me._id, ana._id)).error).toMatch(/other\.test/);
      expect(hops).toHaveLength(0);
    });

    it('hold for the security tests and the fuzzer, redirects included, and for no other send', async () => {
      api = ({ url }) => url.includes('other.test') ? {} : { status: 302, headers: [['Location', 'http://other.test/']] };
      const other = await request({ url: 'http://other.test/orders' });
      await expect(runFuzz(me._id, { pointIds: [], payloads: [], checkUrl: onlyApi })).rejects.toThrow(/other\.test/);
      await expect(runRequestSecurityTests(other._id, { checkUrl: onlyApi, rateLimitRequests: 0 })).rejects.toThrow(/other\.test/);
      expect(hops.map(({ url }) => url)).toEqual([`${HOST}/me`]);

      await sendForRun(other, {});
      expect(hops[1].url).toBe('http://other.test/orders');
    });
  });

  describe('one request', () => {
    it('follows no redirect, and says where it leads without the values', async () => {
      api = () => ({ status: 302, headers: [['Location', '/sign-in?next=%2Forders&code=s3cret#x']] });
      expect(await send(me._id, ana._id)).toMatchObject({ statusCode: 302, redirectTo: `${HOST}/sign-in?next=&code=` });
      expect(hops).toHaveLength(1);
    });

    it.each([['POST', {}], ['GET', { preRequestScript: "insomnia.request.method = 'DELETE';" }]])('is sent only as GET or HEAD, after its script (%s)', async (method, patch) => {
      const orders = await request({ method, ...patch });
      expect((await send(orders._id, ana._id)).error).toMatch(/Only GET and HEAD/);
      expect(hops).toHaveLength(0);
    });

    it('stops the column when its environment is deleted or unmarked', async () => {
      const [first, second] = [await openTestUser(workspaceId, ana._id), await openTestUser(workspaceId, ben._id)];
      await models.environment.remove(ana);
      await models.environment.update(ben, { testUser: null });
      await expect(sendAsTestUser(me._id, first, {})).rejects.toThrow(/deleted/);
      await expect(sendAsTestUser(me._id, second, {})).rejects.toThrow(/no longer marked/);
      await expect(openTestUser(workspaceId, plain._id)).rejects.toThrow();
      expect(hops).toHaveLength(0);
    });

    it('keeps the cookies an answer sets in the column, and nothing else of it', async () => {
      await signInTestUser(ana._id, {});
      const kept = fs.readdirSync(dir);
      const before = (await models.response.all()).length;
      api = ({ cookies }) => ({ headers: [['Set-Cookie', `sid=${cookies.sid}+; Path=/`]] });
      const column = await openTestUser(workspaceId, ana._id);
      await sendAsTestUser(me._id, column, {});
      await sendAsTestUser(me._id, column, {});
      expect(column.jar.cookies.map(({ value }) => value)).toEqual(['ana-session++']);
      expect(await cookieValues(ana._id)).toEqual({ sid: 'ana-session' });
      expect((await models.response.all()).length).toBe(before);
      expect(fs.readdirSync(dir)).toEqual(kept);
    });

    it('sends nothing once stopped', async () => {
      const controller = new AbortController();
      controller.abort();
      expect((await sendAsTestUser(me._id, await openTestUser(workspaceId, ana._id), { signal: controller.signal })).error).toBe('Stopped');
      expect(hops).toHaveLength(0);
    });
  });

  describe('the credentials that went', () => {
    const credentials = async (id: string, environment: Environment, others: Environment[]) => (await send(id, environment._id, { otherEnvironmentIds: others.map(({ _id }) => _id) })).credentials;

    it('tell users apart, and are none for a request with none', async () => {
      const bearer = await request({ authentication: { type: 'bearer', token: '{{ _.token }}' } });
      const [first, second] = [await credentials(bearer._id, ana, [ben]), await credentials(bearer._id, ben, [ana])];
      expect([first.length, second.length]).toEqual([1, 1]);
      expect(first).not.toEqual(second);
      expect(await credentials(bearer._id, ana, [ben])).toEqual(first);
      expect(first).toEqual([{ kind: 'header', made: true, name: 'authorization', hash: expect.stringMatching(/^[0-9a-f]{16}$/) }]);

      expect(await credentials(me._id, ana, [ben])).toEqual([]);
    });

    it("count a header of any name that is the user's own, and mark one that changes each time", async () => {
      const own = await request({ headers: [{ name: 'X-Session', value: '{{ _.token }}' }, { name: 'X-Tenant', value: 'acme' }] });
      const random = await request({ headers: [{ name: 'X-Request-Id', value: "{% uuid 'v4' %}" }] });
      expect(await credentials(own._id, ana, [ben])).toHaveLength(1);
      // (only that there is one, so that it can be missed)
      expect(await credentials(random._id, ana, [ben])).toEqual([expect.objectContaining({ name: 'x-request-id', varies: true })]);
    });

    it('count each cookie as it was sent, and tell one written in the request from the jar', async () => {
      await signInTestUser(ana._id, {});
      const [sent] = await credentials(me._id, ana, [ben]);
      expect(sent).toEqual({ kind: 'cookie', name: 'sid', place: 'api.test/', hash: expect.any(String) });
      // (one that the answer changes is still the one that went)
      api = () => ({ headers: [['Set-Cookie', 'sid=next; Path=/']] });
      expect(await credentials(me._id, ana, [ben])).toEqual([sent]);

      const written = await request({ headers: [{ name: 'Cookie', value: 'tenant=acme' }] });
      expect(await credentials(written._id, ana, [ben])).toEqual(expect.arrayContaining([sent, { kind: 'cookie', name: 'tenant', hash: expect.any(String), written: true }]));
    });

    it('are named by where they are in the URL', async () => {
      const inUrl = await request({ url: 'http://bob:pw@api.test/orders?api_key={{ _.token }}' });
      expect((await credentials(inUrl._id, ana, [ben])).map(({ kind, name }) => [kind, name])).toEqual([['url', 'userinfo'], ['url', 'api_key']]);
    });

    it("say whether two users' auth is the same, and whose an OAuth token is", async () => {
      const authOf = async (authentication: object, environment = ana) => {
        const { authHash, authTokenOf } = await send((await request({ authentication }))._id, environment._id);
        return { authHash, authTokenOf };
      };
      expect(await authOf({})).toEqual({});
      expect(await authOf({ type: 'basic', username: 'a', password: 'b', disabled: true })).toEqual({});
      const bearer = { type: 'bearer', token: '{{ _.token }}' };
      expect((await authOf(bearer)).authHash).toBe((await authOf({ token: '{{ _.token }}', type: 'bearer' })).authHash);
      expect((await authOf(bearer)).authHash).not.toBe((await authOf(bearer, ben)).authHash);

      api = ({ url }) => url.endsWith('/token') ? { body: '{"access_token":"t"}' } : {};
      const oauth = { type: 'oauth2', accessTokenUrl: `${HOST}/token`, clientId: 'app' };
      expect(await authOf({ ...oauth, grantType: 'client_credentials' })).toEqual({ authHash: expect.any(String), authTokenOf: 'settings' });
      const code = await request({ authentication: { ...oauth, grantType: 'authorization_code' } });
      await saveToken(code._id, code.authentication as any, { accessToken: 'kept' }, await testUserIdentity(ana._id));
      expect((await send(code._id, ana._id)).authTokenOf).toBe('user');
    });
  });

  describe('signed out', () => {
    const signedOut = (id: string, others = [ben._id]) => send(id, null, { signedOutLike: ana._id, otherEnvironmentIds: others });

    beforeEach(async () => {
      await signInTestUser(ana._id, {});
      await signInTestUser(ben._id, {});
      hops = [];
    });

    it('sends no credential, by whatever way it would go, and names them', async () => {
      const orders = await request({
        url: 'http://bob:pw@api.test/orders?api_key={{ _.token }}&page=2',
        headers: [
          { name: 'X-Session', value: '{{ _.token }}' }, { name: 'Cookie', value: 'a=1' },
          { name: 'X-Csrf', value: `{% cookie '${HOST}/', 'sid' %}` }, { name: 'X-Tenant', value: 'acme' },
        ],
        parameters: [{ name: 'user', value: '{{ _.user }}' }, { name: 'sort', value: 'asc' }],
        authentication: { type: 'bearer', token: '{{ _.token }}' },
        preRequestScript: "insomnia.request.headers.add({ key: 'X-Signature', value: 'signed-' + insomnia.environment.get('user') });",
      });
      const { statusCode, removed, credentials } = await signedOut(orders._id);
      expect(statusCode).toBe(401);
      expect(hops).toHaveLength(1);
      expect(hops[0]).toMatchObject({ url: `${HOST}/orders?page=2&sort=asc`, cookies: {} });
      expect(hops[0].headers['x-tenant']).toBe('acme');
      expect(Object.keys(hops[0].headers).filter(name => ['x-session', 'cookie', 'x-csrf', 'x-signature', 'authorization'].includes(name))).toEqual([]);
      expect([...removed].sort()).toEqual(['Authorization', 'Cookie', 'X-Csrf', 'X-Session', 'X-Signature', 'api_key (query)', "the URL's user name and password", 'user (query)']);
      expect(credentials).toEqual([]);
    });

    it('goes without the client certificate', async () => {
      await models.clientCertificate.create({ parentId: workspaceId, host: 'api.test', cert: 'c' });
      const orders = await request({ url: 'https://api.test/orders' });
      await sendForRun(orders, { environmentId: ana._id });
      expect((await signedOut(orders._id)).removed).toContain('client certificate');
      expect(hops.map(({ certificates }) => certificates)).toEqual([1, 0]);
    });

    it("keeps a key all users send, such as a gateway's, and says it went", async () => {
      const orders = await request({ headers: [{ name: 'X-Api-Key', value: 'gateway' }], authentication: [{ type: 'apikey', key: 'X-Gateway', value: 'shared', addTo: 'header' }, { type: 'bearer', token: '{{ _.token }}' }] });
      const { credentials } = await signedOut(orders._id);
      expect(hops[0].headers).toMatchObject({ 'x-api-key': 'gateway', 'x-gateway': 'shared' });
      expect(hops[0].headers.authorization).toBeUndefined();
      expect(credentials).toHaveLength(2);
      expect((await send(orders._id, ana._id, { otherEnvironmentIds: [ben._id] })).credentials).toEqual(expect.arrayContaining(credentials));
    });

    it("with one user, takes out all that its environment gives and what's named as a credential", async () => {
      const orders = await request({ headers: [{ name: 'X-Api-Key', value: 'gateway' }, { name: 'X-Session', value: '{{ _.token }}' }, { name: 'X-Tenant', value: 'acme' }] });
      expect((await signedOut(orders._id, [])).removed.sort()).toEqual(['Cookie', 'X-Api-Key', 'X-Session']);
      expect(hops[0].headers['x-tenant']).toBe('acme');
    });

    it("takes out what a plugin's hook adds of the user's", async () => {
      jest.spyOn(plugins, 'getRequestHooks').mockResolvedValue([{ plugin: { name: 'p' }, hook: async ({ request }: any) => {
        request.setHeader('X-Signed', `sig ${request.getEnvironmentVariable('token')}`);
        request.setHeader('Accept-Language', 'de');
      } }] as any);
      expect((await signedOut(me._id)).removed).toContain('X-Signed');
      expect(hops[0].headers).toMatchObject({ 'accept-language': 'de' });
      expect(hops[0].headers['x-signed']).toBeUndefined();
    });

    it("takes out what a plugin's hook adds or changes by any name, as it may be a login of the plugin's own", async () => {
      const orders = await request({ headers: [{ name: 'X-Tenant', value: 'acme' }, { name: 'X-Mode', value: 'plain' }, { name: 'Accept', value: '*/*' }] });
      jest.spyOn(plugins, 'getRequestHooks').mockResolvedValue([{ plugin: { name: 'p' }, hook: async ({ request }: any) => {
        request.setHeader('X-Whatever', 'from-login');
        request.setHeader('X-Mode', 'from-login');
        request.setHeader('Accept', 'application/json');
        request.setParameter('who', 'from-login');
      } }] as any);
      expect((await signedOut(orders._id)).removed).toEqual(expect.arrayContaining(['X-Whatever', 'X-Mode', 'who (query)']));
      expect(JSON.stringify(hops)).not.toContain('from-login');
      expect(hops[0].headers).toMatchObject({ 'x-tenant': 'acme', 'accept': 'application/json' });
    });

    it("isn't sent when a cookie's value is in the path", async () => {
      const orders = await request({ url: `${HOST}/s/{% cookie '${HOST}/', 'sid' %}/orders` });
      expect((await signedOut(orders._id)).error).toMatch(/can't be sent signed out/);
      expect(hops).toHaveLength(0);
    });

    it("runs no after-response script, which would keep its answer for the user it isn't", async () => {
      const orders = await request({ afterResponseScript: "insomnia.environment.set('token', 'gone');" });
      await signedOut(orders._id);
      expect((await models.environment.getById(ana._id))?.data.token).toBe('Ana-token-1');
    });
  });

  describe('as another user, in the security tests', () => {
    it("sends the second user's cookies, even one the two have alike", async () => {
      for (const [{ _id }, sid] of [[ana, 'ana-session'], [ben, 'ben-session']] as const) {
        const jar = await models.cookieJar.getForSending(workspaceId, _id);
        await models.cookieJar.update(jar, { cookies: [cookie('tenant', 'acme'), cookie('sid', sid)] });
      }
      await runRequestSecurityTests(me._id, { environmentId: ana._id, otherEnvironmentId: ben._id, rateLimitRequests: 0 });
      expect(hops.map(({ cookies }) => cookies)).toContainEqual({ tenant: 'acme', sid: 'ben-session' });
    });

    it("runs the pre-request script with each user's environment", async () => {
      const orders = await request({ preRequestScript: "insomnia.request.headers.add({ key: 'X-Auth-Token', value: insomnia.environment.get('token') });" });
      api = () => ({ body: '{"orders":[1,2,3]}' });
      await runRequestSecurityTests(orders._id, { environmentId: ana._id, otherEnvironmentId: ben._id, rateLimitRequests: 0 });
      // (and once without)
      expect(new Set(hops.map(({ headers }) => headers['x-auth-token']).filter(Boolean))).toEqual(new Set(['Ana-token-1', 'Ben-token-1']));
    });
  });

  describe('hostsOf()', () => {
    it("is every user's, with token and tagged requests' hosts, and sends nothing", async () => {
      await models.environment.update(ana, { data: { base: 'http://one.test:8080' } });
      await models.environment.update(ben, { data: { base: 'https://two.test:443' } });
      const login = await request({ url: 'http://login.test/token' });
      const orders = await request({
        url: '{{ _.base }}/orders',
        headers: [{ name: 'X-Token', value: `{% response 'body', '${login._id}', 'b64::JC50::46b', 'always', 60 %}` }],
        authentication: { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'https://auth.test/token' },
      });
      const odd = await request({ name: 'Odd', url: '{{ _.missing }}/x' });
      expect(await hostsOf([orders._id, odd._id], [ana._id, ben._id])).toEqual({
        hosts: ['auth.test', 'login.test', 'one.test:8080', 'two.test'],
        unknown: [{ requestId: odd._id, name: 'Odd' }],
        changing: [],
      });
      expect(hops).toHaveLength(0);
      expect(await models.response.all()).toEqual([]);
    });

    it('names the requests tags send that may change something, without the values in their query', async () => {
      const tag = (id: string, trigger: string) => `{% response 'body', '${id}', 'b64::JC50::46b', '${trigger}', 60 %}`;
      const empty = await request({ name: 'Empty', url: `${HOST}/basket?user={{ _.user }}`, method: 'DELETE' });
      const make = await request({ name: 'Make', url: `${HOST}/orders`, method: 'POST', headers: [{ name: 'X-T', value: tag(empty._id, 'when-expired') }] });
      const read = await request({ name: 'Read', url: `${HOST}/read`, method: 'PUT' });
      const list = await request({ name: 'List', headers: [{ name: 'X-A', value: tag(make._id, 'always') }, { name: 'X-B', value: tag(read._id, 'never') }, { name: 'X-C', value: tag(me._id, 'always') }] });
      expect((await hostsOf([list._id, signIn._id], [ana._id, ben._id])).changing).toEqual([
        { requestId: make._id, name: 'Make', method: 'POST', url: `${HOST}/orders` },
        { requestId: empty._id, name: 'Empty', method: 'DELETE', url: `${HOST}/basket?user=` },
      ]);
      expect(hops).toHaveLength(0);
    });

    it("can't tell a host that isn't written plainly, and takes an international one", async () => {
      const odd = await request({ name: 'Odd', url: 'http://api.test\\@other.test/x', settingEncodeUrl: false });
      const named = await request({ url: 'http://b\u00fccher.test/x' });
      expect(await hostsOf([odd._id, named._id], [ana._id])).toEqual({ hosts: ['xn--bcher-kva.test'], unknown: [{ requestId: odd._id, name: 'Odd' }], changing: [] });
    });
  });
});
