import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { findingDrafter } from '../../common/findings';
import { type SecurityCheck, securityTestMaxRequests } from '../../common/security-tests';
import * as models from '../../models';
import type { SecurityFinding } from '../../models/security-finding';
import { planRetest, retestFinding } from '../finding-retest';
import { requestAsSent, requestAsWritten } from '../request-as-written';
import type { runRequestSecurityTests, SecurityTestRun } from '../security-tests';

const TOKEN = 'the-token-of-ana-herself';
const URL_SENT = 'https://api.example.com/orders/42';
let workspaceId: string;
let active: string;
let ana: string;
let ben: string;

const baseline = { method: 'GET', url: URL_SENT, statusCode: 200, headers: [], body: '', sent: new Map<string, string>() };

const kept = async (ruleId = 'no-credentials', patch: Partial<SecurityFinding> = {}) => {
  const draft = findingDrafter({
    request: { _id: 'req_1', name: 'Order', method: 'GET' }, finding: { id: ruleId, severity: 'high', title: 'x', detail: 'x', owasp: '' }, source: 'test', part: '', url: URL_SENT,
    environmentId: ana, userEnvironmentId: ana, user: 'Ana', asWritten: await requestAsWritten('req_1'), asSent: await requestAsSent('req_1', baseline, [TOKEN]), secrets: [TOKEN], now: 1,
  })();
  const { finding } = await models.securityFinding.keep(workspaceId, { ...draft, ...patch });
  return (await models.securityFinding.update(finding, patch))!;
};
const check = (id: string, outcome: SecurityCheck['outcome'], patch: Partial<SecurityCheck> = {}): SecurityCheck => ({ id, title: id, outcome, note: `It answered 401 to ${TOKEN}.`, ...patch });
const runs = (checks: SecurityCheck[], url = URL_SENT) => jest.fn<typeof runRequestSecurityTests>().mockResolvedValue({
  checks, findings: [], requests: 4, responseFindings: [], url, knownSecrets: [TOKEN], evidence: new Map(), baseline: { ...baseline, url },
} as SecurityTestRun);
const refused = (id = 'no-credentials') => [check('baseline', 'passed'), check(id, 'passed', { shown: true })];
const retest = async (finding: SecurityFinding, run: ReturnType<typeof runs>, signal?: AbortSignal) =>
  retestFinding(finding, await planRetest(finding, workspaceId, active), workspaceId, { signal, checkUrl: () => undefined, pause: 5 }, run);
const stored = (finding: SecurityFinding) => models.securityFinding.getById(finding._id);

beforeEach(async () => {
  await globalBeforeEach();
  workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  active = base._id;
  ana = (await models.environment.create({ parentId: base._id, name: 'Ana' }))._id;
  ben = (await models.environment.create({ parentId: base._id, name: 'Ben' }))._id;
  await models.request.create({ _id: 'req_1', parentId: workspaceId, method: 'GET', url: URL_SENT });
});

describe('planRetest()', () => {
  it("is with the finding's own environment and user, as many requests as that one test takes", async () => {
    expect(await planRetest(await kept(), workspaceId, active)).toMatchObject({ why: '', environmentId: ana, environmentName: 'Ana', isOther: false, requests: securityTestMaxRequests(0, 'no-credentials') });
    expect(await planRetest(await kept('other-user', { userEnvironmentId: ben, part: ben }), workspaceId, active)).toMatchObject({ why: '', environmentId: ana, userEnvironmentId: ben, userName: 'Ben' });
    expect(await planRetest(await kept('rate-limit', { evidence: '250 requests in a row' }), workspaceId, active)).toMatchObject({ rateLimitRequests: 250, requests: 251 });
  });

  it('is with the active environment, and says so, when that one is gone', async () => {
    expect(await planRetest(await kept('no-credentials', { environmentId: 'env_gone' }), workspaceId, active)).toMatchObject({ why: '', environmentId: active, isOther: true });
  });

  it("isn't possible without the request, in this collection, or its other user", async () => {
    expect((await planRetest(await kept('other-user', { userEnvironmentId: 'env_gone' }), workspaceId, active)).why).toContain('is gone');
    const finding = await kept();
    const other = await models.workspace.create({ name: 'Other' });
    await models.request.update((await models.request.getById('req_1'))!, { parentId: other._id });
    expect(await planRetest(finding, workspaceId, active)).toMatchObject({ request: null, why: 'Its request is gone from this collection.' });
    const run = runs(refused());
    expect((await retest(finding, run)).outcome).toBe('unsaved');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('retestFinding()', () => {
  it('runs the one test, within the hosts and the pause', async () => {
    const run = runs(refused('lower-privilege'));
    await retest(await kept('lower-privilege', { userEnvironmentId: ben, part: ben }), run);
    expect(run).toHaveBeenCalledWith('req_1', { environmentId: ana, lowerEnvironmentId: ben, rateLimitRequests: 100, only: 'lower-privilege', checkUrl: expect.any(Function), pause: 5, signal: undefined });
    await retest(await kept('quote-in-parameter', { part: 'page' }), run);
    expect(run).toHaveBeenLastCalledWith('req_1', expect.objectContaining({ only: 'quote-in-parameter', part: 'page' }));
  });

  it('is fixed when it was shown, with what was said masked', async () => {
    const finding = await kept();
    expect(await retest(finding, runs(refused()))).toEqual({ outcome: 'fixed', said: 'It answered 401 to •••.' });
    expect(await stored(finding)).toMatchObject({ state: 'fixed', fixedBy: 'retest', retestSaid: 'It answered 401 to •••.', retested: expect.any(Number), found: 1 });
  });

  it('is found again: open, also when it was fixed, and not when it was accepted', async () => {
    const found = runs([check('baseline', 'passed'), check('no-credentials', 'found')]);
    const finding = await kept('no-credentials', { state: 'fixed', fixedBy: 'you' });
    expect((await retest(finding, found)).outcome).toBe('found');
    expect(await stored(finding)).toMatchObject({ state: 'open', fixedBy: '' });
    expect((await stored(finding))!.found).toBeGreaterThan(1);
    const accepted = (await models.securityFinding.update(finding, { state: 'accepted', reason: 'known' }))!;
    await retest(accepted, found);
    expect(await stored(finding)).toMatchObject({ state: 'accepted', reason: 'known' });
  });

  it('stays as it is when it was sent elsewhere, or with another environment', async () => {
    const finding = await kept();
    expect(await retest(finding, runs(refused(), 'https://staging.example.com/orders/42'))).toMatchObject({ outcome: 'unclear', said: expect.stringContaining('https://staging.example.com') });
    expect(await stored(finding)).toMatchObject({ state: 'open', retested: expect.any(Number) });
    const without = await kept('token-unsigned', { environmentId: 'env_gone', userEnvironmentId: 'env_gone' });
    expect((await retest(without, runs(refused('token-unsigned')))).outcome).toBe('unclear');
  });

  it("isn't fixed when the request was edited while it was tested", async () => {
    const finding = await kept();
    const run = runs(refused());
    const answer = run.getMockImplementation()!;
    run.mockImplementation(async (...args) => {
      await models.request.update((await models.request.getById('req_1'))!, { method: 'HEAD' });
      return answer(...args);
    });
    expect(await retest(finding, run)).toMatchObject({ outcome: 'unclear', said: expect.stringContaining('was edited') });
  });

  it("changes nothing when it was stopped or couldn't be sent", async () => {
    const finding = await kept();
    const failing = jest.fn<typeof runRequestSecurityTests>().mockRejectedValue(new Error('getaddrinfo ENOTFOUND api.example.com'));
    expect(await retest(finding, failing)).toEqual({ outcome: 'unsaved', said: 'getaddrinfo ENOTFOUND api.example.com' });
    const stop = new AbortController();
    stop.abort();
    expect(await retest(finding, runs(refused()), stop.signal)).toEqual({ outcome: 'unsaved', said: 'Stopped.' });
    expect(await stored(finding)).toEqual(finding);
  });

  it('leaves what the user said meanwhile, and makes no new one of a deleted one', async () => {
    const finding = await kept();
    const meanwhile = (work: () => Promise<unknown>) => {
      const run = runs(refused());
      const answer = run.getMockImplementation()!;
      return run.mockImplementation(async (...args) => {
        await work();
        return answer(...args);
      });
    };
    await retest(finding, meanwhile(() => models.securityFinding.update(finding, { state: 'accepted', reason: 'public' })));
    expect(await stored(finding)).toMatchObject({ state: 'accepted', reason: 'public', retested: expect.any(Number) });
    const latest = (await stored(finding))!;
    expect((await retest(latest, meanwhile(() => models.securityFinding.remove(latest)))).outcome).toBe('gone');
    expect(await models.securityFinding.findByWorkspaceId(workspaceId)).toEqual([]);
  });
});
