import { beforeEach, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { getRenderContext, render } from '../../common/render';
import * as models from '../../models';
import { saveToken } from '../../network/o-auth-2/token-source';

jest.mock('electron');

beforeEach(globalBeforeEach);

it("gives the request's token for the environment it's rendered in", async () => {
  await models.project.all();
  await models.workspace.create({ _id: 'wrk_1', parentId: 'proj_1' });
  const base = await models.environment.getOrCreateForParentId('wrk_1');
  const request = await models.request.create({
    parentId: 'wrk_1',
    authentication: { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'https://{{ _.host }}/token', clientId: 'app' } as any,
  });
  const environments: Record<string, string> = {};
  for (const name of ['staging', 'production', 'local']) {
    environments[name] = (await models.environment.create({ parentId: base._id, name, data: { host: `${name}.example.com` } }))._id;
  }
  for (const name of ['staging', 'production']) {
    await saveToken(request._id, { grantType: 'client_credentials', accessTokenUrl: `https://${name}.example.com/token`, clientId: 'app' }, { accessToken: `${name}-token` });
  }
  const tag = async (name: string) =>
    render("{% request 'oauth2', '', 0 %}", await getRenderContext({ request, environmentId: environments[name] }));

  expect(await tag('staging')).toBe('staging-token');
  expect(await tag('production')).toBe('production-token');
  await expect(tag('local')).rejects.toThrow('No OAuth 2.0 access tokens found');
});

it("gives it for auth that's the request's folder's", async () => {
  await models.project.all();
  await models.workspace.create({ _id: 'wrk_1', parentId: 'proj_1' });
  const base = await models.environment.getOrCreateForParentId('wrk_1');
  const authentication = { type: 'oauth2', grantType: 'client_credentials', accessTokenUrl: 'https://{{ _.host }}/token', clientId: 'app' } as any;
  const folder = await models.requestGroup.create({ parentId: 'wrk_1', authentication: [authentication] });
  const request = await models.request.create({ parentId: folder._id });
  const staging = await models.environment.create({ parentId: base._id, name: 'staging', data: { host: 'staging.example.com' } });
  for (const host of ['staging', 'production']) {
    await saveToken(request._id, { ...authentication, accessTokenUrl: `https://${host}.example.com/token` }, { accessToken: `${host}-token` });
  }
  expect(await render("{% request 'oauth2', '', 0 %}", await getRenderContext({ request, environmentId: staging._id }))).toBe('staging-token');
});
