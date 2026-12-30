/**
 * @jest-environment node
 */
import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { getRenderContext, render } from '../../../common/render';
import { codeRoots, readPluginFile } from '../../../main/plugin-sandbox';
import * as models from '../../../models';
import { reload } from '../../../templating';
import * as plugins from '../..';
import { moduleOf, SandboxedPlugin, type SandboxPort } from '../client';
import { type Port, startRuntime } from '../runtime';

const PLUGIN = {
  'package.json': JSON.stringify({ name: 'insomnia-plugin-jar', main: 'index.js', insomnia: {} }),
  // as the plugins there are read a cookie
  'index.js': `
    module.exports.templateTags = [{
      name: 'jar',
      args: [],
      async run(context) {
        const workspace = await context.util.models.workspace.getById(context.meta.workspaceId);
        const { cookies } = await context.util.models.cookieJar.getOrCreateForWorkspace(workspace);
        return cookies.map(({ key, value }) => key + '=' + value).join('; ');
      },
    }];
  `,
};

let dir: string;
let ports: MessagePort[];

beforeEach(async () => {
  await globalBeforeEach();
  await models.project.all();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-plugin-'));
  Object.entries(PLUGIN).forEach(([file, text]) => fs.writeFileSync(path.join(dir, file), text));
  const { port1, port2 } = new MessageChannel();
  ports = [port1, port2];
  startRuntime(port1 as unknown as Port, { read: file => readPluginFile(file, codeRoots(dir)) }, dir);
  const sandbox = new SandboxedPlugin(port2 as unknown as SandboxPort, 'insomnia-plugin-jar');
  const plugin = { name: 'insomnia-plugin-jar', directory: dir, config: {}, module: moduleOf(await sandbox.manifest, sandbox) } as any;
  jest.spyOn(plugins, 'getTemplateTags').mockResolvedValue(plugin.module.templateTags.map((templateTag: any) => ({ plugin, templateTag })));
  reload();
});
afterEach(() => {
  jest.restoreAllMocks();
  reload();
  ports.forEach(port => port.close());
  fs.rmSync(dir, { recursive: true, force: true });
});

it("gives a sandboxed plugin's tag the cookies of the user it's rendered for", async () => {
  const workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  const [ana, ben] = [
    await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } }),
    await models.environment.create({ parentId: base._id, name: 'Ben', testUser: { role: 'Customer' } }),
  ];
  const staging = await models.environment.create({ parentId: base._id, name: 'Staging' });
  const request = await models.request.create({ parentId: workspaceId });
  const give = async (environmentId: string | null, value: string) =>
    models.cookieJar.update(await models.cookieJar.getForSending(workspaceId, environmentId), { cookies: [{ key: 'sid', value } as any] });
  await give(ana._id, 'ana');
  await give(ben._id, 'ben');
  await give(null, 'shared');

  const tag = async (environmentId: string) => render('{% jar %}', await getRenderContext({ request, environmentId }));
  expect([await tag(ana._id), await tag(ben._id), await tag(staging._id), await tag(base._id)]).toEqual(['sid=ana', 'sid=ben', 'sid=shared', 'sid=shared']);

  // in a run, the copy its answers are kept in
  const jar = { ...await models.cookieJar.getForSending(workspaceId, ana._id), cookies: [{ key: 'sid', value: 'rotated' } as any] };
  expect(await render('{% jar %}', await getRenderContext({ request, environmentId: ana._id, scope: { cookieJar: jar } }))).toBe('sid=rotated');
});
