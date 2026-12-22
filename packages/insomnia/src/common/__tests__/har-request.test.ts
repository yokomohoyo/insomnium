import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import type { Request } from '../../models/request';
import { exportHarRequest, exportHarResponse } from '../har';

describe('a request as HAR, which code is generated from', () => {
  let folder: string;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.workspace.create({ _id: 'wrk_1', name: 'Shop' });
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'har-request-'));
  });

  const exported = async (patch: Partial<Request>, addContentLength = false) =>
    exportHarRequest((await models.request.create({ parentId: 'wrk_1', url: 'https://shop.example.com/pets/:id', ...patch }))._id, 'n/a', addContentLength);
  const file = (name: string, content: Buffer | string) => {
    fs.writeFileSync(path.join(folder, name), content);
    return path.join(folder, name);
  };

  it("has the path's parameters, and the auth sent in the query", async () => {
    expect(await exported({
      segmentParams: [{ id: 's', name: 'id', value: '7' }],
      parameters: [{ name: 'page', value: '1' }],
      authentication: { type: 'apikey', key: 'api_key', value: 'v', addTo: 'queryParams' },
    } as Partial<Request>)).toMatchObject({
      url: 'https://shop.example.com/pets/7',
      queryString: [{ name: 'page', value: '1' }, { name: 'api_key', value: 'v' }],
    });
  });

  it("has a file's text as its body, and other bytes as Base64", async () => {
    const text = await exported({ method: 'POST', body: { mimeType: 'application/json', fileName: file('a.json', '{"name":"é"}') } }, true);
    expect(text?.postData).toEqual({ mimeType: 'application/json', text: '{"name":"é"}', params: [] });
    expect(text?.headers).toContainEqual({ name: 'Content-Length', value: '13' });
    const bytes = Buffer.from([0x89, 0xff, 0x00]);
    expect((await exported({ method: 'POST', body: { fileName: file('a.png', bytes) } }))?.postData?.text).toBe(bytes.toString('base64'));
  });

  it("has the jar's cookies only when the request sends them", async () => {
    const jar = await models.cookieJar.getOrCreateForParentId('wrk_1');
    await models.cookieJar.update(jar, { cookies: [{ key: 's', value: '1', domain: 'shop.example.com', path: '/', hostOnly: true } as unknown as Cookie] });
    expect((await exported({}))?.cookies).toHaveLength(1);
    expect((await exported({ settingSendCookies: false }))?.cookies).toEqual([]);
  });

  it("keeps a response's bytes", async () => {
    const response = async (content: Buffer | string) => exportHarResponse(await models.response.create({ parentId: 'req_1', bodyPath: file('body', content), bodyCompression: null }));
    const image = Buffer.from([0x89, 0x50, 0xff, 0x00]);
    expect((await response(image)).content).toMatchObject({ size: 4, text: image.toString('base64'), encoding: 'base64' });
    const { content } = await response('é');
    expect(content).toMatchObject({ size: 2, text: 'é' });
    expect(content).not.toHaveProperty('encoding');
  });
});
