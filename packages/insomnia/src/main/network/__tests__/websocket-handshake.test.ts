/**
 * @jest-environment node
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { WebSocketServer } from 'ws';

import type { Cookie, CookieJar } from '../../../models/cookie-jar';
import { headerList } from '../connection-log';
import { webSockets } from '../websocket';

jest.mock('electron', () => {
  const electron = {
    app: { on: () => {}, getPath: () => '' },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => {}, on: () => {} },
  };
  return { __esModule: true, default: electron, ...electron };
});

const mockStored: { cookies: Cookie[] }[] = [];
const mockCertificates: object[] = [];
const mockResponses: { error?: string }[] = [];
const mockSettings = { maxHistoryResponses: 20, followRedirects: true, validateSSL: true, maxRedirects: 10, timeout: 0 };
const mockRequest = { _id: 'req_1', url: '{{ _.host }}/', settingSendCookies: true, settingStoreCookies: true, settingFollowRedirects: 'global' };
jest.mock('../../../models', () => ({
  webSocketRequest: { getById: async () => mockRequest },
  workspaceMeta: { getOrCreateByParentId: async () => ({ activeEnvironmentId: null }) },
  caCertificate: { findByParentId: async () => null },
  clientCertificate: { findByParentId: async () => mockCertificates },
  settings: { getOrCreate: async () => mockSettings },
  webSocketResponse: {
    create: async (patch: { error?: string }) => {
      mockResponses.push(patch);
      return patch;
    },
    getLatestByParentId: async () => null,
  },
  requestMeta: { updateOrCreateByParentId: () => {} },
  cookieJar: {
    getById: async () => ({ cookies: [] }),
    update: async (_jar: CookieJar, patch: { cookies: Cookie[] }) => {
      mockStored.push(patch);
    },
  },
}));

const until = async (done: () => unknown) => {
  while (!done()) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

describe('a WebSocket handshake', () => {
  const server = http.createServer();
  const sockets = new WebSocketServer({ server });
  const sent: (string | undefined)[] = [];
  let port: number;

  beforeAll(async () => {
    process.env.INSOMNIA_DATA_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'websocket-handshake-'));
    sockets.on('headers', headers => headers.push('Set-Cookie: a=1; Path=/', 'Set-Cookie: b=2; Path=/'));
    sockets.on('connection', (_socket, request) => sent.push(request.headers.cookie));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    sockets.close();
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(() => {
    sent.length = 0;
    mockStored.length = 0;
    mockResponses.length = 0;
    mockCertificates.length = 0;
    mockRequest.settingSendCookies = true;
  });

  const cookie = (key: string, domain: string) => ({ key, value: '1', domain, path: '/', hostOnly: true }) as unknown as Cookie;
  const connect = async ({ cookies = [], headers = [], authentication = {} }: { cookies?: Cookie[]; headers?: { name: string; value: string }[]; authentication?: object }) => {
    await webSockets.open({ requestId: 'req_1', workspaceId: 'wrk_1', url: `ws://127.0.0.1:${port}/`, headers, authentication, cookieJar: { cookies } as CookieJar });
    await until(() => sent.length && mockStored.length);
    webSockets.close('req_1');
    await until(() => !sockets.clients.size);
    return sent[0];
  };
  const own = [{ name: 'Cookie', value: 'mine=1' }];
  const apiKey = { type: 'apikey', key: 'k', value: 'v', addTo: 'cookie' };

  it("sends the jar's cookies for its host, with the request's own and the auth's", async () => {
    expect(await connect({ cookies: [cookie('other', 'other.example')] })).toBeUndefined();
    sent.length = 0;
    expect(await connect({ cookies: [cookie('other', 'other.example')], headers: own })).toBe('mine=1');
    sent.length = 0;
    expect(await connect({ authentication: apiKey })).toBe('k=v');
    sent.length = 0;
    expect(await connect({ cookies: [cookie('jar', '127.0.0.1')], headers: own, authentication: [apiKey, { ...apiKey, key: 'k2' }] })).toBe('mine=1; jar=1; k=v; k2=v');
  });

  it("leaves the jar's out when the request doesn't send them", async () => {
    mockRequest.settingSendCookies = false;
    expect(await connect({ cookies: [cookie('jar', '127.0.0.1')], authentication: apiKey })).toBe('k=v');
  });

  it('keeps every cookie the server sets, under the host connected to', async () => {
    await connect({});
    expect(mockStored[0].cookies.map(({ key, value, domain }) => [key, value, domain])).toEqual([['a', '1', '127.0.0.1'], ['b', '2', '127.0.0.1']]);
  });

  it('gives a header sent several times a line each', () => {
    expect(headerList({ 'Set-Cookie': ['a=1', 'b=2'], Server: 'x', Empty: undefined }))
      .toEqual([{ name: 'Set-Cookie', value: 'a=1' }, { name: 'Set-Cookie', value: 'b=2' }, { name: 'Server', value: 'x' }, { name: 'Empty', value: '' }]);
  });

  it("reads a PFX certificate's bytes as they are", async () => {
    const pfx = path.join(process.env.INSOMNIA_DATA_PATH!, 'client.p12');
    fs.writeFileSync(pfx, Buffer.from([0x30, 0x82, 0xff, 0x00]));
    mockCertificates.push({ host: `127.0.0.1:${port}`, pfx, passphrase: 'x' });
    const read = jest.spyOn(fs, 'readFileSync');
    try {
      await webSockets.open({ requestId: 'req_1', workspaceId: 'wrk_1', url: `wss://127.0.0.1:${port}/`, headers: [], authentication: {}, cookieJar: { cookies: [] } as unknown as CookieJar });
      const result = read.mock.results[read.mock.calls.findIndex(([file]) => file === pfx)];
      expect(result.value).toEqual(Buffer.from([0x30, 0x82, 0xff, 0x00]));
    } finally {
      read.mockRestore();
      webSockets.close('req_1');
    }
  });

  it('closes an MQTT connection that is still being made', async () => {
    // takes the connection and never answers
    let left = false;
    let arrived = false;
    const silent = http.createServer().on('upgrade', (_request, socket) => {
      arrived = true;
      socket.on('end', () => {
        left = true;
        socket.end();
      }).on('error', () => (left = true)).resume();
    });
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    await webSockets.open({
      requestId: 'req_1', workspaceId: 'wrk_1', url: `ws://127.0.0.1:${(silent.address() as AddressInfo).port}/`, headers: [], authentication: {},
      cookieJar: { cookies: [] } as unknown as CookieJar, mqtt: { clientId: 'c', keepalive: 0, subscriptions: [] },
    });
    await until(() => arrived);
    webSockets.close('req_1');
    await until(() => left);
    await new Promise(resolve => silent.close(resolve));
  });

  const target = (url: string) => ({ requestId: 'req_1', workspaceId: 'wrk_1', url, headers: [], authentication: {}, cookieJar: { cookies: [] } as unknown as CookieJar });

  it('makes one connection when asked twice at once, and none when closed while it gets ready', async () => {
    const url = `ws://127.0.0.1:${port}/`;
    await Promise.all([webSockets.open(target(url)), webSockets.open(target(url))]);
    await until(() => sent.length && mockStored.length);
    expect(sockets.clients.size).toBe(1);
    webSockets.close('req_1');
    await until(() => !sockets.clients.size);

    sent.length = 0;
    const opening = webSockets.open(target(url));
    webSockets.close('req_1');
    await opening;
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(sent).toEqual([]);
    // and it can connect again
    await webSockets.open(target(url));
    await until(() => sent.length);
    webSockets.close('req_1');
    await until(() => !sockets.clients.size);
  });

  it('gives up on a server that never answers, after the timeout', async () => {
    const silent = http.createServer().on('upgrade', (_request, socket) => socket.on('error', () => {}).on('end', () => socket.end()).resume());
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    mockSettings.timeout = 50;
    await webSockets.open(target(`ws://127.0.0.1:${(silent.address() as AddressInfo).port}/`));
    await until(() => mockResponses.length);
    expect(mockResponses[0].error).toContain('timed out');
    mockSettings.timeout = 0;
    await new Promise(resolve => silent.close(resolve));
  });
});
