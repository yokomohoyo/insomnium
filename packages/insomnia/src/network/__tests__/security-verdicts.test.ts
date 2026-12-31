import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import { claimsOf, type Fault, hsToken, rsToken, ShopServer } from '../../__jest__/shop-server';
import { AUTH_API_KEY, AUTH_BASIC, AUTH_BEARER, AUTH_DIGEST, AUTH_JWT } from '../../common/constants';
import { securityTestMaxRequests } from '../../common/security-tests';
import { registerSecurityTestTools } from '../../main/mcp/tools/security-tests';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { securityJsonReport, securityMarkdownReport, securitySarifReport } from '../security-report';
import { securityHtmlReport } from '../security-report-html';
import { maskedCheck, runSecurityChecks } from '../security-run';
import { runRequestSecurityTests, type SecurityTestOptions } from '../security-tests';

window.app = electron.app;

// (the mocked ones run out)
jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => (jest.requireActual('../../__jest__/http-curl') as typeof import('../../__jest__/http-curl')).curlOverHttp(options),
}));

// Each test against a server with one mistake, and against it without: what's
// sent and what's concluded, over a real connection
const shop = new ShopServer();
const cookie = (key: string, value: string) => ({ id: key, key, value, domain: 'localhost', path: '/', secure: false, httpOnly: false, hostOnly: true, expires: null });

describe('the security tests against a server', () => {
  let workspaceId: string;

  beforeAll(() => shop.start());
  afterAll(() => shop.stop());
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    shop.reset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const setCookies = async (cookies: object[]) => models.cookieJar.update(await models.cookieJar.getOrCreateForParentId(workspaceId), { cookies: cookies as any });
  const request = (patch: Partial<Request> = {}) => models.request.create({ parentId: workspaceId, name: 'Orders', url: `${shop.origin}/orders`, ...patch });
  const bearer = (token: string): Partial<Request> => ({ authentication: { type: AUTH_BEARER, token } });
  const run = async (patch: Partial<Request>, options: SecurityTestOptions = {}) => {
    const { _id } = await request(patch);
    const result = await runRequestSecurityTests(_id, { rateLimitRequests: 0, ...options });
    return { ...result, by: Object.fromEntries(result.checks.map(check => [check.id, check])), ids: result.findings.map(({ id }) => id) };
  };

  it('finds nothing in a careful one, and shows what it saw refused', async () => {
    const { by, ids } = await run({ ...bearer(rsToken()), url: `${shop.origin}/orders?page=2` });

    expect(ids).toEqual([]);
    for (const id of ['no-credentials', 'token-signature', 'token-unsigned', 'cors-any-origin', 'quote-in-parameter']) {
      expect([id, by[id].outcome, by[id].shown]).toEqual([id, 'passed', true]);
    }
  });

  it.each<[Fault, string[]]>([
    ['any-signature', ['token-signature']],
    ['none', ['token-unsigned']],
    ['nOnE', ['token-unsigned']],
    ['any-origin', ['cors-any-origin']],
    ['quote-sort', ['quote-in-parameter']],
  ])('finds one mistake and no other: %s', async (fault, expected) => {
    shop.reset(fault);
    const { ids, evidence, baseline, by } = await run({ ...bearer(hsToken()), url: `${shop.origin}/orders?page=2&sort=date` });

    expect(ids).toEqual(expected);
    // the answer that showed it, and the one it's held against
    expect(evidence.get(expected[0])).toMatchObject({ method: 'GET', url: expect.stringContaining(`${shop.origin}/orders`), statusCode: fault === 'quote-sort' ? 500 : 200 });
    expect(baseline?.sent.get('authorization')).toMatch(/^Bearer eyJ/);
    if (expected[0].startsWith('token-')) {
      expect(evidence.get(expected[0])?.sent.get('authorization')).not.toBe(baseline?.sent.get('authorization'));
    }
    expect(by.baseline.outcome).toBe('passed');
  });

  it('says an open one answers without credentials, and nothing of its tokens', async () => {
    shop.reset('open');
    const { ids, by } = await run(bearer(hsToken()));
    expect(ids).toEqual(['no-credentials']);
    expect(by['token-signature']).toMatchObject({ outcome: 'unclear', note: expect.stringContaining('Without this token the answer was the same') });
  });

  it.each<[Fault, RegExp]>([
    ['fails-on-bad', /The server failed, which isn't a refusal/],
    ['limits-bad', /a limit on how often/],
    ['drops-bad', /Nothing came back/],
    ['redirects-bad', /somewhere else/],
    ['not-found-for-bad', /only a 401 or a 403 is a plain refusal/],
    ['says-no-in-200', /wasn't refused: look at what it gives/],
  ])('passes nothing on an answer that is no refusal: %s', async (fault, why) => {
    shop.reset(fault);
    const { by, ids } = await run(bearer(hsToken()));
    expect(ids).toEqual([]);
    for (const id of ['token-signature', 'token-unsigned']) {
      expect(by[id]).toMatchObject({ outcome: 'unclear', note: expect.stringMatching(why) });
      expect(by[id].shown).toBeUndefined();
    }
  });

  it("knows the collection's text that means refused", async () => {
    shop.reset('says-no-in-200');
    await models.workspace.update((await models.workspace.getById(workspaceId))!, { accessRefusalText: 'not authorized' });
    const { by } = await run(bearer(hsToken()));
    expect(by['token-signature']).toMatchObject({ outcome: 'passed', shown: true });
    // (a HEAD's answer has no text to look for it in)
    const head = await run({ ...bearer(hsToken()), method: 'HEAD' });
    expect([head.by['token-signature'].outcome, head.ids]).toEqual(['unclear', []]);
  });

  describe('where the token is', () => {
    const places: [string, () => Promise<Partial<Request>>, string][] = [
      ['another scheme', async () => ({ headers: [{ name: 'Authorization', value: `Token ${hsToken()}` }] }), "the request's Authorization header"],
      ['no scheme', async () => ({ headers: [{ name: 'Authorization', value: hsToken() }] }), "the request's Authorization header"],
      ['another header', async () => ({ headers: [{ name: 'X-Auth-Token', value: hsToken() }] }), "the request's X-Auth-Token header"],
      ['the jar', async () => {
        await setCookies([cookie('theme', 'dark'), cookie('jwt', hsToken()), cookie('lang', 'en')]);
        return {};
      }, 'the jwt cookie'],
      ['a Cookie header', async () => ({ headers: [{ name: 'Cookie', value: `theme=dark; jwt=${hsToken()}; lang=en` }] }), 'the jwt cookie'],
      ['the query', async () => ({ url: `${shop.origin}/orders?a=1&access_token=${hsToken()}&b=%20x` }), 'the access_token parameter in the URL'],
      ["its auth's query parameter", async () => ({ authentication: { type: AUTH_API_KEY, key: 'access_token', value: hsToken(), addTo: 'queryParams' } }), 'the access_token parameter in the URL'],
    ];

    it.each(places)('changes it in place and nothing else: %s', async (_name, make, evidence) => {
      const patch = await make();
      const good = await run(patch, { only: 'token-signature' });
      expect(good.by['token-signature']).toMatchObject({ outcome: 'passed', shown: true });
      const [asIs, without, changed] = shop.hits.map(({ raw, path, query }) => [path, [...query], raw]);
      const blank = (sent: unknown) => JSON.stringify(sent).replace(/eyJ[\w.-]+/g, 'TOKEN');
      expect(blank(changed)).toBe(blank(asIs));
      expect(changed).not.toEqual(asIs);
      expect(JSON.stringify(without)).not.toContain('eyJ');
      if (/cookie|jar/i.test(_name)) {
        expect(JSON.stringify(without)).toContain('theme=dark; lang=en');
      }

      shop.reset('any-signature');
      const bad = await run(patch);
      expect(bad.findings).toEqual([expect.objectContaining({ id: 'token-signature', evidence })]);
    });

    it('changes it everywhere, or the server would read the good one', async () => {
      const token = hsToken();
      await setCookies([cookie('jwt', token)]);
      const { by } = await run(bearer(token), { only: 'token-signature' });
      expect(by['token-signature'].shown).toBe(true);
      expect(shop.hits[2].cookies.jwt).toBe(/ (.*)/.exec(shop.hits[2].headers.authorization!)![1]);
      expect(shop.hits[2].cookies.jwt).not.toBe(token);
    });

    it("says nothing of a token that a session cookie beside it makes idle: that's no mistake", async () => {
      shop.reset('any-signature');
      await setCookies([cookie('sid', 'ana-session-0001')]);
      const { ids, by } = await run({ ...bearer(hsToken()), url: `${shop.origin}/both` });
      expect(ids).toEqual([]);
      expect([by['no-credentials'].shown, by['token-signature'].outcome, by['token-unsigned'].outcome]).toEqual([true, 'unclear', 'unclear']);
    });

    it('goes with the token of the first send, for an auth that makes another each time', async () => {
      const auth = { type: AUTH_JWT, algorithm: 'HS256', secret: 'an-hmac-secret-of-the-shop-0001', payload: '{"sub":"ana"}', issuedAt: true };
      const { by } = await run({ authentication: auth as any });
      expect(by.baseline.outcome).toBe('passed');
      expect(by['token-signature']).toMatchObject({ outcome: 'passed', shown: true });
    });

    it("isn't tried for a request signed anew each time", async () => {
      const { by } = await run({ headers: [{ name: 'X-Auth-Token', value: hsToken() }], authentication: { type: AUTH_DIGEST, username: 'a', password: 'b' } });
      expect(by['token-signature']).toMatchObject({ outcome: 'skipped', note: expect.stringContaining('signed anew') });
    });
  });

  it('takes nothing back from a cache, or a login that ended on the way, for a verdict', async () => {
    shop.reset('cached', 'any-signature');
    const { ids, by } = await run(bearer(hsToken()), { only: 'token-signature' });
    expect(ids).toEqual([]);
    expect(by['token-signature']).toMatchObject({ outcome: 'unclear', note: expect.stringMatching(/a cache may have answered/) });

    shop.reset();
    shop.answer = () => shop.hits.length > 3 ? { status: 401, body: '{}' } : undefined;
    const ended = await run(bearer(hsToken()), { only: 'token-signature' });
    expect(ended.by['token-signature']).toMatchObject({ outcome: 'unclear', note: expect.stringMatching(/its login may have ended/) });
  });

  describe('one check alone', () => {
    it('sends the request, that one twice, and the request again', async () => {
      const { checks, requests } = await run({ ...bearer(hsToken()), url: `${shop.origin}/orders?page=1&sort=2` }, { only: 'no-credentials' });
      expect(checks.map(({ id }) => id)).toEqual(['baseline', 'no-credentials']);
      expect(shop.hits.map(({ headers }) => !!headers.authorization)).toEqual([true, false, false, true]);
      expect(requests).toBe(4);
    });

    it("isn't shown when one of two servers still has the mistake, or none answers after it", async () => {
      let hits = 0;
      shop.answer = ({ headers }) => !headers.authorization && hits++ > 0 ? { status: 200, body: JSON.stringify({ orders: [], total: 0 }) } : undefined;
      expect((await run(bearer(hsToken()), { only: 'no-credentials' })).by['no-credentials']).toMatchObject({ outcome: 'unclear' });

      shop.hits = [];
      shop.answer = () => shop.hits.length === 4 ? 'drop' : undefined;
      const { by } = await run(bearer(hsToken()), { only: 'no-credentials' });
      expect([by['no-credentials'].outcome, by['no-credentials'].shown]).toEqual(['unclear', undefined]);
    });

    it('is of the one parameter that was found, whichever it is', async () => {
      shop.reset('quote-sort');
      const url = `${shop.origin}/orders?a=1&b=2&c=3&page=1&sort=date`;
      expect((await run({ ...bearer(hsToken()), url })).ids).toEqual([]);
      expect((await run({ ...bearer(hsToken()), url }, { only: 'quote-in-parameter', part: 'sort' })).findings).toEqual([expect.objectContaining({ evidence: 'sort' })]);
      expect((await run({ ...bearer(hsToken()), url }, { only: 'quote-in-parameter', part: 'page' })).by['quote-in-parameter']).toMatchObject({ outcome: 'passed', shown: true });
      expect((await run({ ...bearer(hsToken()), url }, { only: 'quote-in-parameter', part: 'gone' })).by['quote-in-parameter'].outcome).toBe('skipped');
    });

    it('sends nothing for one there is no test of', async () => {
      const { checks, requests } = await run(bearer(hsToken()), { only: 'nosniff-missing' });
      expect([checks[0].outcome, requests, shop.hits.length]).toEqual(['skipped', 0, 0]);
    });

    it('sends no more than it says it may', async () => {
      for (const only of ['no-credentials', 'token-signature', 'token-unsigned', 'cors-any-origin', 'quote-in-parameter', 'rate-limit']) {
        const { requests } = await run({ ...bearer(hsToken()), url: `${shop.origin}/orders?a=1&b=2&c=3` }, { only, rateLimitRequests: 5 });
        expect(requests).toBeLessThanOrEqual(securityTestMaxRequests(5, only));
      }
    });
  });

  // Ben, who may not see the orders, and /me, which says who is signed in
  describe('another user who is refused', () => {
    const KEY = { name: 'X-Api-Key', value: 'shop-app-key-0001' };
    const users: Record<string, string> = { 'Bearer ana-token-000001': 'ana', 'Bearer ben-token-000001': 'ben' };
    const setUp = async (signedIn: string[], { meNeedsLogin = true, check = true } = {}) => {
      shop.answer = ({ path, headers }) => {
        const who = users[headers.authorization || ''];
        const isIn = signedIn.includes(who);
        return !headers['x-api-key'] ? { status: 401, body: '{}' }
          : path === '/me' ? { status: isIn || !meNeedsLogin ? 200 : 401, body: '{"me":1}' }
            : { status: !isIn ? 401 : who === 'ana' ? 200 : 403, body: '{"id":7,"item":"kettle"}' };
      };
      const auth: Partial<Request> = { authentication: { type: AUTH_BEARER, token: '{{ _.token }}' }, headers: [KEY] };
      const me = await request({ ...auth, name: 'Me', url: `${shop.origin}/me` });
      const base = await models.environment.getOrCreateForParentId(workspaceId);
      const [ana, ben] = await Promise.all(['ana', 'ben'].map(name => models.environment.create({
        parentId: base._id, name, data: { token: `${name}-token-000001` }, ...(name === 'ben' ? { testUser: { role: 'Customer', ...(check ? { checkRequestId: me._id } : {}) } } : {}),
      })));
      return { auth, options: { environmentId: ana._id, otherEnvironmentId: ben._id, lowerEnvironmentId: ben._id } };
    };
    const IDS = ['other-user', 'lower-privilege'];

    it('passes when their check request shows they were signed in', async () => {
      const { auth, options } = await setUp(['ana', 'ben']);
      const { by, requests, ids } = await run(auth, options);
      expect(ids).toEqual([]);
      for (const id of IDS) {
        expect(by[id]).toMatchObject({ outcome: 'passed', shown: true, note: expect.stringMatching(/^It answered 403\. The user was signed in: "Me" answered this user before and after/) });
      }
      // (it counts all of what it sent)
      expect(requests).toBe(shop.hits.length);
      expect(requests).toBeLessThanOrEqual(securityTestMaxRequests(0));
      for (const only of IDS) {
        shop.hits = [];
        const alone = await run(auth, { ...options, only });
        expect([alone.by[only].shown, alone.requests]).toEqual([true, shop.hits.length]);
        expect(alone.requests).toBe(securityTestMaxRequests(0, only));
      }
    });

    it.each<[string, Parameters<typeof setUp>, RegExp]>([
      ['when their login has ended', [['ana']], /was not signed in before/],
      ['when the check request answers anyone', [['ana', 'ben'], { meNeedsLogin: false }], /answers a signed out caller too/],
      ['when they have no check request', [['ana', 'ben'], { check: false }], /choose its check request/],
    ])('is only refused %s', async (_name, asked, why) => {
      const { auth, options } = await setUp(...asked);
      const { by, ids, requests } = await run(auth, options);
      expect(ids).toEqual([]);
      for (const id of IDS) {
        expect(by[id]).toMatchObject({ outcome: 'refused', note: expect.stringMatching(why) });
        expect(by[id].shown).toBeUndefined();
      }
      expect(requests).toBe(shop.hits.length);
    });

    it("sends the check to no host that wasn't allowed", async () => {
      const { auth, options } = await setUp(['ana', 'ben']);
      const { by } = await run(auth, { ...options, checkUrl: url => {
        if (url.includes('/me')) {
          throw new Error('That host is not ticked');
        }
      } });
      expect(by['other-user'].outcome).toBe('refused');
      expect(shop.hits.some(({ path }) => path === '/me')).toBe(false);
    });
  });

  it('gives a finding for each parameter that a quote breaks', async () => {
    shop.reset('quote-page', 'quote-sort');
    const { findings, evidence } = await run({ ...bearer(hsToken()), url: `${shop.origin}/orders?page=1&sort=date` });
    expect(findings.map(({ evidence: name }) => name)).toEqual(['page', 'sort']);
    expect(evidence.get('quote-in-parameter sort')?.url).toMatch(/sort=date'/);
    expect(evidence.get('quote-in-parameter page')?.url).toMatch(/page=1'/);
  });

  it("isn't misled by a server that goes down on the way", async () => {
    shop.answer = () => shop.hits.length > 1 ? { status: 503, body: '{}' } : undefined;
    const { checks, ids } = await run({ ...bearer(hsToken()), url: `${shop.origin}/orders?page=1` });
    expect(ids).toEqual([]);
    expect(checks.filter(({ id, outcome }) => id !== 'baseline' && outcome === 'passed')).toEqual([]);
  });

  it("doesn't call a client certificate's login none at all", async () => {
    await models.clientCertificate.create({ parentId: workspaceId, host: 'localhost' });
    const { by } = await run(bearer(hsToken()), { only: 'no-credentials' });
    expect(by['no-credentials'].shown).toBe(true);
  });

  it('goes on a connection of its own each time, but for the burst', async () => {
    const connections = new Map<unknown, number>();
    const burst = 5;
    shop.answer = ({ socket }) => {
      connections.set(socket, (connections.get(socket) || 0) + 1);
      return undefined;
    };
    const { requests } = await run(bearer(hsToken()), { rateLimitRequests: burst });
    expect([...connections.values()].filter(count => count > 1)).toEqual([burst]);
    expect(connections.size).toBe(requests - burst + 1);
  });

  it('reaches the server behind a balancer that lets everyone in', async () => {
    const servers: unknown[] = [];
    shop.answer = ({ socket, headers }) => {
      if (!servers.includes(socket)) {
        servers.push(socket);
      }
      return { status: headers.authorization || servers.indexOf(socket) % 2 ? 200 : 401, body: '{"id":7,"item":"kettle"}' };
    };
    expect((await run(bearer(hsToken()), { only: 'no-credentials' })).by['no-credentials'].outcome).not.toBe('passed');
  });

  describe("an app's key beside a login", () => {
    const KEY = { name: 'Ocp-Apim-Subscription-Key', value: 'app-key-0001' };
    const checks = (needsLogin: boolean) => {
      shop.answer = ({ headers }) => ({ status: headers['ocp-apim-subscription-key'] && (!needsLogin || headers.authorization) ? 200 : 401, body: '{"id":7,"item":"kettle"}' });
    };
    const patch = { ...bearer('opaque-token-0001'), headers: [KEY] };

    it('is found to be enough by itself', async () => {
      checks(false);
      const { by, ids, findings, evidence } = await run(patch, { only: 'no-credentials' });
      expect([ids, by['no-credentials'].outcome]).toEqual([['no-credentials'], 'found']);
      expect(findings[0]).toMatchObject({ title: 'It answers the same without its login', detail: expect.stringContaining(KEY.name) });
      expect([evidence.get('no-credentials')?.sent.has('authorization'), evidence.get('no-credentials')?.sent.get('ocp-apim-subscription-key')]).toEqual([false, KEY.value]);
      expect(shop.hits.length).toBeLessThanOrEqual(2 + 2 * 2);
    });

    it('passes when both are refused, and tries nothing more for a key alone', async () => {
      checks(true);
      const { by } = await run(patch, { only: 'no-credentials' });
      expect(by['no-credentials']).toMatchObject({ outcome: 'passed', shown: true, note: expect.stringContaining('Without its login') });
      checks(false);
      shop.hits = [];
      const alone = await run({ headers: [KEY] }, { only: 'no-credentials' });
      expect([alone.by['no-credentials'].outcome, alone.by['no-credentials'].shown, shop.hits.some(({ headers }) => !headers['ocp-apim-subscription-key'])]).toEqual(['passed', true, true]);
    });

    it("doesn't take a cookie that may be none for the login", async () => {
      checks(false);
      const { by, ids } = await run({ headers: [KEY, { name: 'Cookie', value: 'theme=dark' }] }, { only: 'no-credentials' });
      expect([ids, by['no-credentials'].outcome]).toEqual([[], 'unclear']);
    });
  });

  describe('one check alone, behind two servers that take turns, one of them still broken', () => {
    const KEY = { name: 'X-Api-Key', value: 'app-key-0001' };
    const isBroken = (broken: number) => {
      const servers: unknown[] = [];
      return (socket: unknown) => {
        if (!servers.includes(socket)) {
          servers.push(socket);
        }
        return servers.indexOf(socket) % 2 === broken;
      };
    };
    it.each([0, 1])("finds an app's key that is enough on server %s", async broken => {
      const is = isBroken(broken);
      shop.answer = ({ headers, socket }) => ({ status: (is(socket) && headers['x-api-key']) || headers.authorization ? 200 : 401, body: '{"id":7,"item":"kettle"}' });
      const { by, requests } = await run({ ...bearer('opaque-token-0001'), headers: [KEY] }, { only: 'no-credentials' });
      expect(by['no-credentials'].outcome).toBe('found');
      expect(requests).toBeLessThanOrEqual(securityTestMaxRequests(0, 'no-credentials'));
    });

    it.each([0, 1])('finds an unsigned token that server %s takes', async broken => {
      const is = isBroken(broken);
      const token = hsToken();
      shop.answer = ({ headers, socket }) => {
        const sent = (headers.authorization || '').replace('Bearer ', '');
        const isNone = Buffer.from(sent.split('.')[0], 'base64url').toString().includes('"none"');
        const taken = is(socket) && isNone;
        return { status: sent === token || taken ? 200 : 401, body: '{"id":7,"item":"kettle"}' };
      };
      expect((await run(bearer(token), { only: 'token-unsigned' })).by['token-unsigned'].outcome).toBe('found');
    });

    it('sends no more than it says when both refuse', async () => {
      shop.answer = ({ headers }) => ({ status: headers.authorization === 'Bearer opaque-token-0001' ? 200 : 401, body: '{"id":7}' });
      const { requests, by } = await run({ ...bearer('opaque-token-0001'), headers: [KEY] }, { only: 'no-credentials' });
      expect([by['no-credentials'].outcome, requests]).toEqual(['passed', securityTestMaxRequests(0, 'no-credentials')]);
      shop.answer = undefined;
      const unsigned = await run(bearer(hsToken()), { only: 'token-unsigned' });
      expect([unsigned.by['token-unsigned'].outcome, unsigned.requests <= securityTestMaxRequests(0, 'token-unsigned')]).toEqual(['passed', true]);
    });
  });

  it.each(['Ocp-Apim-Subscription-Key', 'X-Functions-Key', 'X-Access-Key'])('sends nothing that %s carries when it goes without credentials', async name => {
    shop.answer = () => ({ status: 200, body: '{"id":7}' });
    await run({ url: `${shop.origin}/orders?subscription-key=in-the-url-0001&page=2`, headers: [{ name, value: 'in-a-header-0001' }] }, { only: 'no-credentials' });
    const bare = shop.hits.filter(({ headers }) => !headers[name.toLowerCase()]);
    expect(bare.length).toBeGreaterThan(0);
    expect(bare.every(({ query }) => !query.has('subscription-key') && query.get('page') === '2')).toBe(true);
  });

  it('names no part of a cookie that has no name', async () => {
    shop.reset('any-signature');
    const token = hsToken();
    shop.answer = ({ headers }) => ({ status: /eyJ/.test(headers.cookie || '') ? 200 : 401, body: '{"id":7}' });
    const { findings } = await run({ headers: [{ name: 'Cookie', value: token }] }, { only: 'token-signature' });
    expect(findings).toHaveLength(1);
    expect(JSON.stringify(findings)).toContain('a cookie without a name');
    expect(JSON.stringify(findings)).not.toContain(token.split('.')[1]);
  });

  describe('what a run keeps beside its results', () => {
    it('shows no secret of the path, nor one that the API sends back', async () => {
      const base = await models.environment.getOrCreateForParentId(workspaceId);
      await models.environment.update(base, { data: { s: 'path-secret-0001' }, secretKeys: ['s'] });
      shop.answer = ({ headers }) => ({ status: 200, headers: { Server: `shop/1.1 ${headers.authorization} path-secret-0001` }, body: '{"id":7}' });
      const one = await request({ ...bearer('echoed-token-0001'), url: `${shop.origin}/x/{{ _.s }}/orders?page=2` });
      const { items: [item] } = await runSecurityChecks([{ request: one, folders: [] }] as any, { rateLimitRequests: 0 });
      expect(item.findings.map(({ id }) => id)).toContain('version-disclosure');
      expect(item.url).toMatch(/\/x\/•••\/orders\?page=…$/);
      expect(JSON.stringify(item)).not.toMatch(/path-secret|echoed-token/);

      const handlers: Record<string, (args: object, extra: object) => Promise<{ content: { text: string }[] }>> = {};
      registerSecurityTestTools({ tool: (name: string, _description: string, _schema: unknown, handler: any) => {
        handlers[name] = handler;
      } } as any, async () => true);
      const { content: [{ text }] } = await handlers.run_security_tests({ requestId: one._id, rateLimitRequests: 0 }, { signal: new AbortController().signal });
      // (what its own answer showed isn't among a single request's findings)
      expect(JSON.parse(text).checks[0].outcome).toBe('passed');
      expect(text).not.toMatch(/path-secret|echoed-token/);
      const { note } = maskedCheck({ id: 'a', title: 'A', outcome: 'passed', note: 'It said echoed-token-0001.' }, ['echoed-token-0001']);
      expect(note).toBe('It said •••.');
    });

    const CANARY = 'canary-7f3a-secret';

    it('has the credentials that went, and their parts', async () => {
      const token = hsToken(claimsOf({ jti: 'canary-jti-0001', email: 'ana@shop.example' }));
      const base = await models.environment.getOrCreateForParentId(workspaceId);
      await models.environment.update(base, { data: { tenant: 'env-secret-0001' }, secretKeys: ['tenant'] });
      await setCookies([cookie('sid', 'jar-cookie-0001')]);
      const { knownSecrets } = await run({
        url: `${shop.origin}/public?api_key=query-key-0001`,
        headers: [{ name: 'X-Auth-Token', value: token }, { name: 'X-Shop-Secret', value: 'custom-0001' }, { name: 'Cookie', value: 'typed=typed-cookie-0001' }],
        authentication: { type: AUTH_BASIC, username: 'ana-user', password: 'basic-password-0001' },
      }, { only: 'cors-any-origin' });
      for (const secret of ['env-secret-0001', 'jar-cookie-0001', 'typed-cookie-0001', 'query-key-0001', 'custom-0001', 'ana-user', 'basic-password-0001', 'ana-user:basic-password-0001', token, ...token.split('.'), 'canary-jti-0001', 'ana@shop.example']) {
        expect(knownSecrets).toContain(secret);
      }
      expect(knownSecrets.every(secret => secret.trim())).toBe(true);
    });

    it('is in no report', async () => {
      shop.reset('any-signature');
      const answers = shop.answer = ({ headers }) => headers.authorization ? undefined : { status: 401, body: `{"error":"${CANARY}"}`, headers: { 'X-Trace': CANARY } };
      expect(answers).toBeDefined();
      await setCookies([cookie('sid', CANARY)]);
      const one = await request({ ...bearer(hsToken(claimsOf({ jti: CANARY }))), headers: [{ name: 'X-Shop-Secret', value: CANARY }] });
      const summary = await runSecurityChecks([{ request: one, folders: [] }] as any, { rateLimitRequests: 0 });

      expect(summary.items[0].findings.length).toBeGreaterThan(0);
      expect(Object.keys(summary.items[0].checks[1]).sort()).toEqual(['id', 'note', 'outcome', 'title']);
      const reports = [securityJsonReport(summary, 'Shop'), securityMarkdownReport(summary, 'Shop'), securitySarifReport(summary, 'Shop', '1.0.0'), securityHtmlReport(summary, 'Shop')].join('\n');
      expect(reports).not.toContain(CANARY);
      expect(reports).not.toMatch(/eyJ|knownSecrets|"evidence":\s*\{|sentHeaders|"shown"/);
    });
  });
});
