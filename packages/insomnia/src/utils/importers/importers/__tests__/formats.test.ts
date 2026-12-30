import { describe, expect, it } from '@jest/globals';

import { unmarked } from '../../../../templating/literal';
import { propertiesOf } from '../../openapi-shared';
import { convert as curl } from '../curl';
import { convert as har } from '../har';
import { convert as openapi3 } from '../openapi-3';
import { convert as swagger2 } from '../swagger-2';

const fromCurl = async (text: string) => (await curl(text)) as any[];

describe('a curl command', () => {
  it('keeps a value that starts with $, or ends with it', async () => {
    const [request] = await fromCurl("curl https://x.example.com/a -H 'Content-Type: text/plain' -d '$.store.book'");
    expect(request.body.text).toBe('$.store.book');
    const [price] = await fromCurl("curl https://x.example.com/a -H 'X-Price: 5$' -H 'X-Next: 1' -d 'a'");
    expect(price.headers).toEqual(expect.arrayContaining([{ name: 'X-Price', value: '5$' }, { name: 'X-Next', value: '1' }]));
    const [odata] = await fromCurl("curl 'https://x.example.com/a?$filter=id'");
    expect(odata.parameters).toEqual([{ name: '$filter', value: 'id', disabled: false }]);
  });

  it("still reads $'…', with its escapes", async () => {
    const [request] = await fromCurl("curl https://x.example.com/a -H 'Content-Type: text/plain' --data-raw $'it\\'s\\n1'");
    expect(request.body.text).toBe("it's\n1");
  });

  it.each([
    ['two lines', "curl https://a.example.com -H 'X: 1'\ncurl https://b.example.com -H 'Y: 2'"],
    ['two lines with a prompt', "curl https://a.example.com -H 'X: 1'\r\n$ curl https://b.example.com -H 'Y: 2'"],
    ['&&', "curl https://a.example.com -H 'X: 1' && curl https://b.example.com -H 'Y: 2'"],
    [';', "curl https://a.example.com -H 'X: 1'; curl https://b.example.com -H 'Y: 2'"],
  ])('is one request each: %s', async (_how, text) => {
    expect((await fromCurl(text)).map(({ url, headers }) => [url, headers[0].name])).toEqual([['https://a.example.com', 'X'], ['https://b.example.com', 'Y']]);
  });

  it('goes on over lines that end with a backslash, and ends at a pipe', async () => {
    const requests = await fromCurl("curl https://a.example.com/x \\\n  -H 'X: 1' \\\r\n  -H 'Y: 2' | jq -r .id");
    expect(requests).toHaveLength(1);
    expect(requests[0].headers.map(({ name }: { name: string }) => name)).toEqual(['X', 'Y']);
  });

  it("isn't split by a body that has a command in it", async () => {
    const requests = await fromCurl("curl https://a.example.com -H 'Content-Type: text/plain' -d 'run:\ncurl https://b.example.com'");
    expect(requests.map(({ body }) => body.text)).toEqual(['run:\ncurl https://b.example.com']);
  });

  it('keeps a {{ variable }} in the path, as in the query', async () => {
    const [request] = await fromCurl("curl 'https://a.example.com/users/{{ id }}/x?q={{ q }}'");
    expect(request.url).toBe('https://a.example.com/users/{{ id }}/x');
    expect(request.parameters).toEqual([{ name: 'q', value: '{{ q }}', disabled: false }]);
  });

  it('is read at once, however many flags it has', async () => {
    const began = Date.now();
    await fromCurl(`curl ${'--a-a '.repeat(60)}!`);
    expect(Date.now() - began).toBeLessThan(1000);
  });
});

it('what looks like a template in a HAR recording is text', async () => {
  const entry = { request: { method: 'POST', url: 'https://x.example.com/{{ a }}?q={{ b }}', headers: [{ name: 'X-Id', value: '{% now %}' }], postData: { mimeType: 'text/plain', text: '{{ c }}' } } };
  const [request] = await har(JSON.stringify({ log: { entries: [entry] } })) as any[];
  expect(JSON.stringify(request)).not.toMatch(/\{[{%]/);
  expect(unmarked(request)).toMatchObject({ url: 'https://x.example.com/{{ a }}', parameters: [{ name: 'q', value: '{{ b }}' }], headers: [{ name: 'X-Id', value: '{% now %}' }], body: { text: '{{ c }}' } });
});

it("a HAR form is sent as one, without its type's charset", async () => {
  const entry = { request: { method: 'POST', url: 'https://x.example.com', headers: [], postData: { mimeType: 'application/x-www-form-urlencoded; charset=UTF-8', params: [{ name: 'a', value: '1' }] } } };
  const [request] = await har(JSON.stringify({ log: { entries: [entry] } })) as any[];
  expect(request.body.mimeType).toBe('application/x-www-form-urlencoded');
});

describe('a description', () => {
  it('in Swagger 2 gives each request its own id, and implicit sign-ins', async () => {
    const resources = await swagger2(JSON.stringify({
      swagger: '2.0', info: { title: 'x', version: '1' }, tags: [{ name: 'a' }, { name: 'a' }],
      securityDefinitions: { login: { type: 'oauth2', flow: 'implicit', authorizationUrl: 'https://x.example.com/auth', scopes: {} } },
      paths: {
        '/a': { get: { operationId: 'getA', tags: ['a', 'b'], security: [{ login: [] }], responses: {} } },
        '/b': { get: { operationId: 'getA1', tags: ['a'], responses: {} }, post: { operationId: 'getA', tags: ['a'], responses: {} } },
      },
    })) as any[];
    const ids = resources.map(({ _id }) => _id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(resources.filter(({ _type }) => _type === 'request')).toHaveLength(4);
    expect(resources.find(({ authentication }) => authentication?.type === 'oauth2').authentication.grantType).toBe('implicit');
  });

  it('in OpenAPI 3 can list a server twice', async () => {
    const resources = await openapi3(JSON.stringify({ openapi: '3.0.0', info: { title: 'x', version: '1' }, servers: [{ url: 'https://a.example.com' }, { url: 'https://a.example.com' }], paths: {} })) as any[];
    const ids = resources.map(({ _id }) => _id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('can have a schema made of itself', () => {
    const self = { $ref: '#/components/schemas/Self' };
    const document = { components: { schemas: { Self: { allOf: Array(8).fill(self), properties: { a: {} }, required: ['a'] } } } };
    const began = Date.now();
    expect(propertiesOf(self, document)).toEqual({ properties: { a: {} }, required: ['a'] });
    expect(Date.now() - began).toBeLessThan(1000);
  });
});
