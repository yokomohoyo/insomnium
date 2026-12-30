/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { changeEnvironmentData, saveSecretValues } from '../../common/environment-secrets';
import { findingDrafter } from '../../common/findings';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import { collectionSecrets, storedExchange } from '../finding-secrets';

describe('what a finding must not say', () => {
  let folder: string;
  beforeEach(async () => {
    await globalBeforeEach();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-secrets-'));
  });
  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it("is each user's credentials, its folders', its tokens and its cookies", async () => {
    const workspace = await models.workspace.create({ name: 'Shop' });
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    await models.environment.update(base, { data: { password: 'base password', name: 'Shop', db: { api_key: 'nested key' }, login: '{{ _.password }}' } });
    const user = await models.environment.create({ parentId: base._id, name: 'Ana', secretKeys: ['pin'], data: { pin: '', page: 2 } });
    await saveSecretValues(user._id, { pin: 'the pin of ana' });
    await changeEnvironmentData(user, { set: { note: 'plain text' } });
    const requestGroup = await models.requestGroup.create({ parentId: workspace._id, authentication: [{ type: 'bearer', token: 'folder token' }], headers: [{ name: 'X-Api-Key', value: 'folder header key' }, { name: 'Accept', value: 'text/plain' }] });
    const request = await models.request.create({ parentId: requestGroup._id, authentication: [{ type: 'basic', username: 'ana', password: 'request password' }], headers: [{ name: 'Authorization', value: 'Bearer {{ _.password }}' }] });
    await models.oAuth2Token.create({ parentId: request._id, accessToken: 'access token value', refreshToken: 'refresh token value' });
    const jar = await models.cookieJar.getOrCreateForParentId(workspace._id);
    await models.cookieJar.update(jar, { cookies: [{ key: 'sid', value: 'cookie value' }, { key: 'consent', value: '1' }] as Cookie[] });

    const other = await models.workspace.create({ name: 'Other' });
    await models.environment.update(await models.environment.getOrCreateForParentId(other._id), { data: { password: 'not this one' } });

    expect((await collectionSecrets(workspace._id, request._id)).sort()).toEqual([
      'access token value', 'base password', 'cookie value', 'folder header key', 'folder token', 'nested key', 'refresh token value', 'request password', 'the pin of ana',
    ]);
    // the request may be gone
    expect(await collectionSecrets(workspace._id, 'req_gone')).toEqual(expect.arrayContaining(['base password', 'the pin of ana']));
  });

  const stored = async (timeline: unknown[] | null) => {
    const timelinePath = path.join(folder, 'timeline.json');
    const bodyPath = path.join(folder, 'body');
    if (timeline) {
      fs.writeFileSync(timelinePath, JSON.stringify(timeline));
    }
    fs.writeFileSync(bodyPath, '{"id": 7, "name": "canary-body"}');
    return models.response.create({
      parentId: 'req_1', statusCode: 200, url: 'https://api.example.com/orders/7', headers: [{ name: 'Content-Type', value: 'application/json' }], bodyPath, bodyCompression: null, timelinePath: timeline ? timelinePath : '',
    }, 100);
  };
  const draftOf = ({ exchange, secrets }: Awaited<ReturnType<typeof storedExchange>>) => findingDrafter({
    request: { _id: 'req_1', name: 'Order', method: 'GET' }, finding: { id: 'hsts-missing', severity: 'low', title: 'x', detail: 'x', owasp: '' }, source: 'response', part: '',
    exchange, secrets, environmentId: '', userEnvironmentId: '', user: '',
  })({ note: 'both first-canary and second-canary' });

  it('is what a kept response went with, each of a repeated header', async () => {
    const response = await stored([
      { name: 'Text', value: 'Preparing request to https://api.example.com/orders/7?key=url-canary', timestamp: 1 },
      { name: 'HeaderOut', value: 'GET /orders/7?key=url-canary HTTP/1.1\r\nHost: api.example.com\r\nX-Api-Key: first-canary\r\nX-Api-Key: second-canary\r\n\r\n', timestamp: 2 },
    ]);
    const kept = await storedExchange(response, 'GET');
    expect(kept.secrets).toEqual(['first-canary', 'second-canary']);
    expect(kept.exchange).toMatchObject({ method: 'GET', url: 'https://api.example.com/orders/7?key=url-canary', statusCode: 200 });
    const draft = draftOf(kept);
    expect(draft.note).toBe('both ••• and •••');
    expect(draft.exchange?.sent.filter(({ name }) => name === 'X-Api-Key')).toHaveLength(2);
    expect(JSON.stringify(draft)).not.toContain('canary');
  });

  it("isn't known without its timeline, so that less of it is kept", async () => {
    const kept = await storedExchange(await stored(null), 'GET');
    expect(kept.secrets).toBeNull();
    const draft = draftOf(kept);
    expect(draft.exchange?.sent).toEqual([]);
    expect(JSON.stringify(draft.exchange)).not.toContain('canary');
  });
});
