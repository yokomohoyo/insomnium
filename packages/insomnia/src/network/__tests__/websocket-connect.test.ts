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
