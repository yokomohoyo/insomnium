import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { matrixUsers, runAccessMatrix } from '../access-matrix-run';
import { listRunnableRequests } from '../runner';

window.app = electron.app;

// (the mocked ones run out)
jest.mock('uuid', () => ({ v4: () => (jest.requireActual('node:crypto') as typeof import('node:crypto')).randomUUID() }));

// an API in place of libcurl, which lets in whoever sends Ana's token, wherever it is
const TOKEN = 'ana-token-1';
let sent: string[];
let dir: string;
const mockCurl = async ({ finalUrl, req }: any) => {
  const text = [finalUrl, ...req.headers.map(({ name, value }: any) => `${name}: ${value}`)].join('\n');
  sent.push(text);
  const responseBodyPath = path.join(dir, `${sent.length}.body`);
  fs.writeFileSync(responseBodyPath, '{}');
  return {
    patch: { url: finalUrl, elapsedTime: 1, bytesRead: 2 },
    debugTimeline: [],
    headerResults: [{ headers: [], version: 'HTTP/1.1', code: text.includes(TOKEN) ? 200 : 401, reason: '' }],
    responseBodyPath,
  };
};
jest.mock('../../main/network/libcurl-promise', () => ({
  ...(jest.requireActual('../../main/network/libcurl-promise') as object),
  curlRequest: (options: unknown) => mockCurl(options),
}));

// What a collection with a single test user gets: there's nobody else to tell
// its own values from
describe('an access matrix of one user', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    sent = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-user-'));
  });

  const run = async (patch: Partial<Request>) => {
    const workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    const orders = await models.request.create({ parentId: workspaceId, name: 'Orders', url: 'http://api.test/orders', access: { '': 'refused', 'Admin': 'allowed' }, ...patch });
    await models.environment.create({ parentId: base._id, name: 'Ana', data: { token: TOKEN }, testUser: { role: 'Admin', checkRequestId: orders._id } });
    const { cells: [[ana, signedOut]] } = await runAccessMatrix({
      workspaceId,
      requests: await listRunnableRequests(workspaceId),
      users: matrixUsers(await models.environment.findByParentId(base._id)),
    });
    return { ana, signedOut };
  };

  it.each<[string, Partial<Request>]>([
    ['its auth', { authentication: { type: 'bearer', token: '{{ _.token }}' } }],
    ['a header named as a credential', { headers: [{ name: 'X-Api-Key', value: '{{ _.token }}' }] }],
    ['a header of the API\'s own', { headers: [{ name: 'X-Session', value: '{{ _.token }}' }] }],
    ['a query parameter of the API\'s own', { parameters: [{ name: 'sig', value: '{{ _.token }}' }] }],
  ])('tells the user from a signed out caller by %s', async (_where, patch) => {
    const { ana, signedOut } = await run(patch);
    // the signed out caller first, then the check, the row and the check again
    expect(sent.map(text => text.includes(TOKEN))).toEqual([false, true, true, true]);
    expect(signedOut).toMatchObject({ state: 'expected', statusCode: 401 });
    expect(ana).toMatchObject({ state: 'expected', statusCode: 200 });
  });
});
