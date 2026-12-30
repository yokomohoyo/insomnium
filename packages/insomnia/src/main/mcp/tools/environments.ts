import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { testUserOf } from '../../../common/test-users';
import * as models from '../../../models';
import { compact, fail, foreignEnvironment, json, notFound } from './util';

export function registerEnvironmentTools(server: McpServer) {
  server.tool(
    'list_environments',
    'List environments under a workspace (base + sub-environments). One with a testUserRole is a test user: requests sent with it have cookies and tokens of its own.',
    { workspaceId: z.string() },
    async ({ workspaceId }) => {
      if (!await models.workspace.getById(workspaceId)) {
        return notFound('workspace');
      }
      const baseEnv = await models.environment.getOrCreateForParentId(workspaceId);
      const subs = await models.environment.findByParentId(baseEnv._id);
      const envs = [baseEnv, ...subs];
      return json(envs.map(e => ({
        id: e._id,
        name: e.name,
        parentId: e.parentId,
        isBase: e.parentId === workspaceId,
        ...(e.parentId !== workspaceId && testUserOf(e) ? { testUserRole: testUserOf(e)?.role } : {}),
      })));
    },
  );

  server.tool(
    'get_active_environment',
    'Get the currently active environment for a workspace.',
    { workspaceId: z.string() },
    async ({ workspaceId }) => {
      if (!await models.workspace.getById(workspaceId)) {
        return notFound('workspace');
      }
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
      return compact({ activeEnvironmentId: meta.activeEnvironmentId });
    },
  );

  server.tool(
    'set_active_environment',
    'Set the active environment for a workspace by environment id.',
    { workspaceId: z.string(), environmentId: z.string().nullable() },
    async ({ workspaceId, environmentId }) => {
      if (!await models.workspace.getById(workspaceId)) {
        return notFound('workspace');
      }
      // Only allow clearing (null), the workspace's base env, or one of its
      // sub-envs - not an arbitrary/foreign id.
      const foreign = await foreignEnvironment(workspaceId, environmentId);
      if (foreign) {
        return fail(foreign);
      }
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
      await models.workspaceMeta.update(meta, { activeEnvironmentId: environmentId });
      return compact({ ok: true, activeEnvironmentId: environmentId });
    },
  );
}
