/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals';

import { judgeToken,
  PROBE_ORIGIN,
  type ProbeExchange,
  type ProbeVariant,
  RATE_LIMIT_REQUESTS,
  rateLimitBurst,
  runSecurityTests,
  sameAnswer,
  type SecurityTestInput,
  securityTestMaxRequests,
} from '../security-tests';

const jwt = (header: object, payload: object, signature = 'c2lnbmF0dXJlLXNpZ25hdHVyZQ') =>
  `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;
const TOKEN = jwt({ alg: 'HS256', typ: 'JWT' }, { sub: 'ana', exp: 4102444800 });

const ORDERS = JSON.stringify({ orders: [{ id: 7, item: 'kettle', price: 31, buyer: 'ana', address: '1 Hill Road' }], total: 1, page: 1 });
const answer = (statusCode: number, body = '', headers: [string, string][] = []): Omit<ProbeExchange, 'sent'> =>
  ({ statusCode, body, headers: headers.map(([name, value]) => ({ name, value })) });

// An API as a function of what it's sent: `api` sees each variant, with the
// headers the app would send for it
const run = async (
  api: (variant: ProbeVariant, sent: Map<string, string>) => Omit<ProbeExchange, 'sent'>,
  input: Partial<SecurityTestInput> & { sends?: Record<string, string>; otherSends?: Record<string, string>; lowerSends?: Record<string, string> } = {},
) => {
  const { sends = { authorization: `Bearer ${TOKEN}` }, otherSends = { authorization: 'Bearer other' }, lowerSends = { authorization: 'Bearer lower' }, ...rest } = input;
  const variants: ProbeVariant[] = [];
  const result = await runSecurityTests({
    method: 'GET',
    url: 'https://api.example.com/orders',
    send: async variant => {
      variants.push(variant);
      const sent = new Map(Object.entries(variant.withoutCredentials ? {} : variant.asOther ? otherSends : variant.asLower ? lowerSends : sends));
      Object.entries(variant.headers || {}).forEach(([name, value]) => sent.set(name.toLowerCase(), value));
      const { token } = variant;
      if (token) {
        [...sent].filter(([, value]) => value.includes(token.from)).forEach(([name, value]) => token.to === null ? sent.delete(name) : sent.set(name, value.replace(token.from, token.to)));
      }
      return { ...api(variant, sent), sent };
    },
    ...rest,
  });
  const outcomes = Object.fromEntries(result.checks.map(({ id, outcome }) => [id, outcome]));
  return { ...result, outcomes, variants, ids: result.findings.map(({ id }) => id) };
};

// answers only the caller with the real token, over https, and limits its rate
const careful = (variant: ProbeVariant, sent: Map<string, string>) => {
  if (variant.url?.startsWith('http://')) {
    return answer(301, '', [['Location', 'https://api.example.com/orders']]);
  }
  return sent.get('authorization') === `Bearer ${TOKEN}`
    ? answer(200, ORDERS, [['RateLimit-Remaining', '99']])
    : answer(sent.has('authorization') ? 403 : 401, '{"error":"no"}');
};

// what a variant's token was, for one that changes it
const changedTokens = (variants: ProbeVariant[]) => variants.flatMap(({ token }) => token?.to && token.to !== token.from ? [token.to] : []);

describe('judgeToken()', () => {
  // [with another token, without any] against 200 '{"items":[1,2,3]}'
  const FULL = '{"items":[1,2,3]}';
  const SOME = '{"public":true}';
  const at = (statusCode: number, body = ''): ProbeExchange => ({ url: 'https://api.example.com/orders', sent: new Map(), statusCode, headers: [], body });
  it.each<[string, ProbeExchange, ProbeExchange, string]>([
    ['taken, and needed', at(200, FULL), at(401), 'accepted'],
    ['refused, and needed', at(401), at(401), 'refused'],
    ['taken, where it changes what is shown', at(200, FULL), at(200, SOME), 'accepted'],
    ['treated as none, where it changes what is shown', at(200, SOME), at(200, SOME), 'unclear'],
    ['refused, where it is answered with none', at(401), at(200, SOME), 'unclear'],
    ['taken, but answered the same with none', at(200, FULL), at(200, FULL), 'unclear'],
    ['refused, but answered the same with none', at(401), at(200, FULL), 'unclear'],
    ['taken, but nobody knows of none: it failed', at(200, FULL), at(500), 'unclear'],
    ['refused, but nobody knows of none: it failed', at(401), at(429), 'unclear'],
  ])('%s', (_name, answer, without, is) => {
    expect(judgeToken(answer, at(200, FULL), without).is).toBe(is);
  });
});

describe('sameAnswer()', () => {
  const exchange = (statusCode: number, body: string): ProbeExchange => ({ statusCode, body, headers: [], sent: new Map() });

  it('is the same body, or one that differs by a timestamp', () => {
    expect(sameAnswer(exchange(200, ORDERS), exchange(200, ORDERS))).toBe(true);
    const at = (time: string) => exchange(200, JSON.stringify({ ...JSON.parse(ORDERS), at: time }));
    expect(sameAnswer(at('2026-11-21T10:00:00Z'), at('2026-11-21T10:00:07Z'))).toBe(true);
  });

  it("isn't another record, an error, or a short body that differs", () => {
    expect(sameAnswer(exchange(200, ORDERS), exchange(200, JSON.stringify({ orders: [{ id: 9, item: 'lamp', price: 12, buyer: 'ben', address: '4 Mill Lane' }], total: 1, page: 1 })))).toBe(false);
    expect(sameAnswer(exchange(200, ORDERS), exchange(401, ORDERS))).toBe(false);
    expect(sameAnswer(exchange(200, '{"ok":true}'), exchange(200, '{"ok":false}'))).toBe(false);
  });

  it('tells two empty answers apart by their status', () => {
    expect(sameAnswer(exchange(204, ''), exchange(204, ''))).toBe(true);
    expect(sameAnswer(exchange(204, ''), exchange(200, ''))).toBe(false);
    // (or by the length a HEAD's gives)
    const head = (length: string): ProbeExchange => ({ ...exchange(200, ''), headers: [{ name: 'Content-Length', value: length }] });
    expect([sameAnswer(head('120'), head('120')), sameAnswer(head('120'), head('18'))]).toEqual([true, false]);
  });
});

describe('runSecurityTests()', () => {
  it('finds nothing in a careful API, and says what each test saw', async () => {
    const { findings, outcomes, requests, checks } = await run(careful, { hasOther: true, hasLower: true, proveOther: async () => ({ proved: true, note: 'seen', requests: 5 }) });

    expect(findings).toEqual([]);
    expect(outcomes).toEqual({
      'baseline': 'passed',
      'no-credentials': 'passed',
      'token-signature': 'passed',
      'token-unsigned': 'passed',
      'other-user': 'passed',
      // (nothing shows that this one was signed in)
      'lower-privilege': 'refused',
      'cors-any-origin': 'passed',
      'answers-plain-http': 'passed',
      'quote-in-parameter': 'skipped',
      'rate-limit': 'passed',
    });
    expect(checks.find(({ id }) => id === 'no-credentials')?.note).toBe('It answered 401.');
    expect(checks.find(({ id }) => id === 'answers-plain-http')?.note).toBe('It answered 301. It sends the caller on to https.');
    // (the request, then what each test sent: the tokens' are seven, with the
    // request without its token before them and as it is after)
    // (and what showed that the other user was signed in)
    expect(requests).toBe(13 + 5);
  });

  it('never sends more than it says it may', async () => {
    // (the most: an app's key goes beside the login, it takes a wrong signature, and the last spelling of no algorithm)
    const sentHeaders = [{ name: 'Authorization', value: `Bearer ${TOKEN}` }, { name: 'X-Api-Key', value: 'k3y' }];
    const worst = (_variant: ProbeVariant, sent: Map<string, string>) => {
      const [head = '', , signature] = sent.get('authorization')?.split(' ')[1]?.split('.') || [];
      if (!sent.has('authorization')) {
        return answer(401);
      }
      return signature || Buffer.from(head, 'base64url').toString().includes('nOnE') ? answer(200, ORDERS) : answer(401);
    };
    // (the other users are refused, and it's seen that they were signed in)
    const prove = async () => ({ proved: true, note: '', requests: 5 });
    let quotes = 0;
    const { requests } = await run((variant, sent) => variant.url?.includes('%27') && ++quotes === 3 ? answer(500) : { ...worst(variant, sent), sentHeaders }, { hasOther: true, hasLower: true, proveOther: prove, proveLower: prove, url: 'https://api.example.com/orders?a=1&b=2&c=3&d=4' });

    expect(requests).toBe(securityTestMaxRequests());
  });

  it('only sends a GET or HEAD again', async () => {
    const { checks, requests } = await run(careful, { method: 'post' });

    expect(requests).toBe(0);
    expect(checks).toEqual([expect.objectContaining({ id: 'baseline', outcome: 'skipped', note: 'Only a GET or HEAD is sent again: a POST would change things once more for every test.' })]);
  });

  it('has nothing to compare with when the request itself fails', async () => {
    const refused = await run(() => answer(403, '{"error":"no"}'));
    expect(refused.requests).toBe(1);
    expect(refused.checks).toEqual([expect.objectContaining({ id: 'baseline', outcome: 'unclear', note: expect.stringContaining('It answered 403.') })]);

    const down = await run(() => ({ ...answer(0), error: 'Could not connect to server' }));
    expect(down.checks[0].note).toContain('Nothing came back (Could not connect to server).');
  });

  describe('without credentials', () => {
    it('says when the answer is the same', async () => {
      const { findings, variants } = await run((variant, sent) => variant.withoutCredentials && variant.url?.startsWith('https:') ? answer(200, ORDERS) : careful(variant, sent));

      expect(findings).toEqual([expect.objectContaining({ id: 'no-credentials', severity: 'high', owasp: 'API2:2023 Broken Authentication' })]);
      expect(variants).toContainEqual({ url: 'https://api.example.com/orders', withoutCredentials: true });
    });

    it("takes the URL's credentials out too", async () => {
      const { variants, outcomes } = await run(() => answer(200, ORDERS), { sends: {}, url: 'https://ana:hunter2@api.example.com/orders?api_key=s3cret&page=2' });

      expect(outcomes['no-credentials']).not.toBe('skipped');
      expect(variants.find(variant => variant.withoutCredentials && variant.url?.startsWith('https:'))?.url).toBe('https://api.example.com/orders?page=2');
    });

    it('leaves a different answer to be looked at', async () => {
      const { outcomes, findings } = await run((variant, sent) => variant.withoutCredentials && variant.url?.startsWith('https:') ? answer(200, '{"orders":[]}') : careful(variant, sent));

      expect(outcomes['no-credentials']).toBe('unclear');
      expect(findings).toEqual([]);
    });

    it("isn't tried for a request that sends none", async () => {
      const { outcomes } = await run(() => answer(200, ORDERS, [['RateLimit-Limit', '5']]), { sends: {} });

      expect(outcomes['no-credentials']).toBe('skipped');
      // (but one whose auth adds a key to the query does)
      expect((await run(() => answer(200, ORDERS), { sends: {}, credentialInQuery: true })).ids).toContain('no-credentials');
    });
  });

  describe('tokens', () => {
    // reads the token without verifying it
    const trusting = (_variant: ProbeVariant, sent: Map<string, string>) => /^Bearer eyJ/.test(sent.get('authorization') || '') ? answer(200, ORDERS, [['RateLimit-Limit', '5']]) : answer(401);

    it('says when a token with a wrong signature, or none, is accepted', async () => {
      const { findings, variants } = await run(trusting);

      expect(findings.map(({ id, severity }) => [id, severity])).toEqual([['token-signature', 'high'], ['token-unsigned', 'high']]);
      const sentTokens = changedTokens(variants);
      expect(sentTokens).toHaveLength(2);
      // the same token but for its signature
      expect(sentTokens[0].split('.').slice(0, 2)).toEqual(TOKEN.split('.').slice(0, 2));
      expect(sentTokens[0].split('.')[2]).not.toBe(TOKEN.split('.')[2]);
      expect(sentTokens[0].split('.')[2]).toHaveLength(TOKEN.split('.')[2].length);
      // and the same claims, said to be unsigned
      expect(JSON.parse(Buffer.from(sentTokens[1].split('.')[0], 'base64url').toString())).toEqual({ alg: 'none', typ: 'JWT' });
      expect(sentTokens[1].split('.').slice(1)).toEqual([TOKEN.split('.')[1], '']);
      // (the findings name where the token was, not the token)
      expect(JSON.stringify(findings)).not.toContain(TOKEN.split('.')[1]);
    });

    it("aren't tried for a token that isn't a JSON Web Token", async () => {
      const { outcomes } = await run(() => answer(200, ORDERS, [['RateLimit-Limit', '5']]), { sends: { authorization: 'Bearer opaque-token' } });

      expect(outcomes['token-signature']).toBe('skipped');
      expect(outcomes['token-unsigned']).toBe('skipped');
    });
  });

  describe('with less privilege', () => {
    const forAdmins = (callable: (sent: Map<string, string>) => Omit<ProbeExchange, 'sent'>) => (variant: ProbeVariant, sent: Map<string, string>) =>
      variant.asLower ? callable(sent) : careful(variant, sent);

    it('says when the request is done all the same', async () => {
      const { findings, variants } = await run(forAdmins(() => answer(200, ORDERS)), { hasLower: true });

      expect(variants).toContainEqual({ asLower: true });
      expect(findings).toEqual([expect.objectContaining({
        id: 'lower-privilege',
        severity: 'high',
        owasp: 'API5:2023 Broken Function Level Authorization',
        title: 'A user with less privilege can make this request',
      })]);
    });

    it("says when it's answered rather than refused, even with another answer", async () => {
      const { findings, checks } = await run(forAdmins(() => answer(200, '{"orders":[]}')), { hasLower: true });

      expect(findings).toEqual([expect.objectContaining({ id: 'lower-privilege', severity: 'medium' })]);
      expect(checks.find(({ id }) => id === 'lower-privilege')?.note).toBe('It answered 200. The answer was different from the one with full privilege, but it was not refused.');
    });

    it('passes when it is refused', async () => {
      for (const status of [401, 403]) {
        const { outcomes, findings } = await run(forAdmins(() => answer(status, '{"error":"no"}')), { hasLower: true });
        expect(outcomes['lower-privilege']).toBe('refused');
        expect(findings).toEqual([]);
      }
    });

    it('is only refused, not passed, as that user may not have been signed in', async () => {
      const { checks } = await run(forAdmins(() => answer(403)), { hasLower: true, hasOther: true });
      for (const id of ['lower-privilege', 'other-user']) {
        expect(checks.find(check => check.id === id)).toEqual({ id, title: expect.any(String), outcome: 'refused', note: expect.stringContaining('Nothing shows that this user was signed in') });
      }
    });

    it("isn't tried without an environment chosen, or with one that sends the same credentials", async () => {
      expect((await run(careful)).outcomes['lower-privilege']).toBe('skipped');
      const same = await run(careful, { hasLower: true, lowerSends: { authorization: `Bearer ${TOKEN}` } });
      expect(same.checks.find(({ id }) => id === 'lower-privilege')).toMatchObject({ outcome: 'skipped', note: 'The environment with less privilege sends the same credentials as this one.' });
    });
  });

  describe('as another user', () => {
    const shared = () => answer(200, ORDERS, [['RateLimit-Limit', '5']]);

    it('says when they get the same answer', async () => {
      const { findings } = await run((_variant, sent) => sent.has('authorization') ? shared() : answer(401), { hasOther: true, sends: { authorization: 'Bearer opaque-ana' } });

      expect(findings).toEqual([expect.objectContaining({ id: 'other-user', severity: 'medium', owasp: 'API1:2023 Broken Object Level Authorization' })]);
    });

    it("isn't tried without another environment, or with one that sends the same credentials", async () => {
      expect((await run(shared, { sends: { authorization: 'Bearer opaque' } })).outcomes['other-user']).toBe('skipped');
      const same = await run(shared, { hasOther: true, sends: { authorization: 'Bearer opaque' }, otherSends: { authorization: 'Bearer opaque' } });
      expect(same.outcomes['other-user']).toBe('skipped');
      expect(same.checks.find(({ id }) => id === 'other-user')?.note).toBe('The other environment sends the same credentials as this one.');
    });

    it('tells credentials in the URL apart', async () => {
      const send = (other: string) => async (variant: ProbeVariant): Promise<ProbeExchange> =>
        ({ ...(variant.withoutCredentials ? answer(401) : shared()), sent: new Map(), sentInUrl: variant.withoutCredentials ? '' : variant.asOther || variant.asLower ? other : 'api_key=ana' });

      const different = await run(shared, { hasOther: true, hasLower: true, credentialInQuery: true, send: send('api_key=ben') });
      expect(different.outcomes).toMatchObject({ 'other-user': 'found', 'lower-privilege': 'found' });
      const same = await run(shared, { hasOther: true, hasLower: true, credentialInQuery: true, send: send('api_key=ana') });
      expect(same.outcomes).toMatchObject({ 'other-user': 'skipped', 'lower-privilege': 'skipped' });
    });

    it("isn't judged by an answer to no credentials at all", async () => {
      const { checks, findings } = await run(shared, { hasOther: true, hasLower: true, sends: { cookie: 'sid=ana' }, otherSends: {}, lowerSends: {} });
      expect(checks.find(({ id }) => id === 'other-user')).toMatchObject({ outcome: 'skipped', note: expect.stringContaining('no credentials of its own') });
      expect(checks.find(({ id }) => id === 'lower-privilege')).toMatchObject({ outcome: 'skipped' });
      expect(findings.map(({ id }) => id)).not.toContain('other-user');
    });

    it('is skipped when all it sends is what the first user sends too', async () => {
      const { outcomes } = await run(shared, { hasOther: true, sends: { cookie: 'sid=ana', 'x-api-key': 'app' }, otherSends: { 'x-api-key': 'app' } });
      expect(outcomes['other-user']).toBe('skipped');
    });

    it('passes when the other user is refused, and leaves their own answer to be looked at', async () => {
      const own = (status: number) => (variant: ProbeVariant, sent: Map<string, string>) => sent.get('authorization') === 'Bearer ana' ? shared() : sent.get('authorization') === 'Bearer other' ? answer(variant.asOther ? status : 200) : answer(401);
      expect((await run(own(403), { hasOther: true, sends: { authorization: 'Bearer ana' } })).outcomes['other-user']).toBe('refused');
      // (many say that of what isn't the caller's, and of what isn't there)
      expect((await run(own(404), { hasOther: true, sends: { authorization: 'Bearer ana' } })).outcomes['other-user']).toBe('unclear');
      const different = (_variant: ProbeVariant, sent: Map<string, string>) => sent.get('authorization') === 'Bearer ana' ? shared() : sent.has('authorization') ? answer(200, '{"orders":[]}') : answer(401);
      expect((await run(different, { hasOther: true, sends: { authorization: 'Bearer ana' } })).outcomes['other-user']).toBe('unclear');
    });
  });

  it('says when CORS allows whichever origin asks, with credentials', async () => {
    const reflecting = (_variant: ProbeVariant, sent: Map<string, string>) => sent.get('authorization') === `Bearer ${TOKEN}`
      ? answer(200, ORDERS, [['RateLimit-Limit', '5'], ...(sent.has('origin') ? [['Access-Control-Allow-Origin', sent.get('origin')!], ['Access-Control-Allow-Credentials', 'true']] as [string, string][] : [])])
      : answer(401);
    const { findings, variants } = await run(reflecting);

    expect(variants).toContainEqual({ headers: { Origin: PROBE_ORIGIN } });
    expect(findings).toEqual([expect.objectContaining({ id: 'cors-any-origin', severity: 'high', owasp: 'API8:2023 Security Misconfiguration' })]);
    // (any origin without credentials is what a public API does)
    const open = (_variant: ProbeVariant, sent: Map<string, string>) => sent.get('authorization') === `Bearer ${TOKEN}` ? answer(200, ORDERS, [['RateLimit-Limit', '5'], ['Access-Control-Allow-Origin', sent.get('origin') || '*']]) : answer(401);
    expect((await run(open)).findings).toEqual([]);
  });

  describe('over plain http', () => {
    const both = (variant: ProbeVariant, sent: Map<string, string>) => variant.url?.startsWith('http://') ? answer(200, '{}') : careful(variant, sent);

    it('says when it answers, and sends no credentials to find out', async () => {
      const { findings, variants } = await run(both);

      expect(findings).toEqual([expect.objectContaining({ id: 'answers-plain-http', severity: 'medium' })]);
      expect(variants).toContainEqual({ url: 'http://api.example.com/orders', withoutCredentials: true });
    });

    it("isn't tried on this computer, on a named port, or for a request already over http", async () => {
      for (const url of ['https://localhost/orders', 'https://api.example.com:8443/orders', 'http://api.example.com/orders']) {
        expect((await run(both, { url })).outcomes['answers-plain-http']).toBe('skipped');
      }
    });
  });

  describe('with a quote in a parameter', () => {
    const url = 'https://api.example.com/orders?status=open&sort=date';
    const breaksOn = (param: string, broken: Omit<ProbeExchange, 'sent'>) => (variant: ProbeVariant, sent: Map<string, string>) =>
      variant.url && new URL(variant.url).searchParams.get(param)?.endsWith("'") ? broken : careful(variant, sent);

    it('says when it reaches the database', async () => {
      const { findings, variants } = await run(breaksOn('sort', answer(500, 'You have an error in your SQL syntax near \'date\'\'')), { url });

      expect(findings).toEqual([expect.objectContaining({ id: 'quote-in-parameter', severity: 'high', evidence: 'sort', title: 'A quote in a parameter reaches the database' })]);
      expect(variants.map(variant => variant.url)).toContain('https://api.example.com/orders?status=open%27&sort=date');
    });

    it('says when the server shows a stack trace, or just fails', async () => {
      const trace = await run(breaksOn('status', answer(400, 'Traceback (most recent call last):\n  File "app.py"')), { url });
      expect(trace.findings).toEqual([expect.objectContaining({ severity: 'medium', evidence: 'status', title: 'A quote in a parameter makes the server show a Python traceback' })]);
      const failed = await run(breaksOn('status', answer(500, '{"error":"Internal Server Error"}')), { url });
      expect(failed.findings).toEqual([expect.objectContaining({ severity: 'low', evidence: 'status' })]);
    });

    it('passes when the server takes it or refuses it', async () => {
      const { outcomes, checks } = await run(breaksOn('status', answer(400, '{"error":"bad status"}')), { url });

      expect(outcomes['quote-in-parameter']).toBe('passed');
      expect(checks.find(({ id }) => id === 'quote-in-parameter')?.note).toBe('With a quote added, it answered status: 400, sort: 200.');
    });
  });

  describe('several times in a row', () => {
    it('says when nothing shows a rate limit', async () => {
      const { findings, requests } = await run((variant, sent) => sent.get('authorization') === `Bearer ${TOKEN}` && !variant.url ? answer(200, ORDERS) : answer(401));

      expect(findings).toEqual([expect.objectContaining({ id: 'rate-limit', severity: 'low', owasp: 'API4:2023 Unrestricted Resource Consumption' })]);
      expect(requests).toBe(11 + RATE_LIMIT_REQUESTS);
    });

    it('sends as many as asked for, and says how fast they went', async () => {
      const unlimited = (variant: ProbeVariant, sent: Map<string, string>) => sent.get('authorization') === `Bearer ${TOKEN}` && !variant.url ? answer(200, ORDERS) : answer(401);
      const { findings, requests, checks } = await run(unlimited, { rateLimitRequests: 250 });

      expect(requests).toBe(11 + 250);
      expect(checks.find(({ id }) => id === 'rate-limit')).toMatchObject({ title: '250 times in a row', note: expect.stringMatching(/^It answered all 250, with no 429 and no rate limit headers \(250 requests in [\d.]+ s\)\.$/) });
      expect(findings[0]).toMatchObject({ id: 'rate-limit', evidence: '250 requests in a row', detail: expect.stringContaining("A limit above 250 requests, or one counted over a longer time, wouldn't show here") });
    });

    it('finds a limit that a smaller burst would have missed', async () => {
      // 60 a minute: the 61st is refused
      let plain = 0;
      const limited = (variant: ProbeVariant, sent: Map<string, string>) => {
        if (Object.keys(variant).length) {
          return careful(variant, sent).statusCode === 200 ? answer(200, ORDERS) : careful(variant, sent);
        }
        return ++plain > 61 ? answer(429) : answer(200, ORDERS);
      };

      const usual = await run(limited);
      expect(usual.checks.find(({ id }) => id === 'rate-limit')).toMatchObject({ outcome: 'passed', note: 'It answered 429 to request 61.' });

      plain = 0;
      const small = await run(limited, { rateLimitRequests: 15 });
      expect(small.outcomes['rate-limit']).toBe('found');
    });

    it('is left out at 0, and keeps to the most that can be asked for', async () => {
      const none = await run(() => answer(200, ORDERS), { rateLimitRequests: 0 });
      expect(none.checks.find(({ id }) => id === 'rate-limit')).toMatchObject({ outcome: 'skipped', title: 'Many times in a row', note: 'Set to send none.' });
      expect(none.requests).toBeLessThan(10);

      expect(rateLimitBurst(5000)).toBe(1000);
      expect(rateLimitBurst(-3)).toBe(0);
      expect(rateLimitBurst(12.9)).toBe(12);
      expect(rateLimitBurst(undefined)).toBe(100);
      expect(rateLimitBurst(NaN)).toBe(100);
      expect(securityTestMaxRequests()).toBe(129);
      expect(securityTestMaxRequests(0)).toBe(29);
    });

    it('stops at the first 429', async () => {
      let plain = 0;
      const { outcomes, checks } = await run((variant, sent) => {
        if (Object.keys(variant).length) {
          return careful(variant, sent).statusCode === 200 ? answer(200, ORDERS) : careful(variant, sent);
        }
        return ++plain > 4 ? answer(429) : answer(200, ORDERS);
      });

      expect(outcomes['rate-limit']).toBe('passed');
      expect(checks.find(({ id }) => id === 'rate-limit')?.note).toBe('It answered 429 to request 4.');
    });
  });

  it.each<['other-user' | 'lower-privilege', 'proveOther' | 'proveLower']>([['other-user', 'proveOther'], ['lower-privilege', 'proveLower']])('passes %s only when that user was seen to be signed in', async (id, prove) => {
    const of = async (proof?: SecurityTestInput['proveOther'], signal?: AbortSignal) => {
      const { checks, findings } = await run(careful, { hasOther: true, hasLower: true, ...(proof ? { [prove]: proof } : {}), ...(signal ? { signal } : {}) });
      expect(findings).toEqual([]);
      return checks.find(check => check.id === id);
    };
    expect(await of(async () => ({ proved: true, note: '"Me" answered.', requests: 5 }))).toEqual({ id, title: expect.any(String), outcome: 'passed', shown: true, note: 'It answered 403. The user was signed in: "Me" answered.' });
    const others = [await of(), await of(async () => ({ proved: false, note: 'Its login has ended.', requests: 3 })), await of(async () => {
      throw new Error('no such host');
    })];
    expect(others.map(check => [check?.outcome, check?.shown])).toEqual([['refused', undefined], ['refused', undefined], ['refused', undefined]]);
    expect(others.map(check => check?.note)).toEqual([expect.stringContaining('choose its check request'), expect.stringContaining('Its login has ended.'), expect.stringContaining('no such host')]);
  });

  it('says which parameters were seen to take a quote', async () => {
    const { checks } = await run((variant, sent) => variant.url?.includes('sort=x%27') ? answer(500) : variant.url?.includes('to=1%27') ? answer(429) : careful(variant, sent), { url: 'https://api.example.com/orders?page=1&sort=x&to=1' });
    expect(checks.find(({ id }) => id === 'quote-in-parameter')).toMatchObject({ outcome: 'found', clear: ['page'] });
  });

  // an answer that's no refusal, to each test's own request: never a pass that
  // was shown, and none at all where the server gave way
  describe.each([0, 429, 500, 502, 503, 302, 400, 404])('answered with %s', status => {
    const only = (is: (variant: ProbeVariant) => boolean) => (variant: ProbeVariant, sent: Map<string, string>) => is(variant) ? answer(status) : careful(variant, sent);
    const cases: [string, (variant: ProbeVariant) => boolean][] = [
      ['no-credentials', variant => Boolean(variant.withoutCredentials && variant.url?.startsWith('https:'))],
      ['token-signature', variant => Boolean(variant.token?.to && !variant.token.to.endsWith('.') && variant.token.to !== TOKEN)],
      ['token-unsigned', variant => Boolean(variant.token?.to?.endsWith('.'))],
      ['other-user', variant => Boolean(variant.asOther)],
      ['lower-privilege', variant => Boolean(variant.asLower)],
    ];
    it.each(cases)('%s is unclear', async (id, is) => {
      const { checks, findings } = await run(only(is), { hasOther: true, hasLower: true });
      expect(checks.find(check => check.id === id)).toMatchObject({ outcome: 'unclear', note: expect.stringMatching(status ? `It answered ${status}` : 'Nothing came back') });
      expect(checks.find(check => check.id === id)?.shown).toBeUndefined();
      expect(findings).toEqual([]);
    });

    it('cors and the quote show nothing', async () => {
      const { checks } = await run(only(variant => Boolean(variant.headers?.Origin) || Boolean(variant.url?.includes('%27'))), { url: 'https://api.example.com/orders?page=1' });
      const by = Object.fromEntries(checks.map(check => [check.id, check]));
      expect(by['cors-any-origin'].shown).toBeUndefined();
      expect(by['cors-any-origin'].outcome).toBe(status === 0 || status === 429 || status >= 500 ? 'unclear' : 'passed');
      expect(by['quote-in-parameter'].shown).toBe(status === 400 ? true : undefined);
      expect(by['quote-in-parameter'].outcome).toBe(status >= 500 ? 'found' : status === 0 || status === 429 ? 'unclear' : 'passed');
    });
  });

  it.each<[string, Omit<ProbeExchange, 'sent'>, string, true | undefined]>([
    ['https on the same host', answer(308, '', [['Location', 'https://api.example.com/orders']]), 'passed', true],
    ['https on another host', answer(301, '', [['Location', 'https://www.example.com/orders']]), 'passed', undefined],
    ['http again', answer(302, '', [['Location', '/login']]), 'unclear', undefined],
    ['nothing listening', { ...answer(0), error: "Couldn't connect to server" }, 'passed', undefined],
    ['no answer in time', { ...answer(0), error: 'Timeout was reached' }, 'unclear', undefined],
    ['a refusal, so it does listen', answer(401), 'unclear', undefined],
    ['an outage', answer(503), 'unclear', undefined],
  ])('over plain http, %s', async (_name, plain, outcome, shown) => {
    const { checks } = await run((variant, sent) => variant.url?.startsWith('http:') ? plain : careful(variant, sent));
    const check = checks.find(({ id }) => id === 'answers-plain-http');
    expect([check?.outcome, check?.shown]).toEqual([outcome, shown]);
  });

  it('shows a rate limit by a 429, and only passes one that its headers tell of', async () => {
    const headers = await run(careful);
    expect(headers.checks.find(({ id }) => id === 'rate-limit')).toEqual(expect.not.objectContaining({ shown: true }));
    let plain = 0;
    const limited = await run((variant, sent) => sent.has('authorization') && !Object.keys(variant).length && ++plain > 3 ? answer(429) : { ...careful(variant, sent), headers: [] }, { only: 'rate-limit' });
    expect(limited.checks[1]).toMatchObject({ outcome: 'passed', shown: true });
    // (an outage says when to come back too)
    const down = await run((variant, sent) => !Object.keys(variant).length && ++plain > 9 ? answer(503, '', [['Retry-After', '60']]) : { ...careful(variant, sent), headers: [] }, { only: 'rate-limit' });
    expect(down.checks[1].outcome).toBe('unclear');
  });

  it('goes on past a test that could not be sent, and stops when asked to', async () => {
    const failing = await run((variant, sent) => {
      if (variant.headers?.Origin) {
        throw new Error('refused by the request policy');
      }
      return careful(variant, sent);
    });
    expect(failing.checks.find(({ id }) => id === 'cors-any-origin')).toMatchObject({ outcome: 'unclear', note: 'It could not be sent: refused by the request policy' });
    expect(failing.outcomes['answers-plain-http']).toBe('passed');

    const controller = new AbortController();
    const stopped = await run((variant, sent) => {
      if (variant.withoutCredentials) {
        controller.abort();
      }
      return careful(variant, sent);
    }, { signal: controller.signal });
    expect(stopped.requests).toBe(2);
    expect(stopped.outcomes).toMatchObject({ 'no-credentials': 'passed', 'token-signature': 'skipped', 'rate-limit': 'skipped' });
  });

  it('puts the most severe finding first', async () => {
    const { findings } = await run((variant, sent) => variant.url?.startsWith('http://') ? answer(200, '{}') : sent.has('authorization') || variant.withoutCredentials ? answer(200, ORDERS) : answer(401));

    expect(findings.map(({ severity }) => severity)).toEqual(['high', 'high', 'high', 'medium', 'low']);
  });
});
