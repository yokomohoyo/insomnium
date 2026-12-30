import { describe, expect, it } from '@jest/globals';

import { holdsSecret, type KnownSecrets, MASK, maskExchange, maskName, maskPlace, maskText, maskUrl, secretsIn, type SentExchange } from '../mask-exchange';
import { SECRET_PARAM } from '../response-audit';
import { SECURITY_ADVICE, SECURITY_RULES } from '../security-rules';

// (nothing about it looks like a secret: only being known does)
const CANARY = 'canary horse/battery&staple';
// (put together here: a scanner takes one written whole for a real one)
const PAYMENT_KEY = ['sk', 'live', 'NotARealKey0123456789abc'].join('_');
const PLAIN = 'correct-horse-battery';
const SHORT = '4711';

const base64 = (text: string) => Buffer.from(text).toString('base64');
const jwt = (payload: object, header: object = { alg: 'HS256', typ: 'JWT' }) =>
  `${[header, payload].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')}.c2lnbmF0dXJlLW9mLXRoZS10b2tlbg`;
const percent = (text: string) => [...Buffer.from(text)].map(byte => `%${byte.toString(16).padStart(2, '0')}`).join('');
const html = (text: string) => text.replace(/&/g, '&amp;').replace(/\//g, '&#x2F;').replace(/ /g, '&#32;');
const unicode = (text: string) => [...text].map(char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');

// every way a server, a log or an error gives a secret back
const FORMS: [string, (secret: string) => string][] = [
  ['as it is', secret => secret],
  ['in capitals', secret => secret.toUpperCase()],
  ['percent-encoded', secret => encodeURIComponent(secret)],
  ['percent-encoded in lower case', secret => encodeURIComponent(secret).replace(/%../g, code => code.toLowerCase())],
  ['percent-encoded throughout', percent],
  ['percent-encoded twice', secret => encodeURIComponent(encodeURIComponent(secret))],
  ['as a form, with + for a space', secret => encodeURIComponent(secret).replace(/%20/g, '+')],
  ['JSON-escaped', secret => JSON.stringify(secret).slice(1, -1).replace(/\//g, '\\/')],
  ['as JSON unicode escapes', unicode],
  ['HTML-escaped', html],
  ['in base64', base64],
  ['in base64, one character in', secret => base64(`a${secret}`)],
  ['in base64, two characters in', secret => base64(`ab${secret}z`)],
  ['in base64url', secret => Buffer.from(`user:${secret}`).toString('base64url')],
  ['in base64, percent-encoded', secret => encodeURIComponent(base64(`x${secret}yy`))],
  ['in hex', secret => Buffer.from(secret).toString('hex')],
  ['with a zero-width character in it', secret => `${secret.slice(0, 5)}\u200B${secret.slice(5)}`],
];

// whether any of it can be read back, by decoding what's left as a reader would
const readable = (text: string) => {
  const all = [text];
  for (let i = 0; i < 3; i++) {
    const last = all[all.length - 1];
    all.push(last.replace(/%[0-9a-f]{2}/gi, code => String.fromCharCode(parseInt(code.slice(1), 16))).replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16))).replace(/&#x2F;/g, '/').replace(/&#32;/g, ' ').replace(/&amp;/g, '&'));
  }
  for (const run of text.match(/[A-Za-z0-9+/_-]{6,}/g) || []) {
    for (let cut = 0; cut < 4; cut++) {
      all.push(Buffer.from(run.slice(cut), 'base64').toString('latin1'), Buffer.from(run.slice(cut), 'hex').toString('latin1'));
    }
  }
  return all.join('\n').replace(/[\u200B+]/g, ' ').toLowerCase();
};
const PIECES = (secret: string) => [secret.slice(0, 9), secret.slice(-9), secret.slice(6, 15)].map(piece => piece.toLowerCase());

const exchange = (patch: Partial<SentExchange> = {}): SentExchange => ({
  method: 'GET',
  url: 'https://api.example.com/orders/42',
  sent: new Map(),
  statusCode: 200,
  headers: [{ name: 'Content-Type', value: 'application/json' }],
  body: '{}',
  ...patch,
});

describe('a known secret in a text', () => {
  for (const secret of [CANARY, PLAIN]) {
    for (const [form, write] of FORMS) {
      it(`is masked ${form} (${secret.length} characters)`, () => {
        const text = `The server said: ${write(secret)}, and stopped.`;
        const masked = maskText(text, [secret]);
        expect(masked).toContain('The server said: ');
        expect(masked).toContain(MASK);
        for (const piece of PIECES(secret)) {
          expect(readable(masked)).not.toContain(piece);
        }
        // and masking what's masked changes nothing
        expect(maskText(masked, [secret])).toBe(masked);
      });
    }
  }

  it('is masked when only its start came back, or a cut one', () => {
    for (const cut of [PLAIN.slice(0, 13), PLAIN.slice(7), PLAIN.slice(4, 17)]) {
      expect(maskText(`Invalid token: ${cut}`, [PLAIN])).toBe(`Invalid token: ${MASK}`);
    }
  });

  it('is masked without its first or last two characters when it has 8 to 15', () => {
    for (const secret of ['hunter2hunter9!', 'tr0ub4dor']) {
      for (const cut of [secret.slice(1), secret.slice(2), secret.slice(0, -1), secret.slice(0, -2), secret.slice(1, -1)]) {
        expect(maskText(`password ${cut} is wrong`, [secret])).toBe(`password ${MASK} is wrong`);
      }
    }
    expect(maskText('a secre, a short', ['secret7'])).toBe('a secre, a short');
  });

  it('is masked with one character of it changed', () => {
    expect(maskText('x abcdefghijklmnopqrstXvwxyzabcdefgh y', ['abcdefghijklmnopqrstuvwxyzabcdefgh'])).toBe(`x ${MASK} y`);
  });

  it('is masked by its parts: a scheme, a Basic password, cookies, a token', () => {
    const token = jwt({ sub: '7', jti: 'the-one-session', email: 'ana@example.com', role: 'Administrator' });
    expect(maskText('got opaquecredential', ['Bearer opaquecredential'])).toBe(`got ${MASK}`);
    expect(maskText('password horsebattery is wrong', [`Basic ${base64('ana:horsebattery')}`])).toBe(`password ${MASK} is wrong`);
    expect(maskText('session firstcookie, secondcookie', ['sid=firstcookie; other=secondcookie'])).toBe(`session ${MASK}, ${MASK}`);
    for (const part of [token, ...token.split('.'), 'the-one-session']) {
      expect(maskText(`<${part}>`, [`Bearer ${token}`])).toBe(`<${MASK}>`);
    }
    // what the token says of its user in general isn't the secret
    expect(maskText('Administrator', [token])).toBe('Administrator');
  });

  it('is found under six characters only as the whole text', () => {
    expect(maskText(SHORT, [SHORT])).toBe(MASK);
    expect(maskText(` "${SHORT}" `, [SHORT])).toBe(MASK);
    expect(maskText('It answered 200 to 4711 requests.', [SHORT])).toBe('It answered 200 to 4711 requests.');
  });

  it("doesn't mind an empty one, one that's a pattern, one within another, or hundreds", () => {
    const text = 'It answered 200. The answer was the same as with credentials.';
    expect(maskText(text, ['', ' ', '1', '.*', '(', '[a-z]+'])).toBe(text);
    expect(maskText('a secretsecret b', ['secret', 'secretsecret'])).toBe(`a ${MASK} b`);
    const many = Array.from({ length: 200 }, (_, index) => `secret-number-${index}-of-many`);
    expect(maskText(`${text} secret-number-77-of-many`, many)).toBe(`${text} ${MASK}`);
  });
});

describe('what looks like a secret', () => {
  it('is masked though nobody knew it', () => {
    const mask = (text: string) => maskText(text, []);
    expect(mask(`it had ${jwt({ sub: 1 })} in it`)).toBe(`it had ${MASK} in it`);
    // (the start of one, or one with no signature)
    expect(mask('cut: eyJhbGciOi')).toBe(`cut: ${MASK}`);
    expect(mask(`key ${PAYMENT_KEY}`)).toBe(`key ${MASK}`);
    expect(mask('aws wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY1 x')).toBe(`aws ${MASK} x`);
    expect(mask('card 4111 1111 1111 1111.')).toBe(`card ${MASK}.`);
    expect(mask('mail ana@example.com now')).toBe(`mail ${MASK} now`);
    expect(mask('mail ana%40example.com now')).toBe(`mail ${MASK} now`);
    expect(mask('failed with password=hunter2, sort=name')).toBe(`failed with password=${MASK}, sort=name`);
    expect(mask('Authorization: Digest abc')).toBe(`Authorization: ${MASK}`);
    expect(mask('sent Bearer abc123def456 there')).toBe(`sent Bearer ${MASK} there`);
    expect(mask('-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----')).not.toContain('MIIB');
    expect(mask("Couldn't connect to https://user:pw@api.example.com/x?key=abc#frag")).toBe(`Couldn't connect to https://api.example.com/x?key=${MASK}`);
    expect(mask('proxy user:pw@localhost failed')).not.toContain('pw');
  });

  it("isn't what plain text, ids and numbers look like", () => {
    for (const text of [
      'It answered 200. The answer was the same as with credentials.',
      '9b2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f',
      'Cache-Control: public, max-age=31536000, stale-while-revalidate=60',
      'Access-Control-Allow-Origin: *, Access-Control-Allow-Credentials: true',
      'nginx/1.18.0 (Ubuntu), PHP/8.1.2-1ubuntu2.14',
      '2026-12-30T10:15:00.000Z, 1735500000000',
      'order 1234567890123 of 42',
    ]) {
      expect(maskText(text, [])).toBe(text);
    }
  });

  it("leaves the rules' own words alone", () => {
    for (const text of [...Object.values(SECURITY_RULES), ...Object.values(SECURITY_ADVICE)]) {
      expect(maskText(text, [])).toBe(text);
    }
  });

  it('leaves an address in what the user wrote', () => {
    expect(maskText('ask ana@example.com', [], { emails: false })).toBe('ask ana@example.com');
  });

  it('takes out what changes how a text reads', () => {
    expect(maskText('a\u202Eb\u0000c\u2066d\u{E0041}e\r\nf\tg', [])).toBe('abcde\nf\tg');
  });
});

describe('a name', () => {
  it('is kept when it can only be a name', () => {
    for (const name of ['email', 'user_id', 'X-Request-Id', 'filter[status]', '$ref', '__proto__', 'constructor']) {
      expect(maskName(name, [])).toBe(name);
    }
    expect(maskName('filter%5Bstatus%5D', [])).toBe('filter[status]');
  });

  it("is masked when it's someone's data", () => {
    for (const name of ['ana@example.com', 'ana%40example.com', '42', '', 'a b', '9b2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f', 'ab2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f', 'eyJhbGciOiJ', PAYMENT_KEY, 'a'.repeat(65), PLAIN, base64(PLAIN)]) {
      expect(maskName(name, [PLAIN])).toBe('(name)');
    }
    expect(maskName('pin', ['pin'])).toBe('(name)');
  });

  it('says whether it holds a secret', () => {
    for (const name of ['password', 'sessionToken', 'csrfToken', 'otp', 'iban', 'cvv', 'client_secret', 'X-Auth-Token', 'accesstoken']) {
      expect([name, holdsSecret(name, 'x')]).toEqual([name, true]);
    }
    for (const name of ['name', 'status', 'token_type', 'author', 'keyboard', 'currencyCode', 'sortKey']) {
      expect([name, holdsSecret(name, 'usd')]).toEqual([name, false]);
    }
    expect(holdsSecret('api_key', 'a1b2c3d4e5')).toBe(true);
    expect(SECRET_PARAM.test('password')).toBe(true);
  });
});

describe('a URL', () => {
  it('keeps its origin, its path and the names in its query', () => {
    expect(maskUrl('https://user:pw@api.example.com:8443/v1/orders/42?page=2&filter[a]=b&empty=#top', [])).toBe(`https://api.example.com:8443/v1/orders/42?page=${MASK}&filter[a]=${MASK}&empty=`);
    expect(maskUrl('https://api.example.com/orders/9b2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f', [])).toBe('https://api.example.com/orders/9b2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f');
    expect(maskUrl('{{ _.base_url }}/orders/{{ _.id }}?x=1', [])).toBe(`{{ _.base_url }}/orders/{{ _.id }}?x=${MASK}`);
    expect(maskUrl('http://[::1]:3000/a', [])).toBe('http://[::1]:3000/a');
    expect(maskUrl('/just/a/path?q=1', [])).toBe(`/just/a/path?q=${MASK}`);
  });

  it('masks whole the parts of its path that hold a secret, in any form', () => {
    for (const [, write] of FORMS) {
      const written = write(PLAIN);
      const masked = maskUrl(`https://api.example.com/reset/${written.includes('/') ? encodeURIComponent(written) : written}/done`, [PLAIN]);
      expect(masked).toBe(`https://api.example.com/reset/${MASK}/done`);
    }
    for (const segment of ['ana@example.com', 'ana%40example.com', jwt({ a: 1 }), PAYMENT_KEY, '4111111111111111']) {
      expect(maskUrl(`https://api.example.com/u/${segment}/x`, [])).toBe(`https://api.example.com/u/${MASK}/x`);
    }
    expect(maskUrl(`https://api.example.com/pin/${SHORT}`, [SHORT])).toBe(`https://api.example.com/pin/${MASK}`);
  });

  it('masks values beside the path, without a name, and names that are values', () => {
    expect(maskUrl('https://a.example.com/x;jsessionid=abc/y', [])).toBe(`https://a.example.com/x;jsessionid=${MASK}/y`);
    expect(maskUrl('https://a.example.com/x?eyJhbGciOiJIUzI1NiJ9', [])).toBe(`https://a.example.com/x?${MASK}`);
    expect(maskUrl('https://a.example.com/x?debug', [])).toBe('https://a.example.com/x?debug');
    expect(maskUrl('https://a.example.com/x?ana@example.com=1&a=1&a=2', [])).toBe(`https://a.example.com/x?(name)=${MASK}&a=${MASK}&a=${MASK}`);
  });

  it("masks a user name and password however it's written", () => {
    for (const url of [
      'https://user:hunter2@api.example.com/x', 'user:hunter2@api.example.com/x', 'https:/user:hunter2@api.example.com/x', 'https:\\\\user:hunter2@api.example.com/x',
      'https:user:hunter2@api.example.com/x', 'https://us%65r:hunter2@api.example.com/x', 'https://a@user:hunter2@api.example.com/x', 'https://user:hun/hunter2@api.example.com/x', 'https://user:hunter2',
    ]) {
      expect([url, maskUrl(url, [])]).not.toEqual([url, expect.stringContaining('hunter2')]);
      expect(maskText(`Failed: ${url} refused`, [])).not.toContain('hunter2');
    }
  });

  it('keeps of an unknown one only what is plainly a word or a number', () => {
    expect(maskUrl('https://api.example.com/v1/order-lines/42/hunter2/S3cretpass?debug&page=2', null)).toBe(`https://api.example.com/v1/order-lines/42/${MASK}/${MASK}?${MASK}`);
  });

  it('gives its place, for telling two apart', () => {
    expect(maskPlace('https://u:p@API.example.com/a/b?c=d#e', [])).toEqual({ origin: 'https://API.example.com', path: '/a/b' });
    expect(maskPlace('https://api.example.com', [])).toEqual({ origin: 'https://api.example.com', path: '/' });
  });
});

describe('an exchange', () => {
  const places: [string, (secret: string) => Partial<SentExchange>][] = [
    ['its user name and password', secret => ({ url: `https://ana:${encodeURIComponent(secret)}@api.example.com/x` })],
    ['a query value', secret => ({ url: `https://api.example.com/x?a=${encodeURIComponent(secret)}&a=2` })],
    ['a query name', secret => ({ url: `https://api.example.com/x?${encodeURIComponent(secret)}=1` })],
    ['the fragment', secret => ({ url: `https://api.example.com/x#${secret}` })],
    ['the path', secret => ({ url: `https://api.example.com/x/${encodeURIComponent(secret)}` })],
    ...['authorization', 'cookie', 'x-api-key', 'x-tenant-secret', 'x-anything', 'referer', 'user-agent', 'accept', 'origin', 'host'].map((name): [string, (secret: string) => Partial<SentExchange>] => [`the ${name} header`, secret => ({ sent: new Map([[name, secret]]) })]),
    ['a referer', secret => ({ sent: new Map([['referer', `https://a.example.com/?t=${secret}`]]) })],
    ...['Set-Cookie', 'Location', 'WWW-Authenticate', 'Content-Type', 'Server', 'X-Other', 'Access-Control-Allow-Origin', 'Retry-After'].map((name): [string, (secret: string) => Partial<SentExchange>] => [`the answer's ${name}`, secret => ({ headers: [{ name, value: secret }] })]),
    ['a cookie it gives', secret => ({ headers: [{ name: 'Set-Cookie', value: `sid=${secret}; Path=/; HttpOnly` }] })],
    ['a quoted cookie with a ; in it', secret => ({ headers: [{ name: 'Set-Cookie', value: `sid="a;${secret};Secure=${secret}"; HttpOnly` }] })],
    ["a cookie's name", secret => ({ headers: [{ name: 'Set-Cookie', value: `${secret}=1` }] })],
    ['where it sends the caller', secret => ({ headers: [{ name: 'Location', value: `https://u:${encodeURIComponent(secret)}@a.example.com/x?t=${secret}#${secret}` }] })],
    ['a challenge', secret => ({ headers: [{ name: 'WWW-Authenticate', value: `Bearer realm="${secret}"` }] })],
    ["a header's name", secret => ({ headers: [{ name: secret, value: 'x' }] })],
    ['a value in JSON', secret => ({ body: JSON.stringify({ a: { b: [{ c: secret }] } }) })],
    ['a name in JSON', secret => ({ body: JSON.stringify({ a: { [secret]: 1 } }) })],
    ['a top-level text', secret => ({ body: JSON.stringify(secret) })],
    ['HTML', secret => ({ headers: [{ name: 'Content-Type', value: 'text/html' }], body: `<p>${secret}</p>` })],
    ['JSON cut in the middle of it', secret => ({ body: `{"token": "${secret.slice(0, -2)}` })],
    ['an error', secret => ({ statusCode: 0, error: `Couldn't connect to https://u:${encodeURIComponent(secret)}@a.example.com` })],
    ['the method', secret => ({ method: secret })],
  ];
  const known: [string, (secret: string) => KnownSecrets][] = [['known', secret => [secret]], ['not known', () => null]];

  for (const [when, secretsOf] of known) {
    for (const [place, patch] of places) {
      it(`has no secret from ${place}, ${when}`, () => {
        // (one made of words can't be told from a name when nobody knows it)
        const isName = when === 'not known' && ['the path', "a header's name"].includes(place);
        for (const secret of [CANARY, ...(isName ? [] : [PLAIN]), 'S3cretpass-w1th-digits', jwt({ sub: 'ana', sid: 'one' })]) {
          for (const [, write] of [FORMS[0], FORMS[2], FORMS[10]]) {
            const masked = maskExchange(exchange(patch(write(secret))), secretsOf(secret));
            for (const piece of PIECES(secret)) {
              expect(readable(JSON.stringify(masked))).not.toContain(piece);
            }
          }
        }
      });
    }
  }

  it('knows the secrets it was sent with, and those it was given, though nobody said', () => {
    const token = 'opaque-token-of-ana';
    const sent = exchange({
      url: 'https://api.example.com/x?api_key=querysecret',
      sent: new Map([['authorization', `Bearer ${token}`], ['accept', 'application/json']]),
      headers: [{ name: 'Set-Cookie', value: 'sid=brandnewsession; HttpOnly' }, { name: 'X-Powered-By', value: `Shop (${token})` }],
      body: JSON.stringify({ login: { access_token: 'freshly-made', type: 'bearer' }, 'freshly-made': 1, brandnewsession: 2 }),
    });
    expect(secretsIn(sent)).toEqual(expect.arrayContaining([`Bearer ${token}`, 'querysecret', 'brandnewsession', 'freshly-made']));
    const masked = maskExchange(sent, []);
    expect(masked.headers[1].value).toBe(`Shop (${MASK})`);
    expect(masked.body).toContain('"access_token": "string"');
    expect(masked.body).not.toContain('freshly');
    expect(masked.body).not.toContain('brandnew');
    expect(masked.sent).toEqual([{ name: 'authorization', value: MASK }, { name: 'accept', value: 'application/json' }]);
  });

  it('keeps of the answer what a finding needs', () => {
    const { headers, statusCode, method } = maskExchange(exchange({
      method: 'get',
      headers: [
        { name: 'Set-Cookie', value: 'sid=abc; Path=/x; SameSite=Lax; HttpOnly; Whatever=1' },
        { name: 'Location', value: 'https://login.example.com/start?next=/x' },
        { name: 'WWW-Authenticate', value: 'Bearer realm="shop"' },
        { name: 'Access-Control-Allow-Origin', value: 'https://insomnium-security-test.example' },
        { name: 'X-RateLimit-Remaining', value: '9' },
        { name: 'X-Internal', value: 'anything' },
      ],
    }), []);
    expect({ statusCode, method }).toEqual({ statusCode: 200, method: 'GET' });
    expect(headers.map(({ value }) => value)).toEqual([`sid=${MASK}; Path; SameSite=Lax; HttpOnly`, 'https://login.example.com/start', 'Bearer', 'https://insomnium-security-test.example', '9', MASK]);
  });

  it('gives JSON as its names and types', () => {
    const { body } = maskExchange(exchange({ body: JSON.stringify({ id: 7, name: 'Ana', tags: ['a', 'b', 'c'], none: null, empty: [], ok: true, lines: [{ sku: 'x' }] }) }), []);
    expect(JSON.parse(body)).toEqual({ id: 'number', name: 'string', tags: ['string', '… 2 more'], none: 'null', empty: [], ok: 'boolean', lines: [{ sku: 'string' }] });
  });

  it('manages odd JSON', () => {
    const shape = (body: string) => maskExchange(exchange({ body }), []).body;
    expect(shape('"text"')).toBe('"string"');
    expect(shape('12345678901234567890')).toBe('"number"');
    expect(shape('null')).toBe('"null"');
    expect(shape('{"__proto__": {"constructor": 1}}')).toContain('"__proto__"');
    expect(shape('{"a": 1, "a": "b"}')).toContain('"a": "string"');
    expect(shape(`${'['.repeat(10000)}${']'.repeat(10000)}`).length).toBeLessThan(500);
    expect(shape(JSON.stringify(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`n${i}`, i]))))).toContain('"…": "350 more"');
    // a record for each person: one shows what they hold
    expect(JSON.parse(shape(JSON.stringify({ 'ana@example.com': { age: 1 }, 'ben@example.com': { age: 2 } })))).toEqual({ '(name)': { age: 'number' }, '…': '1 more' });
  });

  it('gives anything else as its type and size', () => {
    const shape = (type: string, body: string) => maskExchange(exchange({ headers: [{ name: 'Content-Type', value: type }], body }), []).body;
    expect(shape('text/html; charset=utf-8', '<p>hi</p>')).toBe('(text/html, 9 bytes)');
    expect(shape('application/json', '<p>hi</p>')).toBe('(application/json, 9 bytes)');
    expect(shape('text/plain', '42')).toBe('(text/plain, 2 bytes)');
    expect(shape('', 'x'.repeat(256 * 1024))).toBe('(no content type, 256 KB or more)');
    expect(shape('application/json', '')).toBe('');
  });

  it('keeps little when its secrets are not known', () => {
    expect(maskExchange(exchange({ sent: new Map([['accept', 'a/b']]), body: '{"email": 1}' }), null)).toEqual({
      method: 'GET', url: 'https://api.example.com/orders/42', statusCode: 200, sent: [{ name: 'accept', value: MASK }], headers: [{ name: 'Content-Type', value: MASK }], body: '(application/json, 12 bytes)', error: '',
    });
  });

  it('masks a one-time path it sends the caller to, wherever that comes back', () => {
    const at = (value: string, url?: string) => {
      const { headers, error } = maskExchange(exchange({ ...(url ? { url } : {}), headers: [{ name: 'Location', value }], error: `Redirected to ${value}` }), []);
      expect(error).toBe(`Redirected to ${headers[0].value}`);
      return headers[0].value;
    };
    for (const secret of ['Fh3kdP9sLq2Wz8R', 'x7Kp2Qm9', 'h8fkq2mzrw4t', 'kJfhQzRtWbNx', 'Fh3kdP9s-Lq2Wz8R', '%46h3kdP9sLq2Wz8R']) {
      expect(at(`/magic/${secret}`)).toBe(`/magic/${MASK}`);
      expect(at(`https://a.example.com/magic/${secret}/start`)).toBe(`https://a.example.com/magic/${MASK}/start`);
    }
    for (const path of ['/orders/482913', '/u/550e8400-e29b-41d4-a716-446655440000', '/u/9b2f7c1e-8d3a-4b5c-9e6f-0a1b2c3d4e5f', '/v1beta12/iphone15pro', '/order-2024-17/getUser2Info', '/2026-12-30T10/20260101T120000Z', '/account/security-settings']) {
      expect(at(path)).toBe(path);
    }
    for (const path of ['/reset/', '/verify-email/', '/account/otp/', '/invite/7/', '/confirmEmail/']) {
      expect(at(`${path}482913`)).toBe(`${path}${MASK}`);
    }
    expect(at('https://a.example.com/reset/4711')).toBe(`https://a.example.com/reset/${MASK}`);
    expect(at('/orders/482913/confirm')).toBe('/orders/482913/confirm');
    // the request's own is in its address, which has to stay the same place
    expect(at('/orders/AB12CD34/', 'https://api.example.com/orders/AB12CD34')).toBe('/orders/AB12CD34/');
    // and a host isn't part of the path
    expect(at('https://a1b2c3d4e5.example.com/x')).toBe('https://a1b2c3d4e5.example.com/x');
  });

  it("doesn't change what it's given, and gives the same each time", () => {
    const given = exchange({ sent: new Map([['authorization', PLAIN]]), headers: [{ name: 'Set-Cookie', value: `a=${PLAIN}` }] });
    const before = JSON.stringify([given, [...given.sent!]]);
    expect(maskExchange(given, [PLAIN])).toEqual(maskExchange(given, [PLAIN]));
    expect(JSON.stringify([given, [...given.sent!]])).toBe(before);
  });
});

describe('a hostile text', () => {
  for (const [name, piece] of [['token starts', 'eyJ'], ['digits', '4'], ['at signs', 'a@'], ['equals signs', 'token='], ['names', 'password-'], ['schemes', 'a.'], ['escapes', '%41'], ['key starts', '-----BEGIN '], ['colons', 'a:'], ['URLs', 'https://a@']]) {
    it(`of 1 MB of ${name} takes no time`, () => {
      const text = piece.repeat(Math.ceil(1024 * 1024 / piece.length));
      const secrets = ['a-known-secret-of-some-length', 'short-one'];
      maskText('warm', secrets);
      const began = performance.now();
      maskText(text, secrets);
      maskExchange(exchange({ body: JSON.stringify({ [text]: text }) }), secrets);
      // (a second on a busy machine; what's quadratic takes minutes)
      expect(performance.now() - began).toBeLessThan(1000);
    });
  }

  // each where it's looked at another way: as a secret itself, an address, a
  // name, a header, and beside thousands of known secrets
  const RUNS = ['eyJ', 'eyJ.', 'eyJa.eyJa.', 'x.eyJ', 'a:', ':', '::]', 'a@', '@a.', 'a.', 'a/', '/', ';a', '=', "='", '="', 'token=', ' token= ', 'a=;', '%25', '%', '&#65;', '\\u0041', '4 ', '4111 1111 1111 1111 ', 'a1', 'A1b2/', 'Bearer ', 'Bearer abcdefg1 ', 'cookie: ', 'cookie: a\n', 'https://a ', 'https://a@b?', '"', '\u200b', ' ', '\n', '•••'];
  const many = Array.from({ length: 20000 }, (_, index) => `s${index}-of-20k`);
  const slow = (work: (text: string, piece: string) => unknown) => {
    work('warm', 'warm');
    return RUNS.flatMap(piece => {
      const text = piece.repeat(Math.ceil(64 * 1024 / piece.length));
      const began = performance.now();
      work(text, piece);
      const took = performance.now() - began;
      return took > 1000 ? [`${JSON.stringify(piece)}: ${Math.round(took)} ms`] : [];
    });
  };
  const known = ['a-known-secret-of-some-length', 'short-one'];
  it.each<[string, (text: string, piece: string) => unknown]>([
    ['a text', text => maskText(text, known)],
    ['a text that ends otherwise', text => maskText(`${text}!]`, known)],
    ['a secret', text => maskText('some text', [text])],
    ['a secret in an answer', (text, piece) => maskExchange(exchange({ body: JSON.stringify({ a_token: text, b_token: `eyK${text}`, c_token: `${piece}x${text}` }) }), known)],
    ['an address', text => maskUrl(`https://${text}`, known)],
    ['a path and a query', text => maskUrl(`https://a.example.com/${text}?${text}&${text}`, known)],
    ['a name', text => maskName(text, known)],
    ['headers', text => maskExchange(exchange({ headers: ['Set-Cookie', 'Location', 'Server', 'WWW-Authenticate', text].map(name => ({ name, value: text })), error: text }), known)],
    ['a text beside thousands of secrets', text => maskText(text, many)],
  ])('takes no time as %s', (_, work) => {
    expect(slow(work)).toEqual([]);
  });
});
