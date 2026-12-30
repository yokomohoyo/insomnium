// Sends what the security tests send (security-tests.ts, token-checks.ts,
// sign-out-check.ts): one answer at a time, no redirect followed, nothing kept
// of it. A request can be frozen, with its auth, script and tags worked out
// once: sent again, it goes with the very same credentials, where a fresh
// render could fetch another token or sign in again.
import fs from 'node:fs';

import clone from 'clone';

import { AUTH_AWS_IAM, AUTH_DIGEST, AUTH_EDGEGRID, AUTH_HAWK, AUTH_NETRC, AUTH_NTLM, AUTH_OAUTH_1 } from '../common/constants';
import { jarFromCookies } from '../common/cookies';
import { isCredentialName } from '../common/credential-names';
import { withSecretValues } from '../common/environment-secrets';
import { RENDER_PURPOSE_SEND, type RenderedRequest, type SendScope } from '../common/render';
import { sentRequest } from '../common/response-audit';
import { type SentExchange, urlCredentials } from '../common/security-tests';
import { cookiePairs, headerSecrets, jwtsIn, type Login, loginsIn, secretParts, urlSecrets } from '../common/sent-secrets';
import { testUserGuard } from '../common/test-users';
import * as models from '../models';
import { getAuthStrategies, isEventStreamRequest, type Request } from '../models/request';
import { getBoundedBodyBuffer } from '../models/response';
import { runPreRequestScript } from '../scripting/request-scripts';
import { authHeaderNames, getAuthHeaders, getAuthQueryParamsList } from './authentication';
import { cancelCurlAndWriteTimeline, type fetchRequestData, sendCurlAndWriteTimeline, transformUrl, tryToInterpolateRequest, tryToTransformRequestWithPlugins } from './network';
import { sleep } from './runner';

// as much of each answer as is compared
const BODY_BYTES = 256 * 1024;

export type Timeline = { name: string; value: string }[];
interface Header { name: string; value: string }

// (each send is signed for itself, or by libcurl: there's no one credential to
// send again or change)
const SIGNED_EACH_TIME = [AUTH_AWS_IAM, AUTH_DIGEST, AUTH_EDGEGRID, AUTH_HAWK, AUTH_NETRC, AUTH_NTLM, AUTH_OAUTH_1];
export const signsEachSend = (authentication: RenderedRequest['authentication']) =>
  getAuthStrategies(authentication).some(({ type, disabled }) => !disabled && SIGNED_EACH_TIME.includes(type || ''));

/** The request as Send would render it: its script first, for each user, as it may sign the request with its environment's key. */
export const renderForTest = async (request: Request, workspaceId: string, environmentId: string, scope?: SendScope): Promise<RenderedRequest> => {
  const checkUser = await testUserGuard(workspaceId, environmentId);
  const scripted = await runPreRequestScript(request, { environmentId: environmentId || null });
  const rendered = await tryToInterpolateRequest(scripted.request, environmentId, RENDER_PURPOSE_SEND, undefined, scripted.variables, false, scope);
  checkUser(rendered.request);
  return tryToTransformRequestWithPlugins(rendered);
};

const textsIn = (value: unknown): string[] => typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : [];

/** What the environments mark as secret. */
export const environmentSecrets = async (environmentIds: string[]): Promise<string[]> => {
  const environments = await Promise.all([...new Set(environmentIds)].filter(Boolean).map(async id => withSecretValues(await models.environment.getById(id))));
  return environments.flatMap(environment => (Array.isArray(environment?.secretKeys) ? environment.secretKeys : []).flatMap(key => textsIn(environment?.data[key])));
};

const isUsed = ({ disabled }: { disabled?: boolean }) => !disabled;
const SECRET_SETTING = /password|secret|token$|key$|^value$|json$/i;

// what goes of the request's cookies: the jar's for this URL, and a plugin's
const cookiesFor = (rendered: RenderedRequest, url: string): Header[] => {
  if (!rendered.settingSendCookies) {
    return [];
  }
  let fromJar: Header[] = [];
  try {
    fromJar = jarFromCookies(rendered.cookieJar.cookies).getCookiesSync(url).map(({ key, value }) => ({ name: key, value }));
  } catch {
    // (a URL that can't be read isn't sent either)
  }
  return [...rendered.cookies.filter(isUsed).map(({ name, value }) => ({ name, value })), ...fromJar];
};

/** The headers a request goes with, its cookies' among them, as far as they're known before it's sent. */
export const headersOf = (rendered: RenderedRequest): Header[] => {
  const cookies = cookiesFor(rendered, rendered.url);
  return [
    ...rendered.headers.filter(isUsed).map(({ name, value }) => ({ name, value })),
    ...(cookies.length ? [{ name: 'Cookie', value: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') }] : []),
  ];
};

/**
 * The request with its auth worked out, to be sent as it is however often.
 * `sent` is one that sendCurlAndWriteTimeline has added the auth's headers to,
 * and the URL it went to; without it they're worked out here.
 */
export const freeze = async (rendered: RenderedRequest, scope?: SendScope, sent?: { url: string }): Promise<RenderedRequest> => {
  const frozen: RenderedRequest = clone(rendered);
  if (sent) {
    frozen.url = sent.url;
  } else {
    const { finalUrl, socketPath } = transformUrl(frozen.url, frozen.parameters, frozen.segmentParams, frozen.authentication, frozen.settingEncodeUrl);
    if (socketPath) {
      throw new Error("A request to a unix socket isn't tested");
    }
    frozen.headers.push(...await getAuthHeaders(frozen, finalUrl, scope));
    frozen.url = finalUrl;
  }
  return { ...frozen, authentication: {}, parameters: [], segmentParams: [], settingEncodeUrl: false, settingFollowRedirects: 'off', settingStoreCookies: false };
};

const splitCookies = (value: string) => value.split(/;\s*/).filter(Boolean);
const withoutPairs = (value: string, gone: (pair: string) => boolean) => splitCookies(value).filter(pair => !gone(pair)).join('; ');

/** The request with another token wherever this one is, everything else as it was; null takes it out. */
export const withToken = (frozen: RenderedRequest, from: string, to: string | null): RenderedRequest => {
  const changed: RenderedRequest = clone(frozen);
  const has = (text: unknown) => typeof text === 'string' && text.includes(from);
  const swap = (text: string) => text.split(from).join(to || '');
  if (to === null) {
    changed.headers = changed.headers
      .map(header => /^cookie$/i.test(header.name) ? { ...header, value: withoutPairs(header.value, has) } : header)
      .filter(({ name, value }) => !has(value) && (value !== '' || !/^cookie$/i.test(name)));
    changed.cookies = changed.cookies.filter(({ value }) => !has(value));
    changed.cookieJar.cookies = changed.cookieJar.cookies.filter(({ value }) => !has(value));
    // (as it's written: parsing it would encode the rest anew)
    const [, before, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(changed.url) || ['', changed.url];
    const kept = query.split('&').filter(pair => !has(pair)).join('&');
    changed.url = `${before}${kept ? `?${kept}` : ''}${hash}`;
  } else {
    changed.headers = changed.headers.map(header => ({ ...header, value: swap(header.value) }));
    changed.cookies = changed.cookies.map(cookie => ({ ...cookie, value: swap(cookie.value) }));
    changed.cookieJar.cookies = changed.cookieJar.cookies.map(cookie => ({ ...cookie, value: swap(String(cookie.value)) }));
    changed.url = swap(changed.url);
  }
  if (typeof changed.body?.text === 'string') {
    changed.body = { ...changed.body, text: swap(changed.body.text) };
  }
  return changed;
};

/** Without what may say who sends it: its auth, its cookies, and headers that carry a credential by their name or a token by its look. */
export const withoutCredentials = (rendered: RenderedRequest, authHeaders: string[] = []): RenderedRequest => ({
  ...clone(rendered),
  authentication: {},
  settingSendCookies: false,
  cookies: [],
  headers: clone(rendered.headers).filter(({ name, value }) =>
    !isCredentialName(name) && !authHeaders.includes(name.toLowerCase()) && !jwtsIn(value || '').length),
});

/** The same for one that's frozen, whose auth is in its headers and URL already. */
export const frozenWithoutCredentials = (frozen: RenderedRequest, authHeaders: string[], authParameters: string[]): RenderedRequest => {
  const bare = withoutCredentials(frozen, authHeaders);
  const url = new URL(bare.url);
  url.username = '';
  url.password = '';
  [...url.searchParams].filter(([name, value]) => isCredentialName(name) || authParameters.includes(name) || jwtsIn(value).length).forEach(([name]) => url.searchParams.delete(name));
  return { ...bare, url: url.toString() };
};

/** A frozen request without these logins, everything else as it was: the app's own key too. */
export const withoutLogins = (frozen: RenderedRequest, logins: Login[]): RenderedRequest => {
  const changed: RenderedRequest = clone(frozen);
  const isCookie = (name: string, value: unknown) => logins.some(login => login.kind === 'cookie' && login.name === name && login.value === String(value));
  changed.cookies = changed.cookies.filter(({ name, value }) => !isCookie(name, value));
  changed.cookieJar.cookies = changed.cookieJar.cookies.filter(({ key, value }) => !isCookie(key, value));
  changed.headers = changed.headers
    .map(header => /^cookie$/i.test(header.name)
      ? { ...header, value: splitCookies(header.value).filter(pair => cookiePairs(pair).every(({ name, value }) => !isCookie(name, value))).join('; ') } : header)
    .filter(({ name, value }) => /^cookie$/i.test(name) ? value !== ''
      : !logins.some(login => login.kind === 'header' && login.name.toLowerCase() === name.toLowerCase() && value.endsWith(login.value)));
  if (logins.some(({ kind }) => kind === 'url')) {
    changed.url = changed.url.replace(/^([a-z][a-z\d+.-]*:\/\/)[^/?#]*@/i, '$1');
  }
  const gone = logins.filter(({ kind }) => kind === 'query').map(({ name }) => name);
  if (gone.length) {
    // (the rest as it's written: see withToken)
    const [, before, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(changed.url) || ['', changed.url];
    const kept = query.split('&').filter(pair => [...new URLSearchParams(pair)].every(([name]) => !gone.includes(name))).join('&');
    changed.url = `${before}${kept ? `?${kept}` : ''}${hash}`;
  }
  return changed;
};

export interface FrozenRequest {
  request: RenderedRequest;
  // what its auth added, for telling its credentials
  auth: { authHeaders: string[]; authParameters: string[] };
}

/** A request rendered once and frozen, with nothing sent for it but what its script, tags and auth send. */
export const freezeRequest = async (request: Request, workspaceId: string, environmentId: string, scope?: SendScope): Promise<FrozenRequest> => {
  if (isEventStreamRequest(request)) {
    throw new Error("An event stream isn't tested: it never ends");
  }
  const rendered = await renderForTest(request, workspaceId, environmentId, scope);
  if (signsEachSend(rendered.authentication)) {
    throw new Error("Its auth signs each request anew, so there's no login to send again as it was");
  }
  const auth = { authHeaders: authHeaderNames(rendered.authentication), authParameters: getAuthQueryParamsList(rendered.authentication).map(({ name }) => name) };
  return { request: await freeze(rendered, scope), auth };
};

/** Cancels the request with this id as the signal says so; call what it returns when done. */
export const cancelOn = (signal: AbortSignal | undefined, requestId: string) => {
  const stop = () => {
    cancelCurlAndWriteTimeline(requestId).catch(() => undefined);
  };
  signal?.addEventListener('abort', stop);
  return () => signal?.removeEventListener('abort', stop);
};

const remove = (path?: string) => path ? fs.promises.rm(path, { force: true }).catch(() => undefined) : undefined;

export interface TestSenderOptions {
  scope?: SendScope;
  signal?: AbortSignal;
  // milliseconds between the requests
  pause?: number;
}

type RequestData = Pick<Awaited<ReturnType<typeof fetchRequestData>>, 'clientCertificates' | 'caCert' | 'settings'>;

export interface SendOptions {
  // (another send of the same, one right after the other)
  noPause?: boolean;
  withoutCertificates?: boolean;
  // on the connection of the one before, when there is one: only for a burst
  // of the same request. Any other goes on its own, or a sign-out could go
  // twice, and tries that should reach each of several servers reach one
  reusesConnection?: boolean;
  // what its auth adds, when it's in the headers and URL already
  authHeaders?: string[];
  authParameters?: string[];
  onSent?: (timeline: Timeline, contentType?: string) => void;
}

/** Sends rendered requests one at a time, and remembers the secrets that went. */
export class TestSender {
  // the credentials that went, to mask them in what's kept
  readonly secrets = new Set<string>();
  // how many were sent
  sends = 0;

  constructor(private readonly data: RequestData, private readonly options: TestSenderOptions = {}) {}

  know(secrets: string[]) {
    secrets.filter(secret => typeof secret === 'string' && secret.trim()).forEach(secret => this.secrets.add(secret));
  }

  async send(probe: RenderedRequest, { noPause, withoutCertificates, reusesConnection, authHeaders, authParameters, onSent }: SendOptions = {}): Promise<SentExchange> {
    const { signal, scope, pause = 0 } = this.options;
    const { clientCertificates, caCert, settings } = this.data;
    const headerNames = authHeaders || authHeaderNames(probe.authentication);
    const parameterNames = authParameters || getAuthQueryParamsList(probe.authentication).map(({ name }) => name);
    const { finalUrl } = transformUrl(probe.url, probe.parameters, probe.segmentParams, probe.authentication, probe.settingEncodeUrl);
    if (this.sends && !noPause && pause) {
      await sleep(pause, signal);
    }
    if (signal?.aborted) {
      throw new Error('Stopped');
    }
    this.know(getAuthStrategies(probe.authentication).filter(({ disabled }) => !disabled).flatMap(strategy => Object.entries(strategy)
      .flatMap(([name, value]) => typeof value === 'string' && SECRET_SETTING.test(name) ? secretParts(value) : [])));
    this.know(headersOf({ ...probe, url: finalUrl }).flatMap(({ name, value }) => headerSecrets(name, value || '', headerNames.includes(name.toLowerCase()))));

    this.sends++;
    const response = await sendCurlAndWriteTimeline({ ...probe, freshConnection: !reusesConnection }, withoutCertificates ? [] : clientCertificates, caCert, settings, signal, scope);
    try {
      let timeline: Timeline = [];
      try {
        timeline = response.timelinePath ? JSON.parse(await fs.promises.readFile(response.timelinePath, 'utf8')) : [];
      } catch {
        // told from the request alone
      }
      const { headers, url: sentUrl } = sentRequest(timeline);
      const url = sentUrl || finalUrl;
      // each header line that went, as `sent` has one value for a name
      const lines = timeline.filter(({ name }) => name === 'HeaderOut').flatMap(({ value }) => value.split(/\r?\n/).slice(1)).flatMap(line => {
        const colon = line.indexOf(':');
        return colon > 0 ? [{ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }] : [];
      });
      const sentHeaders = lines.length ? lines : headersOf({ ...probe, url });
      const sent = headers.size ? headers : new Map(sentHeaders.map(({ name, value }) => [name.toLowerCase(), value]));
      this.know(sentHeaders.flatMap(({ name, value }) => headerSecrets(name, value || '', headerNames.includes(name.toLowerCase()))));
      this.know(urlSecrets(url, parameterNames));
      const went = { method: probe.method, url, sent, sentHeaders, authHeaders: headerNames, sentInUrl: urlCredentials(url, parameterNames), ...(timeline.some(({ value }) => /^Adding SSL (PEM|P12) certificate/.test(value)) ? { certificate: true } : {}) };
      onSent?.(timeline, 'contentType' in response ? response.contentType : undefined);
      if ('error' in response && response.error) {
        return { ...went, statusCode: 0, headers: [], body: '', error: response.error };
      }
      const answer = response as { statusCode?: number; headers?: Header[]; bodyPath?: string; bodyCompression?: 'zip' | null };
      const body = answer.bodyPath ? (await getBoundedBodyBuffer(answer, BODY_BYTES)).buffer.toString('utf8') : '';
      // (what it sets in place of a credential is one too)
      this.know((answer.headers || []).filter(({ name }) => /^set-cookie$/i.test(name)).flatMap(({ value }) => secretParts(value.split(';')[0].replace(/^[^=]*=/, ''))));
      return { ...went, statusCode: answer.statusCode || 0, headers: answer.headers || [], body };
    } finally {
      await remove(response.timelinePath);
      await remove('bodyPath' in response ? response.bodyPath : undefined);
    }
  }

  /**
   * Sends a frozen request with another token in place of this one (null: none),
   * and makes sure that's what went: libcurl leaves out a cookie that's too long
   * or has expired, and the answer would then be to something else.
   */
  async sendWithToken(frozen: RenderedRequest, from: string, to: string | null, options?: SendOptions): Promise<SentExchange> {
    if (to && to !== from) {
      this.know(jwtsIn(to).length ? secretParts(to) : [to]);
    }
    const answer = await this.send(withToken(frozen, from, to), options);
    const text = [answer.url, ...(answer.sentHeaders || []).map(({ value }) => value)].join('\n');
    if ((to !== null && !text.includes(to)) || (to !== from && text.includes(from))) {
      throw new Error(to === null ? "the token couldn't be taken out" : "the changed token didn't go as it should");
    }
    return answer;
  }

  /** Sends a frozen request without these logins, and makes sure they didn't go. */
  async sendWithoutLogins(frozen: RenderedRequest, gone: Login[], options?: SendOptions): Promise<SentExchange> {
    const answer = await this.send(withoutLogins(frozen, gone), options);
    const { logins, appKeys } = loginsIn(answer);
    if ([...logins, ...appKeys].some(one => gone.some(({ kind, name, value }) => kind === one.kind && name === one.name && value === one.value))) {
      throw new Error("the login couldn't be taken out");
    }
    return answer;
  }
}
