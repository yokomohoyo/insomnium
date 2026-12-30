import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { setRequestPolicy } from '../../../network/request-policy';
import { eventStreams } from '../curl';

jest.mock('electron', () => {
  const electron = jest.requireActual('../../../__mocks__/electron') as { app: object };
  const app = { ...electron.app, on: () => undefined };
  const mocked = { ...electron, app, BrowserWindow: { getAllWindows: () => [] } };
  return { ...mocked, __esModule: true, default: mocked };
});
const mockSentTo: string[] = [];
jest.mock('../libcurl-promise', () => ({
  createConfiguredCurlInstance: ({ finalUrl }: { finalUrl: string }) => {
    mockSentTo.push(finalUrl);
    throw new Error('stopped by the test');
  },
}));

describe('an event stream under a host policy', () => {
  beforeEach(globalBeforeEach);
  afterEach(() => {
    setRequestPolicy(null);
    mockSentTo.length = 0;
  });

  const open = async (url: string) => {
    const workspace = await models.workspace.create({ name: 'Streams' });
    const request = await models.request.create({ parentId: workspace._id, url });
    await eventStreams.open({
      requestId: request._id, workspaceId: workspace._id, url, method: 'GET', headers: [], authentication: [], cookies: [],
      cookieJar: { cookies: [] }, suppressUserAgent: false, settingSendCookies: false, settingStoreCookies: false,
      settingFollowRedirects: 'off', settingRebuildPath: true, body: {},
    } as unknown as Parameters<typeof eventStreams.open>[0]);
    // (it's stored without being waited for)
    for (let tries = 0; tries < 100; tries++) {
      const [response] = await models.response.findByParentId(request._id);
      if (response?.error) {
        return response.error;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return 'no answer';
  };

  it("isn't opened when its host isn't written plainly", async () => {
    setRequestPolicy(() => undefined);
    expect(await open('http://one.test%2e/x')).toMatch(/isn't written plainly/);
    expect(mockSentTo).toEqual([]);
  });

  it('is opened when it is, and without a policy as it always was', async () => {
    expect(await open('http://one.test%2e/x')).toBe('stopped by the test');
    setRequestPolicy(() => undefined);
    expect(await open('http://one.test/x')).toBe('stopped by the test');
    expect(mockSentTo).toEqual(['http://one.test%2e/x', 'http://one.test/x']);
  });
});
