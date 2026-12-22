import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { CONTENT_TYPE_GRAPHQL } from '../../common/constants';
import { newBodyGraphQL, updateMimeType } from '../../ui/components/dropdowns/content-type-dropdown';
import * as models from '../index';

// a document as an older version stored it
const migrate = (doc: object) => models.request.migrate(doc as Parameters<typeof models.request.migrate>[0]);

describe('init()', () => {
  beforeEach(globalBeforeEach);

  it('contains all required fields', async () => {
    Date.now = jest.fn<() => number>().mockReturnValue(1478795580200);
    expect(models.request.init()).toEqual({
      isPrivate: false,
      authentication: [],
      body: {},
      headers: [],
      metaSortKey: -1478795580200,
      method: 'GET',
      name: 'New Request',
      description: '',
      parameters: [],
      segmentParams: [],
      url: '',
      settingStoreCookies: true,
      settingSendCookies: true,
      settingDisableRenderRequestBody: false,
      settingEncodeUrl: true,
      settingRebuildPath: true,
      settingFollowRedirects: 'global',
    });
  });
});

describe('create()', () => {
  beforeEach(globalBeforeEach);

  it('creates a valid request', async () => {
    Date.now = jest.fn<() => number>().mockReturnValue(1478795580200);
    const request = await models.request.create({
      name: 'Test Request',
      parentId: 'fld_124',
      description: 'A test Request',
    });
    const expected = {
      _id: 'req_cc1dd2ca4275747aa88199e8efd42403',
      isPrivate: false,
      created: 1478795580200,
      modified: 1478795580200,
      parentId: 'fld_124',
      type: 'Request',
      authentication: [],
      description: 'A test Request',
      body: {},
      headers: [],
      metaSortKey: -1478795580200,
      method: 'GET',
      name: 'Test Request',
      parameters: [],
      url: '',
      segmentParams: [],
      settingStoreCookies: true,
      settingSendCookies: true,
      settingDisableRenderRequestBody: false,
      settingEncodeUrl: true,
      settingRebuildPath: true,
      settingFollowRedirects: 'global',
    };
    expect(request).toEqual(expected);
    expect(await models.request.getById(expected._id)).toEqual(expected);
  });

  it('fails when missing parentId', async () => {
    Date.now = jest.fn<() => number>().mockReturnValue(1478795580200);
    expect(() =>
      models.request.create({
        name: 'Test Request',
      }),
    ).toThrow('New Requests missing `parentId`');
  });
});

describe('updateMimeType()', () => {
  beforeEach(globalBeforeEach);

  it('adds header when does not exist', async () => {
    const request = await models.request.create({
      name: 'My Request',
      parentId: 'fld_1',
    });
    expect(request).not.toBeNull();
    const newRequest = await updateMimeType(request, 'text/html');
    expect(newRequest.headers).toEqual([
      {
        name: 'Content-Type',
        value: 'text/html',
      },
    ]);
  });

  it('replaces header when exists', async () => {
    const request = await models.request.create({
      name: 'My Request',
      parentId: 'fld_1',
      headers: [
        {
          name: 'content-tYPE',
          value: 'application/json',
        },
        {
          name: 'foo',
          value: 'bar',
        },
        {
          // @ts-expect-error -- invalid header on purpose
          bad: true,
        },
        // @ts-expect-error -- invalid header on purpose
        null,
      ],
    });
    expect(request).not.toBeNull();
    const newRequest = await updateMimeType(request, 'text/html');
    expect(newRequest.headers).toEqual([
      {
        name: 'Content-Type',
        value: 'text/html',
      },
      {
        name: 'foo',
        value: 'bar',
      },
      {
        bad: true,
      },
      null,
    ]);
  });

  it('replaces header when exists2', async () => {
    const request = await models.request.create({
      name: 'My Request',
      parentId: 'fld_1',
      headers: [
        {
          name: 'content-tYPE',
          value: 'application/json',
        },
      ],
    });
    expect(request).not.toBeNull();
    const newRequest = await updateMimeType(request, 'text/html');
    expect(newRequest.headers).toEqual([
      {
        name: 'Content-Type',
        value: 'text/html',
      },
    ]);
  });

  it('removes existing content-type when set to null (i.e. no body)', async () => {
    const request = await models.request.create({
      name: 'My Request',
      parentId: 'fld_1',
      headers: [
        {
          name: 'content-tYPE',
          value: 'application/json',
        },
      ],
    });
    expect(request).not.toBeNull();
    const newRequest = await updateMimeType(request, null);
    expect(newRequest.body).toEqual({});
    expect(newRequest.headers).toEqual([]);
  });
});

describe('migrate()', () => {
  beforeEach(globalBeforeEach);

  it('migrates basic case', () => {
    const original = {
      headers: [],
      body: 'hello world!',
    };
    const expected = {
      headers: [],
      body: {
        mimeType: '',
        text: 'hello world!',
      },
      authentication: [],
      url: '',
    };
    expect(migrate(original)).toEqual(expected);
  });

  it('migrates form-urlencoded', () => {
    const original = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded',
        },
      ],
      body: 'foo=bar&baz={{ hello }}',
    };
    const expected = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded',
        },
      ],
      body: {
        mimeType: 'application/x-www-form-urlencoded',
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
          {
            name: 'baz',
            value: '{{ hello }}',
          },
        ],
      },
      authentication: [],
      url: '',
    };
    expect(migrate(original)).toEqual(expected);
  });

  it('migrates form-urlencoded with charset', () => {
    const original = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded; charset=utf-8',
        },
      ],
      body: 'foo=bar&baz={{ hello }}',
    };
    const expected = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded; charset=utf-8',
        },
      ],
      body: {
        mimeType: 'application/x-www-form-urlencoded',
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
          {
            name: 'baz',
            value: '{{ hello }}',
          },
        ],
      },
      authentication: [],
      url: '',
    };
    expect(migrate(original)).toEqual(expected);
  });

  it('migrates form-urlencoded malformed', () => {
    const original = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded',
        },
      ],
      body: '{"foo": "bar"}',
    };
    const expected = {
      headers: [
        {
          name: 'content-type',
          value: 'application/x-www-form-urlencoded',
        },
      ],
      body: {
        mimeType: 'application/x-www-form-urlencoded',
        params: [
          {
            name: '{"foo": "bar"}',
            value: '',
          },
        ],
      },
      authentication: [],
      url: '',
    };
    expect(migrate(original)).toEqual(expected);
  });

  it('migrates mime-type', () => {
    const contentToMimeMap = {
      'application/json; charset=utf-8': 'application/json',
      'text/plain': 'text/plain',
      malformed: 'malformed',
    };

    for (const contentType of Object.keys(contentToMimeMap)) {
      const original = {
        headers: [
          {
            name: 'content-type',
            value: contentType,
          },
        ],
        body: '',
      };
      const expected = {
        headers: [
          {
            name: 'content-type',
            value: contentType,
          },
        ],
        body: {
          mimeType: contentToMimeMap[contentType as keyof typeof contentToMimeMap],
          text: '',
        },
        authentication: [],
        url: '',
      };
      expect(migrate(original)).toEqual(expected);
    }
  });

  it('skips migrate for schema 1', () => {
    const original = {
      body: {
        mimeType: 'text/plain',
        text: 'foo',
      },
    };
    expect(migrate(original)).toBe(original);
  });

  it('migrates with weird data', () => {
    const newBody = {
      body: {
        mimeType: '',
        text: 'foo bar!',
      },
    };
    const stringBody = {
      body: 'foo bar!',
    };
    const nullBody = {
      body: null,
    };
    const noBody = {};
    const expected = {
      body: {
        mimeType: '',
        text: 'foo bar!',
      },
      authentication: [],
      url: '',
    };
    const expected2 = {
      body: {},
      authentication: [],
      url: '',
    };
    expect(migrate(newBody)).toEqual(expected);
    expect(migrate(stringBody)).toEqual(expected);
    expect(migrate(nullBody)).toEqual(expected2);
    expect(migrate(noBody)).toEqual(expected2);
  });

  it('migrates from initModel()', async () => {
    Date.now = jest.fn<() => number>().mockReturnValue(1478795580200);
    const original = {
      _id: 'req_123',
      headers: [],
      body: 'hello world!',
    };
    const expected = {
      _id: 'req_123',
      isPrivate: false,
      type: 'Request',
      url: '',
      created: 1478795580200,
      modified: 1478795580200,
      metaSortKey: -1478795580200,
      name: 'New Request',
      description: '',
      method: 'GET',
      headers: [],
      authentication: [],
      parameters: [],
      parentId: null,
      body: {
        mimeType: '',
        text: 'hello world!',
      },
      segmentParams: [],
      settingStoreCookies: true,
      settingSendCookies: true,
      settingDisableRenderRequestBody: false,
      settingEncodeUrl: true,
      settingRebuildPath: true,
      settingFollowRedirects: 'global',
    };
    const migrated = await models.initModel(models.request.type, original);
    expect(migrated).toEqual(expected);
  });
});

describe('newBodyGraphQL()', () => {
  it('strips \\\\n characters', () => {
    const input =
      '{"query": "query getCustomer() {\\\\n id\\\\n name\\\\n email\\\\n __typename\\\\n }\\\\n"}';
    const expectedTextOutput = '{"query": "query getCustomer() { id name email __typename }"}';
    const actualOutput = newBodyGraphQL(input);
    expect(actualOutput).toEqual({
      mimeType: CONTENT_TYPE_GRAPHQL,
      text: expectedTextOutput,
    });
  });

  it('does nothing to empty string', () => {
    const input = '';
    const expectedTextOutput = '';
    const actualOutput = newBodyGraphQL(input);
    expect(actualOutput).toEqual({
      mimeType: CONTENT_TYPE_GRAPHQL,
      text: expectedTextOutput,
    });
  });

  it('does nothing to object that has no \\\\n characters', () => {
    const input = '{ "foo": "bar" }';
    const expectedTextOutput = '{ "foo": "bar" }';
    const actualOutput = newBodyGraphQL(input);
    expect(actualOutput).toEqual({
      mimeType: CONTENT_TYPE_GRAPHQL,
      text: expectedTextOutput,
    });
  });
});

describe('optional keys', () => {
  beforeEach(globalBeforeEach);

  it('keeps the per-request overrides through the database, and adds none to a request without them', async () => {
    const plain = await models.request.create({ parentId: 'fld_1' });
    expect(Object.keys(await models.request.getById(plain._id) || {})).not.toContain('settingTimeout');

    const request = await models.request.create({ parentId: 'fld_1', settingTimeout: 1500 });
    await models.request.update(request, { settingValidateSSL: 'off', settingHttpVersion: 'V1_1' });

    expect(await models.request.getById(request._id)).toMatchObject({ settingTimeout: 1500, settingValidateSSL: 'off', settingHttpVersion: 'V1_1' });
  });

  it('keeps assertions on a request, and their results on its response', async () => {
    const assertions = [{ id: 'asrt_1', source: 'status' as const, operator: 'equals' as const, value: '200' }];
    const request = await models.request.create({ parentId: 'fld_1', assertions });
    expect((await models.request.getById(request._id))?.assertions).toEqual(assertions);

    const assertionResults = [{ id: 'asrt_1', passed: true, actual: '200', message: 'Status code equals 200' }];
    const response = await models.response.create({ parentId: request._id, statusCode: 200, assertionResults });
    expect((await models.response.getById(response._id))?.assertionResults).toEqual(assertionResults);
  });

  it('still prunes keys the model does not know', async () => {
    const request = await models.request.create({ parentId: 'fld_1', notAField: true } as any);
    expect(await models.request.getById(request._id)).not.toHaveProperty('notAField');
  });
});

describe('isEventStreamRequest()', () => {
  it('goes by the Accept header that is sent, in any case', () => {
    const streams = (header: object) => models.request.isEventStreamRequest({ type: models.request.type, headers: [header] } as any);
    expect(streams({ name: 'Accept', value: 'text/event-stream' })).toBe(true);
    expect(streams({ name: 'accept', value: 'text/event-stream' })).toBe(true);
    expect(streams({ name: 'Accept', value: 'text/event-stream', disabled: true })).toBe(false);
    expect(streams({ name: 'Accept', value: 'application/json' })).toBe(false);
  });
});
