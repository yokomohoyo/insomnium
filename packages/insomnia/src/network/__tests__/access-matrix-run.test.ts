import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { database as db } from '../../common/database';
import * as models from '../../models';
import type { Environment } from '../../models/environment';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import type { Request } from '../../models/request';
import { type AccessMatrixOptions, type AccessMatrixSummary, matrixRequestIds, matrixRows, matrixUsers, rejudge, runAccessMatrix } from '../access-matrix-run';
import { listRunnableRequests } from '../runner';
import type { TestExchange } from '../test-send';

// What a pretend API answers: a status, or more of the answer
type Answer = number | Partial<TestExchange>;
type Api = (path: string, who: string, count: number) => Answer | Promise<Answer>;

let workspaceId: string;
let baseId: string;
let log: { path: string; who: string }[];
const ids: Record<string, string> = {};

const createRequest = async (name: string, access?: Request['access'], patch: Partial<Request> = {}) => {
  const request = await models.request.create({ parentId: workspaceId, name, url: `http://127.0.0.1/${name}`, metaSortKey: Object.keys(ids).length, ...(access ? { access } : {}), ...patch });
  ids[name] = request._id;
  return request;
};
const createUser = async (role: string, patch: Partial<NonNullable<Environment['testUser']>> = {}, name = role) => {
  const environment = await models.environment.create({ parentId: baseId, name, testUser: { role, ...patch } });
  ids[name] = environment._id;
  return environment;
};

const run = async (api: Api, options: Partial<AccessMatrixOptions> = {}) => {
  const send = async (requestId: string, column: { environmentId: string | null }): Promise<TestExchange> => {
    const request = (await models.request.getById(requestId))!;
    const environment = column.environmentId ? await models.environment.getById(column.environmentId) : null;
    if (column.environmentId && !environment) {
      throw new Error('Its environment was deleted');
    }
    const who = environment?.name || '';
    log.push({ path: request.name, who });
    const answer = await api(request.name, who, log.length);
    return {
      statusCode: 200, headers: [], body: `for ${who || 'nobody'}`, url: request.url, method: request.method, removed: who ? [] : ['Authorization'], credentials: who ? [{ kind: 'header', name: 'authorization', hash: who }] : [],
      ...(typeof answer === 'number' ? { statusCode: answer } : answer),
    };
  };
  return runAccessMatrix({
    workspaceId,
    requests: await listRunnableRequests(workspaceId),
    users: matrixUsers(await models.environment.findByParentId(baseId)),
    open: async (_workspaceId, environmentId) => ({ environmentId, jar: { cookies: [] } as any }),
    send,
    signInWith: async (_environmentId, _scope, column) => send(ids.login, column!),
    ...options,
  });
};
const cell = (summary: AccessMatrixSummary, request: string, user: string) =>
  summary.cells[summary.rows.findIndex(({ name }) => name === request)][summary.columns.findIndex(({ name }) => name === user)];
const states = (summary: AccessMatrixSummary, user: string) => Object.fromEntries(summary.rows.map(({ name }) => [name, cell(summary, name, user).state]));

beforeEach(async () => {
  await globalBeforeEach();
  Object.keys(ids).forEach(key => delete ids[key]);
  log = [];
  workspaceId = (await models.workspace.create({ parentId: DEFAULT_PROJECT_ID, name: 'Shop', accessRefusalText: 'not allowed' }))._id;
  baseId = (await models.environment.getOrCreateForParentId(workspaceId))._id;
});

describe('a whole run', () => {
  // the API of the plan: Support is good for three requests
  const api: Api = (path, who) => {
    const served = log.filter(entry => entry.who === who).length;
    if (!who || (who === 'Support' && served > 3)) {
      return path === 'settings' ? { statusCode: 302, redirectTo: 'http://127.0.0.1/sign-in' } : 401;
    }
    return {
      me: 200,
      users: who === 'Admin' ? 200 : 403,
      report: 200,
      billing: who === 'Admin' ? { body: '{"total":3}' } : { body: '{"error":"not allowed"}' },
      settings: who === 'Admin' ? 200 : { statusCode: 302, redirectTo: 'http://127.0.0.1/sign-in' },
    }[path]!;
  };
  beforeEach(async () => {
    const signedOut = { '': 'refused' } as const;
    await createRequest('me', { ...signedOut, Admin: 'allowed', Customer: 'allowed', Support: 'allowed' });
    for (const name of ['users', 'report', 'billing', 'settings']) {
      await createRequest(name, { ...signedOut, Admin: 'allowed', Customer: 'refused', Support: 'refused' });
    }
    await createRequest('reset', signedOut, { method: 'POST' });
    for (const role of ['Admin', 'Customer', 'Support']) {
      await createUser(role, { checkRequestId: ids.me });
    }
    await models.environment.create({ parentId: baseId, name: 'Staging' });
  });

  it('finds the one that was left open, and leaves out who was signed out half way', async () => {
    const summary = await run(api);
    expect(summary.columns.map(({ name }) => name)).toEqual(['Admin', 'Customer', 'Support', 'Signed out']);
    expect(states(summary, 'Admin')).toEqual({ me: 'expected', users: 'expected', report: 'expected', billing: 'expected', settings: 'expected', reset: 'untested' });
    expect(states(summary, 'Customer')).toEqual({ me: 'expected', users: 'expected', report: 'unexpected', billing: 'expected', settings: 'unclear', reset: 'untested' });
    expect(states(summary, 'Signed out')).toEqual({ me: 'expected', users: 'expected', report: 'expected', billing: 'expected', settings: 'unclear', reset: 'untested' });
    expect(new Set(Object.values(states(summary, 'Support')))).toEqual(new Set(['untested']));
    expect(cell(summary, 'users', 'Support').note).toContain('after its requests');
    expect(cell(summary, 'billing', 'Customer').note).toMatch(/by its text/);
    expect(summary.counts).toMatchObject({ unexpected: 1, unclear: 2 });
    expect(summary.untestable.map(({ name }) => name)).toEqual(['Support']);
  });

  it('holds expectations changed since against the same answers', async () => {
    const summary = await run(api);
    const sent = log.length;
    await models.request.update((await models.request.getById(ids.report))!, { access: { Customer: 'allowed' } });
    const after = rejudge(summary, await listRunnableRequests(workspaceId));
    expect(cell(after, 'report', 'Customer').state).toBe('expected');
    expect(cell(after, 'report', 'Admin').state).toBe('unset');
    expect(after.counts.unexpected).toBe(0);
    expect(log).toHaveLength(sent);
  });

  it('sends as many as it said, one user after another, and never the POST', async () => {
    const seen: number[] = [];
    const summary = await run(api, { onProgress: ({ sent, total }) => {
      expect(total).toBe(26);
      seen.push(sent);
    } });
    expect(log).toHaveLength(26);
    expect(seen).toHaveLength(26);
    expect(summary.answered).toBe(26);
    expect(log.some(({ path }) => path === 'reset')).toBe(false);
    expect(log.map(({ who }) => who).filter((who, index, all) => who !== all[index - 1])).toEqual(['', 'Admin', 'Customer', 'Support']);
  });

  it('keeps nothing in the collection', async () => {
    const before = await db.withDescendants(await models.workspace.getById(workspaceId));
    const summary = await run(api);
    expect(await db.withDescendants(await models.workspace.getById(workspaceId))).toEqual(before);
    expect(await db.all(models.response.type)).toEqual([]);
    // only the summary, to look at
    expect(summary.kept.get(ids.Admin)?.get(ids.report)?.body).toBe('for Admin');
    expect(summary.kept.get('')?.get(ids.report)?.removed).toEqual(['Authorization']);
  });

  it('stops when asked, and calls nothing after that refused', async () => {
    const controller = new AbortController();
    const summary = await run((...args) => {
      if (args[1] === 'Customer' && args[0] === 'users') {
        controller.abort();
      }
      return api(...args);
    }, { signal: controller.signal });
    expect(log[log.length - 1]).toEqual({ path: 'users', who: 'Customer' });
    expect(summary.stopped).toContain('stopped');
    expect(cell(summary, 'users', 'Customer').state).toBe('untested');
    expect(cell(summary, 'users', 'Admin').state).toBe('expected');
    expect(cell(summary, 'users', 'Support').note).toContain('stopped');
  });

  it('stops after five 429s or server errors in a row, whoever they were for', async () => {
    const summary = await run((_path, _who, count) => count > 3 ? (count % 2 ? 429 : 503) : 200);
    expect(log).toHaveLength(8);
    expect(summary.stopped).toContain('429');
    expect(cell(summary, 'users', 'Customer').state).toBe('untested');
    // one that answers in between starts the count again
    log = [];
    await run(path => path === 'me' ? 200 : 500);
    expect(log.length).toBeGreaterThan(20);
  });

  it('reads each request again before it sends it', async () => {
    const summary = await run(async (path, who) => {
      if (path === 'me' && !who) {
        await models.request.update((await models.request.getById(ids.users))!, { method: 'DELETE' });
        await models.request.update((await models.request.getById(ids.report))!, { url: 'http://127.0.0.1/other' });
        await models.request.remove((await models.request.getById(ids.settings))!);
      }
      return api(path, who, 0);
    });
    expect(log.some(({ path }) => ['users', 'report', 'settings'].includes(path))).toBe(false);
    expect(cell(summary, 'users', 'Admin')).toMatchObject({ state: 'untested', note: expect.stringContaining('changed') });
    expect(cell(summary, 'settings', 'Admin')).toMatchObject({ state: 'untested', note: expect.stringContaining('deleted') });
    expect(cell(summary, 'billing', 'Admin').state).toBe('expected');
  });

  it('ends the column of a user whose environment goes, and no other', async () => {
    const summary = await run(async (path, who, count) => {
      if (path === 'users' && who === 'Admin') {
        await models.environment.remove((await models.environment.getById(ids.Admin))!);
      }
      return api(path, who, count);
    });
    expect(log.filter(({ who }) => who === 'Admin')).toHaveLength(3);
    expect(cell(summary, 'report', 'Admin')).toMatchObject({ state: 'untested', note: 'Its environment was deleted' });
    expect(cell(summary, 'users', 'Customer').state).toBe('expected');
  });

  it('asks about the hosts of what it sends, and passes on its check of them', async () => {
    const rows = matrixRows(await listRunnableRequests(workspaceId));
    const users = matrixUsers(await models.environment.findByParentId(baseId));
    expect(matrixRequestIds(rows, users)).toEqual(['me', 'users', 'report', 'billing', 'settings'].map(name => ids[name]));
    const checkUrl = jest.fn();
    const send = jest.fn<NonNullable<AccessMatrixOptions['send']>>().mockResolvedValue({ statusCode: 401, headers: [], body: '', url: '', method: 'GET', credentials: [], removed: [] });
    await run(api, { checkUrl, send });
    expect(send.mock.calls.every(([, , scope]) => scope.checkUrl === checkUrl)).toBe(true);
  });
});

describe('who was signed in', () => {
  it('sends nothing more as a user whose check fails first', async () => {
    await createRequest('me');
    await createRequest('users', { Customer: 'refused' });
    await createUser('Customer', { checkRequestId: ids.me });
    const summary = await run(() => 401);
    expect(log.filter(({ who }) => who)).toEqual([{ path: 'me', who: 'Customer' }]);
    expect(cell(summary, 'users', 'Customer')).toMatchObject({ state: 'untested', note: expect.stringContaining('not signed in before') });
  });

  it('checks with a request that is not a row, once signed out as well', async () => {
    await createRequest('users', { Customer: 'refused' });
    const folder = await models.requestGroup.create({ parentId: workspaceId });
    await createRequest('me', undefined, { parentId: folder._id });
    await createUser('Customer', { checkRequestId: ids.me });
    const summary = await run((path, who) => !who ? 401 : path === 'me' ? 200 : 403, { requests: (await listRunnableRequests(workspaceId)).filter(({ request }) => request.name === 'users') });
    expect(log).toHaveLength(5);
    expect(cell(summary, 'users', 'Customer').state).toBe('expected');
  });

  it("doesn't use a check that answers anyone", async () => {
    await createRequest('health');
    await createRequest('users', { Customer: 'refused' });
    await createUser('Customer', { checkRequestId: ids.health });
    const summary = await run(path => path === 'health' ? 200 : 403);
    expect(cell(summary, 'users', 'Customer')).toMatchObject({ state: 'unclear', note: expect.stringContaining('signed out caller too') });
  });

  it("finds a check for a user without one, or says there's none", async () => {
    await createRequest('open', { Customer: 'allowed' });
    await createRequest('orders', { Customer: 'allowed' });
    await createRequest('users', { Customer: 'refused' });
    await createUser('Customer');
    await createUser('Guest');
    const summary = await run((path, who) => path === 'open' ? 200 : !who || who === 'Guest' ? 401 : path === 'orders' ? 200 : 403);
    expect(summary.columns[0].check).toEqual({ requestId: ids.orders, name: 'orders', chosen: false });
    expect(cell(summary, 'users', 'Customer').state).toBe('expected');
    expect(cell(summary, 'users', 'Guest')).toMatchObject({ state: 'unclear', note: expect.stringContaining('no check request') });
  });

  it("says when the check can't be used", async () => {
    await createRequest('users', { Admin: 'refused' });
    await createRequest('logout', undefined, { method: 'POST' });
    const elsewhere = await models.workspace.create({ parentId: DEFAULT_PROJECT_ID });
    await createRequest('other', undefined, { parentId: elsewhere._id });
    await createUser('Admin', { checkRequestId: ids.logout });
    await createUser('Customer', { checkRequestId: ids.other });
    await createUser('Support', { checkRequestId: 'req_gone' });
    const summary = await run(() => 403);
    expect(log.every(({ who }) => !who)).toBe(true);
    // (nor is the other collection's sent signed out)
    expect(log.map(({ path }) => path)).toEqual(['users']);
    expect(summary.untestable.map(({ note }) => note)).toEqual([expect.stringContaining('POST'), expect.stringContaining("isn't in this collection"), expect.stringContaining("isn't in this collection")]);
  });

  it('signs in first when told to, and leaves out a user it fails for', async () => {
    await createRequest('login', undefined, { method: 'POST' });
    await createRequest('me');
    await createUser('Admin', { signInRequestId: ids.login, checkRequestId: ids.me });
    await createUser('Customer', { signInRequestId: ids.login, checkRequestId: ids.me });
    const api: Api = (path, who) => path === 'login' ? (who === 'Admin' ? 302 : 401) : who ? 200 : 401;
    const summary = await run(api, { signIn: true });
    expect(log.filter(({ who }) => who === 'Admin').map(({ path }) => path)).toEqual(['login', 'me', 'me', 'me']);
    expect(log.filter(({ who }) => who === 'Customer').map(({ path }) => path)).toEqual(['login']);
    expect(summary.untestable).toEqual([expect.objectContaining({ name: 'Customer', note: expect.stringContaining('sign-in failed') })]);
    log = [];
    await run(api);
    expect(log.some(({ path }) => path === 'login')).toBe(false);
  });
});

describe('a run', () => {
  it('needs a test user', async () => {
    await createRequest('me');
    await expect(run(() => 200)).rejects.toThrow('no test users');
  });

  it('lists roles nobody has, and judges two users of a role by it', async () => {
    await createRequest('users', { Customer: 'refused', Auditor: 'refused' });
    await createRequest('me');
    await createUser('Customer', { checkRequestId: ids.me }, 'Ann');
    await createUser('Customer', { checkRequestId: ids.me }, 'Bob');
    const summary = await run((path, who) => !who ? 401 : path === 'me' || who === 'Bob' ? 200 : 403);
    expect(summary.rolesWithoutUser).toEqual(['Auditor']);
    expect([cell(summary, 'users', 'Ann').state, cell(summary, 'users', 'Bob').state]).toEqual(['expected', 'unexpected']);
  });

  it("starts a restricted folder's requests as refused when signed out, and stores nothing", async () => {
    const folder = await models.requestGroup.create({ parentId: workspaceId, securityRestricted: true });
    await createRequest('users', undefined, { parentId: folder._id });
    await createUser('Admin');
    const summary = await run(() => 200);
    expect(cell(summary, 'users', 'Signed out')).toMatchObject({ state: 'unexpected', expectation: 'refused', assumed: true });
    expect(await models.request.getById(ids.users)).not.toHaveProperty('access');
  });

  it("isn't sure of a refusal text past what was read of the body", async () => {
    await createRequest('users', { Admin: 'refused' });
    await createUser('Admin');
    const summary = await run(() => ({ body: 'x', bodyCut: true }));
    expect(cell(summary, 'users', 'Admin').state).toBe('unclear');
  });

  it('keeps the start of a long body, and at most so much in all', async () => {
    for (let index = 0; index < 270; index++) {
      await createRequest(`r${index}`, undefined, { _id: `req_${index}` });
    }
    await createUser('Admin');
    await createUser('Customer');
    const body = 'a'.repeat(100_000);
    const summary = await run(() => ({ body }));
    const kept = [...summary.kept.values()].flatMap(answers => [...answers.values()]);
    expect(kept).toHaveLength(810);
    expect(kept[0]).toMatchObject({ bodyCut: true, body: 'a'.repeat(64 * 1024) });
    expect(kept.reduce((sum, { body }) => sum + (body?.length || 0), 0)).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(summary.bodiesLeftOut).toBe(true);
    expect(kept[809].body).toBeUndefined();
  });
});
