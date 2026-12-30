import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { database } from '../common/database';
import { getRenderContext, KEEP_ON_ERROR, render } from '../common/render';
import type { StoreStamp } from '../common/sqlite-store';
import { restrictRenders } from '../main/restricted-renders';
import * as models from '../models';
import type { Request } from '../models/request';
import { chooseExample, loadMockRoutes, matchRoute, type MockLogEntry, type MockRoute } from './mock-routes';

// A local mock server: it answers as a collection's requests would, with
// their saved examples (models/response-example.ts), matched as mock-routes.ts
// says. Tags in an example's body ({{ }} and {% %}, such as faker) are
// rendered with the collection's base environment on each answer. It listens
// on 127.0.0.1 by default.
//
// Examples saved from real responses can hold real data, so other websites in
// the browser mustn't read them: CORS is allowed only to pages on this
// computer (localhost, any port), and on a loopback address a request must
// name a loopback host, so a DNS-rebinding page can't reach it either.

// headers that would describe the original transfer rather than this one
const SKIPPED_HEADERS = new Set(['content-length', 'transfer-encoding', 'content-encoding', 'connection', 'keep-alive', 'set-cookie']);

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

// what a status text may hold: writeHead throws for anything else
const VALID_STATUS_TEXT = /^[\t\x20-\x7e\x80-\xff]*$/;

// CORS headers for a page on this computer, and none for anything else
const corsHeaders = (origin: string | undefined): Record<string, string> => origin && LOCAL_ORIGIN.test(origin) ? {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
  Vary: 'Origin',
} : { Vary: 'Origin' };

// the host a request names, without its port
const hostnameOf = (host = '') => host.replace(/:\d+$/, '');

export interface MockServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

interface MockServerOptions {
  // the collections it answers for
  workspaceIds: string[];
  port?: number;
  host?: string;
  onRequest?: (entry: MockLogEntry) => void;
}

// the body, with its tags rendered; as written if they can't be
const renderedBody = async (route: MockRoute, body: string) => {
  if (!/{{|{%/.test(body)) {
    return body;
  }
  try {
    // for whatever reaches the server, so with made-up values only
    return await restrictRenders(async () => {
      const context = await getRenderContext({ request: route.request as Request });
      return String(await render(body, context, null, KEEP_ON_ERROR));
    }, 'mock');
  } catch (err) {
    return body;
  }
};

const routeTypes = () => new Set([models.workspace.type, models.requestGroup.type, models.request.type, models.responseExample.type]);

export async function startMockServer({ workspaceIds, port = 0, host = '127.0.0.1', onRequest }: MockServerOptions): Promise<MockServer> {
  const loopback = LOOPBACK.test(host);
  // Read again once something was written, so edits to the examples answer
  // straight away, and not for every request: a big collection takes a while
  let last: { stamp: StoreStamp; routes: Promise<MockRoute[]> } | undefined;
  const readRoutes = async () => {
    const routes: MockRoute[] = [];
    for (const workspaceId of workspaceIds) {
      const workspace = await models.workspace.getById(workspaceId);
      routes.push(...(workspace ? await loadMockRoutes(workspace) : []));
    }
    return routes;
  };
  const currentRoutes = async () => {
    const { stamp, changes } = await database.changesSince(last?.stamp ?? null);
    if (last && changes && !changes.some(({ type }) => !type || routeTypes().has(type))) {
      last = { ...last, stamp };
    } else {
      const routes = readRoutes();
      last = { stamp, routes };
      // (one that failed isn't kept)
      routes.catch(() => {
        last = undefined;
      });
    }
    return last.routes;
  };
  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const path = (req.url || '/').split('?')[0];
    const log = (entry: Omit<MockLogEntry, 'time' | 'method' | 'path'>) => onRequest?.({ time: Date.now(), method, path, ...entry });
    const CORS_HEADERS = corsHeaders(req.headers.origin);
    if (loopback && !LOOPBACK.test(hostnameOf(req.headers.host))) {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Insomnium mock: answers only requests for localhost' }));
      log({ status: 403, note: `refused the host ${req.headers.host || '(none)'}` });
      return;
    }
    if (method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS).end();
      log({ status: 204, note: 'CORS preflight' });
      return;
    }
    try {
      const routes = await currentRoutes();
      // (a HEAD is answered as the GET would be, without its body)
      const route = matchRoute(routes, method, path) ?? (method === 'HEAD' ? matchRoute(routes, 'GET', path) : undefined);
      const example = route && chooseExample(route.examples, req.headers);
      if (!route || !example) {
        const note = route ? 'no example matches the x-mock-response headers' : 'no request with an example matches';
        res.writeHead(404, { 'Content-Type': 'application/json', ...CORS_HEADERS }).end(JSON.stringify({ error: `Insomnium mock: ${note}`, method, path }));
        log({ status: 404, requestName: route?.request.name, note });
        return;
      }
      // (a client takes a 1xx for a sign that the answer is still to come)
      if (example.statusCode && example.statusCode < 200) {
        throw new Error(`the example's status, ${example.statusCode}, isn't one an answer can have`);
      }
      const headers: Record<string, string> = { ...CORS_HEADERS };
      for (const { name, value } of example.headers) {
        const lowerName = name?.toLowerCase();
        if (lowerName === 'vary') {
          headers.Vary += `, ${value}`;
        } else if (name && !SKIPPED_HEADERS.has(lowerName) && !lowerName.startsWith('access-control-')) {
          // (who may read the answer is for corsHeaders to say, not the example)
          headers[name] = value;
        }
      }
      const body = method === 'HEAD' ? undefined : await renderedBody(route, example.body);
      res.writeHead(example.statusCode || 200, VALID_STATUS_TEXT.test(example.statusMessage) && example.statusMessage || undefined, headers).end(body);
      log({ status: example.statusCode || 200, requestName: route.request.name, exampleName: example.name });
    } catch (err) {
      // (its own text: one set before the error may be what caused it)
      res.writeHead(500, 'Internal Server Error', { 'Content-Type': 'application/json', ...CORS_HEADERS }).end(JSON.stringify({ error: `Insomnium mock: ${(err as Error).message}` }));
      log({ status: 500, note: (err as Error).message });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const { port: bound } = server.address() as AddressInfo;
  return {
    port: bound,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${bound}`,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
