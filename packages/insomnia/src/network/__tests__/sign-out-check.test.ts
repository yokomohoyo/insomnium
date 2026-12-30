import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import { claimsOf, type Fault, hsToken, ShopServer } from '../../__jest__/shop-server';
import { AUTH_BEARER } from '../../common/constants';
import { checkTestHosts } from '../../common/test-hosts';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { describeSignOut, runSignOutCheck, SIGN_OUT_CHECK_MOST_SENT, SignOutChanged, type SignOutCheckOptions } from '../sign-out-check';

window.app = electron.app;

jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => (jest.requireActual('../../__jest__/http-curl') as typeof import('../../__jest__/http-curl')).curlOverHttp(options),
}));

const shop = new ShopServer();
const cookie = (key: string, value: string, more: object = {}) => ({ id: key, key, value, domain: 'localhost', path: '/', secure: false, httpOnly: false, hostOnly: true, expires: null, ...more });

describe('Check Sign-Out', () => {
  let workspaceId: string;
  let environmentId: string;
  let me: Request;
  let signOut: Request;

  beforeAll(() => shop.start());
  afterAll(() => shop.stop());
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    shop.reset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    environmentId = (await models.environment.getOrCreateForParentId(workspaceId))._id;
    await setCookies([cookie('sid', 'ana-session-0001'), cookie('theme', 'dark')]);
    me = await request('Me', '/me');
    signOut = await request('Sign out', '/logout', { method: 'POST' });
  });

  const setCookies = async (cookies: object[]) => models.cookieJar.update(await models.cookieJar.getOrCreateForParentId(workspaceId), { cookies: cookies as any });
  const storedCookies = async () => (await models.cookieJar.getOrCreateForParentId(workspaceId)).cookies;
  const request = (name: string, path: string, patch: Partial<Request> = {}) => models.request.create({ parentId: workspaceId, name, url: `${shop.origin}${path}`, ...patch });
  const run = async (options: Partial<SignOutCheckOptions> = {}) => {
    const result = await runSignOutCheck(me._id, { signOutRequestId: signOut._id, confirmed: await describeSignOut(signOut._id, environmentId), environmentId, betweenTries: 20, ...options });
    return { ...result, by: Object.fromEntries(result.checks.map(check => [check.id, check])), last: result.checks[result.checks.length - 1] };
  };
  const wire = () => shop.hits.map(({ method, path, cookies }) => `${method} ${path} ${cookies.sid || '-'}`);
  const signOuts = () => shop.hits.filter(({ path }) => path === '/logout').length;

  it('passes a session that ends at once, having tried the old login and nothing else', async () => {
    const before = await storedCookies();
    const { last, findings, requests } = await run();
    expect(last).toMatchObject({ id: 'session-after-sign-out', outcome: 'passed', shown: true });
    expect(findings).toEqual([]);
    const old = 'GET /me ana-session-0001';
    expect(wire()).toEqual([old, old, 'GET /me -', 'POST /logout ana-session-0001', old, old, old]);
    expect(requests).toBe(7);
    // (what the sign-out set goes nowhere, neither with the replay nor in the user's jar)
    expect(shop.hits.slice(4).every(({ cookies }) => cookies.theme === 'dark' && !cookies.visitor)).toBe(true);
    expect(await storedCookies()).toEqual(before);
  });

  it('finds one that stays', async () => {
    shop.reset('session-stays');
    const { last, findings, evidence, requests } = await run();
    expect(last.outcome).toBe('found');
    expect(findings).toEqual([expect.objectContaining({ id: 'session-after-sign-out', severity: 'medium' })]);
    // (in the order they went, which is libcurl's)
    expect(findings[0].evidence?.split(', ').sort()).toEqual(['the sid cookie', 'the theme cookie']);
    expect(evidence.get('session-after-sign-out')?.statusCode).toBe(200);
    expect([signOuts(), requests <= SIGN_OUT_CHECK_MOST_SENT]).toEqual([1, true]);
  });

  it('only notes one that ends within the time allowed, and finds it when none is', async () => {
    shop.reset('session-lingers');
    const none = await run();
    expect(none.findings).toEqual([expect.objectContaining({ severity: 'medium' })]);
    shop.reset('session-lingers');
    const some = await run({ waitSeconds: 2 });
    expect(some.findings).toEqual([expect.objectContaining({ severity: 'info', title: 'The old login works for a while after signing out' })]);
    expect(wire().slice(-2)).toEqual(['GET /me ana-session-0001', 'GET /me -']);
  }, 15_000);

  it.each<[string, Fault[], RegExp]>([
    ["isn't answered to begin with", [], /has to be answered first/],
    ['takes each login once', ['one-login-each'], /second time/],
    ['gives another cookie each time', ['rotates'], /another value/],
  ])('signs nobody out when the request %s', async (name, faults, why) => {
    shop.reset(...faults);
    if (!faults.length) {
      await setCookies([cookie('sid', 'someone-else-0001')]);
    }
    const { last } = await run();
    expect([name, last.outcome, signOuts()]).toEqual([name, 'unclear', 0]);
    expect(last.note).toMatch(why);
  });

  it("signs nobody out when it's answered without a login, or only sent on", async () => {
    await models.request.update(me, { url: `${shop.origin}/public` });
    expect((await run()).last).toMatchObject({ id: 'without-login', outcome: 'unclear' });
    shop.answer = ({ cookies, path }) => path === '/public' && !cookies.sid ? { status: 302, headers: { Location: '/login' } } : undefined;
    expect((await run()).last).toMatchObject({ id: 'without-login', outcome: 'unclear' });
    expect(signOuts()).toBe(0);
  });

  it('goes on with the login the first answer gave in place of the old one', async () => {
    shop.reset('rotates-once');
    const { last, by } = await run();
    expect(by.baseline.note).toContain('gave sid another value');
    expect(last).toMatchObject({ outcome: 'passed', shown: true });
    const [first, ...others] = shop.hits.filter(({ cookies }) => cookies.sid).map(({ cookies }) => cookies.sid);
    expect(first).toBe('ana-session-0001');
    expect([new Set(others).size, others.includes(first)]).toEqual([1, false]);
  });

  it('says nothing after a sign-out that failed, or that may not have been one', async () => {
    shop.reset('sign-out-fails');
    expect((await run()).last).toMatchObject({ id: 'sign-out', outcome: 'unclear' });
    expect(wire().slice(-1)).toEqual(['POST /logout ana-session-0001']);

    shop.reset('sign-out-redirects');
    const sentOn = await run();
    expect([sentOn.last.outcome, sentOn.findings]).toEqual(['unclear', []]);
    expect(sentOn.last.note).toContain('answered with a redirect');

    shop.reset();
    // (another cookie of the same host isn't the login)
    await setCookies([cookie('sid', 'ana-session-0001', { path: '/me' }), cookie('theme', 'dark')]);
    shop.answer = ({ path }) => path === '/logout' ? { status: 204 } : undefined;
    const another = await run();
    expect([another.last.outcome, another.findings]).toEqual(['unclear', []]);
    expect(another.last.note).toContain('without the login that was tried');
  });

  it('says nothing of a refusal of another kind, an outage, or a login about to end by itself', async () => {
    for (const status of [403, 429, 503, 302, 404]) {
      shop.reset();
      shop.answer = ({ path }) => path === '/me' && signOuts() ? { status, body: '{}' } : undefined;
      expect([status, (await run()).last.outcome]).toEqual([status, 'unclear']);
    }
    shop.reset();
    await setCookies([cookie('sid', 'ana-session-0001', { expires: new Date(Date.now() + 30_000).toISOString() })]);
    expect((await run()).last).toMatchObject({ outcome: 'unclear', note: expect.stringContaining('ended by itself') });

    shop.reset();
    const token = hsToken(claimsOf({ exp: Math.floor(Date.now() / 1000) + 40 }));
    let isEnded = false;
    shop.answer = ({ headers, path }) => {
      isEnded ||= path === '/logout';
      return path === '/logout' ? { status: 204 } : { status: headers.authorization && !isEnded ? 200 : 401, body: '{"a":1}' };
    };
    const authentication = { type: AUTH_BEARER, token };
    await models.request.update(me, { authentication });
    await models.request.update(signOut, { authentication });
    expect((await run()).last).toMatchObject({ outcome: 'unclear', note: expect.stringContaining('ended by itself') });
  }, 40_000);

  it("isn't misled by a cache", async () => {
    shop.answer = ({ path }) => path === '/me' && signOuts() ? { status: 200, body: '{"cached":true}' } : path === '/me' && shop.hits.length < 3 ? { status: 200, body: '{"cached":true}' } : undefined;
    const { last, findings } = await run();
    expect([last.outcome, findings]).toEqual(['unclear', []]);
    expect(last.note).toContain('a cache may have answered');
  });

  it('renders both before anything is sent, so nothing signs in again', async () => {
    await models.request.update(me, { preRequestScript: "pm.request.headers.add({ key: 'X-Run', value: String(Math.random()) });" } as any);
    await run();
    const stamps = shop.hits.filter(({ path }) => path === '/me').map(({ headers }) => headers['x-run']);
    expect([new Set(stamps).size, typeof stamps[0]]).toEqual([1, 'string']);
  });

  it("sends nothing when the sign-out isn't what was said yes to, goes where it may not, or is the same request", async () => {
    await expect(run({ confirmed: { ...await describeSignOut(signOut._id, environmentId), is: { url: '', body: '' } } })).rejects.toBeInstanceOf(SignOutChanged);
    await models.request.update(signOut, { url: 'http://elsewhere.test/logout' });
    await expect(run({ checkUrl: checkTestHosts([new URL(shop.origin).host]) })).rejects.toThrow('Not sent');
    await expect(run({ signOutRequestId: me._id })).rejects.toThrow('Choose the request that signs out');
    await models.request.remove(signOut);
    await expect(runSignOutCheck(me._id, { signOutRequestId: signOut._id, confirmed: { method: 'POST', url: '', is: { url: '', body: '' } }, environmentId })).rejects.toThrow('was deleted');
    expect(shop.hits).toEqual([]);
  });

  it('stops while it waits, and says the login may have ended', async () => {
    shop.reset('session-stays');
    const controller = new AbortController();
    const started = Date.now();
    shop.answer = () => {
      if (shop.hits.length === 7) {
        setTimeout(() => controller.abort(), 200);
      }
      return undefined;
    };
    const { last, findings } = await run({ waitSeconds: 120, signal: controller.signal });
    expect([last.outcome, findings, shop.hits.length]).toEqual(['unclear', [], 7]);
    expect(last.note).toContain('may have ended');
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  it('says what the sign-out request is without what is secret in it', async () => {
    await models.request.update(signOut, { url: 'http://ana:pw-0001@shop.test/logout?token=s3cret-0001&all=1' });
    expect(await describeSignOut(signOut._id, environmentId)).toEqual({ method: 'POST', url: 'http://shop.test/logout?token=…&all=1', is: expect.anything() });
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(base, { data: { s: 'env-secret-0001' }, secretKeys: ['s'] });
    await models.request.update(signOut, { url: 'http://shop.test/{{ _.s }}/logout?action=signOut&x={{ _.s }}', body: { mimeType: 'application/json', text: '{"all":true}' } });
    expect(await describeSignOut(signOut._id, environmentId)).toMatchObject({ url: 'http://shop.test/…/logout?action=signOut&x=…', body: { size: 12, mimeType: 'application/json' } });
  });

  it.each<[string, string, Partial<Request>]>([
    ['a value in its URL', 'URL', { url: '/logout?action=deleteAccount' }],
    ['its body', 'body', { body: { mimeType: 'application/json', text: '{"delete":true}' } }],
    ['its method', 'method', { method: 'DELETE' }],
  ])('sends nothing when another %s would go than was agreed to', async (_name, what, patch) => {
    await models.request.update(signOut, { url: `${shop.origin}/logout?action=signOut`, body: { mimeType: 'application/json', text: '{"all":true}' } });
    const confirmed = await describeSignOut(signOut._id, environmentId);
    await models.request.update(signOut, { ...patch, ...(patch.url ? { url: `${shop.origin}${patch.url}` } : {}) });
    await expect(run({ confirmed })).rejects.toMatchObject({ changes: [what] });
    expect(shop.hits).toEqual([]);
  });

  it('sends the very one that was agreed to after it changed, and that only once', async () => {
    await models.request.update(signOut, { preRequestScript: "pm.request.body.raw = 'at=' + Math.random();", body: { mimeType: 'text/plain', text: 'at=' } } as any);
    const changed = await run().then(() => null, err => err as SignOutChanged);
    expect(changed).toBeInstanceOf(SignOutChanged);
    expect(shop.hits).toEqual([]);
    expect((await run({ confirmed: changed!.send })).last.outcome).toBe('passed');
    expect(shop.hits.filter(({ path }) => path === '/logout').map(({ body }) => body)).toEqual([expect.stringMatching(/^at=0\./)]);
    await expect(run({ confirmed: changed!.send })).rejects.toBeInstanceOf(SignOutChanged);
    expect(signOuts()).toBe(1);
  });

  it('is sent once, though the server drops the connection', async () => {
    shop.answer = ({ path }) => path === '/logout' ? 'drop' : undefined;
    expect((await run()).last.outcome).toBe('unclear');
    expect(signOuts()).toBe(1);
  });

  it('says a sign-out answered with an error may have failed', async () => {
    for (const body of ['{"error":"no such session"}', '{"success":false}', '<h1>Sign-out failed</h1>']) {
      shop.reset();
      shop.answer = ({ path }) => path === '/logout' ? { status: 200, body } : undefined;
      const { by, last, findings } = await run();
      expect(by['sign-out'].note).toContain('it may have failed');
      expect([body, last.outcome, findings]).toEqual([body, 'unclear', []]);
    }
    shop.reset('session-stays');
    shop.answer = ({ path }) => path === '/logout' ? { status: 200, body: '{"success":true,"error":null,"errors":[]}' } : undefined;
    const fine = await run();
    expect([fine.by['sign-out'].note.includes('failed'), fine.last.outcome]).toEqual([false, 'found']);
  });

  it('names no part of a cookie that has no name', async () => {
    shop.answer = ({ path, headers }) => path === '/me' ? { status: headers.cookie?.includes('nameless-0001') ? 200 : 401, body: '{"id":7}' } : { status: 204 };
    await setCookies([]);
    const headers = [{ name: 'Cookie', value: 'nameless-0001' }];
    await models.request.update(me, { headers });
    await models.request.update(signOut, { headers });
    const { findings, checks } = await run();
    expect(findings).toEqual([expect.objectContaining({ evidence: 'a cookie without a name' })]);
    expect(JSON.stringify([findings, checks])).not.toContain('nameless-0001');
  });

  it("keeps an app's key when it goes without the login", async () => {
    // (nobody's login is looked at, only the app's key)
    shop.answer = ({ path, headers }) => path === '/me' ? { status: headers['x-api-key'] ? 200 : 401, body: '{"id":7}' } : undefined;
    await models.request.update(me, { headers: [{ name: 'X-Api-Key', value: 'app-key-0001' }] });
    expect((await run()).last).toMatchObject({ id: 'without-login', outcome: 'unclear' });
    expect(signOuts()).toBe(0);
  });

  describe('with a cookie and a bearer token', () => {
    let isOut: boolean;
    const both = { headers: [{ name: 'Cookie', value: 'sid=ana-session-0001' }], authentication: { type: AUTH_BEARER, token: 'opaque-token-0001' } };
    beforeEach(async () => {
      isOut = false;
      await setCookies([]);
      await models.request.update(me, both);
      await models.request.update(signOut, both);
    });
    const answerWith = (accepts: (cookie: boolean, bearer: boolean, out: boolean) => boolean) => {
      shop.answer = ({ path, cookies, headers }) => {
        isOut ||= path === '/logout';
        return path === '/logout' ? { status: 204 } : { status: accepts(Boolean(cookies.sid), Boolean(headers.authorization), isOut) ? 200 : 401, body: '{"id":7}' };
      };
    };

    it('finds the one that still works alone', async () => {
      answerWith((hasCookie, bearer, out) => hasCookie ? !out : bearer);
      const { last, findings, requests } = await run();
      expect([last.outcome, last.shown]).toEqual(['found', undefined]);
      expect(last.note).toContain('Authorization alone still let the request in');
      expect(findings).toEqual([expect.objectContaining({ evidence: 'Authorization' })]);
      expect([signOuts(), requests <= SIGN_OUT_CHECK_MOST_SENT]).toEqual([1, true]);
    });

    it('says which were refused alone', async () => {
      answerWith((hasCookie, bearer, out) => !out && (hasCookie || bearer));
      expect((await run()).last).toMatchObject({ outcome: 'passed', shown: true, note: expect.stringContaining('refused too: Authorization, the sid cookie') });
    });

    it('finds one that works alone on one of two servers that take turns', async () => {
      for (const broken of [0, 1]) {
        const servers: unknown[] = [];
        isOut = false;
        shop.answer = ({ path, cookies, headers, socket }) => {
          isOut ||= path === '/logout';
          if (!servers.includes(socket)) {
            servers.push(socket);
          }
          const accepts = headers.authorization && !cookies.sid ? !isOut || servers.indexOf(socket) % 2 === broken : cookies.sid && !isOut;
          return path === '/logout' ? { status: 204 } : { status: accepts ? 200 : 401, body: '{"id":7}' };
        };
        expect([broken, (await run()).last.outcome]).toEqual([broken, 'found']);
      }
    });

    it('signs nobody out when one alone is given another login', async () => {
      const cookies = { headers: [{ name: 'Cookie', value: 'access_token=access-0001; refresh_token=refresh-0001' }], authentication: {} };
      await models.request.update(me, cookies);
      await models.request.update(signOut, cookies);
      shop.answer = ({ cookies: { access_token: access, refresh_token: refresh } }) => access ? { status: 200, body: '{"id":7}' }
        : refresh ? { status: 200, body: '{"id":7}', headers: { 'Set-Cookie': ['refresh_token=refresh-0002; Path=/', 'access_token=access-0002; Path=/'] } } : { status: 401 };
      const { last } = await run();
      expect([last.outcome, signOuts()]).toEqual(['unclear', 0]);
      expect(last.note).toContain('the refresh_token cookie was tried alone');
      expect(last.note).toContain('sign in again');

      // A visitor's session, which anybody is given, is nothing with a refusal.
      // For a caller who was let in it can be a signed-in one of the same name
      await models.request.update(me, both);
      await models.request.update(signOut, both);
      for (const [isTaken, outcome, sent] of [[false, 'passed', 1], [true, 'unclear', 1]] as const) {
        isOut = false;
        shop.answer = ({ path, cookies: { sid }, headers }) => {
          isOut ||= path === '/logout';
          return { status: path === '/logout' ? 204 : (sid || (isTaken && headers.authorization)) && !isOut ? 200 : 401, body: '{"id":7}', ...(sid ? {} : { headers: { 'Set-Cookie': 'sid=visitor; Path=/' } }) };
        };
        expect([(await run()).last.outcome, signOuts()]).toEqual([outcome, sent]);
      }
    });

    it("doesn't call it shown when one can't be told apart", async () => {
      answerWith((hasCookie, _bearer, out) => hasCookie && !out);
      const { last } = await run();
      expect([last.outcome, last.shown]).toEqual(['passed', undefined]);
      expect(last.note).toContain("isn't shown for Authorization");
    });
  });

  describe('with a response tag whose request is worked out', () => {
    const tag = (id: string, trigger = "'always'") => `{% response 'raw', ${id}, '', ${trigger} %}`;
    it.each<[string, (id: string) => string]>([
      ['a variable', () => tag('_.bye')],
      ['a set', id => `{% set i = '${id}' %}${tag('i')}`],
      ['an id in pieces', id => tag(`'req_' + '${id.slice(4)}'`)],
      ['a trigger that is a variable', id => tag(`'${id}'`, '_.when')],
      ['a trigger that only looks like never', id => `{% response 'raw', '${id}', 'never', 'always' %}`],
      ['a % in it', id => `{% response 'raw', '${id}', '%', 'always' %}`],
      ['no spaces', () => "{%-response('raw',_.bye,'','always')-%}"],
    ])('sends nothing: %s', async (_name, text) => {
      await models.environment.update((await models.environment.getById(environmentId))!, { data: { bye: signOut._id, when: 'always' } });
      await models.request.update(me, { headers: [{ name: 'X-Bye', value: text(signOut._id) }] });
      await expect(run()).rejects.toThrow('so nothing was sent');
      expect(shop.hits).toEqual([]);
    });

    it.each(['the folder', 'the environment', 'the global environment', 'a cookie', 'another request that a tag sends'])('sends nothing: in %s', async where => {
      const text = tag('_.bye');
      const data = { bye: signOut._id, text };
      if (where === 'the folder') {
        const folder = await models.requestGroup.create({ parentId: workspaceId, headers: [{ name: 'X-Bye', value: text }] } as any);
        await models.request.update(me, { parentId: folder._id });
      } else if (where === 'the environment') {
        await models.environment.update((await models.environment.getById(environmentId))!, { data });
      } else if (where === 'the global environment') {
        const project = await models.project.create({ name: 'Mine' } as any);
        await models.workspace.update((await models.workspace.getById(workspaceId))!, { parentId: project._id });
        await models.environment.update(await models.environment.getOrCreateForParentId(project._id), { data });
      } else if (where === 'a cookie') {
        await setCookies([cookie('sid', 'ana-session-0001'), cookie('bye', text)]);
      } else {
        const between = await request('Between', '/public', { headers: [{ name: 'X-Bye', value: text }] });
        await models.request.update(me, { headers: [{ name: 'X-Between', value: tag(`'${between._id}'`) }] });
      }
      await expect(run()).rejects.toThrow("which one isn't written in it");
      expect(shop.hits).toEqual([]);
    });

    it('goes on with one that never sends', async () => {
      const never = [tag('_.bye', "'never'"), tag('_.bye', '"never"'), '{%- response \'raw\', _.bye, \'a, b\', \'never\', 60 -%}'].join('');
      await models.environment.update((await models.environment.getById(environmentId))!, { data: { bye: signOut._id } });
      await models.request.update(me, { description: never } as any);
      expect((await run()).last.outcome).toBe('passed');
      expect(signOuts()).toBe(1);
    });
  });

  it.each(['a header', 'the script', 'the environment', 'a copy of it'])('sends nothing when %s of the tested request would sign out by itself', async where => {
    const sent = where === 'a copy of it' ? await request('Copy', '/logout', { method: 'POST' }) : signOut;
    const tag = `{% response 'raw', '${sent._id}', '', 'always' %}`;
    if (where === 'the environment') {
      await models.environment.update((await models.environment.getById(environmentId))!, { data: { bye: tag } });
    }
    await models.request.update(me, (where === 'the script' ? { preRequestScript: `pm.request.headers.add({ key: 'X-Bye', value: "${tag}" });` }
      : { headers: [{ name: 'X-Bye', value: where === 'the environment' ? '{{ _.bye }}' : tag }] }) as any);
    await expect(run()).rejects.toThrow('would send the sign-out request by itself');
    expect(shop.hits).toEqual([]);
  });
});
