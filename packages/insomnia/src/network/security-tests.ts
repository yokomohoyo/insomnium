// Runs a request's security tests (common/security-tests.ts decides what to
// send and what the answers mean): renders the request as Send does, then
// sends each variant of it. Nothing sent here is kept: no response in the
// history, no cookie in the jar.
import fs from 'node:fs';

import clone from 'clone';

import { RENDER_PURPOSE_SEND, type RenderedRequest, type SendScope } from '../common/render';
import { type AuditFinding, auditResponse, sentRequest } from '../common/response-audit';
import { CREDENTIAL_HEADER, type ProbeExchange, type ProbeVariant, runSecurityTests, type SecurityTestResult, urlCredentials, withUrlCredentialsOf } from '../common/security-tests';
import { testUserGuard } from '../common/test-users';
import type { Cookie } from '../models/cookie-jar';
import { isRequest } from '../models/request';
import { getBoundedBodyBuffer } from '../models/response';
import { runPreRequestScript } from '../scripting/request-scripts';
import { authHeaderNames, getAuthHeaders, getAuthQueryParamsList } from './authentication';
import { cancelCurlAndWriteTimeline, fetchRequestData, sendCurlAndWriteTimeline, transformUrl, tryToInterpolateRequest, tryToTransformRequestWithPlugins } from './network';
import { sleep } from './runner';

// as much of each answer as is compared
const BODY_BYTES = 256 * 1024;

export interface SecurityTestOptions {
  // in place of the workspace's active environment
  environmentId?: string | null;
  // an environment with another user's credentials, to send the request as
  otherEnvironmentId?: string | null;
  // an environment with less privilege than the request needs: choosing it
  // says the request is for some users only
  lowerEnvironmentId?: string | null;
  // how many times in a row to send it, looking for a rate limit: 100 when
  // left out, 0 for none
  rateLimitRequests?: number | null;
  signal?: AbortSignal;
  // milliseconds between the requests, but for those that look for a rate limit
  pause?: number;
  // throws for a URL that mustn't be sent to: the request's, and those its
  // redirects, tags, plugins and token requests lead to
  checkUrl?: (url: string) => void;
}

// A request's tests, with what its own answer showed (response-audit.ts) while
// it was there to look at: a run over a collection reports both
export interface SecurityTestRun extends SecurityTestResult {
  // empty when the request itself got no answer
  responseFindings: AuditFinding[];
  // the request's URL as sent, without what its auth adds to the query
  url: string;
}

// The jar and a Cookie header are the collection's, whoever sends: another
// identity goes with the cookies its environment gives another value, and not
// the first one's. A test user's jar is its own: a cookie the two have alike
// (a tenant's) is this one's too.
const withoutCookiesOf = (first: RenderedRequest, identity: RenderedRequest): RenderedRequest => {
  const sharedJar = first.cookieJar._id === identity.cookieJar._id;
  const cookie = ({ domain, path, key, value }: Cookie) => JSON.stringify([domain, path, key, value]);
  const firsts = new Set(first.cookieJar.cookies.map(cookie));
  const written = new Set(first.headers.filter(({ name }) => /^cookie$/i.test(name)).map(({ value }) => value));
  return {
    ...identity,
    cookieJar: { ...identity.cookieJar, cookies: identity.cookieJar.cookies.filter(one => !sharedJar || !firsts.has(cookie(one))) },
    headers: identity.headers.filter(({ name, value }) => !/^cookie$/i.test(name) || !written.has(value)),
  };
};

const remove = (path?: string) => path ? fs.promises.rm(path, { force: true }).catch(() => undefined) : undefined;

export async function runRequestSecurityTests(requestId: string, { environmentId, otherEnvironmentId, lowerEnvironmentId, rateLimitRequests, pause = 0, signal, checkUrl }: SecurityTestOptions = {}): Promise<SecurityTestRun> {
  const { request, workspace, environment, settings, clientCertificates, caCert } = await fetchRequestData(requestId);
  if (!isRequest(request)) {
    throw new Error('Only an HTTP request has security tests');
  }
  const envId = environmentId === undefined ? environment._id : environmentId || '';
  const scope: SendScope | undefined = checkUrl && { checkUrl, signal };
  // the pre-request script first, as Send runs it, for each user: it may sign
  // the request with its environment's key
  const render = async (id: string) => {
    const checkUser = await testUserGuard(workspace._id, id);
    const scripted = await runPreRequestScript(request, { environmentId: id || null });
    const rendered = await tryToInterpolateRequest(scripted.request, id, RENDER_PURPOSE_SEND, undefined, scripted.variables, false, scope);
    checkUser(rendered.request);
    return tryToTransformRequestWithPlugins(rendered);
  };
  const base = await render(envId);
  const other = otherEnvironmentId ? withoutCookiesOf(base, await render(otherEnvironmentId)) : null;
  const lower = lowerEnvironmentId ? withoutCookiesOf(base, await render(lowerEnvironmentId)) : null;

  // the URL every variant starts from: the request's own, before its auth adds to it
  const { finalUrl: url, socketPath } = transformUrl(base.url, base.parameters, base.segmentParams, [], base.settingEncodeUrl);
  if (socketPath) {
    throw new Error("A request to a unix socket isn't tested");
  }

  // what the request's own answer shows, from the first time it's sent as it is
  let responseFindings: AuditFinding[] | undefined;
  let sentAny = false;
  const send = async (variant: ProbeVariant): Promise<ProbeExchange> => {
    // (another identity's credentials, for the first one's URL)
    const identity = variant.asOther && other ? other : variant.asLower && lower ? lower : base;
    const probe: RenderedRequest = clone(identity);
    probe.url = variant.url || (identity === base ? url : withUrlCredentialsOf(url, transformUrl(identity.url, identity.parameters, identity.segmentParams, [], identity.settingEncodeUrl).finalUrl));
    probe.parameters = [];
    probe.segmentParams = [];
    // one answer at a time, and nothing kept from it
    probe.settingFollowRedirects = 'off';
    probe.settingStoreCookies = false;
    if (variant.withoutCredentials) {
      probe.authentication = {};
      probe.settingSendCookies = false;
      probe.cookies = [];
      probe.headers = probe.headers.filter(({ name }) => !CREDENTIAL_HEADER.test(name));
    }
    const replaced = Object.keys(variant.headers || {}).map(name => name.toLowerCase());
    if (replaced.includes('authorization')) {
      // what the auth would send, here rather than in the send, so the
      // variant's Authorization is the one that goes
      const { finalUrl } = transformUrl(probe.url, [], [], probe.authentication, probe.settingEncodeUrl);
      probe.headers.push(...await getAuthHeaders(probe, finalUrl, scope));
      probe.url = finalUrl;
      probe.authentication = {};
    }
    probe.headers = [
      ...probe.headers.filter(({ name }) => !replaced.includes(name.toLowerCase())),
      ...Object.entries(variant.headers || {}).map(([name, value]) => ({ name, value })),
    ];
    const { finalUrl: sentUrl } = transformUrl(probe.url, [], [], probe.authentication, probe.settingEncodeUrl);
    // (sent as it is again: the rate limit test's)
    if (sentAny && Object.keys(variant).length) {
      await sleep(pause, signal);
    }
    sentAny = true;
    const authHeaders = authHeaderNames(identity.authentication);
    const sentInUrl = urlCredentials(sentUrl, getAuthQueryParamsList(identity.authentication).map(({ name }) => name));
    if (signal?.aborted) {
      throw new Error('Stopped');
    }

    const response = await sendCurlAndWriteTimeline(probe, clientCertificates, caCert, settings, signal, scope);
    try {
      let timeline: { name: string; value: string }[] = [];
      try {
        timeline = response.timelinePath ? JSON.parse(await fs.promises.readFile(response.timelinePath, 'utf8')) : [];
      } catch {
        // compared without what was sent
      }
      const { headers: sent } = sentRequest(timeline);
      if ('error' in response && response.error) {
        return { statusCode: 0, headers: [], body: '', sent, authHeaders, sentInUrl, error: response.error };
      }
      const answer = response as { statusCode?: number; headers?: { name: string; value: string }[]; bodyPath?: string; bodyCompression?: 'zip' | null };
      const body = answer.bodyPath ? (await getBoundedBodyBuffer(answer, BODY_BYTES)).buffer.toString('utf8') : '';
      if (!responseFindings && !Object.keys(variant).length) {
        responseFindings = auditResponse({
          url: ('url' in response && response.url) || url,
          statusCode: answer.statusCode || 0,
          headers: answer.headers || [],
          contentType: 'contentType' in response ? response.contentType : undefined,
          body,
          timeline,
        });
      }
      return { statusCode: answer.statusCode || 0, headers: answer.headers || [], body, sent, authHeaders, sentInUrl };
    } finally {
      await remove(response.timelinePath);
      await remove('bodyPath' in response ? response.bodyPath : undefined);
    }
  };

  const stop = () => {
    cancelCurlAndWriteTimeline(base._id).catch(() => undefined);
  };
  signal?.addEventListener('abort', stop);
  try {
    const result = await runSecurityTests({
      method: base.method,
      url,
      credentialInQuery: getAuthQueryParamsList(base.authentication).length > 0,
      hasOther: Boolean(other),
      hasLower: Boolean(lower),
      rateLimitRequests,
      send,
      signal,
    });
    return { ...result, responseFindings: responseFindings || [], url };
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
