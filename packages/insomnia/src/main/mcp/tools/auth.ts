import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import * as requestOperations from '../../../models/helpers/request-operations';
import {
  addAuthStrategy,
  getAuthStrategies,
  patchAuthStrategy,
  removeAuthStrategy,
} from '../../../models/request';
import { assertNoNewFiles, compact, fail, json, notFound, redactSecrets, restoreRedacted } from './util';

export function registerAuthTools(server: McpServer) {
  server.tool(
    'list_auth_strategies',
    'List the auth strategies on a request. Returns each strategy with its index.',
    { requestId: z.string() },
    async ({ requestId }) => {
      const req = await requestOperations.getById(requestId);
      if (!req) {
        return notFound();
      }
      const strategies = getAuthStrategies((req as any).authentication);
      return json(redactSecrets(strategies.map((s, i) => ({ index: i, ...s }))));
    },
  );

  server.tool(
    'add_auth_strategy',
    'Append a new auth strategy. `strategy` is the full object — e.g. {"type":"bearer","token":"abc"}, {"type":"basic","username":"u","password":"p"}, or {"type":"gcp-id-token","credentialSource":"adc","audience":"https://x"}. Optional `headerName` overrides the destination header.',
    {
      requestId: z.string(),
      strategy: z.record(z.string(), z.any()),
    },
    async ({ requestId, strategy }) => {
      const req = await requestOperations.getById(requestId);
      if (!req) {
        return notFound();
      }
      if (typeof strategy.type !== 'string' || !strategy.type) {
        return fail('strategy must have a string `type` field (e.g. bearer, basic, gcp-id-token)');
      }
      let added;
      try {
        // (a new one has nothing stored for a masked value to stand for)
        added = restoreRedacted(strategy, undefined);
        assertNoNewFiles({ authentication: [added] });
      } catch (err) {
        return fail((err as Error).message);
      }
      const next = addAuthStrategy((req as any).authentication, added as any);
      await requestOperations.update(req as any, { authentication: next });
      return compact({ ok: true, strategies: next.length });
    },
  );

  server.tool(
    'update_auth_strategy',
    'Merge a patch into an existing auth strategy by index.',
    {
      requestId: z.string(),
      index: z.number().int().min(0),
      patch: z.record(z.string(), z.any()),
    },
    async ({ requestId, index, patch }) => {
      const req = await requestOperations.getById(requestId);
      if (!req) {
        return notFound();
      }
      const existing = getAuthStrategies((req as any).authentication);
      if (index >= existing.length) {
        return fail(`index ${index} out of range (request has ${existing.length} strategies)`);
      }
      let restored;
      try {
        // (another type's secrets aren't this one's)
        restored = restoreRedacted(patch, patch.type === undefined || patch.type === existing[index].type ? existing[index] : undefined);
        assertNoNewFiles({ authentication: [restored] }, req);
      } catch (err) {
        return fail((err as Error).message);
      }
      const next = patchAuthStrategy((req as any).authentication, index, restored);
      await requestOperations.update(req as any, { authentication: next });
      return compact({ ok: true, index });
    },
  );

  server.tool(
    'remove_auth_strategy',
    'Remove an auth strategy by index.',
    {
      requestId: z.string(),
      index: z.number().int().min(0),
    },
    async ({ requestId, index }) => {
      const req = await requestOperations.getById(requestId);
      if (!req) {
        return notFound();
      }
      const existing = getAuthStrategies((req as any).authentication);
      if (index >= existing.length) {
        return fail(`index ${index} out of range (request has ${existing.length} strategies)`);
      }
      const next = removeAuthStrategy((req as any).authentication, index);
      await requestOperations.update(req as any, { authentication: next });
      return compact({ ok: true, strategies: next.length });
    },
  );
}
