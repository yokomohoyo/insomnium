import { beforeEach, expect, it, jest } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { getRenderContext, render, RENDER_PURPOSE_SEND } from '../../../common/render';
import * as models from '../../../models';

window.app = electron.app;
jest.spyOn(console, 'log').mockImplementation(() => {});

beforeEach(globalBeforeEach);

it("sends a request another one reads with that one's environment, or else the active one", async () => {
  await models.project.all();
  await models.workspace.create({ _id: 'wrk_1', parentId: 'proj_1' });
  const base = await models.environment.getOrCreateForParentId('wrk_1');
  const [ana, ben] = await Promise.all(['ana', 'ben'].map(name =>
    models.environment.create({ parentId: base._id, name, data: { user: name } })));
  const meta = await models.workspaceMeta.getOrCreateByParentId('wrk_1');
  await models.workspaceMeta.update(meta, { activeEnvironmentId: ana._id });
  const signIn = await models.request.create({ parentId: 'wrk_1', url: 'http://localhost/{{ _.user }}' });
  const request = await models.request.create({ parentId: 'wrk_1' });

  // (the mocked libcurl answers with what it was given)
  const sentWith = async (environmentId: string) => JSON.parse(await render(
    `{% response 'raw', '${signIn._id}', '', 'always' %}`,
    await getRenderContext({ request, environmentId, purpose: RENDER_PURPOSE_SEND }),
  )).options.URL;

  expect(await sentWith(ben._id)).toBe('http://localhost/ben');
  expect(await sentWith(ana._id)).toBe('http://localhost/ana');
  // kept as each one's
  expect((await models.response.all()).map(({ environmentId }) => environmentId).sort()).toEqual([ana._id, ben._id].sort());
});
