import { beforeEach, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '..';

beforeEach(globalBeforeEach);

it('keeps every response when the limit is below none', async () => {
  const settings = await models.settings.getOrCreate();
  await models.settings.update(settings, { maxHistoryResponses: -1 });
  const request = await models.request.create({ parentId: 'wrk_1' });
  for (let i = 0; i < 3; i++) {
    await models.response.create({ parentId: request._id, statusCode: 200 + i }, -1);
  }
  expect(await models.response.findByParentId(request._id)).toHaveLength(3);
  await models.response.create({ parentId: request._id, statusCode: 204 }, 2);
  // the two before it, and itself
  expect(await models.response.findByParentId(request._id)).toHaveLength(3);
});

it("keeps a test suite's last few results", async () => {
  for (let i = 0; i < 8; i++) {
    await models.unitTestResult.create({ parentId: 'uts_1', results: { i } });
  }
  await models.unitTestResult.create({ parentId: 'uts_2', results: {} });
  const all = await models.unitTestResult.all();
  expect(all.filter(({ parentId }) => parentId === 'uts_1').length).toBeLessThanOrEqual(6);
  expect(all.some(({ results }) => results.i === 7)).toBe(true);
  expect(all.filter(({ parentId }) => parentId === 'uts_2')).toHaveLength(1);
});
