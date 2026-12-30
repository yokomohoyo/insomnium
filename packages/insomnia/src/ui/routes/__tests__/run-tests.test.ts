import { beforeEach, describe, expect, it } from '@jest/globals';
import type { ActionFunctionArgs } from 'react-router-dom';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { runAllTestsAction, runTestAction } from '../actions';

describe('Run Tests', () => {
  let workspaceId: string;
  let testSuiteId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Pets' }))._id;
    testSuiteId = (await models.unitTestSuite.create({ parentId: workspaceId, name: 'Empty' }))._id;
  });

  it('runs nothing for a suite with no tests, and shows no result', async () => {
    const result = await runAllTestsAction({
      request: {},
      params: { organizationId: 'org', projectId: 'proj', workspaceId, testSuiteId },
    } as unknown as ActionFunctionArgs);
    expect(result).toBeNull();
    expect(await models.unitTestResult.all()).toEqual([]);
  });

  // (there's no window to ask in here, which is a no)
  it("runs no test that wasn't written here without a yes", async () => {
    const ran = globalThis as { testRan?: boolean };
    const test = await models.unitTest.create({ parentId: testSuiteId, name: 'From elsewhere', code: 'globalThis.testRan = true;' });
    const params = { organizationId: 'org', projectId: 'proj', workspaceId, testSuiteId, testId: test._id };
    for (const run of [runAllTestsAction, runTestAction]) {
      expect(await run({ request: {}, params } as unknown as ActionFunctionArgs)).toBeNull();
    }
    expect(ran.testRan).toBeUndefined();
    expect(await models.unitTestResult.all()).toEqual([]);
  });
});
