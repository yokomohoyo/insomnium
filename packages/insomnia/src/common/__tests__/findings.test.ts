import { describe, expect, it } from '@jest/globals';

import type { SecurityFinding } from '../../models/security-finding';
import { findingDrafter, type FindingInput, isSettledAs, judgeRetest, keptFinding, partOfRule, type Retested, sourceOfRule, statePatch, whyNoRetest, type Written } from '../findings';
import { MASK, type SentExchange } from '../mask-exchange';
import { PROBE_ORIGIN, type SecurityCheck } from '../security-tests';

const TOKEN = 'the-token-of-ana-herself';
const WHOLE = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"sub":"ana"}').toString('base64url')}.c2lnbmF0dXJl`;

const exchange = (patch: Partial<SentExchange> = {}): SentExchange => ({
  method: 'GET', url: 'https://api.example.com/orders/42?page=2', sent: new Map([['authorization', `Bearer ${TOKEN}`]]), statusCode: 200,
  headers: [{ name: 'Content-Type', value: 'application/json' }], body: '{"id": 42, "email": "ana@example.com"}', ...patch,
});
const input = (patch: Partial<FindingInput & Written> = {}): FindingInput & Written => ({
  request: { _id: 'req_1', name: 'Order', method: 'GET' },
  finding: { id: 'no-credentials', severity: 'high', title: 'It answers the same without credentials', detail: 'Anyone can read this.', owasp: 'API2:2023 Broken Authentication' },
  source: 'test', part: '', exchange: exchange({ sent: new Map() }), baseline: exchange(), environmentId: 'env_1', userEnvironmentId: 'env_1', user: 'Ana', asWritten: 'as-written', asSent: 'as-sent', secrets: [TOKEN], now: 1000, ...patch,
});

const draftFinding = ({ title, severity, note, ...rest }: FindingInput & Written) => findingDrafter(rest)({ title, severity, note });

describe('findingDrafter()', () => {
  it('keeps what was found, where, and both exchanges masked', () => {
    const draft = draftFinding(input({ said: 'It answered 200.', note: ' look here ' }));
    expect(draft).toMatchObject({
      requestId: 'req_1', requestName: 'Order', source: 'test', ruleId: 'no-credentials', severity: 'high', foundSeverity: 'high', said: 'It answered 200.', note: 'look here',
      method: 'GET', origin: 'https://api.example.com', path: '/orders/42', user: 'Ana', environmentId: 'env_1', userEnvironmentId: 'env_1', found: 1000,
    });
    expect(draft.exchange?.url).toBe(`https://api.example.com/orders/42?page=${MASK}`);
    expect(draft.baseline?.sent).toEqual([{ name: 'authorization', value: MASK }]);
    expect(JSON.parse(draft.baseline!.body)).toEqual({ id: 'number', email: 'string' });
  });

  it('has no secret in any field, wherever one was put', () => {
    const forms = [TOKEN, TOKEN.toUpperCase(), encodeURIComponent(TOKEN).replace(/-/g, '%2D'), Buffer.from(`x${TOKEN}`).toString('base64'), WHOLE];
    for (const secret of forms) {
      const said = `before ${secret} after`;
      const draft = draftFinding(input({
        request: { _id: 'req_1', name: said, method: 'GET' }, part: said, note: said, said, user: said,
        finding: { id: 'version-disclosure', severity: 'low', title: said, detail: said, owasp: said, evidence: `Server: ${secret}` },
        baseline: exchange({ url: `https://api.example.com/${secret}/x`, headers: [{ name: 'Server', value: said }], error: said, body: JSON.stringify({ [secret]: secret }) }),
      }));
      for (const field of ['requestName', 'part', 'note', 'said', 'user', 'title', 'detail', 'owasp', 'evidence', 'path'] as const) {
        expect([field, draft[field]]).toEqual([field, expect.stringContaining(MASK)]);
      }
      const text = JSON.stringify(draft).toLowerCase();
      for (const form of [...forms, 'the-token-of', 'of-ana-herself']) {
        expect(text).not.toContain(form.toLowerCase());
      }
    }
  });

  it("masks one before it's cut, so that no start of it is left", () => {
    for (let at = 190; at <= 200; at++) {
      const draft = draftFinding(input({ finding: { ...input().finding, title: `${'x y '.repeat(50).slice(0, at)}${TOKEN}` } }));
      expect(draft.title.length).toBeLessThanOrEqual(200);
      expect(draft.title).not.toContain('the-');
    }
  });

  it('is masked by what the collection keeps secret too, and by an answer\'s own secrets', () => {
    const draft = draftFinding(input({ secrets: null, alsoSecret: ['tenant-pass'], url: 'https://api.example.com/t/tenant-pass/x', exchange: undefined, baseline: undefined, note: 'used tenant-pass' }));
    expect(draft.note).toBe(`used ${MASK}`);
    expect(draft.path).toBe(`/t/${MASK}/x`);
    expect(draft.exchange).toMatchObject({ url: `https://api.example.com/t/${MASK}/x`, statusCode: 0, sent: [], headers: [], body: '' });
    expect(draftFinding(input({ note: 'got new-session-of-ana', baseline: exchange({ body: '{"session_token": "new-session-of-ana"}' }) })).note).toBe(`got ${MASK}`);
  });

  it('is never over 32 KB, however much there was', () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ name: `X-Header-Number-${index}`, value: 'é'.repeat(5000) }));
    const body = JSON.stringify(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${'field'.repeat(10)}${String.fromCharCode(65 + i % 26)}${i}`, Object.fromEntries(Array.from({ length: 50 }, (_, j) => [`${'inner'.repeat(10)}_${j}`, 1]))])));
    const large = exchange({ sentHeaders: many, headers: [{ name: 'Server', value: 'é é '.repeat(500) }, ...many], body, url: `https://api.example.com/${'long-path/'.repeat(2000)}` });
    const draft = draftFinding(input({ exchange: large, baseline: large, note: '語 '.repeat(20000), said: '語 '.repeat(9000), finding: { ...input().finding, detail: '語 '.repeat(20000), title: '語 '.repeat(20000), evidence: '語 '.repeat(20000) } }));
    expect(Buffer.byteLength(JSON.stringify(draft))).toBeLessThanOrEqual(32 * 1024);
    expect(draft.title).toMatch(/…$/);
  });

  it("has the user's title and severity beside the severity it was found with", () => {
    expect(draftFinding(input({ title: 'Mine\nalone', severity: 'low' }))).toMatchObject({ title: 'Mine alone', severity: 'low', foundSeverity: 'high' });
    expect(draftFinding(input({ title: '' })).title).toBe('Finding');
  });

  it("keeps a note's address, and an environment's id as a part", () => {
    const id = 'env_0123456789abcdef0123456789abcdef';
    expect(draftFinding(input({ note: 'ask ana@example.com', part: id }))).toMatchObject({ note: 'ask ana@example.com', part: id });
  });
});

describe('the part of a rule', () => {
  it("is what tells two apart, and doesn't change with what was measured", () => {
    expect(partOfRule({ id: 'quote-in-parameter', evidence: 'page' })).toBe('page');
    expect(partOfRule({ id: 'cookie-flags', evidence: 'sid' })).toBe('sid');
    expect(partOfRule({ id: 'sensitive-fields', evidence: 'secret, password' })).toBe(partOfRule({ id: 'sensitive-fields', evidence: 'password, secret' }));
    expect(partOfRule({ id: 'jwt-no-expiry', evidence: "the request's Authorization header" })).toBe('request');
    expect(partOfRule({ id: 'jwt-no-expiry', evidence: 'the response body' })).toBe('response');
    expect(partOfRule({ id: 'other-user' }, { otherEnvironmentId: 'env_2', lowerEnvironmentId: 'env_3' })).toBe('env_2');
    expect(partOfRule({ id: 'lower-privilege' }, { otherEnvironmentId: 'env_2', lowerEnvironmentId: 'env_3' })).toBe('env_3');
    expect(partOfRule({ id: 'rate-limit', evidence: '100 requests in a row' })).toBe('');
    expect(partOfRule({ id: 'version-disclosure', evidence: 'Server: nginx/1.2' })).toBe('');
  });

  it('comes with where the rule is from', () => {
    expect(['no-credentials', 'not-in-spec', 'token-expired', 'token-unsigned', 'session-after-sign-out', 'hsts-missing'].map(sourceOfRule)).toEqual(['test', 'spec', 'token', 'test', 'signOut', 'response']);
  });
});

const kept = (patch: Partial<SecurityFinding> = {}) => ({ ...draftFinding(input()), _id: 'sfn_1', state: 'open', reason: '', acceptedSeverity: '', ...patch }) as SecurityFinding;

describe('a settled finding', () => {
  it('is hidden on its own request, for its own part, and no worse than it was', () => {
    const accepted = kept({ ...statePatch({ severity: 'low', foundSeverity: 'medium' }, 'accepted', 'known'), part: 'env_2', ruleId: 'lower-privilege' });
    expect(accepted.acceptedSeverity).toBe('medium');
    expect(keptFinding([accepted], 'req_1', 'test', 'lower-privilege', 'env_2')).toBe(accepted);
    expect(keptFinding([accepted], 'req_2', 'test', 'lower-privilege', 'env_2')).toBeUndefined();
    expect(keptFinding([accepted], 'req_1', 'test', 'lower-privilege', 'env_3')).toBeUndefined();
    expect(isSettledAs(accepted, 'medium')).toBe(true);
    expect(isSettledAs(accepted, 'high')).toBe(false);
    expect(isSettledAs(kept(), 'low')).toBe(false);
    expect(isSettledAs(undefined, 'low')).toBe(false);
  });

  it('needs a reason to be accepted, and says who fixed it', () => {
    expect(() => statePatch(kept(), 'accepted', '  ')).toThrow('Say why it is accepted.');
    expect(statePatch(kept(), 'accepted', `public, ${WHOLE}`)).toEqual({ state: 'accepted', reason: `public, ${MASK}`, acceptedSeverity: 'high', fixedBy: '' });
    expect(statePatch(kept(), 'falsePositive')).toMatchObject({ state: 'falsePositive', reason: '', acceptedSeverity: 'high' });
    expect(statePatch(kept(), 'fixed', 'x')).toEqual({ state: 'fixed', reason: '', acceptedSeverity: '', fixedBy: 'you' });
    expect(statePatch(kept(), 'open')).toEqual({ state: 'open', reason: '', acceptedSeverity: '', fixedBy: '' });
  });
});

describe('judgeRetest()', () => {
  const check = (outcome: SecurityCheck['outcome'], patch: Partial<SecurityCheck> = {}): SecurityCheck => ({ id: 'no-credentials', title: 'x', outcome, note: 'It answered 401.', ...patch });
  const place = { method: 'GET', origin: 'https://api.example.com', path: '/orders/42' };
  const retested = (patch: Partial<Retested> = {}): Retested => ({ baseline: check('passed'), check: check('passed', { shown: true }), place, asWritten: 'as-written', asSent: 'as-sent', environmentId: 'env_1', userEnvironmentId: 'env_1', ...patch });

  it('says fixed for one combination alone', () => {
    const outcomes = ['found', 'passed', 'skipped', 'unclear'] as const;
    const fixed: string[] = [];
    for (const baseline of [undefined, ...outcomes]) {
      for (const outcome of [undefined, ...outcomes]) {
        for (const shown of [undefined, false, true]) {
          const verdict = judgeRetest(kept(), retested({ baseline: baseline && check(baseline), check: outcome && check(outcome, { shown }) }));
          expect(verdict.outcome === 'found').toBe(baseline === 'passed' && outcome === 'found');
          expect(verdict.said).not.toBe('');
          if (verdict.outcome === 'fixed') {
            fixed.push(`${baseline} ${outcome} ${shown}`);
          }
        }
      }
    }
    expect(fixed).toEqual(['passed passed true']);
  });

  it("can't tell from another host, address, method or user", () => {
    for (const patch of [
      { place: { ...place, origin: 'https://staging.example.com' } }, { place: { ...place, path: '/orders/43' } }, { place: { ...place, method: 'HEAD' } }, { environmentId: 'env_2' }, { userEnvironmentId: 'env_2' },
    ]) {
      expect(judgeRetest(kept(), retested(patch)).outcome).toBe('unclear');
      expect(judgeRetest(kept(), retested({ ...patch, check: check('found') })).outcome).toBe('unclear');
    }
    expect(judgeRetest(kept(), retested({ place: { ...place, origin: 'https://staging.example.com' } })).said).toBe('Not seen at GET https://staging.example.com/orders/42, but it was kept for GET https://api.example.com/orders/42.');
    expect(judgeRetest(kept(), retested({ place: { ...place, origin: 'https://API.example.com' } })).outcome).toBe('fixed');
  });

  it("can't tell when the request was edited, or nobody knows, but does say it's still there", () => {
    for (const [now, then] of [['another', 'as-written'], ['', 'as-written'], ['as-written', ''], ['', '']]) {
      const verdict = judgeRetest(kept({ asWritten: then }), retested({ asWritten: now }));
      expect(verdict.outcome).toBe('unclear');
      expect(verdict.said).toContain('was edited since it was found');
      expect(judgeRetest(kept({ asWritten: then }), retested({ asWritten: now, check: check('found') })).outcome).toBe('found');
    }
  });

  it("can't tell when something else was sent, or nobody knows, and says what that can come from", () => {
    for (const [now, then] of [['another', 'as-sent'], ['', 'as-sent'], ['as-sent', ''], ['', '']]) {
      const verdict = judgeRetest(kept({ asSent: then }), retested({ asSent: now }));
      expect(verdict.outcome).toBe('unclear');
      expect(verdict.said).toMatch(/environment may have changed, or one that is new on every send/);
      expect(judgeRetest(kept({ asSent: then }), retested({ asSent: now, check: check('found') })).outcome).toBe('found');
    }
  });

  it("can't tell by itself for another user, or where the address is masked", () => {
    for (const ruleId of ['other-user', 'lower-privilege']) {
      const verdict = judgeRetest(kept({ ruleId }), retested());
      expect(verdict.outcome).toBe('unclear');
      expect(verdict.said).toContain('It answered 401. If the environment is still the same user\'s, mark it as fixed');
      const unproved = judgeRetest(kept({ ruleId }), retested({ check: { ...check('refused'), shown: undefined } }));
      expect([unproved.outcome, unproved.said]).toEqual(['unclear', expect.stringContaining('If that user was signed in, mark it as fixed')]);
    }
    const path = `/reset/${MASK}`;
    expect(judgeRetest(kept({ path }), retested({ place: { ...place, path } })).outcome).toBe('unclear');
  });

  it("is only for a security test's finding whose request is there", () => {
    expect(whyNoRetest({ source: 'test' }, true)).toBe('');
    expect(whyNoRetest({ source: 'test' }, false)).toContain('gone');
    for (const source of ['response', 'spec', 'token', 'signOut', 'matrix', 'fuzz', 'note'] as const) {
      expect(whyNoRetest({ source }, true)).not.toBe('');
    }
  });

  it("keeps the probe's own origin readable", () => {
    const evidence = `Access-Control-Allow-Origin: ${PROBE_ORIGIN}, Access-Control-Allow-Credentials: true`;
    expect(draftFinding(input({ finding: { ...input().finding, evidence } })).evidence).toBe(evidence);
  });
});
