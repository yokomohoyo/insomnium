import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import { type Fault, type Hit, hsToken, ShopServer } from '../../__jest__/shop-server';
import { AUTH_BEARER } from '../../common/constants';
import { findingDrafter, partOfRule, sourceOfRule } from '../../common/findings';
import { evidenceKey } from '../../common/security-tests';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { planRetest, retestFinding } from '../finding-retest';
import { collectionSecrets } from '../finding-secrets';
import { requestAsSent, requestAsWritten } from '../request-as-written';
import { runRequestSecurityTests } from '../security-tests';

window.app = electron.app;

jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => (jest.requireActual('../../__jest__/http-curl') as typeof import('../../__jest__/http-curl')).curlOverHttp(options),
}));

const shop = new ShopServer();

describe('a finding from a run to its retest, over a real connection', () => {
  const token = hsToken();
  let workspaceId: string;
  let environmentId: string;
  let requestId: string;
  beforeAll(() => shop.start());
  afterAll(() => shop.stop());
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    shop.reset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    environmentId = (await models.environment.getOrCreateForParentId(workspaceId))._id;
    requestId = (await models.request.create({ parentId: workspaceId, name: 'Orders', url: `${shop.origin}/orders?page=1&sort=price`, authentication: { type: AUTH_BEARER, token } }))._id;
  });

  const keepOne = async (id: string, fault: Fault) => {
    shop.reset(fault);
    const run = await runRequestSecurityTests(requestId, { environmentId, rateLimitRequests: 5 });
    const found = run.findings.find(finding => finding.id === id)!;
    const part = partOfRule(found);
    const alsoSecret = await collectionSecrets(workspaceId, requestId);
    const draft = findingDrafter({
      request: (await models.request.getById(requestId))!, finding: found, source: sourceOfRule(id), part, said: run.checks.find(check => check.id === id)?.note,
      exchange: run.evidence.get(evidenceKey(id, part)), baseline: run.baseline, environmentId, userEnvironmentId: environmentId, user: 'Ana', asWritten: await requestAsWritten(requestId), asSent: await requestAsSent(requestId, run.baseline, [...run.knownSecrets, ...alsoSecret]), secrets: run.knownSecrets, alsoSecret,
    })();
    return (await models.securityFinding.keep(workspaceId, draft)).finding;
  };
  const retest = async (id: string) => {
    const finding = (await models.securityFinding.getById(id))!;
    shop.hits = [];
    const plan = await planRetest(finding, workspaceId, environmentId);
    const { outcome } = await retestFinding(finding, plan, workspaceId, {});
    expect(shop.hits.length).toBeLessThanOrEqual(plan.requests);
    return outcome;
  };
  const stateOf = async (id: string) => (await models.securityFinding.getById(id))?.state;

  it.each<[string, Fault]>([['no-credentials', 'open'], ['token-signature', 'any-signature'], ['token-unsigned', 'nOnE'], ['cors-any-origin', 'any-origin'], ['quote-in-parameter', 'quote-page']])('%s: masked, still there, then fixed, and there again', async (id, fault) => {
    const finding = await keepOne(id, fault);
    const text = JSON.stringify(finding);
    for (const secret of [token, ...token.split('.'), 'kettle', 'Hill Road']) {
      expect(text).not.toContain(secret);
    }
    expect(finding).toMatchObject({ origin: shop.origin, path: '/orders', state: 'open' });
    expect(finding.exchange?.statusCode).toBeGreaterThan(0);
    expect(finding.baseline?.statusCode).toBe(200);

    expect(await retest(finding._id)).toBe('found');
    expect(await stateOf(finding._id)).toBe('open');
    shop.reset();
    expect(await retest(finding._id)).toBe('fixed');
    expect(await stateOf(finding._id)).toBe('fixed');
    shop.reset(fault);
    expect(await retest(finding._id)).toBe('found');
    expect(await stateOf(finding._id)).toBe('open');
  });

  it("isn't fixed by asking for something else at the same address", async () => {
    const request = (await models.request.getById(requestId))!;
    await models.request.update(request, { url: `${shop.origin}/rpc?action=listUsers` });
    const finding = await keepOne('no-credentials', 'open');
    shop.reset();
    shop.answer = ({ query, headers }) => ({ status: query.get('action') === 'listUsers' || headers.authorization ? 200 : 401, body: '{"id":1}' });
    expect(await retest(finding._id)).toBe('found');
    await models.request.update(request, { url: `${shop.origin}/rpc?action=me` });
    expect(await retest(finding._id)).toBe('unclear');
    expect(await stateOf(finding._id)).toBe('open');
  });

  const setEnvironment = async (data: object) => models.environment.update((await models.environment.getById(environmentId))!, { data });
  const REFUSES = ({ headers }: Hit) => ({ status: headers.authorization || headers['x-key'] ? 200 : 401, body: '{"id":1}' });

  it.each<[string, Partial<Request>]>([
    ['a query', { url: '/rpc?action={{ _.asked }}' }], ['a parameter', { url: '/rpc', parameters: [{ name: 'action', value: '{{ _.asked }}' }] }], ['a header', { url: '/rpc', headers: [{ name: 'X-Action', value: '{{ _.asked }}' }] }],
  ])("isn't fixed when the environment asks for something else in %s, and is when only the token is new", async (_, patch) => {
    await setEnvironment({ asked: 'listUsers', token: 'opaque-token-0001' });
    await models.request.update((await models.request.getById(requestId))!, { ...patch, url: shop.origin + patch.url, authentication: { type: AUTH_BEARER, token: '{{ _.token }}' } });
    const finding = await keepOne('no-credentials', 'open');
    shop.reset();
    shop.answer = REFUSES;
    await setEnvironment({ asked: 'me', token: 'opaque-token-0001' });
    expect(await retest(finding._id)).toBe('unclear');
    expect(await stateOf(finding._id)).toBe('open');
    await setEnvironment({ asked: 'listUsers', token: 'another-token-0002' });
    expect(await retest(finding._id)).toBe('fixed');
  });

  it("can't tell of a request with a new value on every send, and says so", async () => {
    await models.request.update((await models.request.getById(requestId))!, { url: `${shop.origin}/orders?at={% uuid 'v4' %}` });
    const finding = await keepOne('no-credentials', 'open');
    shop.reset();
    shop.answer = REFUSES;
    expect(await retest(finding._id)).toBe('unclear');
    expect((await models.securityFinding.getById(finding._id))?.retestSaid).toContain('new on every send');
  });

  it("isn't fixed by an outage, a rate limit, or an ended login", async () => {
    const finding = await keepOne('token-signature', 'any-signature');
    for (const fault of ['fails-on-bad', 'limits-bad', 'drops-bad', 'redirects-bad', 'not-found-for-bad'] as Fault[]) {
      shop.reset(fault);
      expect([fault, await retest(finding._id)]).toEqual([fault, 'unclear']);
    }
    for (const status of [401, 429, 500, 302]) {
      shop.reset();
      shop.answer = () => ({ status, body: '' });
      expect([status, await retest(finding._id)]).toEqual([status, 'unclear']);
    }
    const signedOut = await keepOne('no-credentials', 'open');
    for (const status of [204, 302, 400, 404, 429, 500, 502]) {
      shop.reset();
      shop.answer = ({ headers }) => headers.authorization ? undefined : { status, body: '' };
      expect([status, await retest(signedOut._id)]).toEqual([status, 'unclear']);
    }
    expect(await stateOf(signedOut._id)).toBe('open');
    expect(await stateOf(finding._id)).toBe('open');
  });
});
