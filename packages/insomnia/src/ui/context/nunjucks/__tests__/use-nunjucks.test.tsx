import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react';
import fs from 'fs';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { useNunjucks } from '../use-nunjucks';

const data: Record<string, unknown> = {};
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useRouteLoaderData: (id: string) => data[id],
}));

describe('useNunjucks()', () => {
  beforeEach(globalBeforeEach);

  it('shows a request without looking at a network share that a tag, or a variable, names', async () => {
    const tag = "{% file '//nas/share/token.txt' %}";
    const workspace = await models.workspace.create({ name: 'Shared' });
    const environment = await models.environment.getOrCreateForParentId(workspace._id);
    const activeEnvironment = await models.environment.update(environment, { data: { token: tag } });
    data['request/:requestId'] = { activeRequest: await models.request.create({ parentId: workspace._id, url: tag }) };
    data[':workspaceId'] = { activeWorkspace: workspace, activeEnvironment };

    const read = jest.spyOn(fs, 'readFileSync');
    const { result } = renderHook(() => useNunjucks());
    await expect(result.current.handleRender(tag)).rejects.toThrow('is on a network share');
    await result.current.handleRender('{{ token }}').catch(() => {});
    expect(read.mock.calls.filter(([path]) => String(path).includes('nas'))).toEqual([]);
    read.mockRestore();
  });
});
