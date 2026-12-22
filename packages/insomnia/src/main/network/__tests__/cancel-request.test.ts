import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Curl } from '@getinsomnia/node-libcurl';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { cancelCurlRequest, curlRequest } from '../libcurl-promise';

describe('cancelCurlRequest()', () => {
  let folder: string;
  const perform = jest.spyOn(Curl.prototype, 'perform');
  const close = jest.spyOn(Curl.prototype, 'close');

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-'));
    process.env.INSOMNIA_DATA_PATH = folder;
    perform.mockReset();
    close.mockReset();
  });

  afterEach(() => {
    delete process.env.INSOMNIA_DATA_PATH;
  });

  const send = (requestId: string, body: object = {}) => curlRequest({
    requestId,
    finalUrl: 'http://localhost/',
    certificates: [],
    caCertficatePath: null,
    settings: { preferredHttpVersion: 'default', maxRedirects: 10, proxyEnabled: false, timeout: 0, validateSSL: true, followRedirects: true, maxTimelineDataSizeKB: 1, httpProxy: '', httpsProxy: '', noProxy: '' },
    req: { headers: [], method: 'POST', body, authentication: {}, url: 'http://localhost/', cookieJar: { cookies: [] }, cookies: [], settingFollowRedirects: 'global', settingSendCookies: true, settingRebuildPath: true, suppressUserAgent: false },
  } as unknown as Parameters<typeof curlRequest>[0]);
  const sending = async (count = 1) => {
    while (perform.mock.calls.length < count) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  const kept = () => fs.readdirSync(path.join(folder, 'responses'));
  const cancelled = { patch: { statusMessage: 'Cancelled', error: 'Request was cancelled' } };

  it('ends every one in flight for the request, and keeps nothing of them', async () => {
    const sends = [send('req_1'), send('req_1')];
    await sending(2);
    cancelCurlRequest('req_1');
    expect(await Promise.all(sends)).toMatchObject([cancelled, cancelled]);
    expect(close).toHaveBeenCalledTimes(2);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(kept()).toEqual([]);
  });

  it("stops one that's still being set up", async () => {
    const sent = send('req_1');
    cancelCurlRequest('req_1');
    expect(await sent).toMatchObject(cancelled);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(perform).not.toHaveBeenCalled();
  });

  it('does nothing once it has ended, or was never sent', async () => {
    const fileName = path.join(folder, 'upload.bin');
    fs.writeFileSync(fileName, 'hello');
    let curl: Curl | undefined;
    perform.mockImplementation(function(this: Curl) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- to end it below
      curl = this;
      process.nextTick(() => this.emit('end', 200, '', Buffer.from('HTTP/1.1 200 OK\r\n\r\n')));
      return this;
    } as Curl['perform']);
    expect((await send('req_1', { fileName })).headerResults[0].code).toBe(200);
    expect(curl).toBeDefined();
    const closed = close.mock.calls.length;
    // (it used to close the uploaded file again)
    expect(() => cancelCurlRequest('req_1')).not.toThrow();
    expect(() => cancelCurlRequest('req_none')).not.toThrow();
    expect(close).toHaveBeenCalledTimes(closed);
    expect(kept()).toHaveLength(1);
  });
});
