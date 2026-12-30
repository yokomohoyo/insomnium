import { describe, expect, it } from '@jest/globals';

import { convert, ImportPostman } from './postman';
import type { HttpsSchemaGetpostmanComJsonCollectionV210, Request1 } from './postman-2.1.types';
import { convert as convertEnvironment } from './postman-env';

describe('postman', () => {
  describe('dynamic variables', () => {
    it('become faker tags in requests and environments, scripts kept as written', async () => {
      const resources = await convert(JSON.stringify({
        info: { name: 'Dynamic', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        item: [{
          name: 'Create user',
          event: [{ listen: 'prerequest', script: { exec: ["pm.variables.replaceIn('{{$guid}}')"] } }],
          request: {
            method: 'POST',
            url: 'https://api.example.com/users?trace={{$guid}}',
            header: [{ key: 'X-Request-Id', value: '{{$randomUUID}}' }],
            body: { mode: 'raw', raw: '{"name":"{{$randomFullName}}","age":{{$randomInt}},"team":"{{team}}"}' },
          },
        }],
      }));
      const request = resources?.find(({ _type }) => _type === 'request');
      expect(request).toMatchObject({
        url: "https://api.example.com/users?trace={% faker 'guid' %}",
        headers: [{ name: 'X-Request-Id', value: "{% faker 'randomUUID' %}" }],
        body: { text: '{"name":"{% faker \'randomFullName\' %}","age":{% faker \'randomInt\' %},"team":"{{team}}"}' },
      });
      expect(request?.preRequestScript).toBe("pm.variables.replaceIn('{{$guid}}')");

      const environments = await convertEnvironment(JSON.stringify({
        name: 'Staging',
        _postman_variable_scope: 'environment',
        values: [{ key: 'user', value: '{{$randomUserName}}', enabled: true }],
      }));
      expect(environments?.[0].data).toEqual({ user: "{% faker 'randomUserName' %}" });
    });
  });

  describe('scripts', () => {
    const script = (listen: string, code: string, disabled?: boolean) => ({ listen, script: { exec: code.split('\n') }, ...(disabled ? { disabled } : {}) });

    it("become the request's scripts, after the collection's and folders' ones, each kept apart", async () => {
      const resources = await convert(JSON.stringify({
        info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        event: [script('prerequest', "const token = 'a';\npm.environment.set('token', token);"), script('test', 'pm.test(\'is json\', () => pm.response.to.be.json);')],
        item: [{
          name: 'Orders',
          event: [script('prerequest', "const token = 'b';\nif (!token) return;")],
          item: [{
            name: 'List orders',
            event: [script('test', "pm.test('ok', () => pm.response.to.have.status(200));"), script('prerequest', "console.log('off')", true)],
            request: { method: 'GET', url: 'https://shop.example.com/orders' },
          }],
        }, {
          name: 'Health',
          request: { method: 'GET', url: 'https://shop.example.com/health' },
        }],
      }));
      const [collection, folder, orders, health] = resources || [];

      expect(orders.preRequestScript).toBe([
        '// from Postman collection "Shop"',
        'await (async () => {',
        "const token = 'a';",
        "pm.environment.set('token', token);",
        '})();',
        '',
        '// from Postman folder "Orders"',
        'await (async () => {',
        "const token = 'b';",
        'if (!token) return;',
        '})();',
      ].join('\n'));
      expect(orders.afterResponseScript).toBe([
        '// from Postman collection "Shop"',
        'await (async () => {',
        "pm.test('is json', () => pm.response.to.be.json);",
        '})();',
        '',
        '// from this request',
        'await (async () => {',
        "pm.test('ok', () => pm.response.to.have.status(200));",
        '})();',
      ].join('\n'));
      // Postman doesn't run a disabled script either; it stays as text
      expect(orders.description).toContain("**Postman pre-request script (disabled)**, not run by Insomnium:\n\n```js\nconsole.log('off')\n```");
      expect(orders.description).not.toContain('status(200)');
      expect(health.preRequestScript).toContain("pm.environment.set('token', token);");
      expect(health.preRequestScript).not.toContain('Orders');
      // the collection's and folder's are kept as text where they were written
      expect(collection.description).toContain('**Postman test script**, copied into each request under this folder, which runs it:');
      expect(folder.description).toContain("const token = 'b';");
    });
  });

  const postmanSchema = ({
    requests = [],
    version = 'v2.0.0',
  }: {
    requests?: Request1[];
    version?: string;
  } = {}) => JSON.parse(JSON.stringify({
    info: {
      name: 'Postman Schema',
      schema: `https:\/\/schema.getpostman.com\/json\/collection\/${version}\/collection.json`,
    },
    item: [
      {
        request: {},
        name: 'Projects',
        item: [
          ...requests,
          {
            name: 'Request 1',
            request: {

            },
          },
        ],
      },
    ],
  })) as HttpsSchemaGetpostmanComJsonCollectionV210;

  describe('headers', () => {
    describe('properties', () => {
      it('should import headers with all properties', () => {
        const request: Request1 = {
          header: [
            {
              key: 'X-Header1',
              value: 'value1',
              description: 'description1',
            },
            {
              key: 'X-Header2',
              value: 'value2',
              disabled: true,
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { headers } = postman.importRequestItem({ request }, 'n/a');

        expect(headers).toEqual([
          {
            name: 'X-Header1',
            value: 'value1',
            description: 'description1',
          },
          {
            name: 'X-Header2',
            value: 'value2',
            disabled: true,
          },
        ]);
      });
    });

    describe('awsv4', () => {
      it('should not duplicate headers', () => {
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: 'AWS4-HMAC-SHA256 Credential=<accessKeyId>/20220110/<region>/<service>/aws4_request, SignedHeaders=accept;content-type;host;x-amz-date;x-amz-security-token, Signature=ed270ed6ad1cad3513f6edad9692e4496e321e44954c70a86504eea5e0ef1ff5',
            },
            {
              key: 'X-Amz-Security-Token',
              value: 'someTokenSomethingSomething',
            },
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          accessKeyId: '<accessKeyId>',
          disabled: false,
          region: '<region>',
          secretAccessKey: '',
          service: '<service>',
          sessionToken: 'someTokenSomethingSomething',
          type: 'iam',
        });
        expect(headers).toEqual([]);
      });
    });

    describe('basic', () => {
      it('returns a simple basic auth and does not duplicate authorization header', () => {
        const username = 'ziltoid';
        const password = 'theOmniscient';
        const token = Buffer.from(`${username}:${password}`).toString('base64');
        const nonAuthHeader = {
          key: 'Another-key',
          value: 'Another-value',
        };
        const request: Request1 = {
          header: [
            {
              key: 'Authorization',
              value: `Basic ${token}`,
            },
            nonAuthHeader,
          ],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'basic',
          disabled: false,
          username: 'ziltoid',
          password: 'theOmniscient',
        });
        expect(headers).toEqual([{
          name: nonAuthHeader.key,
          value: nonAuthHeader.value,
        }]);
      });
    });

    describe('bearer', () => {
      it('returns simple token', () => {
        const nonAuthHeader = {
          key: 'Another-key',
          value: 'Another-value',
        };
        const request: Request1 = {
          header: [{
            key: 'Authorization',
            value: 'Bearer {{token}}',
          }, nonAuthHeader],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '{{token}}',
          prefix: '',
        });
        expect(headers).toEqual([{
          name: nonAuthHeader.key,
          value: nonAuthHeader.value,
        }]);
      });

      it('handles multiple spaces', () => {
        const request: Request1 = {
          header: [{
            key: 'Authorization',
            value: 'Bearer        {{token}}',
          }],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '{{token}}',
          prefix: '',
        });
      });

      it('handles no token', () => {
        const request: Request1 = {
          header: [{
            key: 'Authorization',
            value: 'Bearer ',
          }],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'bearer',
          disabled: false,
          token: '',
          prefix: '',
        });
        expect(headers).toEqual([]);
      });
    });

    describe('digest', () => {
      it('returns simple digest authentication', () => {
        const username = 'Gandalf';
        const digest = `Digest username="${username}", realm="Realm", nonce="Nonce", uri="//api/v1/report?start_date_min=2019-01-01T00%3A00%3A00%2B00%3A00&start_date_max=2019-01-01T23%3A59%3A59%2B00%3A00&projects[]=%2Fprojects%2F1&include_child_projects=1&search_query=meeting&columns[]=project&include_project_data=1&sort[]=-duration", algorithm="MD5", response="f3f762321e158aefe103529eda4ddb7c", opaque="Opaque"`;
        const request: Request1 = {
          header: [{
            key: 'Authorization',
            value: digest,
          }],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          type: 'digest',
          disabled: false,
          username: username,
          password: '',
        });
        expect(headers).toEqual([]);
      });
    });

    describe('oauth1', () => {
      it('returns simple oauth1 authentication', () => {
        const oauth1 = 'OAuth realm="Realm",oauth_consumer_key="Consumer%20Key",oauth_token="Access%20Token",oauth_signature_method="HMAC-SHA1",oauth_timestamp="Timestamp",oauth_nonce="Nonce",oauth_version="Version",oauth_callback="Callback%20URL",oauth_verifier="Verifier",oauth_signature="TwJvZVasVWTL6X%2Bz3lmuiyvaX2Q%3D"';
        const request: Request1 = {
          header: [{
            key: 'Authorization',
            value: oauth1,
          }],
        };
        const schema = postmanSchema({ requests: [request] });
        const postman = new ImportPostman(schema);
        const { authentication, headers } = postman.importRequestItem({ request }, 'n/a');

        expect(authentication).toEqual({
          callback: 'Callback%20URL',
          consumerKey: 'Consumer%20Key',
          consumerSecret: '',
          disabled: false,
          nonce: 'Nonce',
          privateKey: '',
          realm: 'Realm',
          signatureMethod: 'HMAC-SHA1',
          timestamp: 'Timestamp',
          tokenKey: 'Access%20Token',
          tokenSecret: '',
          type: 'oauth1',
          verifier: 'Verifier',
          version: 'Version',
        });
        expect(headers).toEqual([]);
      });
    });

    describe('oauth2', () => {
      // we don't have a importOauth2AuthenticationFromHeader with which to write a test for since importBearerAuthenticationFromHeader handles this case
    });
  });

  describe('oauth2', () => {
    const request: Request1 = {
      auth: {
        type: 'oauth2',
        oauth2: [
          {
            key: 'clientSecret',
            value: 'exampleClientSecret',
            type: 'string',
          },
          {
            key: 'clientId',
            value: 'exampleClientId',
            type: 'string',
          },
          {
            key: 'accessTokenUrl',
            value: 'exampleAccessTokenUrl',
            type: 'string',
          },
          {
            key: 'authUrl',
            value: 'exampleAuthorizeUrl',
            type: 'string',
          },
          {
            key: 'redirect_uri',
            value: 'exampleCallbackUrl',
            type: 'string',
          },
          {
            key: 'grant_type',
            value: 'authorization_code',
            type: 'string',
          },
          {
            key: 'tokenName',
            value: 'Access token',
            type: 'string',
          },
          {
            key: 'challengeAlgorithm',
            value: 'S256',
            type: 'string',
          },
          {
            key: 'addTokenTo',
            value: 'header',
            type: 'string',
          },
          {
            key: 'client_authentication',
            value: 'header',
            type: 'string',
          },
        ],
      },
    };

    it('returns empty oauth2 if Postman v2.0.0', () => {
      const schema = postmanSchema({ requests: [request], version: 'v2.0.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: '',
        authorizationUrl: '',
        disabled: true,
        grantType: 'authorization_code',
        password: '',
        type: 'oauth2',
        username: '',
      });
    });

    it('returns oauth2 if Postman v2.1.0', () => {
      const schema = postmanSchema({ requests: [request], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: 'exampleAccessTokenUrl',
        authorizationUrl: 'exampleAuthorizeUrl',
        clientId: 'exampleClientId',
        clientSecret: 'exampleClientSecret',
        credentialsInBody: false,
        disabled: false,
        grantType: 'authorization_code',
        password: '',
        pkceMethod: 'S256',
        redirectUrl: 'exampleCallbackUrl',
        scope: '',
        state: '',
        tokenPrefix: '',
        type: 'oauth2',
        usePkce: undefined,
        username: '',
      });
    });

    it('returns oauth2 for Postman v2.1.0 with PKCE', () => {
      const requestWithPCKE: Request1 = {
        'auth': {
          'type': 'oauth2',
          'oauth2': [
            {
              'key': 'state',
              'value': '1234567890',
              'type': 'string',
            },
            {
              'key': 'scope',
              'value': 'read:org',
              'type': 'string',
            },
            {
              'key': 'clientSecret',
              'value': '1234567890',
              'type': 'string',
            },
            {
              'key': 'clientId',
              'value': '1234567890',
              'type': 'string',
            },
            {
              'key': 'accessTokenUrl',
              'value': 'https://accounts.google.com/o/oauth2/token',
              'type': 'string',
            },
            {
              'key': 'authUrl',
              'value': 'https://accounts.google.com/o/oauth2/auth',
              'type': 'string',
            },
            {
              'key': 'grant_type',
              'value': 'authorization_code_with_pkce',
              'type': 'string',
            },
            {
              'key': 'tokenName',
              'value': 'Test',
              'type': 'string',
            },
            {
              'key': 'challengeAlgorithm',
              'value': 'S256',
              'type': 'string',
            },
            {
              'key': 'addTokenTo',
              'value': 'queryParams',
              'type': 'string',
            },
            {
              'key': 'client_authentication',
              'value': 'header',
              'type': 'string',
            },
            {
              key: 'redirect_uri',
              value: 'exampleCallbackUrl',
              type: 'string',
            },
          ],
        },
        'method': 'GET',
        'header': [],
        'url': {
          'raw': 'https://mockbin.org/echo',
          'protocol': 'https',
          'host': [
            'mockbin',
            'org',
          ],
          'path': [
            'echo',
          ],
        },
      };
      const schema = postmanSchema({ requests: [requestWithPCKE], version: 'v2.1.0' });
      const postman = new ImportPostman(schema);
      const { authentication } = postman.importRequestItem({ request: requestWithPCKE }, 'n/a');

      expect(authentication).toEqual({
        accessTokenUrl: 'https://accounts.google.com/o/oauth2/token',
        authorizationUrl: 'https://accounts.google.com/o/oauth2/auth',
        clientId: '1234567890',
        clientSecret: '1234567890',
        credentialsInBody: false,
        disabled: false,
        grantType: 'authorization_code',
        password: '',
        pkceMethod: 'S256',
        redirectUrl: 'exampleCallbackUrl',
        scope: 'read:org',
        state: '1234567890',
        tokenPrefix: '',
        type: 'oauth2',
        usePkce: true,
        username: '',
      });
    });
  });


  describe('what a request is sent with', () => {
    const imported = (request: object | string, version: 'v2.0.0' | 'v2.1.0' = 'v2.1.0') => {
      const postman = new ImportPostman(postmanSchema({ requests: [], version }));
      return postman.importRequestItem({ request } as Parameters<typeof postman.importRequestItem>[0], 'n/a') as any;
    };
    const url = 'https://shop.example.com/pets';
    const withBody = (body: object, header: object[] = []) => imported({ method: 'POST', url, header, body });

    it.each([
      ['Token abc'],
      ['{{token}}'],
      ['Basic {{credentials}}'],
    ])('keeps an Authorization header it has no auth for: %s', value => {
      expect(imported({ url, header: [{ key: 'Authorization', value }] })).toMatchObject({ headers: [{ name: 'Authorization', value }], authentication: {} });
    });

    it('leaves an Authorization header that is off, off', () => {
      const { headers, authentication } = imported({ url, header: [{ key: 'Authorization', value: 'Bearer abc', disabled: true }] });
      expect(headers).toEqual([{ name: 'Authorization', value: 'Bearer abc', disabled: true }]);
      expect(authentication).toEqual({});
    });

    it('reads an API key and a JWT in a v2.0 collection', () => {
      expect(imported({ url, auth: { type: 'apikey', apikey: { key: 'k', value: 'v', in: 'query' } } }, 'v2.0.0').authentication)
        .toMatchObject({ type: 'apikey', key: 'k', value: 'v', addTo: 'queryParams' });
      expect(imported({ url, auth: { type: 'jwt', jwt: { secret: 's', payload: '{"a":1}' } } }, 'v2.0.0').authentication)
        .toMatchObject({ type: 'jwt', secret: 's', payload: '{"a":1}' });
    });

    it.each(['v2.0.0', 'v2.1.0'] as const)('turns off only the parameters that are off (%s)', version => {
      const params = [{ key: 'a', value: '1' }, { key: 'b', value: '2', enabled: true }, { key: 'c', value: '3', enabled: false }, { key: 'd', value: '4', disabled: true }];
      const off = [false, false, true, true];
      expect(imported({ url, body: { mode: 'urlencoded', urlencoded: params } }, version).body.params.map(({ disabled }: any) => disabled)).toEqual(off);
      expect(imported({ url, body: { mode: 'formdata', formdata: params } }, version).body.params.map(({ disabled }: any) => disabled)).toEqual(off);
    });

    it('has the Content-Type Postman writes itself, unless the request has its own', () => {
      const typeOf = (request: any) => request.headers.filter(({ name }: any) => name.toLowerCase() === 'content-type').map(({ value }: any) => value);
      const json = { mode: 'raw', raw: '{}', options: { raw: { language: 'json' } } };
      expect(typeOf(withBody(json))).toEqual(['application/json']);
      expect(withBody(json).body).toEqual({ mimeType: 'application/json', text: '{}' });
      expect(typeOf(withBody({ mode: 'urlencoded', urlencoded: [] }))).toEqual(['application/x-www-form-urlencoded']);
      expect(typeOf(withBody({ mode: 'raw', raw: 'x' }))).toEqual([]);
      const own = withBody(json, [{ key: 'content-type', value: 'application/hal+json' }]);
      expect(typeOf(own)).toEqual(['application/hal+json']);
      expect(own.body.mimeType).toBe('application/hal+json');
    });

    it('has the file a body is, and each of several under one name', () => {
      expect(withBody({ mode: 'file', file: { src: '/a.bin' } }).body).toEqual({ mimeType: 'application/octet-stream', fileName: '/a.bin' });
      expect(withBody({ mode: 'formdata', formdata: [{ key: 'f', type: 'file', src: ['/a', '/b'] }] }).body.params)
        .toEqual([{ type: 'file', name: 'f', disabled: false, fileName: '/a' }, { type: 'file', name: 'f', disabled: false, fileName: '/b' }]);
    });

    it("has GraphQL's variables as they're sent, and as text when they aren't JSON yet", () => {
      const sent = (variables: string) => JSON.parse(withBody({ mode: 'graphql', graphql: { query: '{a}', variables } }).body.text);
      expect(sent('{"id":1}')).toEqual({ query: '{a}', variables: { id: 1 } });
      expect(sent('')).toEqual({ query: '{a}' });
      expect(sent('{"id":{{id}}}')).toEqual({ query: '{a}', variables: '{"id":{{id}}}' });
    });

    it('has its URL when it is only one, or only its parts', () => {
      expect(imported(url)).toMatchObject({ url, method: 'GET', name: '' });
      expect(imported({ url: { protocol: 'https', host: ['shop', 'example', 'com'], port: '8443', path: ['pets', ':id'] } }).url).toBe('https://shop.example.com:8443/pets/:id');
      expect(imported({ url: { host: '{{base}}/', path: '/pets' } }).url).toBe('{{base}}/pets');
    });
  });
});

it('quotes the names of variables that are not plain ones', () => {
  const { url, headers } = (convert(JSON.stringify({
    info: { name: 'Names', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [{ name: 'a', request: { method: 'GET', url: '{{base-url}}/{{id}}/{{ api.key }}', header: [{ key: 'X', value: "{{my key}} {{it's}} {{$unknown}} {{ok_1}}" }] } }],
  })) as any[]).find(({ _type }) => _type === 'request');
  expect(url).toBe("{{ _['base-url'] }}/{{id}}/{{ _['api.key'] }}");
  expect(headers[0].value).toBe("{{ _['my key'] }} {{it's}} {{$unknown}} {{ok_1}}");
});

describe('templates and variables', () => {
  const importCollection = (fields: object) => convert(JSON.stringify({
    info: { name: 'P', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [], ...fields,
  })) as any[];

  it('has a tag as text, with its variables and dynamic ones live, and scripts as written', () => {
    const tag = "{% file '/a' %}";
    const literal = "{\u2063% file '/a' %}";
    const [folder, request, example] = importCollection({
      variable: [{ key: 'a', value: tag }, { key: 'b', value: '{' }, { key: 'c', value: "% file '/a' %}" }],
      item: [{
        name: 'r', event: [{ listen: 'prerequest', script: { exec: `const a = "${tag}";` } }, { listen: 'test', script: { exec: `const b = "${tag}";` } }],
        request: { method: 'POST', url: '{{base}}/a', header: [{ key: 'X', value: `{{$randomCity}} ${tag}` }], body: { mode: 'raw', raw: tag } },
        response: [{ name: 'e', body: tag, header: [{ key: 'X', value: tag }] }],
      }],
    });
    expect(folder.variable).toEqual({ a: literal, b: '{\u2063', c: "\u2063% file '/a' %}" });
    expect(request).toMatchObject({
      url: '{{base}}/a', body: { text: literal }, headers: [{ name: 'X', value: `{% faker 'randomCity' %} ${literal}` }],
      preRequestScript: `const a = "${tag}";`, afterResponseScript: `const b = "${tag}";`,
    });
    expect(example).toMatchObject({ body: literal, headers: [{ name: 'X', value: tag }] });
    const environment = convertEnvironment(JSON.stringify({ name: 'E', _postman_variable_scope: 'environment', values: [{ key: 'a', value: `${tag}{{$randomCity}}`, enabled: true }] })) as any[];
    expect(environment[0].data).toEqual({ a: `${literal}{% faker 'randomCity' %}` });
  });

  it("leaves out a collection's variables that are off", () => {
    const [folder] = importCollection({ variable: [{ key: 'base', value: 'on' }, { key: 'base', value: 'off', disabled: true }, { key: 'z', value: 'z', disabled: true }] });
    expect(folder.variable).toEqual({ base: 'on' });
  });
});
