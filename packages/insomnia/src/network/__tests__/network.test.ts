import { CurlHttpVersion, CurlNetrc } from '@getinsomnia/node-libcurl';
import { beforeEach, describe, expect, it } from '@jest/globals';
import electron from 'electron';
import fs from 'fs';
import { join as pathJoin, resolve as pathResolve } from 'path';

import { version } from '../../../package.json';
import { globalBeforeEach } from '../../__jest__/before-each';
import {
  AUTH_API_KEY,
  AUTH_AWS_IAM,
  AUTH_BASIC,
  AUTH_BEARER,
  AUTH_NETRC,
  CONTENT_TYPE_FILE,
  CONTENT_TYPE_FORM_DATA,
  CONTENT_TYPE_FORM_URLENCODED,
} from '../../common/constants';
import { filterHeaders } from '../../common/misc';
import { getRenderedRequestAndContext } from '../../common/render';
import { HttpVersions } from '../../common/settings';
import { _parseHeaders, getHttpVersion } from '../../main/network/libcurl-promise';
import { DEFAULT_BOUNDARY } from '../../main/network/multipart';
import { _getAwsAuthHeaders } from '../../main/network/parse-header-strings';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import type { Request } from '../../models/request';
import type { Settings } from '../../models/settings';
import * as networkUtils from '../network';
import { getSetCookiesFromResponseHeaders } from '../network';

// a request with the fields a test sets
const newRequest = (patch: object) => Object.assign(models.request.init(), patch) as Request;
// the body of what a send returned
const bodyOf = (response: object) => models.response.getBodyBuffer(response as Parameters<typeof models.response.getBodyBuffer>[0]);

window.app = electron.app;

const getRenderedRequest = async (args: Parameters<typeof getRenderedRequestAndContext>[0]) => (await getRenderedRequestAndContext(args)).request;

describe('sendCurlAndWriteTimeline()', () => {
  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
  });

  it('sends a generic request', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const cookies = [
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'barrrrr',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'notlocalhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'bar',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'localhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
    ];
    const cookieJar = await models.cookieJar.getOrCreateForParentId(workspace._id);
    await models.cookieJar.update(cookieJar, {
      parentId: workspace._id,
      cookies: cookies as Cookie[],
    });
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: 'application/json',
        },
        {
          name: 'Empty',
          value: '',
        },
      ],
      parameters: [
        {
          name: 'foo bar',
          value: 'hello&world',
        },
      ],
      method: 'POST',
      body: {
        mimeType: CONTENT_TYPE_FORM_URLENCODED,
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
        ],
      },
      url: 'http://localhost',
      authentication: {
        type: AUTH_BASIC,
        username: 'user',
        password: 'pass',
      },
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        COOKIELIST: [
          'notlocalhost\tFALSE\t/\tFALSE\t4000855249\tfoo\tbarrrrr',
          'localhost\tFALSE\t/\tFALSE\t4000855249\tfoo\tbar',
        ],
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: [
          'Content-Type: application/json',
          'Empty;',
          'Authorization: Basic dXNlcjpwYXNz',
          'Expect:',
          'Transfer-Encoding:',

          'Accept: */*',
          'Accept-Encoding:',
        ],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        POSTFIELDS: 'foo=bar',
        POST: 1,
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://localhost/?foo%20bar=hello%26world',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('keeps its connections, but for a send that asks for one of its own', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const renderedRequest = await getRenderedRequest({ request: newRequest({ _id: 'req_fresh', parentId: workspace._id, url: 'http://localhost' }) });
    const optionsOf = async (patch: object) =>
      JSON.parse(String(bodyOf(await networkUtils.sendCurlAndWriteTimeline({ ...renderedRequest, ...patch }, [], null, settings)))).options;

    const usual = await optionsOf({});
    expect(Object.keys(usual)).not.toEqual(expect.arrayContaining(['FRESH_CONNECT']));
    expect(Object.keys(usual)).not.toEqual(expect.arrayContaining(['FORBID_REUSE']));
    expect(await optionsOf({ freshConnection: false })).toEqual(usual);
    expect(await optionsOf({ freshConnection: true })).toEqual({ ...usual, FRESH_CONNECT: true, FORBID_REUSE: true });

    // what's sent for a test (a token request, a tag's) too, unless it says otherwise
    const inScope = async (patch: object) => JSON.parse(String(bodyOf(
      await networkUtils.sendCurlAndWriteTimeline({ ...renderedRequest, ...patch }, [], null, settings, undefined, { freshConnection: true })))).options;
    expect(await inScope({})).toMatchObject({ FRESH_CONNECT: true });
    expect(await inScope({ freshConnection: false })).toEqual(usual);
  });

  it('sends a urlencoded', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: CONTENT_TYPE_FORM_URLENCODED,
        },
      ],
      method: 'POST',
      body: {
        mimeType: CONTENT_TYPE_FORM_URLENCODED,
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
          {
            name: 'bar',
            value: '',
          },
          {
            name: '',
            value: 'value',
          },
        ],
      },
      url: 'http://localhost',
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        POST: 1,
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: [
          'Content-Type: application/x-www-form-urlencoded',
          'Expect:',
          'Transfer-Encoding:',
          'Accept: */*',
          'Accept-Encoding:',
        ],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        POSTFIELDS: 'foo=bar&bar=&=value',
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://localhost/',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('skips sending and storing cookies with setting', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const cookies = [
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'barrrrr',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'notlocalhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'barrrrr',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'localhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
    ];
    await models.cookieJar.create({
      parentId: workspace._id,
      cookies: cookies as Cookie[],
    });
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: 'application/json',
        },
      ],
      parameters: [
        {
          name: 'foo bar',
          value: 'hello&world',
        },
      ],
      method: 'GET',
      body: {
        mimeType: CONTENT_TYPE_FORM_URLENCODED,
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
        ],
      },
      url: 'http://localhost',
      authentication: {
        type: AUTH_BASIC,
        username: 'user',
        password: 'pass',
      },
      settingStoreCookies: false,
      settingSendCookies: false,
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        CUSTOMREQUEST: 'GET',
        ACCEPT_ENCODING: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: [
          'Content-Type: application/json',
          'Authorization: Basic dXNlcjpwYXNz',
          'Expect:',
          'Transfer-Encoding:',
          'Accept: */*',
          'Accept-Encoding:',
        ],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        POSTFIELDS: 'foo=bar',
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://localhost/?foo%20bar=hello%26world',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('sends a file', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    await models.cookieJar.create({
      parentId: workspace._id,
    });
    const fileName = pathResolve(pathJoin(__dirname, './testfile.txt'));
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: 'application/octet-stream',
        },
      ],
      url: 'http://localhost',
      method: 'POST',
      body: {
        mimeType: CONTENT_TYPE_FILE,
        fileName,
      },
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        POST: 1,
        ACCEPT_ENCODING: '',
        CUSTOMREQUEST: 'POST',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: [
          'Content-Type: application/octet-stream',
          'Expect:',
          'Transfer-Encoding:',
          'Accept: */*',
          'Accept-Encoding:',
        ],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        INFILESIZE_LARGE: 26,
        PROXY: '',
        READDATA: fs.readFileSync(fileName, 'utf8'),
        TIMEOUT_MS: 30000,
        UPLOAD: 1,
        URL: 'http://localhost/',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('sends multipart form data', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    await models.cookieJar.create({
      parentId: workspace._id,
    });
    const fileName = pathResolve(pathJoin(__dirname, './testfile.txt'));
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: 'multipart/form-data',
        },
      ],
      url: 'http://localhost',
      method: 'POST',
      body: {
        mimeType: CONTENT_TYPE_FORM_DATA,
        params: [
          // Should ignore value and send the file since type is set to file
          {
            name: 'foo',
            fileName: fileName,
            value: 'bar',
            type: 'file',
          }, // Some extra params
          {
            name: 'a',
            value: 'AA',
          },
          {
            name: 'baz',
            value: 'qux',
            disabled: true,
          },
        ],
      },
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        POST: 1,
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        CUSTOMREQUEST: 'POST',
        HTTPHEADER: [
          'Content-Type: multipart/form-data; boundary=X-INSOMNIA-BOUNDARY',
          'Expect:',
          'Transfer-Encoding:',
          'Accept: */*',
          'Accept-Encoding:',
        ],
        INFILESIZE_LARGE: 244,
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        READDATA: [
          `--${DEFAULT_BOUNDARY}`,
          'Content-Disposition: form-data; name="foo"; filename="testfile.txt"',
          'Content-Type: text/plain',
          '',
          fs.readFileSync(fileName),
          `--${DEFAULT_BOUNDARY}`,
          'Content-Disposition: form-data; name="a"',
          '',
          'AA',
          `--${DEFAULT_BOUNDARY}--`,
          '',
        ].join('\r\n'),
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://localhost/',
        UPLOAD: 1,
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('uses unix socket', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      url: 'http://unix:/my/socket:/my/path',
      method: 'GET',
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        CUSTOMREQUEST: 'GET',
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: ['Accept: */*', 'Accept-Encoding:', 'content-type:'],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://my/path',
        UNIX_SOCKET_PATH: '/my/socket',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('uses works with HEAD', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      url: 'http://localhost:3000/foo/bar',
      method: 'HEAD',
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        NOBODY: 1,
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: ['Accept: */*', 'Accept-Encoding:', 'content-type:'],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://localhost:3000/foo/bar',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('uses works with "unix" host', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      url: 'http://unix:3000/my/path',
      method: 'GET',
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        CUSTOMREQUEST: 'GET',
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: ['Accept: */*', 'Accept-Encoding:', 'content-type:'],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        PROXY: '',
        TIMEOUT_MS: 30000,
        URL: 'http://unix:3000/my/path',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('uses netrc', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      authentication: {
        type: AUTH_NETRC,
      },
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      settings,
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        CUSTOMREQUEST: 'GET',
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: ['Accept: */*', 'Accept-Encoding:', 'content-type:'],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        PROXY: '',
        TIMEOUT_MS: 30000,
        NETRC: CurlNetrc.Required,
        URL: '',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('disables ssl verification when configured to do so', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const cookies = [
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'barrrrr',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'notlocalhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
      {
        creation: new Date('2016-10-05T04:40:49.505Z'),
        key: 'foo',
        value: 'bar',
        expires: new Date('2096-10-12T04:40:49.000Z'),
        domain: 'localhost',
        path: '/',
        hostOnly: true,
        lastAccessed: new Date('2096-10-05T04:40:49.505Z'),
      },
    ];
    const cookieJar = await models.cookieJar.getOrCreateForParentId(workspace._id);
    await models.cookieJar.update(cookieJar, {
      parentId: workspace._id,
      cookies: cookies as Cookie[],
    });
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      headers: [
        {
          name: 'Content-Type',
          value: 'application/json',
        },
        {
          name: 'Empty',
          value: '',
        },
      ],
      parameters: [
        {
          name: 'foo bar',
          value: 'hello&world',
        },
      ],
      method: 'POST',
      body: {
        mimeType: CONTENT_TYPE_FORM_URLENCODED,
        params: [
          {
            name: 'foo',
            value: 'bar',
          },
        ],
      },
      url: 'http://localhost',
      authentication: {
        type: AUTH_BASIC,
        username: 'user',
        password: 'pass',
      },
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(
      renderedRequest,
      [],
      null,
      { ...settings, validateSSL: false },
    );
    const bodyBuffer = bodyOf(response);
    const body = JSON.parse(String(bodyBuffer));
    expect(body).toEqual({
      meta: {},
      features: {
        Raw: true,
      },
      options: {
        COOKIELIST: [
          'notlocalhost\tFALSE\t/\tFALSE\t4000855249\tfoo\tbarrrrr',
          'localhost\tFALSE\t/\tFALSE\t4000855249\tfoo\tbar',
        ],
        ACCEPT_ENCODING: '',
        COOKIEFILE: '',
        FOLLOWLOCATION: true,
        HTTPHEADER: [
          'Content-Type: application/json',
          'Empty;',
          'Authorization: Basic dXNlcjpwYXNz',
          'Expect:',
          'Transfer-Encoding:',
          'Accept: */*',
          'Accept-Encoding:',
        ],
        MAXREDIRS: 10,
        NOPROGRESS: true,
        PROTOCOLS_STR: 'http,https',
        REDIR_PROTOCOLS_STR: 'http,https',
        POSTFIELDS: 'foo=bar',
        POST: 1,
        PROXY: '',
        SSL_VERIFYHOST: 0, // should disable SSL
        SSL_VERIFYPEER: 0, // should disable SSL
        TIMEOUT_MS: 30000,
        URL: 'http://localhost/?foo%20bar=hello%26world',
        USERAGENT: `insomnium/${version}`,
        VERBOSE: true,
      },
    });
  });

  it('sets HTTP version', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
    });
    const renderedRequest = await getRenderedRequest({ request });
    const responseV1 = await networkUtils.sendCurlAndWriteTimeline(renderedRequest, [], null, {
      ...settings,
      preferredHttpVersion: HttpVersions.V1_0,
    });
    expect(JSON.parse(String(bodyOf(responseV1))).options.HTTP_VERSION).toBe('V1_0');
    expect(getHttpVersion(HttpVersions.V1_0).curlHttpVersion).toBe(CurlHttpVersion.V1_0);
    expect(getHttpVersion(HttpVersions.V1_1).curlHttpVersion).toBe(CurlHttpVersion.V1_1);
    expect(getHttpVersion(HttpVersions.V2PriorKnowledge).curlHttpVersion).toBe(CurlHttpVersion.V2PriorKnowledge);
    expect(getHttpVersion(HttpVersions.V2_0).curlHttpVersion).toBe(CurlHttpVersion.V2_0);
    expect(getHttpVersion(HttpVersions.v3).curlHttpVersion).toBe(CurlHttpVersion.v3);
    expect(getHttpVersion(HttpVersions.default).curlHttpVersion).toBe(undefined);
    expect(getHttpVersion('blah').curlHttpVersion).toBe(undefined);
  });

  it('lets a request override the global timeout, certificate validation and HTTP version', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const send = async (patch: Partial<Request>, globals: Partial<Settings> = {}) => {
      const request = newRequest({ _id: 'req_123', parentId: workspace._id, ...patch });
      const renderedRequest = await getRenderedRequest({ request });
      const response = await networkUtils.sendCurlAndWriteTimeline(renderedRequest, [], null, { ...settings, ...globals });
      return JSON.parse(String(bodyOf(response))).options;
    };

    const own = await send({ settingTimeout: 1500, settingValidateSSL: 'off', settingHttpVersion: HttpVersions.V1_1 });
    expect(own).toMatchObject({ TIMEOUT_MS: 1500, SSL_VERIFYHOST: 0, SSL_VERIFYPEER: 0, HTTP_VERSION: 'V1_1' });

    const noTimeout = await send({ settingTimeout: 0, settingValidateSSL: 'on' }, { validateSSL: false });
    expect(noTimeout.TIMEOUT_MS).toBe(0);
    expect(noTimeout.SSL_VERIFYPEER).toBeUndefined();

    const global = await send({}, { timeout: 2500, validateSSL: false, preferredHttpVersion: HttpVersions.V2_0 });
    expect(global).toMatchObject({ TIMEOUT_MS: 2500, SSL_VERIFYPEER: 0, HTTP_VERSION: 'V2_0' });
  });

  it("follows a redirect to another origin without the API key's header, and keeps it on the same one", async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const send = async (url: string) => {
      const request = newRequest({
        _id: 'req_123',
        parentId: workspace._id,
        url,
        headers: [{ name: 'Accept', value: 'application/json' }],
        authentication: { type: AUTH_API_KEY, key: 'X-Api-Key', value: 's3cret', addTo: 'header' },
      });
      const response = await networkUtils.sendCurlAndWriteTimeline(await getRenderedRequest({ request }), [], null, settings);
      return { response, sent: JSON.parse(String(bodyOf(response))).options };
    };

    const away = await send(`http://api.example.com/status/302?location=${encodeURIComponent('https://elsewhere.example.com/landing')}`);
    expect(away.sent.URL).toBe('https://elsewhere.example.com/landing');
    expect(away.sent.HTTPHEADER).toContain('Accept: application/json');
    expect(away.sent.HTTPHEADER.join('\n')).not.toContain('s3cret');
    // @ts-expect-error -- the send answered, so this is a response
    expect(away.response.statusCode).toBe(200);
    // libcurl doesn't follow it itself
    expect(away.sent.FOLLOWLOCATION).toBe(false);

    const home = await send(`http://api.example.com/status/307?location=${encodeURIComponent('/v2/items')}`);
    expect(home.sent.URL).toBe('http://api.example.com/v2/items');
    expect(home.sent.HTTPHEADER).toContain('X-Api-Key: s3cret');
  });

  it('takes the cookies a redirect sets along to where it goes', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const send = async (location: string) => {
      const request = newRequest({
        _id: 'req_123',
        parentId: workspace._id,
        url: `http://api.example.com/status/302?set-cookie=${encodeURIComponent('session=1; Path=/')}&location=${encodeURIComponent(location)}`,
        // followed here, not by libcurl
        authentication: { type: AUTH_API_KEY, key: 'X-Api-Key', value: 's3cret', addTo: 'header' },
        settingStoreCookies: false,
      });
      const response = await networkUtils.sendCurlAndWriteTimeline(await getRenderedRequest({ request }), [], null, settings);
      return JSON.parse(String(bodyOf(response))).options.COOKIELIST;
    };

    // (libcurl picks those for the host it's sent to)
    expect(await send('/home')).toEqual(['api.example.com\tFALSE\t/\tFALSE\t0\tsession\t1']);
  });

  it('keeps each cookie for the host that set it, whatever Location another answer names', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const kept = async (query: Record<string, string>) => {
      const request = newRequest({ _id: 'req_123', parentId: workspace._id, url: `http://api.example.com/?${Object.entries(query).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}` });
      await networkUtils.sendCurlAndWriteTimeline(await getRenderedRequest({ request }), [], null, settings);
      const jar = await models.cookieJar.getOrCreateForParentId(workspace._id);
      const cookies = jar.cookies.map(({ key, domain }) => `${key} ${domain}`).sort();
      await models.cookieJar.update(jar, { cookies: [] });
      return cookies;
    };
    const Location = 'Location: https://other.example.org/';

    expect(await kept({ 'before': `HTTP/1.1 103 Early Hints\r\n${Location}\r\n\r\n`, 'set-cookie': 'a=1' })).toEqual(['a api.example.com']);
    expect(await kept({ 'before': `HTTP/1.1 401 Unauthorized\r\n${Location}\r\nSet-Cookie: b=1\r\n\r\n`, 'set-cookie': 'a=1' })).toEqual(['a api.example.com', 'b api.example.com']);
    expect(await kept({ 'before': `HTTP/1.1 103 Early Hints\r\n${Location}\r\n\r\nHTTP/1.1 302 Found\r\nLocation: /b\r\nSet-Cookie: b=1\r\n\r\n`, 'reached': 'http://api.example.com/b', 'set-cookie': 'a=1' })).toEqual(['a api.example.com', 'b api.example.com']);
    // the last one's host is where libcurl says it is
    expect(await kept({ 'before': `HTTP/1.1 302 Found\r\n${Location}\r\nLocation: https://last.example.net/\r\n\r\n`, 'reached': 'https://last.example.net/', 'set-cookie': 'a=1' })).toEqual(['a last.example.net']);
    // (a redirect that isn't followed)
    expect(await kept({ 'location': 'https://other.example.org/', 'set-cookie': 'a=1' })).toEqual(['a api.example.com']);
    // redirects libcurl followed
    expect(await kept({
      'before': `HTTP/1.1 302 Found\r\n${Location}\r\nSet-Cookie: b=1\r\n\r\nHTTP/1.1 301 Moved\r\nLocation: //last.example.net/\r\nSet-Cookie: c=1\r\n\r\n`,
      'reached': 'https://last.example.net/',
      'set-cookie': 'a=1',
    })).toEqual(['a last.example.net', 'b api.example.com', 'c other.example.org']);
  });

  it('says in the timeline which cookies it saved, and which it could not', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const notes = async (...cookies: string[]) => {
      const query = cookies.map(cookie => `set-cookie=${encodeURIComponent(cookie)}`).join('&');
      const request = newRequest({ _id: 'req_123', parentId: workspace._id, url: `http://api.example.com/?${query}` });
      const { timelinePath } = await networkUtils.sendCurlAndWriteTimeline(await getRenderedRequest({ request }), [], null, settings);
      const timeline: { value: string }[] = JSON.parse(fs.readFileSync(timelinePath!, 'utf8'));
      return timeline.map(({ value }) => value).filter(value => /^(Saved|Rejected)/.test(value));
    };

    const elsewhere = 'b=2; Domain=other.example.org';
    expect(await notes('a=1')).toEqual(['Saved 1 cookie']);
    expect(await notes('a=1', 'c=3', elsewhere)).toEqual([expect.stringMatching(/^Rejected cookie: /), 'Saved 2 cookies']);
    expect(await notes(elsewhere)).toEqual([expect.stringMatching(/^Rejected cookie: /)]);
  });

  it("sends a cookie that doesn't expire", async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const cookie = { id: '1', key: 'a', value: '1', domain: 'api.example.com', path: '/', hostOnly: true, expires: 'Infinity' } as unknown as Cookie;
    const jar = await models.cookieJar.getOrCreateForParentId(workspace._id);
    await models.cookieJar.update(jar, { cookies: [cookie] });
    const request = newRequest({ _id: 'req_123', parentId: workspace._id, url: 'http://api.example.com/' });
    const response = await networkUtils.sendCurlAndWriteTimeline(await getRenderedRequest({ request }), [], null, settings);
    expect(JSON.parse(String(bodyOf(response))).options.COOKIELIST).toEqual(['api.example.com\tFALSE\t/\tFALSE\t0\ta\t1']);
  });

  it('checks the request\'s assertions against the response it keeps', async () => {
    const workspace = await models.workspace.create();
    const settings = await models.settings.getOrCreate();
    const request = newRequest({
      _id: 'req_123',
      parentId: workspace._id,
      url: 'http://localhost/',
      assertions: [
        { id: 'a1', source: 'status', operator: 'equals', value: '200' },
        { id: 'a2', source: 'jsonpath', property: '$.options.URL', operator: 'equals', value: 'http://localhost/' },
        { id: 'a3', source: 'status', operator: 'equals', value: '404' },
        { id: 'a4', source: 'status', operator: 'equals', value: '404', disabled: true },
      ],
    });
    const renderedRequest = await getRenderedRequest({ request });
    const response = await networkUtils.sendCurlAndWriteTimeline(renderedRequest, [], null, settings);
    const patch = await networkUtils.responseTransform(response, null, renderedRequest, {});

    expect(patch.assertionResults?.map(({ id, passed }) => ({ id, passed }))).toEqual([
      { id: 'a1', passed: true },
      { id: 'a2', passed: true },
      { id: 'a3', passed: false },
    ]);
    // a send that failed fails its assertions rather than skipping them
    const failed = await networkUtils.responseTransform({ elapsedTime: 0, error: 'Could not resolve host' }, null, renderedRequest, {});
    expect(failed.assertionResults?.every(({ passed }) => !passed)).toBe(true);
  });
});

describe('_getAwsAuthHeaders', () => {
  beforeEach(globalBeforeEach);

  it('should generate expected headers', () => {
    const authentication = {
      type: AUTH_AWS_IAM,
      accessKeyId: 'AKIA99999999',
      secretAccessKey: 'SAK9999999999999',
      sessionToken: 'ST99999999999999',
      region: 'us-west-2',
      service: 'ec2',
    };

    const headers = _getAwsAuthHeaders({
      authentication,
      url: 'https://ec2.us-west-2.amazonaws.com/path?query=q1',
      method: 'POST',
      contentTypeHeader: 'application/json',
      body: '{}',
    });

    expect(filterHeaders(headers, 'x-amz-date')[0].value).toMatch(/^\d{8}T\d{6}Z$/);
    expect(filterHeaders(headers, 'host')[0].value).toEqual('ec2.us-west-2.amazonaws.com');
    expect(filterHeaders(headers, 'authorization')[0].value).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA99999999\/\d{8}\/us-west-2\/ec2\/aws4_request, SignedHeaders=content-length;content-type;host;x-amz-date;x-amz-security-token, Signature=[a-z0-9]*$/,
    );
    expect(filterHeaders(headers, 'content-type')).toEqual([]);
  });

  it('should handle sparse request', () => {
    const authentication = {
      type: AUTH_AWS_IAM,
      accessKeyId: 'AKIA99999999',
      secretAccessKey: 'SAK9999999999999',
      sessionToken: 'ST99999999999999',
      region: 'us-west-2',
      service: 'ec2',
    };

    const headers = _getAwsAuthHeaders({
      authentication,
      url: 'https://example.com',
      method: 'GET',
    });
    expect(filterHeaders(headers, 'x-amz-date')[0].value).toMatch(/^\d{8}T\d{6}Z$/);
    expect(filterHeaders(headers, 'host')[0].value).toEqual('example.com');
    expect(filterHeaders(headers, 'authorization')[0].value).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIA99999999\/\d{8}\/us-west-2\/ec2\/aws4_request, SignedHeaders=host;x-amz-date;x-amz-security-token, Signature=[a-z0-9]*$/,
    );
    expect(filterHeaders(headers, 'content-type')).toEqual([]);
  });
});

describe('_parseHeaders', () => {
  it("adds a response's trailers to it, rather than taking them for another response", () => {
    const parsed = _parseHeaders(Buffer.from('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nTrailer: X-Sum\r\n\r\nX-Sum: abc\r\n\r\n'));
    expect(parsed.map(({ code }) => code)).toEqual([100, 200]);
    expect(parsed[1].headers).toEqual([{ name: 'Trailer', value: 'X-Sum' }, { name: 'X-Sum', value: 'abc' }]);
  });

  it('ends no line at a CR alone', () => {
    const parsed = _parseHeaders(Buffer.from('HTTP/1.1 200 OK\r\nX-Note: a\r\rHTTP/1.1 302 Found\rLocation: /b\r\rc\r\nX-Next: d\r\n\r\n'));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].headers).toEqual([{ name: 'X-Note', value: 'a\r\rHTTP/1.1 302 Found\rLocation: /b\r\rc' }, { name: 'X-Next', value: 'd' }]);
  });

  it('reads a header with no value, or no space before it', () => {
    const [{ headers }] = _parseHeaders(Buffer.from('HTTP/1.1 302 Found\r\nX-Empty:\r\nX-Space: \r\nLocation:https://a.example.com/\r\nX-Colon: b: c\r\n\r\n'));
    expect(headers).toEqual([
      { name: 'X-Empty', value: '' },
      { name: 'X-Space', value: '' },
      { name: 'Location', value: 'https://a.example.com/' },
      { name: 'X-Colon', value: 'b: c' },
    ]);
  });

  const basicHeaders = [
    'HTTP/1.1 301 Moved Permanently',
    'X-Powered-By: Express',
    'location: http://localhost:3000/',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Length: 17',
    'ETag: W/"11-WKzg6oYof0o8Mliwrz5pkw"',
    'Duplicate: foo',
    'Duplicate: bar',
    'Date: Mon, 13 Nov 2017 22:06:28 GMT',
    'Foo', // Invalid header
    '',
  ];
  const minimalHeaders = ['HTTP/1.1 301', ''];

  it('Parses single response headers', () => {
    expect(_parseHeaders(Buffer.from(basicHeaders.join('\n')))).toEqual([
      {
        code: 301,
        version: 'HTTP/1.1',
        reason: 'Moved Permanently',
        headers: [
          {
            name: 'X-Powered-By',
            value: 'Express',
          },
          {
            name: 'location',
            value: 'http://localhost:3000/',
          },
          {
            name: 'Content-Type',
            value: 'text/plain; charset=utf-8',
          },
          {
            name: 'Content-Length',
            value: '17',
          },
          {
            name: 'ETag',
            value: 'W/"11-WKzg6oYof0o8Mliwrz5pkw"',
          },
          {
            name: 'Duplicate',
            value: 'foo',
          },
          {
            name: 'Duplicate',
            value: 'bar',
          },
          {
            name: 'Date',
            value: 'Mon, 13 Nov 2017 22:06:28 GMT',
          },
          {
            name: 'Foo',
            value: '',
          },
        ],
      },
    ]);
  });

  it('Parses Windows newlines', () => {
    expect(_parseHeaders(Buffer.from(basicHeaders.join('\r\n')))).toEqual([
      {
        code: 301,
        version: 'HTTP/1.1',
        reason: 'Moved Permanently',
        headers: [
          {
            name: 'X-Powered-By',
            value: 'Express',
          },
          {
            name: 'location',
            value: 'http://localhost:3000/',
          },
          {
            name: 'Content-Type',
            value: 'text/plain; charset=utf-8',
          },
          {
            name: 'Content-Length',
            value: '17',
          },
          {
            name: 'ETag',
            value: 'W/"11-WKzg6oYof0o8Mliwrz5pkw"',
          },
          {
            name: 'Duplicate',
            value: 'foo',
          },
          {
            name: 'Duplicate',
            value: 'bar',
          },
          {
            name: 'Date',
            value: 'Mon, 13 Nov 2017 22:06:28 GMT',
          },
          {
            name: 'Foo',
            value: '',
          },
        ],
      },
    ]);
  });

  it('Parses multiple responses', () => {
    const blobs = basicHeaders.join('\r\n') + '\n' + minimalHeaders.join('\n');
    expect(_parseHeaders(Buffer.from(blobs))).toEqual([
      {
        code: 301,
        version: 'HTTP/1.1',
        reason: 'Moved Permanently',
        headers: [
          {
            name: 'X-Powered-By',
            value: 'Express',
          },
          {
            name: 'location',
            value: 'http://localhost:3000/',
          },
          {
            name: 'Content-Type',
            value: 'text/plain; charset=utf-8',
          },
          {
            name: 'Content-Length',
            value: '17',
          },
          {
            name: 'ETag',
            value: 'W/"11-WKzg6oYof0o8Mliwrz5pkw"',
          },
          {
            name: 'Duplicate',
            value: 'foo',
          },
          {
            name: 'Duplicate',
            value: 'bar',
          },
          {
            name: 'Date',
            value: 'Mon, 13 Nov 2017 22:06:28 GMT',
          },
          {
            name: 'Foo',
            value: '',
          },
        ],
      },
      {
        code: 301,
        headers: [],
        reason: '',
        version: 'HTTP/1.1',
      },
    ]);
  });
});

describe('getSetCookiesFromResponseHeaders', () => {
  it('defaults to empty array', () => {
    const headers: string[] = [];
    expect(getSetCookiesFromResponseHeaders(headers)).toEqual([]);
  });
  it('gets set-cookies', () => {
    const headers = [{ name: 'Set-Cookie', value: 'monster' }];
    expect(getSetCookiesFromResponseHeaders(headers)).toEqual(['monster']);
  });
  it('gets two case-insenstive set-cookies', () => {
    const headers = [{ name: 'Set-Cookie', value: 'monster' }, { name: 'set-cookie', value: 'mash' }];
    expect(getSetCookiesFromResponseHeaders(headers)).toEqual(['monster', 'mash']);
  });
});

describe('renderEventStreamConnection()', () => {
  beforeEach(globalBeforeEach);

  const renderEventStream = async (patch: Partial<Request>) => {
    const workspace = await models.workspace.create();
    const environment = await models.environment.create({
      parentId: workspace._id,
      data: { base: 'http://localhost:4000', topic: 'news', since: '42', trace: 'abc', token: 's3cret', apiKey: 'k3y' },
    });
    const request = await models.request.create({
      parentId: workspace._id,
      url: '{{ base }}/events/:topic',
      headers: [{ name: 'Accept', value: 'text/event-stream' }],
      ...patch,
    });
    return networkUtils.renderEventStreamConnection(request, environment._id);
  };

  it('renders the url with params, path segments and auth query params', async () => {
    const connection = await renderEventStream({
      parameters: [{ name: 'since', value: '{{ since }}' }, { name: 'off', value: '1', disabled: true }],
      segmentParams: [{ name: 'topic', value: '{{ topic }}' }],
      authentication: [{ type: AUTH_API_KEY, key: 'api_key', value: '{{ apiKey }}', addTo: 'queryParams' }],
    });
    expect(connection.url).toBe('http://localhost:4000/events/news?since=42&api_key=k3y');
  });

  it('sends rendered, enabled headers plus the auth strategies\' headers', async () => {
    const connection = await renderEventStream({
      headers: [
        { name: 'Accept', value: 'text/event-stream' },
        { name: 'X-Trace', value: '{{ trace }}' },
        { name: 'X-Off', value: 'nope', disabled: true },
      ],
      authentication: [{ type: AUTH_BEARER, token: '{{ token }}' }],
    });
    expect(connection.headers).toEqual([
      { name: 'Accept', value: 'text/event-stream' },
      { name: 'X-Trace', value: 'abc' },
      { name: 'Authorization', value: 'Bearer s3cret' },
    ]);
  });

  it('suppresses the user agent when its header is disabled', async () => {
    const connection = await renderEventStream({
      headers: [{ name: 'User-Agent', value: 'custom', disabled: true }],
    });
    expect(connection.suppressUserAgent).toBe(true);
    expect(connection.headers).toEqual([]);
  });

  it('rejects a header value that would inject another header line', async () => {
    await expect(renderEventStream({
      authentication: [{ type: AUTH_BEARER, token: 'x\r\nX-Injected: 1' }],
    })).rejects.toThrow(/header 'Authorization' contains a CR, LF, or NUL/);
  });

  it('routes a unix socket url to its socket path', async () => {
    const connection = await renderEventStream({ url: 'http://unix:/tmp/sse.sock:/events' });
    expect(connection.socketPath).toBe('/tmp/sse.sock');
    expect(connection.url).toBe('http://events');
  });

  it('renders and keeps the method and body, which the stream sends', async () => {
    const connection = await renderEventStream({
      method: 'POST',
      body: { mimeType: 'application/json', text: '{ "topic": "{{ topic }}" }' },
    });
    expect(connection.method).toBe('POST');
    expect(connection.body).toEqual({ mimeType: 'application/json', text: '{ "topic": "news" }' });
  });

  it('keeps the request\'s cookie and redirect settings', async () => {
    const connection = await renderEventStream({
      settingSendCookies: false,
      settingStoreCookies: false,
      settingFollowRedirects: 'off',
      settingRebuildPath: false,
    });
    expect(connection).toMatchObject({
      settingSendCookies: false,
      settingStoreCookies: false,
      settingFollowRedirects: 'off',
      settingRebuildPath: false,
      cookies: [],
    });
  });
});
