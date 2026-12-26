import { beforeEach, expect, it } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { registerCollectionTools } from '../collections';
import { registerDiscoveryTools } from '../discover';
import { registerEnvironmentTools } from '../environments';
import { registerRequestTools } from '../requests';

window.app = electron.app;

type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const handlers: Record<string, Handler> = {};
const server = { tool: (name: string, ...rest: unknown[]) => {
  handlers[name] = rest[rest.length - 1] as Handler;
} } as any;
[registerCollectionTools, registerDiscoveryTools, registerEnvironmentTools, registerRequestTools].forEach(register => register(server));

beforeEach(async () => {
  await globalBeforeEach();
  await models.project.all();
});

it("no tool shows a URL's credentials", async () => {
  const workspace = await models.workspace.create({ name: 'Shop' });
  const url = 'https://ana:hunter2@x.example.com/orders?api_key=s3cretkey';
  const request = await models.request.create({ parentId: workspace._id, name: 'orders', url });
  const response = await models.response.create({ parentId: request._id, url, statusCode: 200 });
  for (const [name, args] of [
    ['list_requests', { workspaceId: workspace._id, limit: 50, offset: 0 }],
    ['search', { query: 'orders', limit: 50 }],
    ['list_responses', { requestId: request._id, limit: 10 }],
    ['get_response', { responseId: response._id }],
    ['get_last_response', { requestId: request._id }],
  ] as const) {
    const { content: [{ text }] } = await handlers[name](args);
    expect(text).toContain('x.example.com');
    expect([name, /hunter2|s3cretkey/.test(text)]).toEqual([name, false]);
  }
  // nor finds one by it, which would let it be guessed
  expect(JSON.parse((await handlers.search({ query: 's3cretkey', limit: 50 })).content[0].text).total).toBe(0);
});

it('a workspace that is not there is said, not made up', async () => {
  for (const name of ['list_cookies', 'list_environments', 'get_active_environment', 'set_active_environment']) {
    const { isError, content: [{ text }] } = await handlers[name]({ workspaceId: 'wrk_nope', environmentId: null, showValues: false });
    expect([name, isError, text]).toEqual([name, true, expect.stringContaining('workspace not found')]);
  }
  expect(await models.cookieJar.all()).toEqual([]);
  expect(await models.environment.all()).toEqual([]);
});
