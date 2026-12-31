// Runs a request's security tests (common/security-tests.ts decides what to
// send and what the answers mean): renders the request as Send does, then
// sends each variant of it. Nothing sent here is kept: no response in the
// history, no cookie in the jar.
import clone from 'clone';

import { refusalTextOf } from '../common/access-matrix';
import type { RenderedRequest, SendScope } from '../common/render';
import { type AuditFinding, auditResponse } from '../common/response-audit';
import { type ProbeVariant, runSecurityTests, type SecurityTestEvidence, type SecurityTestResult, type SentExchange, withUrlCredentialsOf } from '../common/security-tests';
import * as models from '../models';
import type { Cookie } from '../models/cookie-jar';
import { isRequest } from '../models/request';
import { authHeaderNames, getAuthHeaders, getAuthQueryParamsList } from './authentication';
import { cancelOn, environmentSecrets, freeze, renderForTest, signsEachSend, TestSender, withoutCredentials } from './frozen-send';
import { fetchRequestData, transformUrl } from './network';
import { provableUser, proveRefusal } from './prove-refusal';
import { sleep } from './runner';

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
  // one check alone, by its id, to see whether what it found is still so
  only?: string;
  // of that check, the one parameter that was found
  part?: string;
  signal?: AbortSignal;
  // milliseconds between the requests, but for those that look for a rate limit
  pause?: number;
  // throws for a URL that mustn't be sent to: the request's, and those its
  // redirects, tags, plugins and token requests lead to
  checkUrl?: (url: string) => void;
}

// A request's tests, with what its own answer showed (response-audit.ts) while
// it was there to look at: a run over a collection reports both
//
// The evidence and the secrets are for keeping a finding of it, masked: what
// passes a run on (an AI client, a report) names the fields it wants, and never
// takes the whole.
export interface SecurityTestRun extends SecurityTestResult, SecurityTestEvidence {
  // the credentials that went, and their parts
  knownSecrets: string[];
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

export async function runRequestSecurityTests(requestId: string, { environmentId, otherEnvironmentId, lowerEnvironmentId, rateLimitRequests, only, part, pause = 0, signal, checkUrl }: SecurityTestOptions = {}): Promise<SecurityTestRun> {
  const data = await fetchRequestData(requestId);
  const { request, workspace, environment } = data;
  if (!isRequest(request)) {
    throw new Error('Only an HTTP request has security tests');
  }
  const envId = environmentId === undefined ? environment._id : environmentId || '';
  const scope: SendScope | undefined = checkUrl && { checkUrl, signal, freshConnection: true };
  const sender = new TestSender(data, { scope, signal, pause });
  const baseEnvironment = await models.environment.getOrCreateForParentId(workspace._id);
  sender.know(await environmentSecrets([baseEnvironment._id, envId, otherEnvironmentId || '', lowerEnvironmentId || '']));
  const render = (id: string) => renderForTest(request, workspace._id, id, scope);
  const base = await render(envId);
  const other = otherEnvironmentId ? withoutCookiesOf(base, await render(otherEnvironmentId)) : null;
  const lower = lowerEnvironmentId ? withoutCookiesOf(base, await render(lowerEnvironmentId)) : null;

  // whether a user who's refused was signed in, when their environment has a way to tell
  const proofFor = async (id?: string | null) => {
    const user = id ? provableUser(await models.environment.getById(id)) : undefined;
    return user && (async () => {
      await sleep(pause, signal);
      return proveRefusal(request, workspace._id, user, { firstEnvironmentId: envId || baseEnvironment._id, checkUrl, signal, pause });
    });
  };

  // the URL every variant starts from: the request's own, before its auth adds to it
  const { finalUrl: url, socketPath } = transformUrl(base.url, base.parameters, base.segmentParams, [], base.settingEncodeUrl);
  if (socketPath) {
    throw new Error("A request to a unix socket isn't tested");
  }

  // what the request's own answer shows, from the first time it's sent as it is
  let responseFindings: AuditFinding[] | undefined;
  // and the request as it went then, for what's sent with another token
  let first: { frozen: RenderedRequest; authHeaders: string[]; authParameters: string[] } | undefined;
  const send = async (variant: ProbeVariant, inBurst = false): Promise<SentExchange> => {
    if (variant.token || variant.withoutLogins) {
      if (!first) {
        throw new Error('the request as it is comes first');
      }
      const { frozen, ...auth } = first;
      return variant.token ? sender.sendWithToken(frozen, variant.token.from, variant.token.to, auth) : sender.sendWithoutLogins(frozen, variant.withoutLogins || [], auth);
    }
    // (another identity's credentials, for the first one's URL)
    const identity = variant.asOther && other ? other : variant.asLower && lower ? lower : base;
    const probe: RenderedRequest = variant.withoutCredentials ? withoutCredentials(identity) : clone(identity);
    probe.url = variant.url || (identity === base ? url : withUrlCredentialsOf(url, transformUrl(identity.url, identity.parameters, identity.segmentParams, [], identity.settingEncodeUrl).finalUrl));
    probe.parameters = [];
    probe.segmentParams = [];
    // one answer at a time, and nothing kept from it
    probe.settingFollowRedirects = 'off';
    probe.settingStoreCookies = false;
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
    const isPlain = !Object.keys(variant).length;
    const authHeaders = authHeaderNames(identity.authentication);
    const authParameters = getAuthQueryParamsList(identity.authentication).map(({ name }) => name);
    let timeline: { name: string; value: string }[] = [];
    let contentType: string | undefined;
    const answer = await sender.send(probe, {
      authHeaders,
      authParameters,
      // (the rate limit test's burst has none)
      noPause: inBurst,
      reusesConnection: inBurst,
      // a client certificate says who sends it as well
      withoutCertificates: variant.withoutCredentials,
      onSent: (sent, type) => {
        [timeline, contentType] = [sent, type];
      },
    });
    if (isPlain && !first) {
      // (its headers have the auth's now)
      first = { frozen: await freeze(probe, scope, answer), authHeaders, authParameters };
    }
    if (isPlain && !responseFindings && !answer.error) {
      responseFindings = auditResponse({ url: answer.url, statusCode: answer.statusCode, headers: answer.headers, contentType, body: answer.body, timeline });
    }
    return answer;
  };

  const done = cancelOn(signal, base._id);
  try {
    const result = await runSecurityTests({
      method: base.method,
      url,
      credentialInQuery: getAuthQueryParamsList(base.authentication).length > 0,
      hasOther: Boolean(other),
      hasLower: Boolean(lower),
      proveOther: await proofFor(otherEnvironmentId),
      proveLower: await proofFor(lowerEnvironmentId),
      rateLimitRequests,
      refusalText: refusalTextOf(workspace),
      signedEachTime: signsEachSend(base.authentication),
      only,
      part,
      send,
      signal,
    });
    return { ...result, knownSecrets: [...sender.secrets], responseFindings: responseFindings || [], url };
  } finally {
    done();
  }
}
