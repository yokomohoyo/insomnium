import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import crypto from 'crypto';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import { claimsOf, type Fault, HMAC_SECRET, hsToken, rsaKeys, rsToken, ShopServer } from '../../__jest__/shop-server';
import { AUTH_BEARER } from '../../common/constants';
import { matchKey, publicKeySecrets, readTokenKey } from '../../common/token-checks';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { TestSender } from '../frozen-send';
import { signJws } from '../jws';
import { runTokenChecks, TOKEN_CHECK_MOST_SENT, type TokenCheckOptions } from '../token-checks';

window.app = electron.app;

jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => (jest.requireActual('../../__jest__/http-curl') as typeof import('../../__jest__/http-curl')).curlOverHttp(options),
}));

const shop = new ShopServer();
const pem = (key: crypto.KeyObject, type: string) => String(key.export({ type, format: 'pem' } as crypto.KeyExportOptions<'pem'>));
const PRIVATE = pem(rsaKeys.privateKey, 'pkcs8');
const PUBLIC = pem(rsaKeys.publicKey, 'spki');
const decode = (token: string) => token.split('.').slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString()));
const CLAIMS = ['token-expired', 'token-not-yet', 'token-audience', 'token-issuer'];

describe('Check Token', () => {
  let workspaceId: string;
  let environmentId: string;

  beforeAll(() => shop.start());
  afterAll(() => shop.stop());
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    shop.reset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    environmentId = (await models.environment.getOrCreateForParentId(workspaceId))._id;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const request = (patch: Partial<Request>) => models.request.create({ parentId: workspaceId, name: 'Orders', url: `${shop.origin}/orders`, ...patch });
  const run = async (token: string, key: string, { patch = {}, ...options }: Partial<TokenCheckOptions> & { patch?: Partial<Request> } = {}) => {
    const { _id } = await request({ authentication: { type: AUTH_BEARER, token }, ...patch });
    const result = await runTokenChecks(_id, { environmentId, key: readTokenKey(key), ...options });
    return { ...result, by: Object.fromEntries(result.checks.map(check => [check.id, check])), ids: result.findings.map(({ id }) => id) };
  };
  const sentTokens = () => shop.hits.map(({ headers }) => headers.authorization?.replace('Bearer ', '') || '');

  it('shows a careful server to be so, with the signing key', async () => {
    const { by, ids, requests, checks } = await run(rsToken(), PRIVATE);
    expect(ids).toEqual([]);
    expect(checks.filter(({ outcome, shown }) => outcome !== 'passed' || (!shown && outcome === 'passed')).map(({ id }) => id)).toEqual(['baseline']);
    expect(by['token-algorithm'].note).toContain('for HS256 and the forms of the key that were tried');
    expect(requests).toBeLessThanOrEqual(TOKEN_CHECK_MOST_SENT);
  });

  it.each<[Fault, string]>([
    ['ignores-exp', 'token-expired'],
    ['ignores-nbf', 'token-not-yet'],
    ['ignores-aud', 'token-audience'],
    ['ignores-iss', 'token-issuer'],
    ['hs256-with-public-key', 'token-algorithm'],
    ['hs256-with-pkcs1', 'token-algorithm'],
    ['hs256-trimmed', 'token-algorithm'],
  ])('finds one mistake and passes the rest: %s', async (fault, id) => {
    shop.reset(fault);
    const { by, ids, evidence, requests } = await run(rsToken(), PRIVATE);
    expect(ids).toEqual([id]);
    expect([...CLAIMS, 'token-algorithm', 'token-signature'].filter(each => each !== id && !by[each].shown)).toEqual([]);
    expect(evidence.get(id)?.statusCode).toBe(200);
    expect(requests).toBeLessThanOrEqual(TOKEN_CHECK_MOST_SENT);
  });

  it('names the form of the key that was taken, with a public key alone, and says what it could not try', async () => {
    shop.reset('hs256-with-pkcs1');
    const { by, ids } = await run(rsToken(), PUBLIC);
    expect(ids).toEqual(['token-algorithm']);
    expect(by['token-algorithm'].note).toContain('as RSA PUBLIC KEY, for HS256');
    expect(CLAIMS.map(id => by[id].outcome)).toEqual(CLAIMS.map(() => 'skipped'));
    expect(by['token-expired'].note).toContain('needs the private key');
  });

  it('changes one claim at a time, and leaves the header as it was', async () => {
    const own = rsToken();
    await run(own, PRIVATE);
    const [header, claims] = decode(own);
    const [, , , control, ...changed] = sentTokens();
    expect(decode(control)).toEqual([header, claims]);
    const differ = changed.slice(0, 4).map(token => {
      const [head, body] = decode(token);
      expect(head).toEqual(header);
      return Object.keys(body).filter(name => JSON.stringify(body[name]) !== JSON.stringify(claims[name]));
    });
    expect(differ).toEqual([['exp'], ['nbf'], ['aud'], ['iss']]);
    const now = Date.now() / 1000;
    expect(decode(changed[0])[1].exp).toBeLessThan(now - 3500);
    expect(decode(changed[1])[1].nbf).toBeGreaterThan(now + 3500);
    // (nothing lives longer than the token it's made of)
    changed.slice(0, 4).forEach(token => expect(decode(token)[1].exp).toBeLessThanOrEqual(claims.exp));
    expect(sentTokens().at(-1)).toBe(own);
  });

  it('keeps the kind of each claim: a list, milliseconds, and a start that was not there', async () => {
    const now = Date.now();
    shop.answer = ({ headers }) => ({ status: headers.authorization?.endsWith(own.split('.')[2]) ? 200 : 401, body: '{}' });
    const own = hsToken({ sub: 'ana', aud: ['https://shop.example', 'other'], exp: now + 3600_000 });
    await run(own, HMAC_SECRET);
    const [, , , , expired, notYet, audience] = sentTokens().map(token => token && decode(token)[1]);
    expect(expired.exp).toBeGreaterThan(1e12);
    expect(notYet.nbf).toBeGreaterThan(1e12);
    expect(Array.isArray(audience.aud)).toBe(true);
  });

  it("doesn't try a claim that isn't there, or can't be changed", async () => {
    const { by } = await run(hsToken({ sub: 'ana', exp: undefined, iss: ['a'] }), HMAC_SECRET, {});
    // (the list isn't an issuer the shop knows, so it isn't answered: see below)
    expect(by.baseline.outcome).toBe('unclear');
    const bare = await run(hsToken({ sub: 'ana' }), HMAC_SECRET);
    expect(CLAIMS.map(id => bare.by[id].outcome)).toEqual(['skipped', 'passed', 'skipped', 'skipped']);
    expect(bare.by['token-algorithm'].outcome).toBe('skipped');
  });

  it.each([
    ['another private key', () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })],
    ['another public key', () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' })],
    ['a key of another kind', () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' })],
  ])('sends nothing with %s: every refusal would pass for care', async (_name, make) => {
    await expect(run(rsToken(), String(make()))).rejects.toThrow("This isn't the key that signed the request's token.");
    expect(shop.hits).toEqual([]);
  });

  it('says which kind of key it takes', async () => {
    await expect(run(rsToken(), 'a-secret')).rejects.toThrow('takes a key pair rather than a secret');
    await expect(run(hsToken(), PRIVATE)).rejects.toThrow('takes a shared secret rather than a key pair');
    await expect(run(hsToken(), 'not-the-secret')).rejects.toThrow("This isn't the key");
    await expect(run('opaque', 'x')).rejects.toThrow('no JSON Web Token');
    expect(shop.hits).toEqual([]);
  });

  it('reports a server that checks no signature as that, and goes no further', async () => {
    shop.reset('any-signature');
    const { ids, by } = await run(rsToken(), PRIVATE);
    expect(ids).toEqual(['token-signature']);
    expect([...CLAIMS, 'token-algorithm'].map(id => by[id].outcome)).toEqual(['skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
  });

  it('says nothing of a refusal when the token signed again is refused too', async () => {
    const own = rsToken();
    // (one that knows the tokens it gave out; RSA-PSS and ECDSA sign differently each time)
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const known = signJws({ alg: 'ES256' }, claimsOf(), privateKey);
    shop.answer = ({ headers }) => ({ status: headers.authorization === `Bearer ${known}` ? 200 : 401, body: '{"a":1}' });
    const { by } = await run(known, pem(privateKey, 'pkcs8'));
    expect(by['token-control'].outcome).toBe('unclear');
    expect(CLAIMS.map(id => by[id].outcome)).toEqual(['skipped', 'skipped', 'skipped', 'skipped']);
    expect(own).not.toBe(known);
    expect(publicKeySecrets(publicKey)).toHaveLength(2);
  });

  it('takes nothing for a verdict when the token is idle, or its login ends on the way', async () => {
    const idle = await run(rsToken(), PRIVATE, { patch: { url: `${shop.origin}/public` } });
    expect(idle.ids).toEqual([]);
    expect(idle.checks.filter(({ id, outcome }) => id !== 'baseline' && outcome !== 'unclear')).toEqual([]);

    shop.reset('ignores-exp');
    shop.answer = () => shop.hits.length > 6 ? { status: 401, body: '{}' } : undefined;
    const ended = await run(rsToken(), PRIVATE);
    expect(ended.ids).toEqual([]);
    expect(ended.checks.filter(({ id, outcome, shown }) => id !== 'baseline' && (outcome === 'passed' || shown))).toEqual([]);
  });

  it('says nothing for all forms of the key when one of them got no plain answer', async () => {
    shop.answer = ({ headers }) => {
      const [head] = headers.authorization?.replace('Bearer ', '').split('.') || [];
      const isConfused = head && Buffer.from(head, 'base64url').toString().includes('HS256');
      return isConfused && ++confused === 2 ? { status: 503, body: '' } : undefined;
    };
    let confused = 0;
    const { by, ids } = await run(rsToken(), PRIVATE);
    expect([ids, by['token-algorithm'].outcome, by['token-algorithm'].shown, by['token-expired'].shown]).toEqual([[], 'unclear', undefined, true]);
  });

  it('finds nothing when a cache begins to answer on the way', async () => {
    // (from the expired token on, whoever asks)
    shop.answer = ({ headers }) => shop.hits.length > 4 || shop.accepts(headers.authorization?.replace('Bearer ', '') || '') ? { status: 200, body: '{"a":1}' } : undefined;
    const { ids, by } = await run(rsToken(), PRIVATE);
    expect([ids, by['token-expired'].outcome]).toEqual([[], 'unclear']);
    expect(by['token-expired'].note).toContain('a cache may have answered');
  });

  it("draws nothing from a changed token that didn't go", async () => {
    const own = rsToken();
    const send = TestSender.prototype.send;
    jest.spyOn(TestSender.prototype, 'send').mockImplementation(async function(this: TestSender, ...args) {
      const answer = await send.apply(this, args);
      // (as libcurl leaves out a cookie that's too long)
      return answer.sentHeaders?.some(({ value }) => value.startsWith('Bearer ') && !value.includes(own)) ? { ...answer, sentHeaders: [], sent: new Map() } : answer;
    });
    const { checks, ids } = await run(own, PRIVATE);
    expect([ids, checks.filter(({ shown }) => shown)]).toEqual([[], []]);
  });

  it('is of the token asked for, when it sends two', async () => {
    const patch = { headers: [{ name: 'X-Auth-Token', value: hsToken() }] };
    shop.answer = ({ headers }) => ({ status: shop.accepts(String(headers['x-auth-token'])) ? 200 : 401, body: '{"a":1}' });
    const { by } = await run(rsToken(), HMAC_SECRET, { patch, place: 'header' });
    expect(by.baseline.note).toContain("the request's X-Auth-Token header");
    expect(by['token-expired'].shown).toBe(true);
    await expect(run(rsToken(), HMAC_SECRET, { patch, place: 'cookie' })).rejects.toThrow('no JSON Web Token there');
  });

  it('stops, and concludes nothing from what it saw until then', async () => {
    const controller = new AbortController();
    shop.answer = () => {
      if (shop.hits.length === 5) {
        controller.abort();
      }
      return undefined;
    };
    const { checks } = await run(rsToken(), PRIVATE, { signal: controller.signal });
    expect(shop.hits.length).toBe(5);
    expect(checks.filter(({ id, shown, outcome }) => id !== 'baseline' && (shown || outcome === 'found'))).toEqual([]);
  });

  it("keeps the key to itself: it's in no result, error or log", async () => {
    const logs = ['log', 'warn', 'error', 'info', 'debug'].map(name => jest.spyOn(console, name as 'log').mockImplementation(() => undefined));
    const canary = 'canary-signing-secret-77';
    const own = signJws({ alg: 'HS256' }, claimsOf(), canary);
    shop.answer = ({ headers }) => ({ status: headers.authorization ? 200 : 401, body: '{"a":1}' });
    const { knownSecrets, ...result } = await run(own, canary);
    const said = [JSON.stringify([result, [...result.evidence]]), knownSecrets.join('\n'), JSON.stringify(logs.map(({ mock }) => mock.calls))];
    const broken = `-----BEGIN PRIVATE KEY-----\n${canary}\n-----END PRIVATE KEY-----`;
    for (const text of [broken, broken.replace('PRIVATE', 'PUBLIC'), `{"kty":"RSA","d":"${canary}"}`, '  ']) {
      try {
        readTokenKey(text);
        said.push('no error');
      } catch (err) {
        said.push(`${(err as Error).stack} ${JSON.stringify(err)}`);
      }
    }
    expect(said.join('\n')).not.toContain(canary);
    expect(said).not.toContain('no error');
  });
});

describe('readTokenKey()', () => {
  const token = (algorithm: string, key: crypto.KeyObject | string) => signJws({ alg: algorithm }, claimsOf(), key as string);
  const works = (written: string, algorithm: string, key: crypto.KeyObject | string) => matchKey(token(algorithm, key), algorithm, readTokenKey(written));

  it('reads PEM of each kind, on one line too, JWK, and a secret or its base64', () => {
    const { privateKey } = rsaKeys;
    for (const written of [PRIVATE, pem(privateKey, 'pkcs1'), PRIVATE.replace(/\n/g, '\\n'), `  ${PRIVATE}  `, JSON.stringify(privateKey.export({ format: 'jwk' }))]) {
      expect(works(written, 'RS256', privateKey).signWith).toBeDefined();
      expect(works(written, 'PS384', privateKey).signWith).toBeDefined();
    }
    for (const written of [PUBLIC, pem(rsaKeys.publicKey, 'pkcs1'), JSON.stringify(rsaKeys.publicKey.export({ format: 'jwk' }))]) {
      const matched = works(written, 'RS256', privateKey);
      expect([Boolean(matched.publicKey), matched.signWith]).toEqual([true, undefined]);
    }
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey;
    expect(works(pem(ec, 'sec1'), 'ES384', ec).signWith).toBeDefined();
    for (const written of [HMAC_SECRET, `${HMAC_SECRET}\n`, Buffer.from(HMAC_SECRET).toString('base64'), JSON.stringify({ kty: 'oct', k: Buffer.from(HMAC_SECRET).toString('base64url') })]) {
      expect(works(written, 'HS512', HMAC_SECRET).signWith).toBeDefined();
    }
  });

  it("says so when it can't, and never signs with a key of the wrong kind", () => {
    const locked = String(rsaKeys.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'x' }));
    expect(() => readTokenKey(locked)).toThrow('has to be pasted without it');
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    expect(() => matchKey(token('ES256', ec), 'ES256', readTokenKey(PRIVATE))).toThrow("This isn't the key");
    expect(() => matchKey('a.b.c', 'EdDSA', readTokenKey(PRIVATE))).toThrow("doesn't know");
  });
});
