/*
* @jest-environment node
*/
import { describe, expect, it } from '@jest/globals';

import { convert } from './convert';
import { type LeftOut, shownName } from './left-out';

const leftOutOf = async (file: unknown) => (await convert(typeof file === 'string' ? file : JSON.stringify(file))).notImported;
const kindsOf = (items: LeftOut[]) => items.map(({ what, name }) => name === undefined ? [what] : [what, name]);

const v5 = (file: object) => ({ type: 'collection.insomnia.rest/5.0', name: 'Shop', ...file });
const postman = (file: object) => ({ info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [], ...file });

describe('the name in a report', () => {
  it('is text of a sensible length, whatever the file has', () => {
    expect(shownName({ toString: () => 'x' })).toBe('');
    expect(shownName(['x'])).toBe('');
    expect(shownName(7)).toBe('7');
    expect(shownName('a\n\u202eb')).toBe('a b');
    expect(shownName('x'.repeat(100_000)).length).toBeLessThan(100);
  });

  it("has no query string, hash or user name of a URL's", () => {
    expect(shownName('https://kim:pw@example.com/a?key=s3cret#token')).toBe('https://example.com/a');
    expect(shownName('{{ _.base }}/a?key=s3cret')).toBe('{{ _.base }}/a');
  });

  it.each([
    ['example.com/cb#access_token=SECRET', 'example.com/cb'],
    ['kim:SECRET@example.com/x', 'example.com/x'],
    ['kim:SEC@RET/@example.com/x', 'example.com/x'],
    ['kim:SEC?RET@example.com/x', 'example.com/x'],
    ['kim:SEC?RET@example.com/x?SECRET MORE', 'example.com/x'],
    ['https://kim:SEC?RET@example.com/x', 'https://'],
    ['https://SECRET@example.com', 'https://example.com'],
    ['example.com/x?SECRET', 'example.com/x'],
    ['localhost:3000?SECRET', 'localhost:3000'],
    ['{{ _.base }}?SECRET', '{{ _.base }}'],
    ['https://h/?a=SECRET MORE', 'https://h/'],
    ['https://h/a?u=b:c@SECRET', 'https://h/a'],
    ['exam\u200bple.com/x\u2063?SEC\u00adRET', 'example.com/x'],
    [`kim:${'S'.repeat(5000)}@example.com`, 'example.com'],
  ])('leaves the secret out of %j', (name, shown) => {
    expect(shownName(name)).toBe(shown);
  });

  it.each(['Is it up? Ask', 'Is it up?', 'Order #5', 'C# client', 'Up/down?', 'Uses node.js?', 'Mail kim@example.com', 'http://localhost:3000/@me/a', 'Sign in: step 2'])('keeps %j whole', name => {
    expect(shownName(name)).toBe(name);
  });

  it('is found at once, however long', () => {
    const began = Date.now();
    ['a', 'a:', '@', '/', '?', '\u200b', ' a'].forEach(text => shownName(text.repeat(200_000)));
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

describe('what an import leaves out', () => {
  it('Insomnia v4: what only its folders have', async () => {
    expect(kindsOf(await leftOutOf({
      _type: 'export', __export_format: 4, resources: [
        null,
        { _id: 'wrk_1', _type: 'workspace', name: 'Shop' },
        { _id: 'fld_1', _type: 'request_group', name: 'Admin', authentication: { type: 'bearer', token: 's3cret' }, headers: [{ name: 'X', value: 's3cret' }] },
      ],
    }))).toEqual([['Auth', 'Admin'], ['Folder header', 'Admin']]);
  });

  it('Insomnia v5: scripts that do not run, secrets, and an auth once for its folder', async () => {
    expect(kindsOf(await leftOutOf(v5({
      certificates: [{ path: '/home/kim/ca.pem', disabled: false }],
      environments: { name: 'Base', data: { key: 's3cret', __insomnia_vault: { pin: 's3cret' } }, confidentialKeys: ['key'] },
      collection: [
        null,
        { name: 'Admin', authentication: { type: 'later', token: 's3cret' }, children: [{ name: 'a', method: 'GET', url: 'x' }, { name: 'b', method: 'GET', url: 'x' }] },
        { name: 'call', url: 'grpc.example.com', reflectionApi: { enabled: false }, protoFileId: 'pf_1', scripts: { preRequest: 's3cret()' } },
        { name: 'feed', url: 'wss://example.com', scripts: { afterResponse: 's3cret()' } },
      ],
    })))).toEqual([
      ['Secret variable', 'pin'], ['Secret variable', 'key'], ['CA certificate', 'Shop'], ['Item of an unknown kind'], ['Auth', 'Admin'],
      ['Pre-request script', 'call'], ['Proto file', 'call'], ['After-response script', 'feed'],
    ]);
  });

  it('Postman: scripts that were off, auths, certificates and variables', async () => {
    const found = await leftOutOf(postman({
      auth: { type: 'noauth' },
      variable: [{ key: 'old', value: 's3cret', disabled: true }, { key: 'base', value: 'x' }],
      item: [
        null,
        {
          name: 'Sign in',
          event: [{ listen: 'test', disabled: true, script: { exec: ['s3cret()'] } }, { listen: 'prerequest', script: { exec: ['runs()'] } }],
          protocolProfileBehavior: { strictSSL: false },
          request: { method: 'GET', url: 'https://example.com', auth: { type: 'asap', asap: [{ key: 'privateKey', value: 's3cret' }] }, certificate: { name: 'c' }, proxy: { host: 'h' } },
        },
      ],
    }));
    expect(kindsOf(found)).toEqual([
      ['Variable', 'old'], ['Item of an unknown kind'], ['Auth', 'Sign in'], ['Client certificate', 'Sign in'], ['Proxy', 'Sign in'], ['Request setting', 'Sign in'], ['Test script', 'Sign in'],
    ]);
    expect(JSON.stringify(found)).not.toContain('s3cret');
    expect(kindsOf(await leftOutOf({ _postman_variable_scope: 'environment', name: 'Dev', values: [{ key: 'a', value: 's3cret', enabled: false }] }))).toEqual([['Variable', 'a']]);
  });

  it('Postman: a Hawk or NTLM auth only when it has what the app has not', async () => {
    const requestWith = async (type: string, values: Record<string, unknown>) => {
      const { data, notImported } = await convert(JSON.stringify(postman({
        item: [{ name: 'a', request: { method: 'GET', url: 'x', auth: { type, [type]: Object.entries(values).map(([key, value]) => ({ key, value })) } } }],
      })));
      return { authentication: data.resources.find(({ _type }) => _type === 'request')?.authentication, left: kindsOf(notImported) };
    };
    const hawk = { authId: 'i', authKey: 'k', algorithm: 'sha1', extraData: 'e', includePayloadHash: true, nonce: '', timestamp: '', app: '', delegation: '', user: '' };
    expect(await requestWith('hawk', hawk)).toEqual({ authentication: [{ type: 'hawk', disabled: false, id: 'i', key: 'k', algorithm: 'sha1', ext: 'e', validatePayload: true }], left: [] });
    expect(await requestWith('hawk', { ...hawk, app: 'x' })).toEqual({ authentication: [], left: [['Auth', 'a']] });
    expect(await requestWith('ntlm', { username: 'u', password: 'p', domain: 'CORP', workstation: '' })).toEqual({ authentication: [{ type: 'ntlm', disabled: false, username: 'CORP\\u', password: 'p' }], left: [] });
    expect(await requestWith('ntlm', { username: 'u', password: 'p', workstation: 'PC' })).toEqual({ authentication: [], left: [['Auth', 'a']] });
  });

  it('Postman: what an OAuth sign-in has beside the usual, by name only', async () => {
    const importOne = async (auth: object, file: object = {}) => {
      const { data, notImported } = await convert(JSON.stringify(postman({ item: [{ name: 'a', request: { method: 'GET', url: 'x', auth } }], ...file })));
      return { authentication: [data.resources.find(({ _type }) => _type === 'request')?.authentication].flat()[0], left: notImported };
    };
    const list = (values: object) => Object.entries(values).map(([key, value]) => ({ key, value }));
    const oauth1 = { callback: 'https://cb', privateKey: 'pk', verifier: 'v' };
    expect((await importOne({ type: 'oauth1', oauth1: list(oauth1) })).authentication).toMatchObject(oauth1);
    expect((await importOne({ type: 'oauth1', oauth1 }, { info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' } })).authentication).toMatchObject(oauth1);

    const code = await importOne({
      type: 'oauth2', oauth2: list({
        grant_type: 'authorization_code', addTokenTo: 'queryParams',
        authRequestParams: [{ key: 'audience', value: 'api', enabled: true }, { key: 'prompt', value: 's3cret', enabled: true }, { key: 'off', value: 's3cret', enabled: false }],
        tokenRequestParams: [{ key: 'audience', value: 'api', send_as: 'request_body' }, { key: 'resource', value: 'https://r' }, { key: 'tenant', value: 's3cret' }],
      }),
    });
    expect(code.authentication).toMatchObject({ audience: 'api', resource: 'https://r' });
    expect(kindsOf(code.left)).toEqual([['OAuth 2 parameter', 'prompt'], ['OAuth 2 parameter', 'tenant'], ['Auth', 'a']]);
    expect(JSON.stringify(code.left)).not.toContain('s3cret');

    // a password sign-in sends no resource, and has no page to send others to
    const password = await importOne({ type: 'oauth2', oauth2: list({ grant_type: 'password_credentials', addTokenTo: 'header', authRequestParams: [{ key: 'prompt', value: 'x' }], tokenRequestParams: [{ key: 'resource', value: 'r' }] }) });
    expect(password.authentication).not.toHaveProperty('resource');
    expect(kindsOf(password.left)).toEqual([['OAuth 2 parameter', 'resource']]);
  });

  it('Postman: the settings that the app has too come in', async () => {
    const settingsOf = async (protocolProfileBehavior: object) => {
      const { data, notImported } = await convert(JSON.stringify(postman({ item: [{ name: 'a', protocolProfileBehavior, request: { method: 'GET', url: 'x' } }] })));
      expect(notImported).toEqual([]);
      return Object.fromEntries(Object.entries(data.resources.find(({ _type }) => _type === 'request') || {}).filter(([key]) => key.startsWith('setting')));
    };
    expect(await settingsOf({ disableCookies: true, disableUrlEncoding: true })).toEqual({ settingSendCookies: false, settingStoreCookies: false, settingEncodeUrl: false });
    expect(await settingsOf({ disableCookies: false, disableUrlEncoding: false })).toEqual({});
  });

  it("Bruno: the proxy as either version says it, and an OAuth 2 sign-in's extras", async () => {
    const bruno = (proxy: object, items: object[] = []) => ({ name: 'Shop', version: '1', items, brunoConfig: { proxy } });
    expect(kindsOf(await leftOutOf(bruno({ enabled: true })))).toEqual([['Proxy', 'Shop']]);
    expect(kindsOf(await leftOutOf(bruno({ inherit: false, config: { hostname: 'h' } })))).toEqual([['Proxy', 'Shop']]);
    expect(await leftOutOf(bruno({ inherit: false, disabled: true }))).toEqual([]);
    expect(await leftOutOf(bruno({ inherit: true }))).toEqual([]);
    const found = await leftOutOf(bruno({}, [{
      type: 'http-request', name: 'a', request: {
        url: 'x', method: 'GET', auth: {
          mode: 'oauth2', oauth2: {
            grantType: 'client_credentials', tokenPlacement: 'url',
            additionalParameters: { token: [{ name: 'tenant', value: 's3cret', enabled: true }, { name: 'off', value: 's3cret', enabled: false }], refresh: [{ name: 'tenant', value: 's3cret', enabled: true }] },
          },
        },
      },
    }]));
    expect(kindsOf(found)).toEqual([['OAuth 2 parameter', 'tenant'], ['Auth', 'a']]);
    expect(JSON.stringify(found)).not.toContain('s3cret');
  });

  it('Bruno: scripts, checks, auths, and requests of other kinds', async () => {
    expect(kindsOf(await leftOutOf({
      name: 'Shop', version: '1',
      environments: [{ name: 'Dev', variables: [{ name: 'key', value: '', secret: true, enabled: true }] }],
      items: [
        {
          type: 'http-request', name: 'Sign in', request: {
            url: 'x', method: 'GET', auth: { mode: 'wsse', wsse: { password: 's3cret' } }, script: { req: 'a()', res: 'b()' }, tests: 'c()',
            vars: { res: [{ name: 'token', value: 'res.body.token', enabled: true }] },
            assertions: [{ name: 'res.status', value: 'eq 200' }, { name: 'res.body', value: 'isJson' }],
          },
        },
        { type: 'grpc-request', name: 'Call' }, { type: 'ws-request', name: 'Feed' }, { type: 'constructor', name: 'Odd' },
      ],
    }))).toEqual([
      ['Secret variable', 'key'], ['Pre-request script', 'Sign in'], ['Post-response script', 'Sign in'], ['Test script', 'Sign in'], ['Post-response variable', 'token'],
      ['Assertion', 'Sign in'], ['Auth', 'Sign in'], ['gRPC request', 'Call'], ['WebSocket request', 'Feed'], ['Item of an unknown kind', 'Odd'],
    ]);
  });

  it('Hoppscotch: scripts, auths, files and what a later version has', async () => {
    const request = (fields: object) => ({
      v: 1, name: 'Upload', method: 'POST', endpoint: 'x', headers: [], params: [], auth: { authType: 'none', authActive: true }, body: { contentType: null, body: null }, preRequestScript: '', testScript: '', ...fields,
    });
    expect(kindsOf(await leftOutOf({
      v: 2, name: 'Shop', headers: [], auth: { authType: 'none', authActive: true }, folders: [], requests: [
        request({
          auth: { authType: 'digest', authActive: true }, preRequestScript: 'export {};\n', testScript: 'pw.test()',
          body: { contentType: 'multipart/form-data', body: [{ key: 'pic', active: true, isFile: true, value: [] }] }, requestVariables: [{ key: 'id', value: 's3cret', active: true }], responses: { OK: {} },
        }),
      ],
    }))).toEqual([['Auth', 'Upload'], ['Test script', 'Upload'], ['File to upload', 'Upload'], ['Request variable', 'id'], ['Response example', 'OK']]);
  });

  it('cURL: options, auths and the values of shell variables', async () => {
    const found = await leftOutOf('curl -k -sx http://kim:s3cret@proxy --negotiate -u kim:s3cret -b jar.txt -H "Authorization: Bearer $TOKEN" https://example.com');
    expect(kindsOf(found)).toEqual([['Shell variable', 'TOKEN'], ['cURL option', '--insecure'], ['cURL option', '--proxy'], ['Auth', '--negotiate'], ['Cookie file']]);
    expect(JSON.stringify(found)).not.toContain('s3cret');
    expect(await leftOutOf('curl -sSL --compressed --anyauth https://example.com')).toEqual([]);
  });

  it('cURL: an empty proxy is none, and the last one given counts', async () => {
    expect(await leftOutOf('curl --proxy "" https://example.com')).toEqual([]);
    expect(await leftOutOf('curl -x http://p --proxy "" https://example.com')).toEqual([]);
    expect(kindsOf(await leftOutOf('curl --proxy "" -x http://p https://example.com'))).toEqual([['cURL option', '--proxy']]);
  });

  it.each([
    ['curl https://example.com -d "a${"', 'a${'],
    ['curl https://example.com -d "a${}b"', 'a${}b'],
    ['curl https://example.com -d a${', 'a${'],
    ['curl https://example.com -d a${}b', 'a${}b'],
    ["curl https://example.com -d 'a${'", 'a${'],
    ['curl https://example.com -d "a\\${b"', 'a${b'],
    ['curl https://example.com -d "a${B}c"', 'ac'],
  ])('cURL: %s is read, not a mistake', async (command, text) => {
    const { data } = await convert(command);
    expect(JSON.stringify(data.resources.find(({ _type }) => _type === 'request')?.body)).toContain(JSON.stringify(text).slice(1, -1));
  });

  it("cURL: a shell variable's name is shown without the value beside it", async () => {
    expect(kindsOf(await leftOutOf('curl https://example.com -H "X-Key: ${KEY:-s3cret}"'))).toEqual([['Shell variable', 'KEY']]);
  });

  it("cURL: a URL's own text is never taken for one of its variables", async () => {
    const { data } = await convert("curl 'https://example.com/insomniumtag0x/{{ id }}?a=insomniumt%61g0x&b={{ key }}'");
    expect(data.resources.find(({ _type }) => _type === 'request')).toMatchObject({
      url: 'https://example.com/insomniumtag0x/{{ id }}',
      parameters: [{ name: 'a', value: 'insomniumtag0x' }, { name: 'b', value: '{{ key }}' }],
    });
  });

  it('HAR: WebSocket connections, without their query string', async () => {
    expect(kindsOf(await leftOutOf({ log: { entries: [{ request: { method: 'GET', url: 'wss://example.com/ws?key=s3cret' } }] } }))).toEqual([['WebSocket connection', 'wss://example.com/ws']]);
  });

  it('OpenAPI: sign-ins its requests use and have not, once each, and paths in other files', async () => {
    const paths = { '/a': { get: { responses: {} }, post: { responses: {} } }, '/b': { $ref: './b.yaml' } };
    expect(kindsOf(await leftOutOf({
      openapi: '3.0.0', info: { title: 'Shop', version: '1' }, paths, security: [{ sso: [], key: [] }],
      components: { securitySchemes: { sso: { type: 'openIdConnect', openIdConnectUrl: 'https://x' }, key: { type: 'apiKey', in: 'header', name: 'X' }, unused: { type: 'mutualTLS' } } },
    }))).toEqual([['Path', '/b'], ['Auth', 'sso']]);
    expect(kindsOf(await leftOutOf({ swagger: '2.0', info: { title: 'Shop', version: '1' }, paths }))).toEqual([['Path', '/b']]);
  });

  it('OpenAPI: a sign-in only when none of the others of its request came in', async () => {
    const signIns = async (security: object[]) => kindsOf(await leftOutOf({
      openapi: '3.0.0', info: { title: 'Shop', version: '1' }, paths: { '/a': { get: { security, responses: {} } } },
      components: { securitySchemes: { sso: { type: 'openIdConnect', openIdConnectUrl: 'https://x' }, tls: { type: 'mutualTLS' }, key: { type: 'apiKey', in: 'header', name: 'X' } } },
    }));
    expect(await signIns([{ sso: [] }, { key: [] }])).toEqual([]);
    expect(await signIns([{ sso: [] }, {}])).toEqual([]);
    expect(await signIns([{ sso: [] }, { key: [], tls: [] }])).toEqual([['Auth', 'sso'], ['Auth', 'tls']]);
  });

  it("OpenAPI: what another file has, and what this one should have and doesn't, each with its own reason", async () => {
    const gone = { $ref: '#/components/schemas/Gone' };
    const elsewhere = { $ref: '#/components/schemas/User' };
    const body = (schema: object) => ({ requestBody: { content: { 'application/json': { schema } } }, responses: {} });
    const found = await leftOutOf({
      openapi: '3.0.0', info: { title: 'Shop', version: '1' },
      components: { schemas: { User: { $ref: './user.yaml' }, Loop: { $ref: '#/components/schemas/Loop' } } },
      paths: {
        '/a': { get: { summary: 'both', parameters: [gone, gone, elsewhere], responses: {} }, post: { summary: 'gone', ...body(gone) }, put: { summary: 'elsewhere', ...body(elsewhere) } },
        '/b': { get: { summary: 'inside', ...body({ $ref: '#/components/schemas/User/properties/id' }) }, post: { summary: 'loop', ...body({ $ref: '#/components/schemas/Loop' }) }, put: { summary: 'no body', requestBody: { $ref: '#/components/requestBodies/Gone' }, responses: {} } },
        '/c': { $ref: '#/paths/~1gone' },
      },
    });
    const [other, none] = ["It's in another file", "The file doesn't have it"];
    expect(found.map(({ what, name, why }) => [what, name, why])).toEqual([
      ['Parameter', 'both', none], ['Parameter', 'both', other], ['Request body', 'gone', none], ['Request body', 'elsewhere', other],
      ['Request body', 'inside', other], ['Request body', 'loop', none], ['Request body', 'no body', none], ['Path', '/c', none],
    ]);
  });

  it('OpenAPI: parameters and bodies in other files, with no body made up for them', async () => {
    const elsewhere = { $ref: './shared.yaml#/User' };
    const json = (schema: object, type = 'application/json') => ({ requestBody: { content: { [type]: { schema } } }, responses: {} });
    const { data, notImported } = await convert(JSON.stringify({
      openapi: '3.0.0', info: { title: 'Shop', version: '1' },
      components: { schemas: { User: elsewhere } },
      paths: {
        '/a': { parameters: [elsewhere], get: { summary: 'list', parameters: [elsewhere, { name: 'q', in: 'query' }], responses: {} } },
        '/b': {
          post: { summary: 'whole', ...json(elsewhere) }, put: { summary: 'by name', ...json({ $ref: '#/components/schemas/User' }) }, patch: { summary: 'part', ...json({ allOf: [elsewhere] }) },
          delete: { summary: 'inside', ...json({ type: 'object', properties: { id: { type: 'integer' }, user: elsewhere } }) },
          options: { summary: 'form', ...json(elsewhere, 'application/x-www-form-urlencoded') },
          trace: { summary: 'given', requestBody: { content: { 'application/json': { schema: elsewhere, example: { a: 1 } } } }, responses: {} },
        },
      },
    }));
    expect(kindsOf(notImported)).toEqual([['Parameter', '/a'], ['Parameter', 'list'], ...['whole', 'by name', 'part', 'inside', 'form'].map(name => ['Request body', name])]);
    const bodyOf = (name: string) => data.resources.find(resource => resource._type === 'request' && resource.name === name)?.body;
    ['whole', 'by name', 'part'].forEach(name => expect(bodyOf(name)).toEqual({ mimeType: 'application/json' }));
    expect(bodyOf('inside')).toMatchObject({ text: JSON.stringify({ id: 0, user: null }, null, 2) });

    expect(kindsOf(await leftOutOf({
      swagger: '2.0', info: { title: 'Shop', version: '1' }, consumes: ['application/json'],
      paths: { '/a': { post: { summary: 'whole', parameters: [elsewhere, { name: 'b', in: 'body', schema: elsewhere }], responses: {} } } },
    }))).toEqual([['Parameter', 'whole'], ['Request body', 'whole']]);
  });
});
