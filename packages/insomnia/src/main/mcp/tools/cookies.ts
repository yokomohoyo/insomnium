import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';

import { canonicalCookieDomain } from '../../../common/cookies';
import { listTestUsers } from '../../../common/test-users';
import * as models from '../../../models';
import type { Cookie } from '../../../models/cookie-jar';
import { jarFor, OF_ENVIRONMENT } from './cookie-jars';
import { text } from './util';

// tough-cookie's latest date, which the cookie editor gives a new cookie
const MAX_TIME = 2147483647000;

// a cookie is the one with this domain, path and name, as a browser keys it
const sameCookie = (cookie: Cookie, domain: string, path: string, key: string) =>
  canonicalCookieDomain(cookie.domain) === domain && cookie.path === path && cookie.key === key;

// Changing the cookie jar, past list_cookies, as the Manage Cookies dialog does
export function registerCookieTools(server: McpServer) {
  server.tool(
    'set_cookie',
    'Add a cookie to the cookie jar a send would use, or change the one with the same domain, path and name. expires is an ISO date or epoch milliseconds; it lasts until 2038 when left out.',
    {
      workspaceId: z.string(),
      environmentId: OF_ENVIRONMENT,
      domain: z.string().min(1),
      name: z.string().min(1),
      value: z.string(),
      path: z.string().default('/'),
      expires: z.union([z.string(), z.number()]).optional(),
      secure: z.boolean().default(false),
      httpOnly: z.boolean().default(false),
    },
    async ({ workspaceId, environmentId, domain: given, name, value, path, expires, secure, httpOnly }) => {
      const domain = canonicalCookieDomain(given);
      if (!await models.workspace.getById(workspaceId)) {
        return text({ error: 'workspace not found' }, true);
      }
      const when = expires === undefined ? MAX_TIME : new Date(expires).getTime();
      if (Number.isNaN(when)) {
        return text({ error: 'expires is not a date' }, true);
      }
      const found = await jarFor(workspaceId, environmentId);
      if ('error' in found) {
        return text(found, true);
      }
      const { jar, owner } = found;
      const existing = jar.cookies.find(cookie => sameCookie(cookie, domain, path, name));
      const cookie: Cookie = { ...existing, id: existing?.id || uuidv4(), key: name, value, domain, path, expires: new Date(when).toISOString(), secure, httpOnly };
      await models.cookieJar.update(jar, { cookies: existing ? jar.cookies.map(other => other === existing ? cookie : other) : [...jar.cookies, cookie] });
      return text({ ok: true, updated: !!existing, domain, path, name, expires: cookie.expires, ...owner });
    },
  );

  server.tool(
    'delete_cookie',
    'Delete a cookie from the cookie jar a send would use by domain and name (and path, if several share the name).',
    { workspaceId: z.string(), environmentId: OF_ENVIRONMENT, domain: z.string(), name: z.string(), path: z.string().optional() },
    async ({ workspaceId, environmentId, domain, name, path }) => {
      if (!await models.workspace.getById(workspaceId)) {
        return text({ error: 'workspace not found' }, true);
      }
      const found = await jarFor(workspaceId, environmentId);
      if ('error' in found) {
        return text(found, true);
      }
      const { jar, owner } = found;
      const matches = jar.cookies.filter(cookie => canonicalCookieDomain(cookie.domain) === canonicalCookieDomain(domain) && cookie.key === name && (path === undefined || cookie.path === path));
      if (!matches.length) {
        return text({ error: 'cookie not found' }, true);
      }
      if (matches.length > 1) {
        return text({ error: `${matches.length} cookies match: give path, one of ${matches.map(cookie => cookie.path).join(', ')}` }, true);
      }
      await models.cookieJar.update(jar, { cookies: jar.cookies.filter(cookie => cookie !== matches[0]) });
      return text({ ok: true, domain, path: matches[0].path, name, ...owner });
    },
  );

  server.tool(
    'clear_cookies',
    "Delete ALL the cookies in the cookie jar a send would use, or all of one domain's. This cannot be undone.",
    { workspaceId: z.string(), environmentId: OF_ENVIRONMENT, domain: z.string().optional() },
    async ({ workspaceId, environmentId, domain }) => {
      if (!await models.workspace.getById(workspaceId)) {
        return text({ error: 'workspace not found' }, true);
      }
      const found = await jarFor(workspaceId, environmentId);
      if ('error' in found) {
        return text(found, true);
      }
      const { jar, owner } = found;
      const kept = domain === undefined ? [] : jar.cookies.filter(cookie => canonicalCookieDomain(cookie.domain) !== canonicalCookieDomain(domain));
      await models.cookieJar.update(jar, { cookies: kept });
      const others = owner.testUser ? 0 : (await listTestUsers(workspaceId)).length;
      return text({
        ok: true,
        deleted: jar.cookies.length - kept.length,
        ...owner,
        ...(others ? { note: `${others === 1 ? "a test user's cookies are its" : `${others} test users' cookies are their`} own and were left: give environmentId to delete those` } : {}),
      });
    },
  );
}
