import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../index';

describe('saves that come at once', () => {
  beforeEach(globalBeforeEach);

  it('make one message for a WebSocket request, with the last value', async () => {
    await Promise.all(['a', 'ab', 'abc'].map(value =>
      models.webSocketPayload.updateOrCreateByParentId('ws-req_1', { value })));

    const payloads = await models.webSocketPayload.all();
    expect(payloads).toHaveLength(1);
    expect(payloads[0].value).toBe('abc');
  });

  it('keep each other\'s fields, from the same old copy of the document', async () => {
    const request = await models.request.create({ parentId: 'wrk_1', url: '/first', name: 'One' });
    await Promise.all([
      models.request.update(request, { url: '/second' }),
      models.request.update(request, { name: 'Two' }),
    ]);

    expect(await models.request.getById(request._id)).toMatchObject({ url: '/second', name: 'Two' });
  });
});
