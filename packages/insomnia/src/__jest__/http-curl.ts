// libcurl's place in a test, over a real connection: what's sent reaches a
// server the test runs, cookies and all, and what it answers comes back.
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import { jarFromCookies } from '../common/cookies';

let count = 0;
// (its own, with a name nobody can guess, made when it's first needed)
let folder = '';
// (as libcurl does unless it's told not to: a connection is used again, and a
// request sent again when the server had closed it)
const reused = new http.Agent({ keepAlive: true, maxSockets: 1 });

export const curlOverHttp = ({ finalUrl, req }: any): Promise<any> => new Promise<any>(resolve => {
  const url = new URL(finalUrl);
  const lines: [string, string][] = req.headers.filter(({ name, disabled }: any) => name && !disabled).map(({ name, value }: any) => [name, value]);
  const cookies = req.settingSendCookies ? [
    ...req.cookies.map(({ name, value }: any) => `${name}=${value}`),
    ...jarFromCookies(req.cookieJar.cookies).getCookiesSync(finalUrl).map(({ key, value }) => `${key}=${value}`),
  ] : [];
  if (cookies.length) {
    lines.push(['Cookie', cookies.join('; ')]);
  }
  if (url.username) {
    lines.push(['Authorization', `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`]);
  }
  const debugTimeline = [{ name: 'HeaderOut', value: [`${req.method} ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, ...lines.map(([name, value]) => `${name}: ${value}`), '', ''].join('\r\n'), timestamp: 0 }];
  const headers: Record<string, string[]> = {};
  lines.forEach(([name, value]) => {
    headers[name] = [...(headers[name] || []), value];
  });
  const sent = http.request({ host: '127.0.0.1', port: url.port, path: `${url.pathname}${url.search}`, method: req.method, headers, agent: req.freshConnection ? false : reused }, answer => {
    const chunks: Buffer[] = [];
    answer.on('data', chunk => chunks.push(chunk));
    answer.on('end', () => {
      const body = Buffer.concat(chunks);
      folder ||= fs.mkdtempSync(path.join(os.tmpdir(), 'http-curl-'));
      const responseBodyPath = path.join(folder, `${count++}.body`);
      fs.writeFileSync(responseBodyPath, body);
      const received = [];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        received.push({ name: answer.rawHeaders[i], value: answer.rawHeaders[i + 1] });
      }
      resolve({
        patch: { url: finalUrl, elapsedTime: 1, bytesRead: body.length },
        debugTimeline,
        headerResults: [{ headers: received, version: 'HTTP/1.1', code: answer.statusCode, reason: '' }],
        responseBodyPath,
      });
    });
  });
  sent.on('error', err => sent.reusedSocket ? resolve(curlOverHttp({ finalUrl, req })) : resolve({ error: `Couldn't connect to server: ${err.message}`, statusMessage: 'Error' }));
  sent.end(req.body?.text || undefined);
});
