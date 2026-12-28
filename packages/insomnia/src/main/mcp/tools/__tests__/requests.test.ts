import { beforeEach, describe, expect, it } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import { getRenderedRequestAndContext } from '../../../../common/render';
import * as models from '../../../../models';
import { restrictRenders } from '../../../restricted-renders';
import { registerAuthTools } from '../auth';
import { registerGrpcTools } from '../grpc';
import { registerEnvironmentMutationTools } from '../mutate-environments';
import { registerRequestMutationTools } from '../mutate-requests';
import { registerRequestTools } from '../requests';

window.app = electron.app;

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const handlers: Record<string, Handler> = {};
const server = { tool: (name: string, _description: string, _schema: unknown, handler: Handler) => {
  handlers[name] = handler;
} } as any;
registerRequestTools(server);
registerRequestMutationTools(server);
registerAuthTools(server);
registerGrpcTools(server);
registerEnvironmentMutationTools(server);

const call = async (name: string, args: Record<string, unknown>) => {
  const result = await handlers[name](args);
  return { body: JSON.parse(result.content[0].text), isError: !!result.isError };
};

describe('the request tools', () => {
  let workspaceId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  });

  it("don't let a client choose a file of this computer to send, and keep the user's", async () => {
    const body = { mimeType: 'multipart/form-data', params: [{ name: 'photo', type: 'file', fileName: '/home/kim/pet.png' }] };
    const { _id: requestId } = await models.request.create({ parentId: workspaceId, body } as any);
    const update = (patch: object) => call('update_request', { requestId, patch });

    expect((await update({ body: { mimeType: 'application/octet-stream', fileName: '/etc/hosts' } })).body.error).toContain('/etc/hosts');
    expect((await update({ body: { ...body, params: [{ ...body.params[0], fileName: '/etc/hosts' }] } })).isError).toBe(true);
    expect((await update({ authentication: { type: 'gcp-id-token', credentialSource: 'sa-file', saFilePath: '/etc/key.json' } })).isError).toBe(true);
    expect((await call('add_auth_strategy', { requestId, strategy: { type: 'gcp-id-token', credentialSource: 'sa-file', saFilePath: '/etc/key.json' } })).isError).toBe(true);
    expect((await models.request.getById(requestId))!.body).toEqual(body);

    expect((await update({ body: { ...body, params: [...body.params, { name: 'note', value: 'hi' }] } })).isError).toBe(false);
  });

  it('send a file whose path has variables only for the user', async () => {
    const request = await models.request.create({ parentId: workspaceId, url: 'https://example.com', body: { mimeType: 'application/octet-stream', fileName: '{{ dir }}/hosts' } });
    await models.environment.update(await models.environment.getOrCreateForParentId(workspaceId), { data: { dir: '/etc' } });
    expect((await getRenderedRequestAndContext({ request })).request.body.fileName).toBe('/etc/hosts');
    await expect(restrictRenders(() => getRenderedRequestAndContext({ request }))).rejects.toThrow('variables in it');
  });

  it("make every type the app's New menu makes, as it makes them", async () => {
    const make = async (type: string, url = 'https://shop.example.com') => (await call('create_request', { parentId: workspaceId, type, url })).body;

    const graphql = await make('GraphQL');
    expect(await models.request.getById(graphql.id)).toMatchObject({ method: 'POST', body: { mimeType: 'application/graphql', text: '' } });

    const events = await make('Event Stream');
    expect(events).toMatchObject({ type: 'Event Stream', name: 'New Event Stream' });
    expect((await models.request.getById(events.id))?.headers).toContainEqual({ name: 'Accept', value: 'text/event-stream' });

    const mcp = await make('MCP', 'https://mcp.example.com/mcp');
    expect(await models.mcpRequest.getById(mcp.id)).toMatchObject({ transport: 'http', url: 'https://mcp.example.com/mcp', name: 'New MCP Request' });

    const http = await make('HTTP');
    expect(await models.request.getById(http.id)).toMatchObject({ method: 'GET' });
    await make('WebSocket', 'wss://shop.example.com');
    await make('gRPC', 'grpc.example.com:443');

    // all of them listed, each with its type
    const listed = (await call('list_requests', { workspaceId })).body;
    expect(listed.map((request: { type: string }) => request.type).sort()).toEqual(['Event Stream', 'HTTP', 'HTTP', 'MCP', 'WebSocket', 'gRPC']);
    expect((await call('get_request_type', { requestId: mcp.id })).body).toEqual({ id: mcp.id, type: 'MCP' });
    expect((await call('get_request_type', { requestId: events.id })).body).toEqual({ id: events.id, type: 'Event Stream' });
  });

  it('copy a request, beside it or into a folder', async () => {
    const folderId = (await models.requestGroup.create({ parentId: workspaceId, name: 'Orders' }))._id;
    const original = await models.request.create({ parentId: workspaceId, name: 'List', url: 'https://shop.example.com/orders', method: 'GET' });

    const beside = (await call('duplicate_request', { requestId: original._id })).body;
    expect(beside).toMatchObject({ ok: true, type: 'HTTP', name: 'List (Copy)', parentId: workspaceId });
    expect(await models.request.getById(beside.id)).toMatchObject({ url: 'https://shop.example.com/orders' });

    const moved = (await call('duplicate_request', { requestId: original._id, name: 'List again', parentId: folderId })).body;
    expect(moved).toMatchObject({ name: 'List again', parentId: folderId });

    const mcp = await models.mcpRequest.create({ parentId: workspaceId, name: 'Tools', url: 'https://mcp.example.com/mcp' });
    expect((await call('duplicate_request', { requestId: mcp._id })).body).toMatchObject({ type: 'MCP', name: 'Tools (Copy)' });

    expect(await call('duplicate_request', { requestId: 'req_nope' })).toEqual({ body: { error: 'not found' }, isError: true });
    expect(await call('duplicate_request', { requestId: original._id, parentId: 'fld_nope' })).toEqual({ body: { error: 'parentId is not a workspace or folder' }, isError: true });
  });

  it("audit a request's latest response, or one by id, and send nothing", async () => {
    const request = await models.request.create({ parentId: workspaceId, name: 'List', url: 'http://shop.example.com/orders' });
    const kept = (patch: object) => models.response.create({
      parentId: request._id,
      statusCode: 200,
      contentType: 'application/json',
      headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'X-Content-Type-Options', value: 'nosniff' }],
      ...patch,
    });
    const earlier = await kept({ url: 'http://shop.example.com/orders?api_key=s3cret', created: 1 });
    const latest = await kept({ url: 'https://localhost:8443/orders', created: 2 });

    expect((await call('audit_response', { requestId: request._id })).body).toEqual({ responseId: latest._id, url: 'https://localhost:8443/orders', statusCode: 200, findings: [] });

    const { body, isError } = await call('audit_response', { responseId: earlier._id });
    expect(isError).toBe(false);
    expect(body.findings.map((finding: { id: string }) => finding.id)).toEqual(['plain-http', 'secret-in-url']);
    expect(body.findings[0]).toEqual({ id: 'plain-http', severity: 'medium', owasp: 'API8:2023 Security Misconfiguration', title: 'Sent over plain HTTP', detail: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain('s3cret');

    // without the rules the collection ignores in the Security tab, which it names
    await models.workspace.update((await models.workspace.getById(workspaceId))!, { securityIgnoredRules: ['plain-http', 'not-a-rule'] });
    const quieter = (await call('audit_response', { responseId: earlier._id })).body;
    expect(quieter.findings.map((finding: { id: string }) => finding.id)).toEqual(['secret-in-url']);
    expect(quieter.ignoredRules).toEqual(['plain-http']);
  });

  it('refuse to audit what has no response', async () => {
    const request = await models.request.create({ parentId: workspaceId, name: 'List', url: 'https://shop.example.com/orders' });
    expect(await call('audit_response', {})).toEqual({ body: { error: 'give a responseId or a requestId' }, isError: true });
    expect(await call('audit_response', { requestId: request._id })).toEqual({ body: { error: 'no responses' }, isError: true });
    expect(await call('audit_response', { responseId: 'res_nope' })).toEqual({ body: { error: 'not found' }, isError: true });

    const failed = await models.response.create({ parentId: request._id, error: 'Could not resolve host', statusCode: 0 });
    expect(await call('audit_response', { responseId: failed._id })).toEqual({ body: { error: 'the request got no response to audit' }, isError: true });
  });
});

describe('changing a request that has secrets', () => {
  const MASK = '***REDACTED***';
  let workspaceId: string;
  let requestId: string;
  const stored = async () => (await models.request.getById(requestId))!;

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    requestId = (await models.request.create({
      parentId: workspaceId,
      url: 'https://kim:pw@shop.example.com/orders?api_key=s3cret&page=1',
      headers: [{ name: 'Authorization', value: 'Bearer real' }, { name: 'Accept', value: '*/*' }],
      authentication: [{ type: 'basic', username: 'kim', password: 'hunter2' }, { type: 'apikey', key: 'X-Key', value: 'k3y', addTo: 'header' }],
    }))._id;
  });

  it('keeps the stored ones where a client writes back what it read', async () => {
    const before = await stored();
    const { body: read } = await call('get_request', { requestId });
    expect(JSON.stringify(read)).not.toMatch(/real|hunter2|k3y|s3cret|kim:pw/);
    // the list in another order, with one more
    const headers = [{ name: 'X-New', value: '1' }, ...read.headers];
    expect((await call('update_request', { requestId, patch: { headers, url: read.url, authentication: [...read.authentication].reverse() } })).isError).toBe(false);
    const after = await stored();
    expect(after.url).toBe(before.url);
    expect(after.headers).toEqual([{ name: 'X-New', value: '1' }, ...before.headers]);
    expect(after.authentication).toEqual([...(before.authentication as object[])].reverse());
  });

  it('keeps a key in a URL whose other parts changed', async () => {
    await call('update_request', { requestId, patch: { url: `https://shop.example.com/refunds?api_key=${MASK}&page=2` } });
    expect((await stored()).url).toBe('https://shop.example.com/refunds?api_key=s3cret&page=2');
  });

  it('refuses a mask with no secret behind it, and changes nothing', async () => {
    const before = await stored();
    expect((await call('update_request', { requestId, patch: { headers: [{ name: 'Cookie', value: MASK }] } })).body.error).toMatch(/stands for a secret/);
    // another type's secret isn't put where it could be read
    expect((await call('update_request', { requestId, patch: { authentication: { type: 'basic', value: MASK } } })).isError).toBe(true);
    expect((await call('add_auth_strategy', { requestId, strategy: { type: 'bearer', token: MASK } })).isError).toBe(true);
    expect((await call('update_auth_strategy', { requestId, index: 1, patch: { type: 'basic', value: MASK } })).isError).toBe(true);
    expect(await stored()).toEqual(before);
  });

  it('keeps the stored one in a patch to an auth strategy', async () => {
    await call('update_auth_strategy', { requestId, index: 1, patch: { key: 'X-Other', value: MASK } });
    expect((await stored()).authentication).toMatchObject([{ password: 'hunter2' }, { key: 'X-Other', value: 'k3y' }]);
  });

  it("keeps a gRPC request's stored metadata", async () => {
    const metadata = [{ name: 'authorization', value: 'Bearer real' }];
    const id = (await models.grpcRequest.create({ parentId: workspaceId, metadata }))._id;
    const { body: read } = await call('get_request', { requestId: id });
    expect(read.metadata[0].value).toBe(MASK);
    expect((await call('update_grpc_metadata', { requestId: id, metadata: [{ name: 'x-new', value: '1' }, ...read.metadata] })).isError).toBe(false);
    expect((await models.grpcRequest.getById(id))?.metadata).toEqual([{ name: 'x-new', value: '1' }, ...metadata]);
    expect((await call('update_grpc_metadata', { requestId: id, metadata: [{ name: 'cookie', value: MASK }] })).isError).toBe(true);
  });

  it('refuses a parent that is not there', async () => {
    const error = { body: { error: 'parentId is not a workspace or folder' }, isError: true };
    expect(await call('update_request', { requestId, patch: { parentId: 'fld_nope' } })).toEqual(error);
    expect((await stored()).parentId).toBe(workspaceId);
    expect(await call('create_request', { parentId: 'fld_nope', type: 'HTTP', url: '' })).toEqual(error);
    expect(await call('create_environment', { workspaceId: 'wrk_nope', name: 'E' })).toEqual({ body: { error: 'workspace not found' }, isError: true });
    expect(await models.environment.getByParentId('wrk_nope')).toBeFalsy();
  });

  it("can't make the file of a service account's key the body", async () => {
    const workspace = await models.workspace.create({ name: 'Keys' });
    const { _id } = await models.request.create({ parentId: workspace._id, url: 'http://localhost/', authentication: [{ type: 'gcp-id-token', saFilePath: '/keys/sa.json' }] as any });
    const update = (patch: object) => handlers.update_request({ requestId: _id, patch });
    expect((await update({ body: { mimeType: 'application/octet-stream', fileName: '/keys/sa.json' } })).isError).toBe(true);
    expect((await models.request.getById(_id))?.body).toEqual({});
    // where it was, it can stay
    expect((await update({ authentication: [{ type: 'gcp-id-token', saFilePath: '/keys/sa.json', audience: 'a' }] })).isError).toBeFalsy();
  });
});
