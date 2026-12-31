import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';

import { withoutOtherFiles } from '../spec-in-other-files';
import { SwaggerPreview } from '../swagger-preview';

// it looks for random numbers as it's loaded, and jsdom has none
jest.mock('swagger-ui-dist', () => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: (jest.requireActual('node:crypto') as typeof import('node:crypto')).webcrypto });
  return jest.requireActual('swagger-ui-dist');
});

const HOST = 'http://127.0.0.1:9';
const document = (parts: object, version = '3.0.3') => ({
  ...(version === '2.0' ? { swagger: version } : { openapi: version }),
  info: { title: 'Pets', version: '1' },
  paths: {},
  ...parts,
});
const note = (file: string) => `In another file, not loaded: ${file}`;

describe('withoutOtherFiles()', () => {
  it('puts a stand-in for each part in another file, wherever it is', () => {
    const { spec, elsewhere } = withoutOtherFiles(document({
      paths: {
        '/file': { $ref: 'paths/file.yaml' },
        '/a': {
          get: {
            parameters: [{ $ref: 'params.yaml#/limit' }, { $ref: '#/components/parameters/Page' }],
            requestBody: { $ref: 'body.yaml' },
            responses: {
              200: {
                description: 'ok',
                content: { 'application/json': { schema: { type: 'array', items: { $ref: `${HOST}/pet.yaml#/Pet` } }, examples: { one: { $ref: 'one.yaml' }, two: { externalValue: 'two.json' } } } },
              },
              404: { $ref: 'errors.yaml#/NotFound' },
            },
          },
        },
      },
    }));
    const { get } = spec.paths['/a'];
    expect(spec.paths['/file']).toEqual({ description: note('paths/file.yaml') });
    expect(get.parameters[0]).toEqual({ name: 'limit', in: 'another file', description: note('params.yaml#/limit') });
    expect(get.parameters[1]).toEqual({ $ref: '#/components/parameters/Page' });
    expect(get.requestBody).toEqual({ content: {}, description: note('body.yaml') });
    expect(get.responses[404]).toEqual({ description: note('errors.yaml#/NotFound') });
    const json = get.responses[200].content['application/json'];
    expect(json.schema.items).toEqual({ title: 'Pet', description: note(`${HOST}/pet.yaml#/Pet`) });
    expect(json.examples).toEqual({ one: { summary: 'one.yaml', value: note('one.yaml') }, two: { value: note('two.json') } });
    expect(elsewhere).toHaveLength(7);
    expect(elsewhere[0]).toEqual({ at: '#/paths/~1file', ref: 'paths/file.yaml' });
  });

  it('leaves a property named $ref, data, and the document it was given', () => {
    const contents = document({
      components: {
        schemas: {
          $ref: { type: 'string' },
          Link: {
            type: 'object',
            properties: { $ref: { type: 'string', description: 'a link' }, example: { $ref: 'example.yaml' }, next: { $ref: '#/components/schemas/Link' } },
            example: { $ref: 'pets/1' },
            default: { $ref: 'pets/1' },
          },
        },
        examples: { link: { value: { $ref: 'pets/1' } } },
      },
    });
    const before = JSON.stringify(contents);
    const { spec, elsewhere } = withoutOtherFiles(contents);
    expect(elsewhere).toEqual([{ at: '#/components/schemas/Link/properties/example', ref: 'example.yaml' }]);
    expect(JSON.stringify(contents)).toBe(before);
    const expected = JSON.parse(before);
    expected.components.schemas.Link.properties.example = { title: 'example.yaml', description: note('example.yaml') };
    expect(spec).toEqual(expected);
  });

  it('keeps the rest of a list of paths that is partly in another file', () => {
    const { spec } = withoutOtherFiles(document({ paths: { $ref: 'paths.yaml', '/a': { get: {} } } }));
    expect(spec.paths).toEqual({ '/a': { get: {} } });
  });

  it('copies an object used in many places once, and ends when one holds itself', () => {
    const node: Record<string, unknown> = { type: 'object' };
    node.properties = { self: node };
    let wide: object = { type: 'string' };
    for (let i = 0; i < 40; i++) {
      wide = { allOf: [wide, wide] };
    }
    const { spec } = withoutOtherFiles(document({ components: { schemas: { node, wide } } }));
    expect(spec.components.schemas.node.properties.self).toEqual({});
    expect(spec.components.schemas.wide.allOf[0]).toBe(spec.components.schemas.wide.allOf[1]);
  });
});

describe('the preview of a document', () => {
  const fetched: string[] = [];
  const globals = globalThis as Record<string, any>;
  const { fetch, scrollTo } = globals;

  beforeEach(() => {
    fetched.length = 0;
    globals.fetch = async (url: string) => {
      fetched.push(url);
      throw new Error('offline');
    };
    globals.scrollTo = () => {};
    globals.structuredClone = globals.structuredClone || ((value: unknown) => JSON.parse(JSON.stringify(value)));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    Object.assign(globals, { fetch, scrollTo });
    jest.restoreAllMocks();
  });

  // shown, and its operations resolved
  const show = async (contents: object) => {
    const view = render(<SwaggerPreview text={JSON.stringify(contents)} />);
    await waitFor(() => expect(view.container.querySelector('.info .title')).toBeTruthy());
    await new Promise(resolve => setTimeout(resolve, 500));
    return view;
  };

  for (const version of ['2.0', '3.0.3', '3.1.0']) {
    it(`loads nothing by itself (${version})`, async () => {
      const schema = { $ref: `${HOST}/schema.json` };
      const media = { schema, examples: { one: { $ref: `${HOST}/one.json` }, two: { externalValue: `${HOST}/two.json` } } };
      const view = await show(document({
        info: { title: 'Pets', version: '1', description: `Hello <video src="${HOST}/a.mp4" autoplay></video><audio src="${HOST}/a.mp3"></audio>` },
        paths: {
          '/file': { $ref: `${HOST}/path.json` },
          '/a': {
            get: {
              parameters: [{ $ref: `${HOST}/limit.json` }],
              responses: { 200: { description: 'ok', schema, content: { 'application/json': media } }, 404: { $ref: `${HOST}/404.json` } },
            },
            post: { responses: { 200: { description: 'ok', schema: { type: 'object', default: { $ref: `${HOST}/default.json` } } } } },
          },
        },
        components: { securitySchemes: { login: { type: 'openIdConnect', openIdConnectUrl: `${HOST}/openid.json` } } },
      }, version));
      for (const operation of view.container.querySelectorAll('.opblock-summary-control')) {
        fireEvent.click(operation);
      }
      await waitFor(() => expect(view.container.textContent).toContain(note(`${HOST}/404.json`)));
      expect(view.container.textContent).toContain(note(`${HOST}/limit.json`));
      expect(view.getByTestId('spec-parts-elsewhere').textContent).toContain(`#/paths/~1file: ${HOST}/path.json`);
      expect(view.container.querySelector('video, audio')).toBeNull();
      expect(fetched).toEqual([]);
    }, 60000);

    it(`still sends what Try it out is asked to (${version})`, async () => {
      const server = version === '2.0' ? { host: '127.0.0.1:9', schemes: ['http'] } : { servers: [{ url: HOST }] };
      const view = await show(document({
        ...server,
        paths: { '/a': { get: { parameters: [{ $ref: 'limit.yaml' }], responses: { 200: { description: 'ok' } } } } },
      }, version));
      const click = async (selector: string) => {
        await waitFor(() => expect(view.container.querySelector(selector)).toBeTruthy());
        fireEvent.click(view.container.querySelector(selector)!);
      };
      await click('.opblock-summary-control');
      await click('.try-out__btn');
      await click('.execute');
      await waitFor(() => expect(fetched).toEqual([`${HOST}/a`]));
    }, 60000);
  }
});

it('lists an OpenID configuration as not loaded', () => {
  const login = { type: 'openIdConnect', openIdConnectUrl: `${HOST}/openid.json` };
  const { spec, elsewhere } = withoutOtherFiles(document({ components: { securitySchemes: { login } } }));
  expect(elsewhere).toEqual([{ at: '#/components/securitySchemes/login', ref: `${HOST}/openid.json` }]);
  expect(spec.components.securitySchemes.login).toEqual(login);
});

it('lists the first of very many parts in other files', async () => {
  const allOf = Array.from({ length: 1000 }, (_, index) => ({ $ref: `${index}.yaml` }));
  const view = render(<SwaggerPreview text={JSON.stringify(document({ components: { schemas: { All: { allOf } } } }))} />);
  const list = view.getByTestId('spec-parts-elsewhere');
  expect(list.textContent).toMatch(/1,?000 parts/);
  expect(list.querySelectorAll('li')).toHaveLength(201);
}, 60000);

it('shows images only from the app itself', () => {
  // (Swagger UI leaves images in descriptions to the page's policy)
  const policy = readFileSync(join(__dirname, '../../../../index.html'), 'utf8');
  expect(policy).toContain("img-src 'self' blob: data:;");
});
