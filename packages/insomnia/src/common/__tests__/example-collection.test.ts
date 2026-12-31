/**
 * @jest-environment node
 */
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import type { CurlRequestOptions, CurlRequestOutput } from '../../main/network/libcurl-promise';
import { type MockServer, startMockServer } from '../../mock/mock-server';
import * as models from '../../models';
import type { ResponseExample } from '../../models/response-example';
import { listRunnableRequests, runRequests } from '../../network/runner';
import { database } from '../database';
import { EXAMPLE_ID, lacksMock, openExample, startExampleMock } from '../example-collection';

// (libcurl is built for Electron: here fetch sends what it would)
const sent: { url: string; authorization?: string; body?: string }[] = [];
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: async ({ finalUrl, req }: CurlRequestOptions & { req: { body: { text?: string } } }): Promise<CurlRequestOutput> => {
    const headers = Object.fromEntries((req.headers as { name: string; value: string }[]).map(({ name, value }) => [name, value]));
    sent.push({ url: finalUrl, authorization: headers.Authorization, body: req.body.text });
    const response = await fetch(finalUrl, { method: req.method, headers, body: req.body.text });
    const body = await response.text();
    const responseBodyPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-example-')), 'body');
    // the saved example it is, to the letter
    const examples = await database.find<ResponseExample>(models.responseExample.type, {});
    fs.writeFileSync(responseBodyPath, examples.find(example => example.body === body)!.body);
    const responseHeaders = [...response.headers].map(([name, value]) => ({ name, value }));
    return {
      patch: { elapsedTime: 1, statusCode: response.status, statusMessage: response.statusText, headers: responseHeaders, url: finalUrl, bytesRead: body.length, bytesContent: body.length },
      debugTimeline: [],
      headerResults: [{ version: 'HTTP/1.1', code: response.status, reason: response.statusText, headers: responseHeaders }],
      responseBodyPath,
    };
  },
}));

describe('the example collection', () => {
  let servers: Map<string, MockServer>;
  // as main/mock-servers.ts keeps them
  const mocks = {
    status: async (id: string) => servers.get(id) || null,
    start: async ({ workspaceId, port }: { workspaceId: string; port: number }) => {
      const server = await startMockServer({ workspaceIds: [workspaceId], port });
      servers.set(workspaceId, server);
      return server;
    },
  };
  const stopAll = async () => {
    await Promise.all([...servers.values()].map(server => server.close()));
    servers.clear();
  };
  const baseUrl = async () => (await models.environment.getOrCreateForParentId(EXAMPLE_ID)).data.base_url;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    servers = new Map();
    sent.length = 0;
  });
  afterEach(stopAll);

  it('opens at its first request, and every request in it passes against its mock server', async () => {
    const { projectId, requestId } = await openExample('proj_default-project', mocks);
    expect(projectId).toBe('proj_default-project');
    const requests = await listRunnableRequests(EXAMPLE_ID);
    expect(requests.map(({ folders, request }) => [...folders, request.name].join('/'))).toEqual([
      'Get a pet', 'List pets for sale', 'Place an order', 'Get that order', "Get a pet that isn't there", 'Signed in/My account',
    ]);
    expect(requestId).toBe(requests[0].request._id);

    const { results } = await runRequests(requests);
    expect(results.map(({ error, statusCode, passed, assertions }) => ({ error, statusCode, passed, checked: assertions.length > 0 }))).toEqual(
      [200, 200, 201, 200, 404, 200].map(statusCode => ({ error: undefined, statusCode, passed: true, checked: true })),
    );
    const base = await baseUrl();
    expect(sent.map(({ url }) => url.replace(base, ''))).toEqual([
      '/pets/1', '/pets?status=available&limit=2', '/orders', '/orders', '/orders/1001', '/pets/0', '/me',
    ]);
    expect(JSON.parse(sent[2].body || '')).toEqual({ petId: 1, quantity: 1 });
    // its folder's
    expect(sent[6].authorization).toBe('Bearer example-token');
    expect(sent[0].authorization).toBeUndefined();
  });

  it('says what each request is for, in a line, and has an example of its answer', async () => {
    await openExample('proj_default-project', mocks);
    for (const { request } of await listRunnableRequests(EXAMPLE_ID)) {
      expect(request.description).toMatch(/^[^\n]+$/);
      expect(await models.responseExample.findByParentId(request._id)).toHaveLength(1);
    }
  });

  it('opens the one that is there, wherever it is, with what was changed in it', async () => {
    const [first, again] = await Promise.all([openExample('proj_default-project', mocks), openExample('proj_default-project', mocks)]);
    expect(again).toEqual(first);
    const workspace = await models.workspace.getById(EXAMPLE_ID);
    await models.workspace.update(workspace!, { name: 'Mine' });

    expect(await openExample('proj_other', mocks)).toEqual(first);
    expect((await models.workspace.all()).map(({ name }) => name)).toEqual(['Mine']);
    expect(await database.count(models.request.type)).toBe(6);
    // (it was running all along)
    expect(servers.size).toBe(1);

    // without its first request, or any
    await models.request.remove((await models.request.getById(first.requestId!))!);
    expect((await openExample('proj_other', mocks)).requestId).not.toBe(first.requestId);
  });

  it('takes another port when its own is in use, and its requests follow', async () => {
    await openExample('proj_default-project', mocks);
    await stopAll();
    const other = net.createServer().listen(0, '127.0.0.1');
    await new Promise(resolve => other.once('listening', resolve));
    const taken = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const environment = await models.environment.getOrCreateForParentId(EXAMPLE_ID);
    await models.environment.update(environment, { data: { ...environment.data, base_url: taken } });
    expect(lacksMock(taken, null)).toBe(true);

    try {
      const { url } = await startExampleMock(mocks);
      expect(url).not.toBe(taken);
      expect(await baseUrl()).toBe(url);
      expect((await models.environment.getOrCreateForParentId(EXAMPLE_ID)).data).toMatchObject({ pet_id: 1 });
      expect(lacksMock(url, await mocks.status(EXAMPLE_ID))).toBe(false);
      const { results } = await runRequests(await listRunnableRequests(EXAMPLE_ID));
      expect(results.every(({ passed }) => passed)).toBe(true);
    } finally {
      other.close();
    }
  });

  it('starts again on the port it had', async () => {
    await openExample('proj_default-project', mocks);
    const url = await baseUrl();
    await stopAll();
    expect((await startExampleMock(mocks)).url).toBe(url);
  });

  it("leaves an address of the user's alone", async () => {
    await openExample('proj_default-project', mocks);
    const environment = await models.environment.getOrCreateForParentId(EXAMPLE_ID);
    await models.environment.update(environment, { data: { ...environment.data, base_url: 'https://api.example.com' } });
    await openExample('proj_default-project', mocks);
    expect(await baseUrl()).toBe('https://api.example.com');
    expect(lacksMock('https://api.example.com', null)).toBe(false);
  });
});
