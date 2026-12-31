import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { getRenderContext, KEEP_ON_ERROR, render, RENDER_PURPOSE_GENERAL } from '../../../common/render';
import { ignoredRules } from '../../../common/security-rules';
import { isSafeToRepeat, RATE_LIMIT_MOST, RATE_LIMIT_REQUESTS, reportedCheck, securityTestMaxRequests } from '../../../common/security-tests';
import * as models from '../../../models';
import { isEventStreamRequest, isRequest, type Request } from '../../../models/request';
import { fetchRequestData } from '../../../network/network';
import { checkRequestsOf } from '../../../network/prove-refusal';
import { listRunnableRequests } from '../../../network/runner';
import { maskedCheck, maskedFinding, runSecurityChecks, securityRunMaxRequests } from '../../../network/security-run';
import { runRequestSecurityTests } from '../../../network/security-tests';
import { checkAskedHosts, hostsToAsk, testPauseOf } from './run-hosts';
import { CHANGED_WHILE_ASKED, fail, findWorkspaceForRequest, foreignEnvironment, json, notFound, redactUrl, sendStateOf, withoutIgnoredSecurityRules } from './util';

// What the user is asked before a run: the tests send the request again, up
// to `requests` times, each changed to see what the API lets through, and a
// client mustn't point that at an API on the user's behalf unasked
export interface SecurityTestRequest {
  // the request's name, or the folder's or collection's when it's all of theirs
  request: string;
  // one request's
  method?: string;
  // (as it's sent: its variables filled in)
  url?: string;
  // how many requests are checked, for a folder or collection
  count?: number;
  // everywhere they're sent: a yes is for these alone
  hosts?: string[];
  // the requests that response tags send that may change something
  alsoSent?: string[];
  workspace: string;
  // the most that may be sent
  requests: number;
}
// the signal is the MCP request's: a run the client gives up on is a no
export type ConfirmSecurityTests = (run: SecurityTestRequest, signal?: AbortSignal) => Promise<boolean>;

// Where a request goes, for the question: a URL that's mostly a variable says
// nothing about the host. Working it out sends nothing, and what can't be
// worked out stays as it's written.
async function shownUrl(request: Request, environmentId?: string | null) {
  let url = request.url;
  if (/{[{%]/.test(url)) {
    try {
      const environment = environmentId === undefined ? (await fetchRequestData(request._id)).environment._id : environmentId || '';
      const context = await getRenderContext({ request, environmentId: environment, purpose: RENDER_PURPOSE_GENERAL });
      url = await render(url, context, null, KEEP_ON_ERROR);
    } catch {
      // as it's written
    }
  }
  return redactUrl(url);
}

// The app's only, with the app's dialog: the headless server has nobody to ask
export function registerSecurityTestTools(server: McpServer, confirm: ConfirmSecurityTests) {
  server.tool(
    'run_security_tests',
    `Try an HTTP request's API for what one response can't show, as the Security tab's Run Security Tests does. Sends the request again up to ${securityTestMaxRequests()} times (more or fewer with rateLimitRequests), changed a little each time: without its credentials, with a token whose signature is wrong, with an unsigned token, as another user (otherEnvironmentId), as a user with less privilege (lowerEnvironmentId), from another origin, over plain http, with a quote in a query parameter, and many times in a row (rateLimitRequests, ${RATE_LIMIT_REQUESTS} by default) looking for a rate limit. Only a GET or HEAD request is tested, and nothing sent is stored. The app asks the user to allow each run; a declined run returns an error and sends nothing. Returns each test's outcome (found, passed, refused, skipped, unclear) with a note, and the findings with their severity and OWASP API Security Top 10 risk. Refused means another user was refused, but nothing shows that they were signed in. Findings of rules the collection ignores in the Security tab are left out, and named in ignoredRules. A test that passed found nothing this once; it does not show the API is secure.`,
    {
      requestId: z.string(),
      environmentId: z.string().nullable().optional().describe('Override the active environment for this call. Null = no environment overrides; omit = use workspace active environment.'),
      otherEnvironmentId: z.string().optional().describe("An environment holding another user's credentials: the request is sent once with them, to see whether that user gets the first user's data."),
      lowerEnvironmentId: z.string().optional().describe('For a request only some users may make (an admin function): an environment whose user may not. The request is sent once with their credentials, and anything but a refusal is a finding.'),
      rateLimitRequests: z.number().int().min(0).max(RATE_LIMIT_MOST).optional().describe(`How many times in a row a request is sent, looking for a rate limit: ${RATE_LIMIT_REQUESTS} when left out, 0 to leave that test out. A limit above this number would not show.`),
    },
    async ({ requestId, environmentId, otherEnvironmentId, lowerEnvironmentId, rateLimitRequests }, { signal }) => {
      const request = await models.request.getById(requestId);
      if (!request || !isRequest(request)) {
        return notFound('HTTP request');
      }
      if (!isSafeToRepeat(request.method)) {
        return fail(`only a GET or HEAD request is tested: a ${request.method} would change things once more for every test`);
      }
      const workspace = await findWorkspaceForRequest(request.parentId);
      for (const id of [environmentId, otherEnvironmentId, lowerEnvironmentId]) {
        const foreign = await foreignEnvironment(workspace?._id, id);
        if (foreign) {
          return fail(foreign);
        }
      }
      const asked = await sendStateOf([requestId], workspace?._id);
      const goesTo = await hostsToAsk([requestId, ...await checkRequestsOf([otherEnvironmentId, lowerEnvironmentId])], [environmentId, ...[otherEnvironmentId, lowerEnvironmentId].filter(Boolean)]);
      if ('error' in goesTo) {
        return fail(goesTo.error);
      }
      const allowed = await confirm({
        request: request.name,
        method: request.method,
        url: await shownUrl(request, environmentId),
        ...goesTo,
        workspace: workspace?.name || '',
        requests: securityTestMaxRequests(rateLimitRequests),
      }, signal);
      // a record of each answer, in the app's log
      console.log(`[mcp] run_security_tests ${requestId}: the user ${allowed === true ? 'allowed' : 'declined'} the run`);
      // only a plain yes sends anything
      if (allowed !== true) {
        return fail('the user declined to run the security tests');
      }
      if (await sendStateOf([requestId], workspace?._id) !== asked) {
        return fail(CHANGED_WHILE_ASKED);
      }
      try {
        const { checks, findings, requests, knownSecrets } = await runRequestSecurityTests(requestId, {
          ...(environmentId === undefined ? {} : { environmentId }),
          otherEnvironmentId,
          lowerEnvironmentId,
          rateLimitRequests,
          signal,
          pause: await testPauseOf(workspace?._id),
          checkUrl: checkAskedHosts(goesTo.hosts),
        });
        return json({ requestId, checks: checks.map(check => maskedCheck(reportedCheck(check), knownSecrets)), requests, ...await withoutIgnoredSecurityRules(requestId, findings.map(finding => maskedFinding(finding, knownSecrets))) });
      } catch (err) {
        return fail(`the security tests could not run: ${(err as Error).message}`);
      }
    },
  );

  server.tool(
    'run_security_checks',
    `Run the security checks over every HTTP request in a workspace or folder (parentId), as the app's Security Checks does. Each GET or HEAD is tested as run_security_tests does (up to ${securityTestMaxRequests()} requests each, more or fewer with rateLimitRequests) and its answer audited as audit_response does; any other request is never sent, and gets what its last response showed. Nothing sent is stored. The app asks the user to allow each run, saying how many requests it may send; a declined run returns an error and sends nothing. Returns each request with its outcome (tested, audited, skipped), findings and tests, the count of findings by severity, and how many requests were sent. For a design document the requests are also compared with its spec: a request the spec doesn't describe is a finding, and inventory lists the spec's operations no request covers. Rules the collection ignores are left out.`,
    {
      parentId: z.string().describe('a workspace or folder id'),
      otherEnvironmentId: z.string().optional().describe("An environment holding another user's credentials: each tested request is also sent once with them."),
      lowerEnvironmentId: z.string().optional().describe('For a folder of requests only some users may make: an environment whose user may not. Each tested request is also sent once with their credentials, and anything but a refusal is a finding.'),
      rateLimitRequests: z.number().int().min(0).max(RATE_LIMIT_MOST).optional().describe(`How many times in a row a request is sent, looking for a rate limit: ${RATE_LIMIT_REQUESTS} when left out, 0 to leave that test out. A limit above this number would not show.`),
    },
    async ({ parentId, otherEnvironmentId, lowerEnvironmentId, rateLimitRequests }, { signal }) => {
      const parent = await models.workspace.getById(parentId) || await models.requestGroup.getById(parentId);
      if (!parent) {
        return notFound('workspace or folder');
      }
      const requests = await listRunnableRequests(parentId);
      if (!requests.length) {
        return fail('no HTTP requests under parentId');
      }
      const workspace = await findWorkspaceForRequest(parentId);
      for (const id of [otherEnvironmentId, lowerEnvironmentId]) {
        const foreign = await foreignEnvironment(workspace?._id, id);
        if (foreign) {
          return fail(foreign);
        }
      }
      const ids = requests.map(({ request }) => request._id);
      const asked = await sendStateOf(ids, workspace?._id);
      const sent = requests.filter(({ request }) => isSafeToRepeat(request.method) && !isEventStreamRequest(request)).map(({ request }) => request._id);
      const goesTo = await hostsToAsk(sent.length ? [...new Set([...sent, ...await checkRequestsOf([otherEnvironmentId, lowerEnvironmentId])])] : [], [undefined, ...[otherEnvironmentId, lowerEnvironmentId].filter(Boolean)]);
      if ('error' in goesTo) {
        return fail(goesTo.error);
      }
      const allowed = await confirm({
        request: parent.name,
        count: requests.length,
        ...goesTo,
        workspace: workspace && workspace._id !== parent._id ? workspace.name : '',
        requests: securityRunMaxRequests(requests, rateLimitRequests),
      }, signal);
      console.log(`[mcp] run_security_checks ${parentId}: the user ${allowed === true ? 'allowed' : 'declined'} the run`);
      if (allowed !== true) {
        return fail('the user declined to run the security checks');
      }
      if (await sendStateOf(ids, workspace?._id) !== asked) {
        return fail(CHANGED_WHILE_ASKED);
      }
      const ignored = ignoredRules(workspace?.securityIgnoredRules);
      // a design document's requests are also compared with its spec
      const spec = workspace?.scope === 'design' ? (await models.apiSpec.getByParentId(workspace._id))?.contents : undefined;
      // (a folder's run: the rest of the document's requests cover operations too)
      const covering = spec && workspace && workspace._id !== parent._id ? await listRunnableRequests(workspace._id) : undefined;
      const summary = await runSecurityChecks(requests, { otherEnvironmentId, lowerEnvironmentId, rateLimitRequests, ignored, spec, covering, signal, pause: await testPauseOf(workspace?._id), checkUrl: checkAskedHosts(goesTo.hosts) });
      return json({ parentId, ...summary, ...(ignored.length ? { ignoredRules: ignored } : {}) });
    },
  );
}
