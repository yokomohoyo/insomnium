/**
 * @jest-environment node
 */
import http from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { ResponseExample } from '../../models/response-example';
import { chooseExample, type MockLogEntry, mockPathOf, pathScore } from '../mock-routes';
import { type MockServer, startMockServer } from '../mock-server';

describe('mock routes', () => {
  it.each([
    ['https://api.example.com/pets/:id?expand=1', '/pets/:id'],
    ['{{ base_url }}/pets/{{ id }}', '/pets/{{ id }}'],
    ["{% env 'BASE' %}/pets", '/pets'],
    // sent with http:// in front
    ['api.example.com/pets', '/pets'],
    ['localhost:3000/pets', '/pets'],
    ['{{ host }}:3000/pets', '/pets'],
    ['{{ tenant }}.example.com/pets', '/pets'],
    ['{{ base }}pets', '/pets'],
    ['/pets', '/pets'],
    ['http://localhost:3000', '/'],
  ])('%s is for %s', (url, path) => {
    expect(mockPathOf(url)).toBe(path);
  });

  it('match paths segment by segment, more literal segments scoring higher', () => {
    expect(pathScore('/pets/:id', '/pets/7')).toBe(1);
    expect(pathScore('/pets/mine', '/pets/mine')).toBe(2);
    expect(pathScore('/pets/{{ id }}/toys', '/pets/7/toys')).toBe(2);
    expect(pathScore('/pets/:id', '/pets/7/toys')).toBeNull();
    expect(pathScore('/pets/mine', '/pets/7')).toBeNull();
    // encoded or not, on either side, and encoded wrong
    expect(pathScore('/my%20pets', '/my%20pets')).toBe(1);
    expect(pathScore('/my pets', '/my%20pets')).toBe(1);
    expect(pathScore('/pets/mine', '/pets/%zz')).toBeNull();
    expect(pathScore('/pets/:id', '/pets/100%')).toBe(1);
  });

  it('choose the example a request asks for, or else the first success', () => {
    const examples = [
      { name: 'Missing', statusCode: 404 },
      { name: 'Found', statusCode: 200 },
      { name: 'Created', statusCode: 201 },
    ] as ResponseExample[];
    expect(chooseExample(examples, {})?.name).toBe('Found');
    expect(chooseExample(examples, { 'x-mock-response-code': '404' })?.name).toBe('Missing');
    expect(chooseExample(examples, { 'x-mock-response-name': 'Created' })?.name).toBe('Created');
    expect(chooseExample(examples, { 'x-mock-response-name': 'Nope' })).toBeUndefined();
  });
});

describe('startMockServer()', () => {
  let server: MockServer;
  let log: MockLogEntry[];

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    const workspace = await models.workspace.create({ name: 'Pets' });
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    await models.environment.update(base, { data: { owner: 'Kim' } });
    const getPet = await models.request.create({ parentId: workspace._id, name: 'Get pet', method: 'GET', url: '{{ base_url }}/pets/:id' });
    const myPets = await models.request.create({ parentId: workspace._id, name: 'My pets', method: 'GET', url: '{{ base_url }}/pets/mine' });
    await models.request.create({ parentId: workspace._id, name: 'No examples', method: 'POST', url: '{{ base_url }}/pets' });
    await models.responseExample.create({ parentId: getPet._id, name: 'Found', statusCode: 200, statusMessage: 'OK', headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Content-Length', value: '999' }], body: '{"id": 7, "owner": "{{ owner }}"}', metaSortKey: 1 });
    await models.responseExample.create({ parentId: getPet._id, name: 'Missing', statusCode: 404, statusMessage: 'Not Found', body: '{"error": "no pet"}', metaSortKey: 2 });
    await models.responseExample.create({ parentId: myPets._id, name: 'Mine', statusCode: 200, body: '[]' });
    log = [];
    server = await startMockServer({ workspaceIds: [workspace._id], onRequest: entry => log.push(entry) });
  });

  afterEach(async () => {
    await server.close();
  });

  it("answers with the matching request's example, rendering its tags", async () => {
    const response = await fetch(`${server.url}/pets/7`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-length')).not.toBe('999');
    expect(await response.json()).toEqual({ id: 7, owner: 'Kim' });
    expect(log).toEqual([expect.objectContaining({ method: 'GET', path: '/pets/7', status: 200, requestName: 'Get pet', exampleName: 'Found' })]);
  });

  it('answers with the example a request asks for, the most literal path first', async () => {
    const missing = await fetch(`${server.url}/pets/7`, { headers: { 'x-mock-response-code': '404' } });
    expect([missing.status, await missing.json()]).toEqual([404, { error: 'no pet' }]);
    expect(await (await fetch(`${server.url}/pets/mine`)).json()).toEqual([]);
  });

  it('says why when nothing answers', async () => {
    const none = await fetch(`${server.url}/owners/1`);
    expect([none.status, await none.json()]).toEqual([404, { error: 'Insomnium mock: no request with an example matches', method: 'GET', path: '/owners/1' }]);
    // a request without examples doesn't answer
    expect((await fetch(`${server.url}/pets`, { method: 'POST' })).status).toBe(404);
  });

  it('lets pages on this computer read it, and no other site', async () => {
    const local = await fetch(`${server.url}/pets/7`, { headers: { Origin: 'http://localhost:3000' } });
    expect(local.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    const preflight = await fetch(`${server.url}/pets/7`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173' } });
    expect([preflight.status, preflight.headers.get('access-control-allow-methods')]).toEqual([204, 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS']);
    const elsewhere = await fetch(`${server.url}/pets/7`, { headers: { Origin: 'https://evil.example.com' } });
    expect(elsewhere.headers.get('access-control-allow-origin')).toBeNull();
  });

  const answerWith = async (path: string, example: Partial<ResponseExample>) => {
    const [workspace] = await models.workspace.all();
    const request = await models.request.create({ parentId: workspace._id, name: path, method: 'GET', url: `{{ base_url }}${path}` });
    await models.responseExample.create({ parentId: request._id, name: 'Saved', statusCode: 200, body: 'saved', ...example });
  };

  it("says itself who may read an answer, not the example's own CORS headers", async () => {
    await answerWith('/open', { headers: [
      { name: 'access-control-allow-origin', value: '*' },
      { name: 'Access-Control-Allow-Credentials', value: 'true' },
      { name: 'vary', value: 'Accept-Encoding' },
      { name: 'X-Kept', value: 'yes' },
    ] });
    await answerWith('/capitals', { headers: [{ name: 'Access-Control-Allow-Origin', value: '*' }] });
    for (const path of ['/open', '/capitals']) {
      const elsewhere = await fetch(`${server.url}${path}`, { headers: { Origin: 'https://elsewhere.example.com' } });
      expect([elsewhere.status, elsewhere.headers.get('access-control-allow-origin')]).toEqual([200, null]);
      const local = await fetch(`${server.url}${path}`, { headers: { Origin: 'http://localhost:3000' } });
      expect(local.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    }
    const { headers } = await fetch(`${server.url}/open`);
    expect([headers.get('access-control-allow-credentials'), headers.get('vary'), headers.get('x-kept')]).toEqual([null, 'Origin, Accept-Encoding', 'yes']);
  });

  it("answers though an example's status text, status or header can't be sent", async () => {
    const answer = (path: string) => fetch(`${server.url}${path}`, { signal: AbortSignal.timeout(5000) });
    await answerWith('/text', { statusCode: 201, statusMessage: '\u6210\u529f' });
    const text = await answer('/text');
    expect([text.status, text.statusText, await text.text()]).toEqual([201, 'Created', 'saved']);
    // with a text that can't be sent as well
    await answerWith('/header', { statusMessage: '\u6210\u529f', headers: [{ name: 'X-Title', value: '\u6210\u529f' }] });
    expect((await answer('/header')).status).toBe(500);
    await answerWith('/status', { statusCode: 100, statusMessage: 'Continue' });
    expect((await answer('/status')).status).toBe(500);
    // and goes on
    expect((await answer('/pets/7')).status).toBe(200);
  });

  it('refuses a request for another host, as a DNS-rebinding page would send', async () => {
    const status = await new Promise(resolve => {
      http.get(`${server.url}/pets/7`, { headers: { Host: 'evil.example.com' } }, response => {
        response.resume();
        resolve(response.statusCode);
      });
    });
    expect(status).toBe(403);
    expect(log.at(-1)).toEqual(expect.objectContaining({ status: 403, note: 'refused the host evil.example.com' }));
  });

  const status = (method: string, path: string) => new Promise<number>((resolve, reject) => {
    const { port } = new URL(server.url);
    http.request({ host: '127.0.0.1', port, method, path }, response => resolve(response.resume().statusCode || 0)).on('error', reject).end();
  });

  it('answers HEAD as it would GET', async () => {
    expect(await status('HEAD', '/pets/7')).toBe(200);
  });

  it('answers with what was added, changed or deleted since the last request', async () => {
    expect(await status('GET', '/toys')).toBe(404);
    const [workspace] = await models.workspace.all();
    const toys = await models.request.create({ parentId: workspace._id, name: 'Toys', method: 'GET', url: '{{ base_url }}/toys' });
    const example = await models.responseExample.create({ parentId: toys._id, name: 'All', statusCode: 200, body: '[]' });
    expect(await status('GET', '/toys')).toBe(200);
    await models.responseExample.update(example, { statusCode: 203 });
    expect(await status('GET', '/toys')).toBe(203);
    await models.request.remove(toys);
    expect(await status('GET', '/toys')).toBe(404);
  });
});
