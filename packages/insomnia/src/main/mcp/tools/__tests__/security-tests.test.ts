import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { registerTools } from '../index';
import { type ConfirmSecurityTests, registerSecurityTestTools } from '../security-tests';

window.app = electron.app;

jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));

// the MCP request's, as the SDK passes it
const signal = new AbortController().signal;
type Handler = (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const confirm = jest.fn<ConfirmSecurityTests>();
const handlers: Record<string, Handler> = {};
registerSecurityTestTools({ tool: (name: string, _description: string, _schema: unknown, handler: Handler) => {
  handlers[name] = handler;
} } as any, confirm);

const call = async (args: Record<string, unknown>) => {
  const result = await handlers.run_security_tests({ rateLimitRequests: 15, ...args }, { signal });
  return { body: JSON.parse(result.content[0].text), isError: !!result.isError };
};

describe('run_security_tests', () => {
  let workspaceId: string;
  let requestId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    confirm.mockReset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    requestId = (await models.request.create({ parentId: workspaceId, name: 'Orders', url: 'http://localhost/orders' }))._id;
  });

  it('asks the user first, and sends nothing when they decline', async () => {
    confirm.mockResolvedValue(false);

    expect(await call({ requestId })).toEqual({ body: { error: 'the user declined to run the security tests' }, isError: true });
    expect(confirm).toHaveBeenCalledWith({ request: 'Orders', method: 'GET', url: 'http://localhost/orders', hosts: ['localhost'], workspace: 'Shop', requests: 34 }, signal);
  });

  it('says where it goes with the variables filled in, and no credential from them', async () => {
    confirm.mockResolvedValue(false);
    const environment = await models.environment.getOrCreateForParentId(workspaceId);
    await models.environment.update(environment, { data: { base_url: 'https://user:pass@shop.example.com', key: 'hush' } });
    const asked = await models.request.create({ parentId: workspaceId, name: 'Pets', url: '{{ _.base_url }}/pets?api_key={{ _.key }}' });

    await call({ requestId: asked._id });
    await handlers.run_security_checks({ parentId: workspaceId }, { signal });

    const [first, all] = confirm.mock.calls.map(([run]) => run);
    expect(first.url).toMatch(/^https:\/\/shop\.example\.com\/pets\?api_key=/);
    expect(first.url).not.toMatch(/hush|pass/);
    expect(first.hosts).toEqual(['shop.example.com']);
    expect(all.hosts).toEqual(['localhost', 'shop.example.com']);

    // a yes covers the hosts it names, so one that isn't known isn't asked about
    confirm.mockClear();
    const unknown = await models.request.create({ parentId: workspaceId, name: 'Lost', url: '{{ _.nowhere }}/pets' });
    expect((await call({ requestId: unknown._id })).body.error).toContain('the host of "Lost" can\'t be worked out');
    expect((await handlers.run_security_checks({ parentId: workspaceId }, { signal })).isError).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks about the other user's host too, and refuses more than the question can show", async () => {
    confirm.mockResolvedValue(false);
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    const user = (n: number) => models.environment.create({ parentId: base._id, name: `User ${n}`, data: { host: `shop-${n}.example.com` } });
    const [ana, ben] = [await user(1), await user(2)];
    const shared = await models.request.create({ parentId: workspaceId, name: 'Pets', url: 'http://{{ _.host }}/pets' });
    await call({ requestId: shared._id, environmentId: ana._id, otherEnvironmentId: ben._id });
    expect(confirm.mock.calls[0][0].hosts).toEqual(['shop-1.example.com', 'shop-2.example.com']);

    confirm.mockClear();
    await models.request.remove(shared);
    for (let n = 0; n < 12; n++) {
      await models.request.create({ parentId: workspaceId, name: `Host ${n}`, url: `http://h${n}.example.com/` });
    }
    const { content: [{ text }] } = await handlers.run_security_checks({ parentId: workspaceId }, { signal });
    expect(text).toContain('it would go to 13 hosts');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks about what a response tag also sends that may change something, and sends nothing when that changed meanwhile', async () => {
    const chained = await models.request.create({ parentId: workspaceId, name: 'Close', method: 'DELETE', url: 'http://localhost/account?id=7' });
    const tagged = await models.request.create({ parentId: workspaceId, name: 'Pets', url: 'http://localhost/pets', headers: [{ name: 'X-A', value: `{% response 'body', '${chained._id}', 'b64::JC5h::46b', 'always', 60 %}` }] });
    confirm.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await models.request.update(chained, { url: 'http://localhost/everything' });
      return true;
    });
    expect((await call({ requestId: tagged._id })).body.error).toContain('changed while the user was asked');
    expect(confirm.mock.calls[0][0].alsoSent).toEqual(['DELETE http://localhost/account?id= (Close)']);
  });

  it("sends nothing when a test user's sign-in request changed while the user was asked", async () => {
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    const signIn = await models.request.create({ parentId: workspaceId, name: 'Sign in', method: 'POST', url: 'http://localhost/login' });
    await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin', signInRequestId: signIn._id } });
    confirm.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await models.request.update(signIn, { url: 'http://elsewhere.test/login' });
      return true;
    });
    expect((await call({ requestId })).body.error).toContain('changed while the user was asked');
  });

  it('says how many requests it may send with the burst asked for, and with the usual one', async () => {
    confirm.mockResolvedValue(false);

    await handlers.run_security_tests({ requestId }, { signal });
    await call({ requestId, rateLimitRequests: 0 });

    expect(confirm.mock.calls.map(([run]) => run.requests)).toEqual([119, 19]);
  });

  it('takes only a plain yes for one', async () => {
    confirm.mockResolvedValue('yes' as unknown as boolean);

    expect((await call({ requestId })).isError).toBe(true);
  });

  it('sends nothing when the request changed while the user was asked', async () => {
    confirm.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await models.request.update((await models.request.getById(requestId))!, { url: 'http://localhost/pay' });
      return true;
    });
    for (const result of [await call({ requestId }), await handlers.run_security_checks({ parentId: workspaceId }, { signal })]) {
      expect(JSON.stringify(result)).toContain('changed while the user was asked');
    }
    expect(await models.response.all()).toEqual([]);
  });

  it('runs the tests once allowed, and reports each with what was found', async () => {
    confirm.mockResolvedValue(true);

    const { body, isError } = await call({ requestId });

    expect(isError).toBe(false);
    expect(body.requestId).toBe(requestId);
    // the mocked libcurl answers 200 to everything, with what it was sent
    expect(body.checks.map(({ id, outcome }: { id: string; outcome: string }) => [id, outcome])).toEqual([
      ['baseline', 'passed'],
      ['no-credentials', 'skipped'],
      ['token-signature', 'skipped'],
      ['token-unsigned', 'skipped'],
      ['other-user', 'skipped'],
      ['lower-privilege', 'skipped'],
      ['cors-any-origin', 'passed'],
      ['answers-plain-http', 'skipped'],
      ['quote-in-parameter', 'skipped'],
      ['rate-limit', 'found'],
    ]);
    expect(body.findings).toEqual([expect.objectContaining({ id: 'rate-limit', severity: 'low' })]);
    expect(body.requests).toBe(17);
    // and nothing it sent is in the history
    expect(await models.response.all()).toEqual([]);
    expect(body.ignoredRules).toBeUndefined();
  });

  it('answers with the tests and findings alone, and no credential or answer the run saw', async () => {
    confirm.mockResolvedValue(true);
    const secret = 'canary-credential-31';
    await models.request.update((await models.request.getById(requestId))!, { headers: [{ name: 'Authorization', value: `Bearer ${secret}` }] });

    const { body } = await call({ requestId });
    const all = await handlers.run_security_checks({ parentId: workspaceId, rateLimitRequests: 0 }, { signal });

    expect(Object.keys(body).sort()).toEqual(['checks', 'findings', 'requestId', 'requests']);
    for (const check of [...body.checks, ...JSON.parse(all.content[0].text).items[0].checks]) {
      expect(Object.keys(check).sort()).toEqual(['id', 'note', 'outcome', 'title']);
    }
    // (this one answers with what it was sent)
    expect(body.findings.length).toBeGreaterThan(0);
    for (const text of [JSON.stringify(body), all.content[0].text]) {
      expect(text).not.toMatch(/canary-credential|knownSecrets|baseline":|"evidence":\{|"shown"/);
    }
  });

  it('leaves out what the collection ignores in the Security tab, and says so', async () => {
    confirm.mockResolvedValue(true);
    await models.workspace.update((await models.workspace.getById(workspaceId))!, { securityIgnoredRules: ['rate-limit'] });

    const { body } = await call({ requestId });

    expect(body.findings).toEqual([]);
    expect(body.ignoredRules).toEqual(['rate-limit']);
    // (the test still ran, and is still listed)
    expect(body.checks).toContainEqual(expect.objectContaining({ id: 'rate-limit', outcome: 'found' }));
  });

  it('refuses a request that changes things, a missing one, and an environment from another workspace, without asking', async () => {
    const post = await models.request.create({ parentId: workspaceId, method: 'POST', url: 'http://localhost/orders' });
    expect((await call({ requestId: post._id })).body.error).toContain('only a GET or HEAD request is tested');
    expect((await call({ requestId: 'req_missing' })).isError).toBe(true);
    const elsewhere = await models.workspace.create({ name: 'Other' });
    const foreign = await models.environment.create({ parentId: elsewhere._id, name: 'Theirs' });
    expect((await call({ requestId, otherEnvironmentId: foreign._id })).isError).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('is not one of the tools every server has: only the app can ask', () => {
    const names: string[] = [];
    registerTools({ tool: (name: string) => names.push(name) } as any);

    expect(names).not.toContain('run_security_tests');
    expect(names).not.toContain('run_security_checks');
  });
});

describe('run_security_checks', () => {
  let workspaceId: string;
  let folderId: string;
  const callChecks = async (args: Record<string, unknown>) => {
    const result = await handlers.run_security_checks({ rateLimitRequests: 15, ...args }, { signal });
    return { body: JSON.parse(result.content[0].text), isError: !!result.isError };
  };

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    confirm.mockReset();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    folderId = (await models.requestGroup.create({ parentId: workspaceId, name: 'Orders' }))._id;
    await models.request.create({ parentId: folderId, name: 'List', url: 'http://localhost/orders', metaSortKey: 1 });
    await models.request.create({ parentId: folderId, name: 'Create', method: 'POST', url: 'http://localhost/orders', metaSortKey: 2 });
  });

  it('asks first, saying how many requests it may send, and sends nothing on a no', async () => {
    confirm.mockResolvedValue(false);

    expect(await callChecks({ parentId: folderId })).toEqual({ body: { error: 'the user declined to run the security checks' }, isError: true });
    expect(confirm).toHaveBeenCalledWith({ request: 'Orders', count: 2, hosts: ['localhost'], workspace: 'Shop', requests: 34 }, signal);
    expect(await models.response.all()).toEqual([]);
  });

  it('checks each request once allowed: the GET tested, the POST never sent', async () => {
    confirm.mockResolvedValue(true);

    const { body, isError } = await callChecks({ parentId: workspaceId });

    expect(isError).toBe(false);
    // (the collection itself: no workspace to name beside it)
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ request: 'Shop', workspace: '' }), signal);
    expect(body.items.map(({ name, outcome }: { name: string; outcome: string }) => [name, outcome])).toEqual([['List', 'tested'], ['Create', 'skipped']]);
    expect(body.items[0].findings.map(({ id }: { id: string }) => id)).toContain('rate-limit');
    expect(body.requests).toBe(17);
    expect(await models.response.all()).toEqual([]);
  });

  it('leaves out the rules the collection ignores, and names them', async () => {
    confirm.mockResolvedValue(true);
    await models.workspace.update((await models.workspace.getById(workspaceId))!, { securityIgnoredRules: ['rate-limit'] });

    const { body } = await callChecks({ parentId: folderId });

    expect(body.items[0].findings.map(({ id }: { id: string }) => id)).not.toContain('rate-limit');
    expect(body.ignoredRules).toEqual(['rate-limit']);
  });

  it('refuses a parent that is not there, or has no requests, without asking', async () => {
    const empty = await models.requestGroup.create({ parentId: workspaceId, name: 'Empty' });

    expect((await callChecks({ parentId: 'fld_missing' })).isError).toBe(true);
    expect((await callChecks({ parentId: empty._id })).body).toEqual({ error: 'no HTTP requests under parentId' });
    expect(confirm).not.toHaveBeenCalled();
  });
});
