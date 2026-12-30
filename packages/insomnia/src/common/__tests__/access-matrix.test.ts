import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import {
accessEntries,   type AccessExpectation, countAccessRole, countCells, expectationFor, judgeMatrix, type MatrixAnswer, type MatrixColumn, type MatrixFacts, matrixMaxRequests,
  type MatrixRow, moveAccessRole, proofRow, refusalTextOf, rolesWithoutUser, type SentCredential, storedExpectation, whyNotSent, withExpectation,
} from '../access-matrix';

const URL = 'https://shop.example.com/admin';
const answer = (statusCode: number, patch: Partial<MatrixAnswer> = {}): MatrixAnswer => ({ statusCode, method: 'GET', url: URL, credentials: [], ...patch });
// "a" is a header's value, and "sid=1" a cookie
const sent = (...values: string[]): SentCredential[] => values.map(value => value.includes('=') ? { kind: 'cookie', name: value.split('=')[0], hash: value } : { kind: 'header', name: value === 'gateway' ? 'x-gateway-key' : 'authorization', hash: value });
const byAuth = (...values: string[]) => sent(...values).map(one => ({ ...one, made: true }));
const rowOf = (requestId: string, access: Record<string, string> = {}, patch: Partial<MatrixRow> = {}): MatrixRow => ({ requestId, name: requestId, folders: [], method: 'GET', url: URL, access, ...patch });

const CHECK = { requestId: 'me', name: 'Me', chosen: true };
const user = (role: string, patch: Partial<MatrixColumn> = {}): MatrixColumn => ({
  key: `env_${role}`, name: role, role, check: CHECK, before: answer(200, { credentials: sent(role) }), after: answer(200, { credentials: sent(role) }), ...patch,
});
const OUT: MatrixColumn = { key: '', name: 'Signed out', role: '' };

// One row, `sent` by column key; everyone's check is proved unless a column says otherwise
const judge = (access: Record<string, string>, sent: Record<string, MatrixAnswer>, columns = [user('Admin'), user('Customer'), OUT], patch: Partial<MatrixRow> = {}, facts: Partial<MatrixFacts> = {}) => {
  const answers = new Map(columns.map(({ key }) => [key, new Map(sent[key] ? [['row', sent[key]]] : [])]));
  if (!answers.get('')?.has('me')) {
    answers.set('', new Map([...answers.get('') || [], ['me', answer(401)]]));
  }
  const cells = judgeMatrix({ rows: [rowOf('row', access, patch)], columns, answers, ...facts })[0];
  return Object.fromEntries(columns.map(({ key }, index) => [key, cells[index]]));
};
const as = (role: string, statusCode: number, patch: Partial<MatrixAnswer> = {}) => ({ [`env_${role}`]: answer(statusCode, { credentials: sent(role), ...patch }) });

describe('what an answer means', () => {
  const table: [number, 'allowed' | 'refused' | 'unclear'][] = [
    [200, 'allowed'], [201, 'allowed'], [204, 'allowed'], [206, 'allowed'],
    [301, 'unclear'], [302, 'unclear'], [304, 'unclear'], [307, 'unclear'],
    [400, 'unclear'], [401, 'refused'], [402, 'unclear'], [403, 'refused'], [404, 'unclear'], [405, 'unclear'], [410, 'unclear'], [422, 'unclear'], [429, 'unclear'],
    [500, 'unclear'], [502, 'unclear'], [503, 'unclear'], [0, 'unclear'], [100, 'unclear'],
  ];
  for (const [status, outcome] of table) {
    for (const expectation of ['allowed', 'refused', undefined] as (AccessExpectation | undefined)[]) {
      const state = outcome === 'unclear' ? 'unclear' : !expectation ? 'unset' : expectation === outcome ? 'expected' : 'unexpected';
      it(`${status || 'no answer'}, ${expectation || 'nothing'} expected: ${state}`, () => {
        for (const key of ['env_Customer', '']) {
          const role = key ? 'Customer' : '';
          const cell = judge(expectation ? { [role]: expectation } : {}, { [key]: answer(status, { credentials: role ? sent(role) : [] }) })[key];
          expect(cell).toMatchObject({ state, outcome });
          expect(cell.expectation).toBe(expectation);
          expect(cell.note).toBeTruthy();
        }
      });
    }
  }

  it('takes a 404 for a refusal only when another user was given the same address', () => {
    const access = { Customer: 'refused' };
    expect(judge(access, { ...as('Admin', 200), ...as('Customer', 404) }).env_Customer).toMatchObject({ state: 'expected', outcome: 'refused' });
    expect(judge(access, { ...as('Admin', 404), ...as('Customer', 404) }).env_Customer.state).toBe('unclear');
    expect(judge(access, { ...as('Admin', 200, { url: `${URL}?user=1` }), ...as('Customer', 404, { url: `${URL}?user=2` }) }).env_Customer.state).toBe('unclear');
    // (a 200 that says no isn't being given it)
    expect(judge(access, { ...as('Admin', 200, { refusalText: 'found' }), ...as('Customer', 404, { refusalText: 'absent' }) }).env_Customer.state).toBe('unclear');
  });

  it('names where a redirect goes, and why there was no answer', () => {
    expect(judge({}, as('Admin', 302, { redirectTo: 'https://shop.example.com/login' })).env_Admin.note).toContain('https://shop.example.com/login');
    expect(judge({}, as('Admin', 0, { error: 'Connection refused' })).env_Admin.note).toContain('Connection refused');
  });
});

describe('the refusal text', () => {
  const access = { Admin: 'allowed', Customer: 'refused' };
  it('makes a 2xx a refusal, and says so', () => {
    const cells = judge(access, { ...as('Admin', 200, { refusalText: 'absent' }), ...as('Customer', 200, { refusalText: 'found' }) });
    expect(cells.env_Admin.state).toBe('expected');
    expect(cells.env_Customer).toMatchObject({ state: 'expected', outcome: 'refused' });
    expect(cells.env_Customer.note).toMatch(/by its text/i);
  });
  it('means nothing when a user who should be allowed got it too', () => {
    const cells = judge(access, { ...as('Admin', 200, { refusalText: 'found' }), ...as('Customer', 200, { refusalText: 'found' }) });
    expect([cells.env_Admin.state, cells.env_Customer.state]).toEqual(['unclear', 'unclear']);
  });
  it("is unclear for a HEAD, and for a body that wasn't all read", () => {
    expect(judge(access, as('Customer', 200, { refusalText: 'absent', method: 'HEAD' })).env_Customer.state).toBe('unclear');
    expect(judge(access, as('Customer', 200, { method: 'HEAD' })).env_Customer.state).toBe('unexpected');
    expect(judge(access, as('Customer', 200, { refusalText: 'unknown' })).env_Customer.state).toBe('unclear');
  });
  it('is none when blank, or not text', () => {
    expect([undefined, '', '  \n', 5, null].map(accessRefusalText => refusalTextOf({ accessRefusalText } as any))).toEqual(['', '', '', '', '']);
    expect(refusalTextOf({ accessRefusalText: ' not allowed ' })).toBe('not allowed');
  });
});

describe('a refusal of a user who may not have been signed in', () => {
  const access = { Customer: 'refused' };
  const customer = (patch: Partial<MatrixColumn>, got: MatrixAnswer = answer(403), answers?: Map<string, Map<string, MatrixAnswer>>) => {
    const columns = [user('Customer', patch), OUT];
    return answers
      ? judgeMatrix({ rows: [rowOf('row', access)], columns, answers })[0][0]
      : judge(access, { env_Customer: { ...got, credentials: sent('Customer') } }, columns).env_Customer;
  };

  it('is as expected only when the check proves the user was', () => {
    expect(customer({}).state).toBe('expected');
  });
  it("isn't when there's nothing to check with", () => {
    expect(customer({ check: undefined, before: undefined, after: undefined })).toMatchObject({ state: 'unclear', statusCode: 403 });
  });
  it("isn't tested when the check fails, before or after", () => {
    expect(customer({ before: answer(401) }).state).toBe('untested');
    const after = customer({ after: answer(401) });
    expect(after.state).toBe('untested');
    expect(after.note).toContain('after its requests');
    expect(customer({ after: answer(200, { refusalText: 'found' }) }).state).toBe('untested');
    expect(customer({ after: answer(302) }).state).toBe('untested');
  });
  it("isn't clear when the run ended before the second check", () => {
    expect(customer({ after: undefined }).state).toBe('unclear');
  });
  it("isn't clear when the check answers a signed out caller, or got no answer from one", () => {
    const answers = (me?: MatrixAnswer) => new Map([
      ['env_Customer', new Map([['row', answer(403, { credentials: sent('Customer') })]])],
      ['', new Map(me ? [['me', me]] : [])],
    ]);
    expect(customer({}, undefined, answers(answer(200))).state).toBe('unclear');
    expect(customer({}, undefined, answers(answer(0))).state).toBe('unclear');
    expect(customer({}, undefined, answers()).state).toBe('unclear');
    for (const status of [400, 404, 429, 500, 503]) {
      expect(customer({}, undefined, answers(answer(status))).state).toBe('unclear');
    }
    expect(customer({}, undefined, answers(answer(302))).state).toBe('expected');
    expect(customer({}, undefined, answers(answer(200, { refusalText: 'found' }))).state).toBe('expected');
  });
  it("isn't tested when the column itself failed", () => {
    expect(customer({ error: 'Its environment is gone' })).toMatchObject({ state: 'untested', note: 'Its environment is gone' });
  });

  it('is a mismatch all the same when it was answered', () => {
    for (const patch of [{}, { check: undefined }, { before: answer(401) }, { after: answer(500) }, { error: 'gone' }]) {
      expect(customer(patch, answer(200)).state).toBe('unexpected');
    }
  });
  it("doesn't make an allowed user's refusal a mismatch", () => {
    const columns = [user('Admin', { check: undefined }), OUT];
    expect(judge({ Admin: 'allowed' }, as('Admin', 403), columns).env_Admin.state).toBe('unclear');
    expect(judge({ Admin: 'allowed' }, as('Admin', 200), columns).env_Admin.state).toBe('expected');
    expect(judge({ Admin: 'allowed' }, as('Admin', 200), [user('Admin', { after: answer(401) }), OUT]).env_Admin.state).toBe('untested');
  });
});

describe('credentials', () => {
  const access = { Admin: 'allowed', Customer: 'refused' };
  it("doesn't test a user sent with another role's credentials", () => {
    const cells = judge(access, { ...as('Admin', 200, { credentials: sent('x') }), ...as('Customer', 200, { credentials: sent('x') }) });
    expect([cells.env_Admin.state, cells.env_Customer.state]).toEqual(['untested', 'untested']);
    expect(cells.env_Customer.note).toContain('Admin');
  });
  it('does when both have the same role', () => {
    const checks = { before: answer(200, { credentials: sent('x') }), after: answer(200, { credentials: sent('x') }) };
    const ann = user('Customer', { key: 'env_ann', name: 'Ann', ...checks });
    const bob = user('Customer', { key: 'env_bob', name: 'Bob', ...checks });
    const cells = judge(access, { env_ann: answer(403, { credentials: sent('x') }), env_bob: answer(200, { credentials: sent('x') }) }, [ann, bob, OUT]);
    // each judged by the role they share
    expect([cells.env_ann.state, cells.env_bob.state]).toEqual(['expected', 'unexpected']);
  });
  it("doesn't test a user sent with none of its own, unless it was let in", () => {
    const state = (statusCode: number, credentials: string[]) => judge(access, { ...as('Customer', statusCode, { credentials: sent(...credentials) }), '': answer(401, { credentials: sent('gateway') }) }).env_Customer;
    expect(state(401, []).state).toBe('untested');
    expect(state(401, ['gateway']).state).toBe('untested');
    expect(state(403, ['gateway', 'Customer']).state).toBe('expected');
    expect(state(200, []).state).toBe('unexpected');
  });
  it("doesn't test signed out with a user's credentials left in, but does with what everyone sends", () => {
    const out = (credentials: string[], admin: string[], customer: string[]) =>
      judge({ '': 'refused' }, { ...as('Admin', 200, { credentials: sent(...admin) }), ...as('Customer', 403, { credentials: sent(...customer) }), '': answer(403, { credentials: sent(...credentials) }) })[''].state;
    expect(out(['a'], ['a'], ['c'])).toBe('untested');
    expect(out(['gateway'], ['gateway', 'a'], ['gateway', 'c'])).toBe('expected');
    expect(out(['gateway'], ['gateway', 'a'], ['gateway'])).toBe('expected');
    expect(out([], ['a'], ['c'])).toBe('expected');
  });
});

describe("a refusal of a request without the user's login", () => {
  const access = { Customer: 'refused' };
  // the check's credentials and the row's, and what else each was sent with
  const state = (check: SentCredential[], row: SentCredential[], { status = 401, checkPatch = {}, rowPatch = {}, signedOut = answer(401) }: { status?: number; checkPatch?: Partial<MatrixAnswer>; rowPatch?: Partial<MatrixAnswer>; signedOut?: MatrixAnswer } = {}) => {
    const me = answer(200, { credentials: check, ...checkPatch });
    return judge(access, { env_Customer: answer(status, { credentials: row, ...rowPatch }), '': signedOut }, [user('Customer', { before: me, after: me }), OUT]).env_Customer.state;
  };
  const named = (name: string, hash: string, patch: Partial<SentCredential> = {}): SentCredential => ({ kind: 'header', name, hash, ...patch });
  const jar = (pair: string, place: string): SentCredential => ({ ...sent(pair)[0], place });

  it.each<[string, SentCredential[], SentCredential[], string]>([
    ['the same token', sent('t'), sent('t'), 'expected'],
    ['the same token, and a key of its own', sent('t'), [...sent('t'), named('x-api-key', 'k')], 'unclear'],
    ['the session cookie, and a token of its own', sent('sid=1'), [...sent('sid=1'), ...sent('t')], 'unclear'],
    ['the token and the key, as the check had', [...sent('t'), named('x-api-key', 'k')], [...sent('t'), named('x-api-key', 'k')], 'expected'],
    ["the token and a value of the user's own", sent('t'), [...sent('t'), named('x-tenant', 'one', { own: true })], 'expected'],
    ['a key of its own instead', sent('t'), [named('x-api-key', 'k')], 'unclear'],
    ['another token', sent('t'), sent('u'), 'unclear'],
    ['a cookie instead', sent('t'), sent('AWSALB=1'), 'unclear'],
    ['one of the two it needs', [...sent('t'), named('x-api-key', 'k')], sent('t'), 'unclear'],
    ['the key in the URL', [{ kind: 'url', name: 'key', hash: 'k' }], [{ kind: 'url', name: 'key', hash: 'k' }], 'expected'],
    ['the session cookie', sent('sid=1'), sent('sid=1'), 'expected'],
    ['a session cookie that changes with each answer', sent('sid=1'), sent('sid=2'), 'expected'],
    ['the session and a new load balancer cookie', sent('sid=1'), sent('sid=1', 'AWSALB=2'), 'expected'],
    ['a load balancer cookie and no session', sent('sid=1', 'AWSALB=1'), sent('AWSALB=2'), 'unclear'],
    ['a CSRF token and no session', [...sent('sid=1'), named('x-csrf-token', 'c')], [named('x-csrf-token', 'c')], 'unclear'],
    ['a session written in the request that is another one', sent('sid=1'), [{ kind: 'cookie', name: 'sid', hash: 'sid=old', written: true }], 'unclear'],
    ['a client certificate alone, and a cookie', [], sent('AWSALB=1'), 'unclear'],
    ['a session of the same name from another path', [jar('sid=1', 'shop.example.com/shop')], [jar('sid=2', 'shop.example.com/admin')], 'unclear'],
    ['a session of the same name from another path as well', [jar('sid=1', 'shop.example.com/')], [jar('sid=2', 'shop.example.com/admin'), jar('sid=1', 'shop.example.com/')], 'unclear'],
    ['a session that changed where it is', [jar('sid=1', 'shop.example.com/')], [jar('sid=2', 'shop.example.com/')], 'expected'],
    ["the user's tenant and no session", [named('x-tenant', 'one', { own: true }), ...sent('sid=1')], [named('x-tenant', 'one', { own: true })], 'unclear'],
    ["the user's tenant and the session", [named('x-tenant', 'one', { own: true }), ...sent('sid=1')], [named('x-tenant', 'one', { own: true }), ...sent('sid=1')], 'expected'],
    ['a session without the tenant', [named('x-tenant', 'one', { own: true }), ...sent('sid=1')], sent('sid=1'), 'unclear'],
    ["a login in a header of the API's own", [named('x-session', 'v', { own: true })], [named('x-session', 'v', { own: true })], 'expected'],
    ['a shared login, and no session', [...sent('basic'), ...sent('sid=1')], sent('basic'), 'unclear'],
    ['the token and a second of the same name', sent('t'), sent('t', 'u'), 'unclear'],
    ['the tenant, without the signature a script makes', [named('x-tenant', 'one', { own: true }), named('x-signature', 'a', { varies: true })], [named('x-tenant', 'one', { own: true })], 'unclear'],
    ['the tenant, and a signature of its own', [named('x-tenant', 'one', { own: true }), named('x-signature', 'a', { varies: true })], [named('x-tenant', 'one', { own: true }), named('x-signature', 'b', { varies: true })], 'expected'],
    ['the session, without the client certificate', [named('client certificate', '', { varies: true }), ...sent('sid=1')], sent('sid=1'), 'unclear'],
  ])('%s', (_name, check, row, expected) => {
    expect(state(check, row)).toBe(expected);
  });

  it('of an OAuth token of its own shows something by a 403 alone', () => {
    const own = (status: number, authTokenOf?: 'user' | 'settings', rowHash = 'app') =>
      state(byAuth('t'), byAuth('u'), { status, checkPatch: { authHash: 'app', authTokenOf }, rowPatch: { authHash: rowHash, authTokenOf } });
    expect([own(401, 'user'), own(403, 'user'), own(401, 'settings')]).toEqual(['unclear', 'expected', 'unclear']);
    // (a signature made from the same settings is the same user's)
    expect(own(401)).toBe('expected');
    expect(own(403, 'user', 'another app')).toBe('unclear');
    // (a header written in the request isn't its auth's)
    expect(state(byAuth('t'), sent('u'), { checkPatch: { authHash: 'app' }, rowPatch: { authHash: 'app' } })).toBe('unclear');
  });
  it('from another host shows something once the user was let in there', () => {
    const [url, other] = ['https://files.example.com/a', 'https://files.example.com/b'];
    const me = answer(200, { credentials: sent('t') });
    const customer = user('Customer', { before: me, after: me });
    const stateWith = (list: number, nobody: number) => judgeMatrix({
      rows: [rowOf('row', access), rowOf('list')],
      columns: [customer, OUT],
      answers: new Map([
        ['env_Customer', new Map([['row', answer(403, { url, credentials: sent('t') })], ['list', answer(list, { url: other, credentials: sent('t') })]])],
        ['', new Map([['me', answer(401)], ['row', answer(401, { url })], ['list', answer(nobody, { url: other })]])],
      ]),
    })[0][0].state;
    expect([stateWith(200, 401), stateWith(200, 200), stateWith(403, 401)]).toEqual(['expected', 'unclear', 'unclear']);
  });
  it("doesn't take a gateway's key for a login", () => {
    const signedOut = answer(401, { credentials: [named('x-api-key', 'gw')] });
    expect(state(sent('t'), [named('x-api-key', 'gw'), ...sent('AWSALB=1')], { signedOut })).toBe('unclear');
    expect(state(sent('t'), [named('x-api-key', 'gw'), ...sent('t')], { signedOut })).toBe('expected');
  });
  it("isn't a mismatch for a user who should be allowed, either", () => {
    expect(judge({ Admin: 'allowed' }, as('Admin', 401, { credentials: sent('AWSALB=1') })).env_Admin.state).toBe('unclear');
    expect(judge({ Admin: 'allowed' }, as('Admin', 401)).env_Admin.state).toBe('unexpected');
  });
});

describe('a signed out refusal that may be for want of something else', () => {
  it('is unclear, and names what went with the login', () => {
    const cell = (removedBeside?: string[]) => judge({ '': 'refused' }, { ...as('Admin', 200), '': answer(403, { removedBeside }) })[''];
    expect(cell(['X-Tenant'])).toMatchObject({ state: 'unclear', statusCode: 403 });
    expect(cell(['X-Tenant']).note).toContain('It was also sent without X-Tenant, which may be why.');
    expect(cell().state).toBe('expected');
    // (let in all the same)
    expect(judge({ '': 'refused' }, { ...as('Admin', 200), '': answer(200, { removedBeside: ['X-Tenant'] }) })[''].state).toBe('unexpected');
  });
  it("doesn't prove a user signed in, by itself or at another host", () => {
    const rows = [rowOf('tenant', { Admin: 'allowed' }), rowOf('mine', { Admin: 'allowed' })];
    const beside = answer(401, { removedBeside: ['X-Tenant'] });
    expect(proofRow(rows, 'Admin', new Map([['tenant', beside], ['mine', answer(401)]]))?.requestId).toBe('mine');
    expect(proofRow(rows, 'Admin', new Map([['tenant', beside]]))).toBeUndefined();

    const url = 'https://files.example.com/a';
    const there = (nobody: MatrixAnswer) => judgeMatrix({
      rows: [rowOf('row', { Customer: 'refused' }), rowOf('list')],
      columns: [user('Customer'), OUT],
      answers: new Map([
        ['env_Customer', new Map([['row', answer(403, { url, credentials: sent('Customer') })], ['list', answer(200, { url, credentials: sent('Customer') })]])],
        ['', new Map([['me', answer(401)], ['row', answer(401, { url })], ['list', nobody]])],
      ]),
    })[0][0].state;
    expect([there(answer(401, { url })), there({ ...beside, url })]).toEqual(['expected', 'unclear']);
  });
});

describe('a login that a script makes', () => {
  const made = (hash: string, name = 'x-session'): SentCredential => ({ kind: 'header', name, hash, varies: true });
  const states = (admin: SentCredential[][], customer: SentCredential[][]) => {
    const column = (role: string, [, before, after]: SentCredential[][]) => user(role, { before: answer(200, { credentials: before }), after: answer(200, { credentials: after }) });
    return judge({ Admin: 'refused', Customer: 'refused' }, { env_Admin: answer(403, { credentials: admin[0] }), env_Customer: answer(403, { credentials: customer[0] }), '': answer(401) }, [column('Admin', admin), column('Customer', customer), OUT]);
  };
  const always = (...credentials: SentCredential[]) => [credentials, credentials, credentials];
  it("is the user's own when each of its checks had the same", () => {
    const cells = states(always(made('a')), always(made('b')));
    expect([cells.env_Admin.state, cells.env_Customer.state]).toEqual(['expected', 'expected']);
  });
  it("isn't when two roles have the same", () => {
    expect(states(always(made('a')), always(made('a'))).env_Admin).toMatchObject({ state: 'untested', note: expect.stringContaining('the same credentials as Customer') });
  });
  it("isn't when it changes, and the reason says so", () => {
    for (const changing of [[[made('1')], [made('2')], [made('3')]], [[made('3')], [made('1')], [made('1')]]]) {
      const cell = states(changing, always(made('b'))).env_Admin;
      expect(cell.state).toBe('untested');
      expect(cell.note).toContain('x-session, which changes');
      expect(cell.note).not.toContain("weren't sent");
    }
  });
  it("isn't the collection's client certificate", () => {
    const cell = states(always(made('', 'client certificate')), always(made('b'))).env_Admin;
    expect(cell).toMatchObject({ state: 'untested', note: expect.stringContaining("credentials weren't sent") });
  });
  it("is more than what's left when signed out", () => {
    const key = sent('gateway');
    const check = answer(200, { credentials: [...key, made('a')] });
    const cells = judge({ '': 'refused' }, { env_Admin: check, '': answer(401, { credentials: key }) }, [user('Admin', { before: check, after: check }), OUT]);
    expect(cells[''].state).toBe('expected');
  });
});

describe('two roles sent as one user', () => {
  const states = (admin: Partial<MatrixAnswer>, customer: Partial<MatrixAnswer>, signedOut: Partial<MatrixAnswer> = {}) => {
    const column = (role: string, patch: Partial<MatrixAnswer>) => user(role, { before: answer(200, patch), after: answer(200, patch) });
    const cells = judge({ Admin: 'refused', Customer: 'refused' }, { env_Admin: answer(403, admin), env_Customer: answer(403, customer), '': answer(401, signedOut) }, [column('Admin', admin), column('Customer', customer), OUT]);
    return [cells.env_Admin.state, cells.env_Customer.state].join();
  };
  it('are noticed whatever cookies each has', () => {
    expect(states({ credentials: sent('t', 'AWSALB=1') }, { credentials: sent('t', 'AWSALB=2') })).toBe('untested,untested');
    expect(states({ credentials: sent('t', 'AWSALB=1') }, { credentials: sent('u', 'AWSALB=1') })).toBe('expected,expected');
  });
  it('are noticed by a session, past the cookies anyone is given', () => {
    const signedOut = { cookiesGiven: ['AWSALB'] };
    expect(states({ credentials: sent('sid=1', 'AWSALB=1') }, { credentials: sent('sid=1', 'AWSALB=2') }, signedOut)).toBe('untested,untested');
    expect(states({ credentials: sent('sid=1', 'AWSALB=1') }, { credentials: sent('sid=2', 'AWSALB=1') }, signedOut)).toBe('expected,expected');
    // (a server that gives everyone a session, signed in or not)
    expect(states({ credentials: sent('sid=1') }, { credentials: sent('sid=2') }, { cookiesGiven: ['sid'] })).toBe('expected,expected');
  });
  it('are noticed by the settings their tokens and signatures are made from', () => {
    const made = (hash: string, authHash: string, authTokenOf?: 'user' | 'settings') => ({ credentials: byAuth(hash), authHash, ...(authTokenOf ? { authTokenOf } : {}) });
    expect(states(made('t', 'app', 'settings'), made('u', 'app', 'settings'))).toBe('untested,untested');
    expect(states(made('t', 'key'), made('u', 'key'))).toBe('untested,untested');
    expect(states(made('t', 'app1', 'settings'), made('u', 'app2', 'settings'))).toBe('expected,expected');
    // (two people who signed in to one app)
    expect(states(made('t', 'app', 'user'), made('u', 'app', 'user'))).toBe('expected,expected');
  });
});

describe('two roles sent as one login', () => {
  const own = (name: string, hash: string): SentCredential => ({ kind: 'url', name, hash, own: true });
  const states = (admin: SentCredential[], customer: SentCredential[], rows = [admin, customer]) => {
    const column = (role: string, credentials: SentCredential[]) => user(role, { before: answer(200, { credentials }), after: answer(200, { credentials }) });
    const cells = judge({ Admin: 'refused', Customer: 'refused' }, { env_Admin: answer(403, { credentials: rows[0] }), env_Customer: answer(403, { credentials: rows[1] }), '': answer(401) }, [column('Admin', admin), column('Customer', customer), OUT]);
    return [cells.env_Admin.state, cells.env_Customer.state].join();
  };
  it("are noticed past each user's own values", () => {
    expect(states([...sent('t'), own('user', '1')], [...sent('t'), own('user', '2')])).toBe('untested,untested');
    expect(states([...sent('sid=1'), own('user', '1')], [...sent('sid=1'), own('user', '2')])).toBe('untested,untested');
    expect(states([own('user', '1')], [own('user', '2')])).toBe('expected,expected');
  });
  it('are one user in every request when their checks were', () => {
    const key = (hash: string): SentCredential => ({ kind: 'header', name: 'x-api-key', hash });
    expect(states(sent('t'), sent('t'), [[...sent('t'), key('a')], [...sent('t'), key('b')]])).toBe('untested,untested');
    expect(states(sent('t'), sent('u'), [[...sent('t'), key('a')], [...sent('u'), key('b')]])).toBe('unclear,unclear');
    expect(states([...sent('t'), key('a')], [...sent('u'), key('b')])).toBe('expected,expected');
  });
});

describe('requests that are not sent', () => {
  it("say why, and don't count when only assumed to be refused", () => {
    const rows = [rowOf('row', {}, { restricted: true, notSent: 'never' }), rowOf('other', { Admin: 'allowed' }, { notSent: 'never' })];
    const cells = judgeMatrix({ rows, columns: [user('Admin'), OUT], answers: new Map() });
    expect(cells[0][1]).toEqual({ state: 'untested', outcome: 'none', expectation: 'refused', assumed: true, note: 'never' });
    expect(countCells(rows, cells)).toMatchObject({ untested: 4, withExpectation: 1, unsettled: 1 });
  });
  it('say that the run stopped', () => {
    expect(judge({ Admin: 'allowed' }, {}, undefined, undefined, { stopped: 'Stopped early.' }).env_Admin).toMatchObject({ state: 'untested', note: 'Stopped early.' });
  });
  it('are those that could change things, never end, or have no host', () => {
    const why = (method: string, url = URL, stream = false) => whyNotSent({ method, url }, stream);
    expect([why('GET'), why('head')]).toEqual([undefined, undefined]);
    expect(why('POST')).toContain('POST');
    expect(why('GET', URL, true)).toContain('stream');
    expect(why('GET', 'http://unix:/var/run/docker.sock:/info')).toContain('socket');
  });
});

describe('expectations', () => {
  it('are read from own keys, and anything else is not set', () => {
    for (const access of [null, undefined, true, ['x'], 'allowed', { Admin: 'maybe' }, { Admin: null }]) {
      expect(accessEntries(access)).toEqual([]);
      expect(expectationFor({ access }, 'Admin')).toBeUndefined();
    }
    for (const role of ['constructor', '__proto__', 'toString']) {
      expect(storedExpectation({}, role)).toBeUndefined();
      expect(storedExpectation(withExpectation({ Admin: 'allowed' }, role, 'refused'), role)).toBe('refused');
      expect(storedExpectation(JSON.parse(JSON.stringify(withExpectation({}, role, 'refused'))), role)).toBe('refused');
    }
  });
  it('start as refused when signed out, for a request only some may make', () => {
    expect(expectationFor({ restricted: true }, '')).toBe('refused');
    expect(expectationFor({ restricted: true }, 'Admin')).toBeUndefined();
    expect(expectationFor({ restricted: true, access: { '': 'allowed' } }, '')).toBe('allowed');
  });
  it('leave no key behind when the last is taken out', () => {
    expect(withExpectation({ Admin: 'allowed' }, 'Admin')).toBeUndefined();
    expect(withExpectation({ Admin: 'allowed', '': 'refused' }, 'Admin')).toEqual({ '': 'refused' });
  });
  it('of a role nobody has are listed', () => {
    expect(rolesWithoutUser([{ access: { '': 'refused', Admin: 'allowed', Auditor: 'refused' } }, { access: null as any }], ['Admin'])).toEqual(['Auditor']);
  });
});

describe('the user without a check request', () => {
  it('is checked with the first GET it may make that a signed out caller was refused', () => {
    const rows = [
      rowOf('open', { Admin: 'allowed' }), rowOf('head', { Admin: 'allowed' }, { method: 'HEAD' }), rowOf('denied', { Admin: 'refused' }),
      rowOf('gone', { Admin: 'allowed' }), rowOf('mine', { Admin: 'allowed' }),
    ];
    const out = new Map([['open', answer(200)], ['head', answer(401)], ['denied', answer(401)], ['gone', answer(404)], ['mine', answer(401)]]);
    expect(proofRow(rows, 'Admin', out)?.requestId).toBe('mine');
    expect(proofRow(rows, 'Customer', out)).toBeUndefined();
  });
});

describe('how many requests a run sends', () => {
  it('counts each user, their checks and the signed out caller', () => {
    const rows = ['me', 'users', 'report', 'billing', 'settings'].map(id => rowOf(id)).concat(rowOf('reset', {}, { method: 'POST', notSent: 'never' }));
    expect(matrixMaxRequests(rows, ['Admin', 'Customer', 'Support'].map(role => ({ role, checkRequestId: 'me' })))).toBe(26);
    // a check that isn't a row is also sent signed out, once
    expect(matrixMaxRequests(rows, [{ role: 'Admin', checkRequestId: 'x' }, { role: 'Customer', checkRequestId: 'x' }])).toBe(20);
    expect(matrixMaxRequests(rows, [{ role: 'Admin' }])).toBe(10);
    expect(matrixMaxRequests([rowOf('me', { Admin: 'allowed' })], [{ role: 'Admin' }])).toBe(4);
  });
});

describe('renaming a role', () => {
  beforeEach(globalBeforeEach);
  it("moves the collection's expectations of it, and no other's", async () => {
    const [here, elsewhere] = [await models.workspace.create({ parentId: DEFAULT_PROJECT_ID }), await models.workspace.create({ parentId: DEFAULT_PROJECT_ID })];
    const folder = await models.requestGroup.create({ parentId: here._id });
    const create = (parentId: string, access?: Record<string, AccessExpectation>) => models.request.create({ parentId, ...(access ? { access } : {}) });
    const moved = await create(folder._id, { Admin: 'allowed', '': 'refused' });
    const both = await create(here._id, { Admin: 'allowed', Owner: 'refused' });
    const none = await create(here._id);
    const other = await create(elsewhere._id, { Admin: 'allowed' });
    expect(await countAccessRole(here._id, 'Admin')).toBe(2);
    expect(await moveAccessRole(here._id, 'Admin', 'Owner')).toBe(2);
    const accessOf = async ({ _id }: { _id: string }) => (await models.request.getById(_id))!.access;
    expect(await accessOf(moved)).toEqual({ '': 'refused', Owner: 'allowed' });
    expect(await accessOf(both)).toEqual({ Owner: 'refused' });
    expect(await models.request.getById(none._id)).toEqual(none);
    expect(await accessOf(other)).toEqual({ Admin: 'allowed' });
    expect(await moveAccessRole(here._id, 'Owner', ' ')).toBe(0);
  });
});
