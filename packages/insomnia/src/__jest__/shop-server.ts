// A small API for the security tests to try: careful, until a fault is
// switched on. Each fault is one mistake, so what's found is that and no more.
import crypto from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

import { signJws } from '../network/jws';

export type Fault =
  | 'open' | 'any-signature' | 'none' | 'nOnE' | 'ignores-exp' | 'ignores-nbf' | 'ignores-aud' | 'ignores-iss' | 'hs256-with-public-key'
  // which form of the key, for the last
  | 'hs256-with-pkcs1' | 'hs256-trimmed'
  // what isn't a refusal, in place of a 401
  | 'fails-on-bad' | 'limits-bad' | 'says-no-in-200' | 'drops-bad' | 'redirects-bad' | 'not-found-for-bad'
  | 'any-origin' | 'quote-page' | 'quote-sort' | 'session-stays' | 'session-lingers' | 'rotates' | 'rotates-once' | 'sign-out-fails' | 'sign-out-redirects' | 'cached' | 'one-login-each';

export interface Hit {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  cookies: Record<string, string>;
  // the lines as they came, for their order
  raw: string[];
  body: string;
  at: number;
  // the connection it came on
  socket: unknown;
}

export const AUDIENCE = 'https://shop.example';
export const ISSUER = 'https://login.example';
export const ORDERS = { orders: [{ id: 7, item: 'kettle', price: 31, buyer: 'ana', address: '1 Hill Road' }], total: 1, page: 1 };

export const rsaKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
export const HMAC_SECRET = 'an-hmac-secret-of-the-shop-0001';

export const claimsOf = (patch: object = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return { sub: 'ana', role: 'customer', iss: ISSUER, aud: AUDIENCE, iat: now, nbf: now - 10, exp: now + 3600, jti: 'token-id-0001', ...patch };
};
export const rsToken = (claims: Record<string, unknown> = claimsOf()) => signJws({ alg: 'RS256', typ: 'JWT', kid: 'k1' }, claims, rsaKeys.privateKey);
export const hsToken = (claims: Record<string, unknown> = claimsOf()) => signJws({ alg: 'HS256', typ: 'JWT' }, claims, HMAC_SECRET);

const parsed = (part: string) => {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

export class ShopServer {
  faults = new Set<Fault>();
  hits: Hit[] = [];
  // each session, and when it was signed out
  sessions = new Map<string, number | null>([['ana-session-0001', null]]);
  answer?: (hit: Hit) => { status: number; headers?: Record<string, string | string[]>; body?: string } | 'drop' | undefined;
  private used = new Set<string>();
  private cache?: string;
  private server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const url = new URL(request.url || '/', 'http://shop');
      const cookies = Object.fromEntries((request.headers.cookie || '').split(/;\s*/).filter(Boolean).map(pair => [pair.split('=')[0], pair.slice(pair.indexOf('=') + 1)]));
      const hit: Hit = { method: request.method || '', path: url.pathname, query: url.searchParams, headers: request.headers, cookies, raw: request.rawHeaders, body: Buffer.concat(chunks).toString(), at: Date.now(), socket: request.socket };
      this.hits.push(hit);
      const answer = this.answer?.(hit) || this.route(hit);
      if (answer === 'drop') {
        request.socket.destroy();
        return;
      }
      response.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers });
      response.end(request.method === 'HEAD' ? undefined : answer.body);
    });
  });

  origin = '';

  async start() {
    await new Promise<void>(resolve => {
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.origin = `http://localhost:${(this.server.address() as AddressInfo).port}`;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise(resolve => {
      this.server.close(resolve);
    });
  }

  reset(...faults: Fault[]) {
    this.faults = new Set(faults);
    this.hits = [];
    this.sessions = new Map([['ana-session-0001', null]]);
    this.answer = undefined;
    this.used.clear();
    this.cache = undefined;
  }

  private has(fault: Fault) {
    return this.faults.has(fault);
  }

  accepts(token: string) {
    const [head, payload, signature] = token.split('.');
    const header = parsed(head || '');
    const claims = parsed(payload || '');
    if (!header || !claims) {
      return false;
    }
    const input = Buffer.from(`${head}.${payload}`);
    const pem = (type: 'spki' | 'pkcs1') => String(rsaKeys.publicKey.export({ type, format: 'pem' } as crypto.KeyExportOptions<'pem'>));
    const hmac = (secret: string) => crypto.createHmac('sha256', secret).update(input).digest('base64url') === signature;
    const isRsaSigned = crypto.verify('sha256', input, rsaKeys.publicKey, Buffer.from(signature || '', 'base64url'));
    const isSigned = this.has('any-signature') ? Boolean(signature)
      : header.alg === 'RS256' ? isRsaSigned
        : header.alg === 'HS256' ? hmac(HMAC_SECRET) || (this.has('hs256-with-public-key') && hmac(pem('spki')))
          || (this.has('hs256-with-pkcs1') && hmac(pem('pkcs1'))) || (this.has('hs256-trimmed') && hmac(pem('pkcs1').trimEnd()))
          : !signature && ((this.has('none') && header.alg === 'none') || (this.has('nOnE') && header.alg === 'nOnE'));
    const now = Date.now() / 1000;
    return isSigned
      && (this.has('ignores-exp') || claims.exp === undefined || claims.exp > now - 60)
      && (this.has('ignores-nbf') || claims.nbf === undefined || claims.nbf < now + 60)
      && (this.has('ignores-aud') || claims.aud === undefined || [claims.aud].flat().some(audience => audience === AUDIENCE))
      && (this.has('ignores-iss') || claims.iss === undefined || claims.iss === ISSUER);
  }

  private isLive(session?: string) {
    const ended = session ? this.sessions.get(session) : undefined;
    return ended === null || (typeof ended === 'number' && (this.has('session-stays') || (this.has('session-lingers') && Date.now() < ended + 1500)));
  }

  private route(hit: Hit): { status: number; headers?: Record<string, string | string[]>; body?: string } | 'drop' {
    const { path, headers, cookies, query } = hit;
    const bearer = /^(?:Bearer|Token) (\S+)$/.exec(headers.authorization || '')?.[1] || (headers.authorization?.startsWith('eyJ') ? headers.authorization : '');
    const token = bearer || String(headers['x-auth-token'] || '') || cookies.jwt || query.get('access_token') || '';
    const ok = JSON.stringify(ORDERS);

    // the session in the cookie, for those that go by it
    if (path === '/me' || path === '/both') {
      if (!this.isLive(cookies.sid)) {
        return { status: 401, body: '{"error":"sign in"}' };
      }
      if (this.has('one-login-each') && this.used.has(cookies.sid)) {
        return { status: 401, body: '{"error":"used"}' };
      }
      this.used.add(cookies.sid);
      if (this.has('rotates') || (this.has('rotates-once') && cookies.sid === 'ana-session-0001')) {
        const next = `ana-session-${crypto.randomUUID()}`;
        this.sessions.set(next, null);
        if (this.has('rotates-once')) {
          this.sessions.delete(cookies.sid);
        }
        return { status: 200, headers: { 'Set-Cookie': `sid=${next}; Path=/` }, body: ok };
      }
      return { status: 200, body: ok };
    }
    if (path === '/logout') {
      if (this.has('sign-out-fails')) {
        return { status: 500, body: '{}' };
      }
      if (this.has('sign-out-redirects')) {
        return { status: 302, headers: { Location: '/login' } };
      }
      if (this.isLive(cookies.sid)) {
        this.sessions.set(cookies.sid, Date.now());
      }
      return { status: 204, headers: { 'Set-Cookie': ['sid=; Path=/; Max-Age=0', 'visitor=new-visitor-0001; Path=/'] } };
    }
    if (path === '/public') {
      return { status: 200, body: ok };
    }

    if (this.has('cached') && this.cache) {
      return { status: 200, body: this.cache };
    }
    if (!token && !this.has('open')) {
      return { status: 401, body: '{"error":"no token"}' };
    }
    if (token && !this.accepts(token) && !this.has('open')) {
      return this.has('drops-bad') ? 'drop'
        : this.has('fails-on-bad') ? { status: 500, body: '{"error":"oops"}' }
          : this.has('limits-bad') ? { status: 429, body: '{}' }
            : this.has('redirects-bad') ? { status: 302, headers: { Location: '/login' } }
              : this.has('not-found-for-bad') ? { status: 404, body: '{}' }
                : this.has('says-no-in-200') ? { status: 200, body: '{"error":"not authorized"}' }
                  : { status: 401, body: '{"error":"bad token"}' };
    }
    if (this.has('cached') && token && this.hits.filter(each => each.path === path).length > 2) {
      this.cache = ok;
    }
    for (const name of ['page', 'sort'] as const) {
      if (query.get(name)?.includes("'")) {
        return this.has(`quote-${name}`) ? { status: 500, body: '{"error":"SQLSTATE[42000]: syntax error"}' } : { status: 400, body: '{"error":"bad value"}' };
      }
    }
    return {
      status: 200, body: ok,
      headers: this.has('any-origin') && headers.origin ? { 'Access-Control-Allow-Origin': headers.origin, 'Access-Control-Allow-Credentials': 'true' } : {},
    };
  }
}
