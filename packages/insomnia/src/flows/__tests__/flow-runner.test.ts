import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { appFlowRunner } from '../flow-runner';

jest.mock('../../network/runner', () => ({ sendForRun: jest.fn() }));
jest.mock('../../network/network', () => ({ cancelCurlAndWriteTimeline: jest.fn() }));

const { sendForRun } = require('../../network/runner');
const { cancelCurlAndWriteTimeline } = require('../../network/network');

describe('appFlowRunner', () => {
  beforeEach(globalBeforeEach);

  it("cancels the send in flight when the flow is stopped, wherever it runs (MCP's runs are in the main process)", async () => {
    const workspace = await models.workspace.create({ name: 'Pets' });
    const request = await models.request.create({ parentId: workspace._id, url: 'http://127.0.0.1/slow' });
    // a send cancelled in the main process never settles
    sendForRun.mockImplementation(() => new Promise(() => {}));

    const stop = new AbortController();
    const sent = appFlowRunner({ workspaceId: workspace._id }).send(request._id, {}, stop.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    stop.abort();

    await expect(sent).rejects.toThrow('Stopped');
    expect(cancelCurlAndWriteTimeline).toHaveBeenCalledWith(request._id);
    // so one still being prepared isn't sent
    expect(sendForRun).toHaveBeenCalledWith(expect.objectContaining({ _id: request._id }), expect.objectContaining({ signal: stop.signal }));
  });

  it("doesn't start a send once it's stopped", async () => {
    const workspace = await models.workspace.create({ name: 'Pets' });
    const request = await models.request.create({ parentId: workspace._id, url: 'http://127.0.0.1/' });
    sendForRun.mockClear();
    await expect(appFlowRunner({ workspaceId: workspace._id }).send(request._id, {}, AbortSignal.abort())).rejects.toThrow('Stopped');
    expect(sendForRun).not.toHaveBeenCalled();
  });
});
