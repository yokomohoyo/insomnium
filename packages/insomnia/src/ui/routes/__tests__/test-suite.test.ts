import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { database } from '../../../common/database';
import * as models from '../../../models';
import { loader, nextResponseName } from '../test-suite';

describe('nextResponseName()', () => {
  it.each([
    ['', 'response1'],
    ['const user = 1;', 'response1'],
    ['const response1 = await insomnia.send();\nconst response2 = await insomnia.send();', 'response3'],
  ])('numbers the response after the ones in the test: %j', (code, name) => {
    expect(nextResponseName(code)).toBe(name);
  });
});

describe('the test suite page loader', () => {
  beforeEach(globalBeforeEach);

  it('lists the requests in folders too, without loading their responses', async () => {
    const workspace = await models.workspace.create({ name: 'Pets' });
    const folder = await models.requestGroup.create({ parentId: workspace._id, name: 'Folder' });
    const top = await models.request.create({ parentId: workspace._id, name: 'Top' });
    const nested = await models.request.create({ parentId: folder._id, name: 'Nested' });
    await models.response.create({ parentId: nested._id });
    const suite = await models.unitTestSuite.create({ parentId: workspace._id, name: 'Suite' });
    const load = jest.spyOn(database, 'withDescendants');

    const { requests } = await loader({ request: {}, params: { workspaceId: workspace._id, testSuiteId: suite._id } } as any) as { requests: { _id: string }[] };

    expect(requests.map(({ _id }) => _id).sort()).toEqual([top._id, nested._id].sort());
    const loaded = (await Promise.all(load.mock.results.map(({ value }) => value as Promise<{ type: string }[]>))).flat();
    expect(loaded.map(({ type }) => type)).not.toContain(models.response.type);
    load.mockRestore();
  });
});
