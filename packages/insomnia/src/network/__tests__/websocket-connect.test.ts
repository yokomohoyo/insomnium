import { beforeEach, expect, it } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { renderWebSocketConnection } from '../websocket-connect';

window.app = electron.app;

beforeEach(globalBeforeEach);

it("fills in the URL's :name parts, rendered", async () => {
  const workspace = await models.workspace.create({ name: 'Chat' });
  const environment = await models.environment.getOrCreateForParentId(workspace._id);
  await models.environment.update(environment, { data: { room: '42' } });
  const request = await models.webSocketRequest.create({
    parentId: workspace._id,
    url: 'ws://localhost:4010/rooms/:id',
    parameters: [{ name: 'q', value: '1' }],
    segmentParams: [{ id: 'seg_1', name: 'id', value: '{{ room }}' }],
  });
  expect((await renderWebSocketConnection(request, environment._id, workspace._id)).url).toBe('ws://localhost:4010/rooms/42?q=1');
});

it("goes with a test user's own cookies, and the collection's for any other environment", async () => {
  const workspace = await models.workspace.create({ name: 'Chat' });
  const base = await models.environment.getOrCreateForParentId(workspace._id);
  const ana = await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } });
  const plain = await models.environment.create({ parentId: base._id, name: 'Staging' });
  const request = await models.webSocketRequest.create({ parentId: workspace._id, url: 'ws://localhost:4010/' });
  for (const [id, value] of [[ana._id, 'one'], [base._id, 'shared']]) {
    await models.cookieJar.update(await models.cookieJar.getForSending(workspace._id, id), { cookies: [{ id: value, key: 'sid', value, domain: 'localhost', path: '/', expires: 'Infinity' } as any] });
  }
  const sent = async (id: string) => (await renderWebSocketConnection(request, id, workspace._id)).cookieJar.cookies.map(({ value }) => value);
  expect([await sent(ana._id), await sent(plain._id), await sent(base._id)]).toEqual([['one'], ['shared'], ['shared']]);
});
