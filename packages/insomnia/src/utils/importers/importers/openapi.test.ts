import { describe, expect, it } from '@jest/globals';

import { convert as openapi } from './openapi-3';
import { convert as swagger } from './swagger-2';

const ok = { responses: { 200: { description: 'ok' } } };
const resourcesOf = async (document: object) => (await openapi(JSON.stringify({ openapi: '3.0.3', info: { title: 'T', version: '1' }, paths: {}, ...document })))! as any[];
const requestsOf = async (document: object) => (await resourcesOf(document)).filter(({ _type }) => _type === 'request');
const requestOf = async (operation: object, document: object = {}, path = '/a', item: object = {}) =>
  (await requestsOf({ ...document, paths: { [path]: { ...item, post: { ...ok, ...operation } } } }))[0];
const jsonBody = async (schema: object, media: object = {}, document: object = {}) =>
  JSON.parse((await requestOf({ requestBody: { content: { 'application/json': { schema, ...media } } } }, document)).body.text);
const environmentOf = async (server: object) => (await resourcesOf({ servers: [server] }))[2].data;

const swaggerOf = async (document: object) => (await swagger(JSON.stringify({ swagger: '2.0', info: { title: 'T', version: '1' }, host: 'a.test', paths: {}, ...document })))! as any[];
const swaggerRequests = async (document: object) => (await swaggerOf(document)).filter(({ _type }) => _type === 'request');

describe('OpenAPI 3', () => {
  it('puts an API key where the app sends it from', async () => {
    const auth = async (place: string) => (await requestOf({ security: [{ k: [] }] }, { components: { securitySchemes: { k: { type: 'apiKey', in: place, name: 'key' } } } })).authentication.addTo;
    expect(await auth('query')).toBe('queryParams');
    expect(await auth('header')).toBe('header');
    expect(await auth('cookie')).toBe('cookie');
  });

  it('reads the HTTP auth scheme in any case, and gives it its variable', async () => {
    const resources = await resourcesOf({ security: [{ b: [] }], components: { securitySchemes: { b: { type: 'http', scheme: 'Bearer' } } }, paths: { '/a': { get: ok } } });
    expect(resources.at(-1).authentication).toMatchObject({ type: 'bearer', token: '{{ _.bearerToken }}' });
    expect(resources[2].data.bearerToken).toBe('bearerToken');
  });

  it("adds the path's parameters, under the operation's own", async () => {
    const parameter = (name: string, place: string, example: string) => ({ name, in: place, required: true, schema: { type: 'string', example } });
    const request = await requestOf({ parameters: [parameter('page', 'query', 'own')] }, {}, '/a', {
      parameters: [parameter('page', 'query', 'shared'), parameter('tenant', 'query', 't1'), parameter('X-Trace', 'header', 'x')],
    });
    expect(request.parameters.map(({ name, value }: any) => [name, value])).toEqual([['tenant', 't1'], ['page', 'own']]);
    expect(request.headers).toEqual([{ name: 'X-Trace', disabled: false, value: 'x' }]);
  });

  it('gives a parameter the example, default or enum value it says, false and 0 too', async () => {
    const values = async (...parameters: object[]) =>
      (await requestOf({ parameters: parameters.map((parameter, index) => ({ name: `p${index}`, in: 'query', ...parameter })) })).parameters.map(({ value }: any) => value);
    expect(await values(
      { schema: { type: 'boolean', default: false } },
      { schema: { type: 'integer', example: 0, default: 5 } },
      { schema: { type: 'string', enum: ['asc', 'desc'] } },
      { example: 'mine', schema: { type: 'string', example: 'schema' } },
      { examples: { one: { value: 'first' } }, schema: { type: 'string' } },
      { schema: { allOf: [{ type: 'integer' }] } },
      { content: { 'application/json': { schema: { type: 'object', properties: { a: { type: 'integer' } } } } } },
      { schema: { type: 'string' } },
    )).toEqual(['false', '0', 'asc', 'mine', 'first', '0', '{"a":0}', 'string']);
  });

  it('makes a body from a schema of parts, alternatives or no type', async () => {
    const name = { type: 'object', properties: { name: { type: 'string' } } };
    const age = { properties: { age: { type: 'integer' } } };
    expect(await jsonBody({ allOf: [name, age], properties: { ok: { type: 'boolean' } } })).toEqual({ name: 'string', age: 0, ok: true });
    expect(await jsonBody({ oneOf: [name, age] })).toEqual({ name: 'string' });
    expect(await jsonBody({ anyOf: [age, name] })).toEqual({ age: 0 });
    expect(await jsonBody({ items: age })).toEqual([{ age: 0 }]);
    expect(await jsonBody(name, { example: { name: 'Kim' } })).toEqual({ name: 'Kim' });
    expect(await jsonBody(name, { examples: { one: { value: { name: 'Tom' } } } })).toEqual({ name: 'Tom' });
    expect(await jsonBody(name, { example: '{"name": "as text"}' })).toEqual({ name: 'as text' });
  });

  it('ends an example of a schema that contains itself', async () => {
    const components = { schemas: { Node: { type: 'object', properties: { id: { type: 'integer' }, next: { $ref: '#/components/schemas/Node' }, all: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } } } };
    expect(await jsonBody({ $ref: '#/components/schemas/Node' }, {}, { components })).toMatchObject({ id: 0 });
  });

  it("keeps a form's fields, its files as files", async () => {
    const schema = { type: 'object', required: ['title'], properties: { title: { type: 'string' }, count: { type: 'integer', default: 0 }, file: { type: 'string', format: 'binary' }, id: { type: 'string', readOnly: true } } };
    const multipart = await requestOf({ requestBody: { content: { 'multipart/form-data': { schema } } } });
    expect(multipart.body).toEqual({ mimeType: 'multipart/form-data', params: [
      { name: 'title', disabled: false, value: 'string' }, { name: 'count', disabled: true, value: '0' }, { name: 'file', disabled: true, type: 'file' },
    ] });
    const form = await requestOf({ requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { allOf: [schema] }, example: { count: 3 } } } } });
    expect(form.body.params.slice(0, 2)).toEqual([{ name: 'title', disabled: false, value: 'string' }, { name: 'count', disabled: false, value: '3' }]);
  });

  it("reads 3.1's lists of types, and a document with only webhooks", async () => {
    expect(await jsonBody({ type: ['null', 'object'], properties: { a: { type: ['string', 'null'] }, b: { const: 'x' }, c: { type: 'string', examples: ['ex'] } } }, {}, { openapi: '3.1.0' }))
      .toEqual({ a: 'string', b: 'x', c: 'ex' });
    const resources = await openapi(JSON.stringify({ openapi: '3.1.0', info: { title: 'Hooks', version: '1' }, webhooks: { a: { post: ok } } }));
    expect(resources).toHaveLength(3);
  });

  it('makes a folder for each tag, one no operation repeats the request of', async () => {
    const resources = await resourcesOf({ tags: [{ name: 'a', description: 'As' }], paths: { '/a': { get: { ...ok, description: 'Lists them', tags: ['a', 'b'] } }, '/x': { get: ok } } });
    const folders = resources.filter(({ _type }) => _type === 'request_group');
    expect(folders.map(({ name, description }) => [name, description])).toEqual([['a', 'As'], ['b', '']]);
    const requests = resources.filter(({ _type }) => _type === 'request');
    expect(requests.map(({ parentId }) => parentId)).toEqual([folders[0]._id, folders[1]._id, '__WORKSPACE_ID__']);
    expect(requests[0].description).toBe('Lists them');
  });

  it('puts a relative server on a host, and fills in a variable with no default', async () => {
    expect(await environmentOf({ url: '/api/v3' })).toMatchObject({ scheme: 'http', host: 'example.com', base_path: '/api/v3' });
    expect(await environmentOf({ url: './v1/' })).toMatchObject({ host: 'example.com', base_path: '/v1' });
    expect(await environmentOf({ url: '//cdn.test/v1' })).toMatchObject({ scheme: 'http', host: 'cdn.test', base_path: '/v1' });
    expect(await environmentOf({ url: 'localhost:3000/v1' })).toMatchObject({ scheme: 'http', host: 'localhost:3000', base_path: '/v1' });
    expect(await environmentOf({ url: 'https://{region}.a.test/{v}', variables: { v: { enum: ['v2'] } } })).toMatchObject({ scheme: 'https', host: 'region.a.test', base_path: '/v2' });
    // and the next import is not changed by it
    expect(await environmentOf({ url: 'https://{h}.t/v2', variables: { h: { default: 'x' } } })).toMatchObject({ host: 'x.t', base_path: '/v2' });
    expect(await environmentOf({ url: 'https://a.test/{p}', variables: { p: { default: '' } } })).toMatchObject({ host: 'a.test', base_path: '' });
  });

  it("writes a path parameter that isn't an identifier in brackets", async () => {
    expect((await requestOf({}, {}, '/u/{user-id}/{id}')).url).toBe("{{ _.base_url }}/u/{{ _['user-id'] }}/{{ _.id }}");
  });
});

describe('Swagger 2.0', () => {
  it("uses the document's security, unless the operation has its own", async () => {
    const requests = await swaggerRequests({
      securityDefinitions: { login: { type: 'basic' } }, security: [{ login: [] }],
      paths: { '/a': { get: ok }, '/open': { get: { ...ok, security: [] } }, '/unknown': { get: { ...ok, security: [{ gone: [] }] } } },
    });
    expect(requests.map(({ authentication }) => authentication?.type)).toEqual(['basic', undefined, undefined]);
  });

  it("adds the path's parameters and leaves out extensions", async () => {
    const requests = await swaggerRequests({ paths: {
      'x-internal': { get: ok },
      '/a/{user-id}': { 'x-owner': { team: 'a' }, parameters: [{ name: 'tenant', in: 'query', type: 'string', required: true }], get: { ...ok, parameters: [{ name: 'all', in: 'query', type: 'boolean', default: false }, { name: 'sort', in: 'query', type: 'string', enum: ['asc'] }] } },
    } });
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("{{ _.base_url }}/a/{{ _['user-id'] }}");
    expect(requests[0].parameters.map(({ name, value }: any) => [name, value])).toEqual([['tenant', 'string'], ['all', 'false'], ['sort', 'asc']]);
  });

  it('makes a body from a list, or a schema of parts', async () => {
    const body = async (schema: object) => JSON.parse((await swaggerRequests({
      consumes: ['application/json'], definitions: { Pet: { type: 'object', properties: { name: { type: 'string' } } } },
      paths: { '/a': { post: { ...ok, parameters: [{ name: 'body', in: 'body', schema }] } } },
    }))[0].body.text);
    expect(await body({ allOf: [{ $ref: '#/definitions/Pet' }, { type: 'object', properties: { ok: { type: 'boolean' } } }] })).toEqual({ name: 'string', ok: true });
    expect(await body({ type: 'array', items: { $ref: '#/definitions/Pet' } })).toEqual([{ name: 'string' }]);
  });
});
