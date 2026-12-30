// Sends requests as a collection's test users (common/test-users.ts), and as
// nobody: what the access matrix compares. Each goes the way Send does: the
// pre-request script, the render, the plugins, the send. What came back isn't
// kept, but the requests its tags send, tokens, and variables its scripts save
// are, as they are for a send.
import crypto from 'node:crypto';
import fs from 'node:fs';

import clone from 'clone';

import type { SentCredential } from '../common/access-matrix';
import { AUTH_API_KEY, AUTH_OAUTH_2 } from '../common/constants';
import { jarFromCookies } from '../common/cookies';
import { withSecretValues } from '../common/environment-secrets';
import { withFolderSettings } from '../common/folder-inheritance';
import { getGlobalEnvironments } from '../common/global-environments';
import { getRenderContextAncestors, getRenderedRequestAndContext, KEEP_ON_ERROR, RENDER_PURPOSE_GENERAL, RENDER_PURPOSE_SEND, type RenderedRequest, type SendScope } from '../common/render';
import { SECRET_PARAM, sentRequest } from '../common/response-audit';
import { isSafeToRepeat } from '../common/security-tests';
import { BALANCER_COOKIE } from '../common/sent-secrets';
import { testHostOf } from '../common/test-hosts';
import { isTestUserOf, testUserOf } from '../common/test-users';
import * as models from '../models';
import type { ClientCertificate } from '../models/client-certificate';
import type { CookieJar } from '../models/cookie-jar';
import type { Environment } from '../models/environment';
import { getAuthStrategies, isEventStreamRequest, isRequest, type Request, type RequestAuthenticationStrategy } from '../models/request';
import { isRequestGroup } from '../models/request-group';
import { getBoundedBodyBuffer } from '../models/response';
import { runPreRequestScript } from '../scripting/request-scripts';
import { setDefaultProtocol } from '../utils/url/protocol';
import { COOKIE } from './api-key/constants';
import { authHeaderNames, getAuthQueryParamsList } from './authentication';
import { cancelCurlAndWriteTimeline, fetchRequestData, sendCurlAndWriteTimeline, transformedResponse, transformUrl, tryToInterpolateRequest, tryToTransformRequestWithPlugins } from './network';
import { GRANT_TYPE_AUTHORIZATION_CODE, GRANT_TYPE_DEVICE_CODE, GRANT_TYPE_IMPLICIT } from './o-auth-2/constants';
import { changeCookies } from './set-cookie-util';
import { urlMatchesCertHost } from './url-matches-cert-host';

// as much of each answer as is looked through
const BODY_BYTES = 256 * 1024;
// a value shorter than this is in too much else by chance
const TELLING_LENGTH = 6;

export interface TestScope {
  // throws for a URL that mustn't be sent to
  checkUrl?: (url: string) => void;
  signal?: AbortSignal;
}

export interface TestUserColumn {
  // null: signed out
  environmentId: string | null;
  // a copy, in memory: the stored one doesn't change
  jar: CookieJar;
}

export interface TestExchange {
  statusCode: number;
  headers: { name: string; value: string }[];
  body: string;
  // the body was longer than this
  bodyCut?: boolean;
  // without what its auth adds to it
  url: string;
  method: string;
  // no answer, or it couldn't be sent
  error?: string;
  // a short hash of each credential sent, to compare users
  credentials: SentCredential[];
  // of the request's auth as it was rendered, without what it led to: two users
  // may each get a token with the same settings. None without auth.
  authHash?: string;
  // with OAuth 2: whether the settings say whose the token is (a password, a
  // client's own), or the user who signed in with them does
  authTokenOf?: 'user' | 'settings';
  // signed out: the names of what was taken out
  removed: string[];
  // Of those, the user's own values that aren't known to be a login (a tenant),
  // when a login went too: a refusal may be for want of either
  removedBeside?: string[];
  // without the values in its query
  redirectTo?: string;
}

const GONE = "The test user's environment was deleted, or is no longer marked as one";
const remove = (path?: string) => path ? fs.promises.rm(path, { force: true }).catch(() => undefined) : undefined;
// (only held against each other, in memory: with a key of this run of the app
// alone, one tells nothing of what it's of)
const HASH_KEY = crypto.randomBytes(32);
const hash = (text: string) => crypto.createHmac('sha256', HASH_KEY).update(text).digest('hex').slice(0, 16);
const parse = (url: string, from?: string) => {
  try {
    return new URL(url, from);
  } catch {
    return null;
  }
};

const userOf = async (environmentId: string) => {
  const environment = await models.environment.getById(environmentId);
  const user = testUserOf(environment);
  if (!environment || !user) {
    throw new Error(GONE);
  }
  return { environment, user };
};

const emptyJar = (environmentId: string | null): CookieJar => ({
  ...models.cookieJar.init(),
  _id: `${models.cookieJar.prefix}_${environmentId || 'signed_out'}`,
  type: models.cookieJar.type,
  parentId: environmentId || '',
  created: 0,
  modified: 0,
  isPrivate: false,
  name: 'Test',
});

/** A user to send as, with a copy of its cookies; null for nobody. Throws for an environment that isn't a test user. */
export const openTestUser = async (workspaceId: string, environmentId: string | null): Promise<TestUserColumn> => {
  if (!environmentId) {
    return { environmentId: null, jar: emptyJar(null) };
  }
  if (!await isTestUserOf(workspaceId, environmentId)) {
    throw new Error(GONE);
  }
  return { environmentId, jar: clone(await models.cookieJar.getForSending(workspaceId, environmentId)) };
};

const withoutQueryValues = (url: URL) => {
  const shown = new URL(url);
  shown.username = '';
  shown.password = '';
  shown.hash = '';
  shown.search = [...new Set(shown.searchParams.keys())].map(name => `${encodeURIComponent(name)}=`).join('&');
  return shown.toString();
};

// The request as a user's environment renders it, with nothing sent for it, no
// script run and no plugin: what tells the users' values apart
const peek = async (request: Request, workspaceId: string, environmentId: string): Promise<RenderedRequest | null> => {
  try {
    const cookieJar = clone(await models.cookieJar.getForSending(workspaceId, environmentId));
    return (await getRenderedRequestAndContext({ request: clone(request), environmentId, purpose: RENDER_PURPOSE_GENERAL, errorMode: KEEP_ON_ERROR, scope: { cookieJar } })).request;
  } catch {
    return null;
  }
};

const headerOf = (rendered: RenderedRequest, name: string) => rendered.headers.filter(header => header.name.toLowerCase() === name.toLowerCase()).map(({ value }) => value).join('\n');
// in the parameters and in the URL as it's written
const queryOf = (rendered: RenderedRequest, name: string) => [
  ...rendered.parameters.filter(parameter => parameter.name === name).map(({ value }) => value),
  ...(parse(rendered.url)?.searchParams.getAll(name) || []),
].join('\n');

const textsIn = (value: unknown): string[] => typeof value === 'string' ? [value]
  : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : [];

// What's in a user's environment and jar that no other user has: found in a
// header, it says who sends
const ownValues = async (environmentId: string, others: string[], jar: CookieJar) => {
  const load = async (id: string) => withSecretValues(await models.environment.getById(id));
  const environment: Environment | null = await load(environmentId);
  const theirs = new Set((await Promise.all(others.map(load))).flatMap(other => textsIn(other?.data)));
  const telling = (values: string[]) => values.filter(value => value.length >= TELLING_LENGTH && !/{[{%]/.test(value));
  const secretKeys = Array.isArray(environment?.secretKeys) ? environment.secretKeys : [];
  return {
    all: telling(textsIn(environment?.data).filter(value => !theirs.has(value))),
    // these mustn't be sent wherever they are
    secret: telling([...secretKeys.flatMap(key => textsIn(environment?.data[key])), ...jar.cookies.map(({ value }) => String(value))]),
  };
};

const credentialNameOf = (strategy: RequestAuthenticationStrategy) =>
  strategy.headerName || (strategy.type === AUTH_API_KEY && typeof strategy.key === 'string' && strategy.key) || 'Authorization';

// what a plugin may add to a signed out request: it says nothing of who sends.
// Any other may be what the plugin signed in for, whatever its name
const HARMLESS_HEADER = /^(accept(-(charset|encoding|language))?|cache-control|content-(encoding|language|length|type)|pragma|user-agent)$/i;

// Takes out what says who sends. A value every user sends alike, such as a
// gateway's key, isn't a user's and stays, or the answer would be the gateway's.
// Only the best known: any other header is told by comparing what each user
// sends, which says more than its name
const CREDENTIAL_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token|x-csrf-token|x-xsrf-token)$/i;

class SignedOut {
  removed = new Set<string>();

  constructor(private readonly others: RenderedRequest[], private readonly shared: boolean, private readonly own: Awaited<ReturnType<typeof ownValues>>) {}

  private sameForAll(value: string, read: (rendered: RenderedRequest) => string) {
    return this.others.length > 0 && this.others.every(other => read(other) === value);
  }

  private holds(text: string, values: string[]) {
    return values.some(value => text.includes(value) || text.includes(encodeURIComponent(value)));
  }

  // before the plugins: each value against what the others would send
  strip(rendered: RenderedRequest) {
    const kept = getAuthStrategies(rendered.authentication).filter(strategy => {
      const isShared = this.shared && strategy.type === AUTH_API_KEY && strategy.addTo !== COOKIE
        && this.others.every(other => getAuthStrategies(other.authentication).some(one => JSON.stringify(one) === JSON.stringify(strategy)));
      if (!isShared && !strategy.disabled) {
        this.removed.add(credentialNameOf(strategy));
      }
      return isShared;
    });
    rendered.authentication = kept;
    rendered.headers = rendered.headers.filter(({ name, value }) => {
      const same = this.sameForAll(headerOf(rendered, name), other => headerOf(other, name));
      const isCredential = /^((proxy-)?authorization|cookie)$/i.test(name) || (CREDENTIAL_HEADER.test(name) && !this.shared);
      return (same && !isCredential && !this.holds(value, this.own.secret)) || this.take(name);
    });
    const keepsQuery = (name: string) => (this.sameForAll(queryOf(rendered, name), other => queryOf(other, name))
      && (!SECRET_PARAM.test(name) || this.shared) && !this.holds(queryOf(rendered, name), this.own.secret)) || this.take(`${name} (query)`);
    const names = new Set([...rendered.parameters.map(({ name }) => name), ...(parse(rendered.url)?.searchParams.keys() || [])]);
    const taken = new Set([...names].filter(name => name && !keepsQuery(name)));
    rendered.parameters = rendered.parameters.filter(({ name }) => !taken.has(name));
    this.cleanUrl(rendered, name => taken.has(name));
    this.dropCookies(rendered);
  }

  // after them: what one put in or changed, which the others' weren't rendered with
  stripAdded(rendered: RenderedRequest, before: RenderedRequest) {
    const isOwn = (value: string) => this.holds(value, [...this.own.all, ...this.own.secret]);
    const had = new Set(getAuthStrategies(before.authentication).map(strategy => JSON.stringify(strategy)));
    const added = getAuthStrategies(rendered.authentication).filter(strategy => !had.has(JSON.stringify(strategy)));
    if (added.length) {
      added.filter(({ disabled }) => !disabled).forEach(strategy => this.take(credentialNameOf(strategy)));
      rendered.authentication = before.authentication;
    }
    const isSame = (name: string, value: string) => before.headers.some(header => header.name.toLowerCase() === name.toLowerCase() && header.value === value);
    rendered.headers = rendered.headers.filter(({ name, value }) => isSame(name, value) || (HARMLESS_HEADER.test(name) && !isOwn(value)) || this.take(name));
    const isTaken = (name: string, value: string) => !queryOf(before, name).split('\n').includes(value) && !this.take(`${name} (query)`);
    rendered.parameters = rendered.parameters.filter(({ name, value }) => !isTaken(name, value));
    this.cleanUrl(rendered, isTaken);
    this.dropCookies(rendered);
  }

  // a secret where it can't be taken out without asking for something else
  leftOver(rendered: RenderedRequest) {
    return this.holds(transformUrl(rendered.url, rendered.parameters, rendered.segmentParams, [], rendered.settingEncodeUrl).finalUrl, this.own.secret)
      || this.holds(textsIn(rendered.body).join('\n'), this.own.secret);
  }

  private take(name: string) {
    this.removed.add(name);
    return false;
  }

  private cleanUrl(rendered: RenderedRequest, isTaken: (name: string, value: string) => boolean) {
    const url = parse(rendered.url);
    if (!url) {
      return;
    }
    const taken = [...url.searchParams].filter(([name, value]) => isTaken(name, value)).map(([name]) => name);
    // (written again only when something goes: it's encoded anew)
    taken.forEach(name => url.searchParams.delete(name));
    if (url.username || url.password) {
      this.removed.add("the URL's user name and password");
      url.username = '';
      url.password = '';
      rendered.url = url.toString();
    } else if (taken.length) {
      rendered.url = url.toString();
    }
  }

  private dropCookies(rendered: RenderedRequest) {
    if (rendered.cookieJar.cookies.length || rendered.cookies.length) {
      this.removed.add('Cookie');
    }
    rendered.cookies = [];
    rendered.cookieJar = emptyJar(null);
    rendered.settingSendCookies = false;
    rendered.settingStoreCookies = false;
  }
}

// What went with a login and may be why it's refused as well: values other
// users have differently, and which aren't another each time. `full` is the
// request before anything was taken out, and `itself` a fresh render of it
const takenBeside = (removed: Set<string>, full: RenderedRequest, rendered: RenderedRequest, itself: RenderedRequest | null, theirs: RenderedRequest[]) => {
  const authNames = [...authHeaderNames(full.authentication), ...getAuthQueryParamsList(full.authentication).map(({ name }) => name.toLowerCase())];
  const url = parse(setDefaultProtocol(full.url));
  const cookieNames = [
    ...(full.settingSendCookies && url ? jarFromCookies(full.cookieJar.cookies).getCookiesSync(url.toString()).map(({ key }) => key) : []),
    ...(full.settingSendCookies ? full.cookies.filter(({ disabled }) => !disabled).map(({ name }) => name) : []),
    ...headerOf(full, 'cookie').split(/;\s*/).filter(Boolean).map(pair => pair.split('=')[0]),
  ];
  let isLoginGone = Boolean(url?.username || url?.password) || cookieNames.some(name => !BALANCER_COOKIE.test(name))
    || usedAuth(full.authentication).length > usedAuth(rendered.authentication).length;
  const own = [...removed].filter(label => {
    const isQuery = label.endsWith(' (query)');
    const name = isQuery ? label.slice(0, -' (query)'.length) : label;
    const value = (one: RenderedRequest) => isQuery ? queryOf(one, name) : headerOf(one, name);
    if (!value(full) || /^cookie$|csrf|xsrf/i.test(name)) {
      return false;
    }
    if ((isQuery ? SECRET_PARAM : CREDENTIAL_HEADER).test(name) || authNames.includes(name.toLowerCase())) {
      isLoginGone = true;
      return false;
    }
    return itself && value(itself) === value(full) && theirs.some(other => value(other) !== value(full));
  });
  return isLoginGone ? own : [];
};

interface SentParts {
  rendered: RenderedRequest;
  finalUrl: string;
  // the headers as they went
  sent: Map<string, string>;
  // the request's own, before its auth added any
  written: Set<string>;
  jarCookies: { key: string; value: string; domain: string | null; path: string | null }[];
  hasCertificate: boolean;
  // a value that's this user's alone, one that changes with each render or
  // that a script or a plugin made, or neither
  whose: (kind: 'header' | 'query', name: string) => 'own' | 'varies' | undefined;
}

// a hash of each credential that went, by the names credentials have, and of
// what else may say who the user is, marked as only that
const credentialsIn = ({ rendered, finalUrl, sent, written, jarCookies, hasCertificate, whose }: SentParts) => {
  const found = new Map<string, SentCredential>();
  const keep = (kind: SentCredential['kind'], name: string, value: string, more: Partial<SentCredential> = {}) => {
    const text = `${kind} ${name}: ${value}`;
    found.set(`${text} ${more.place || ''}`, { kind, name, hash: hash(text), ...more });
  };
  jarCookies.forEach(({ key, value, domain, path }) => keep('cookie', key, value, { place: `${domain}${path}` }));
  const fromJar = new Set(jarCookies.map(({ key, value }) => `${key}=${value}`));
  const writeCookie = (pair: string) => keep('cookie', pair.split('=')[0], pair.slice(pair.indexOf('=') + 1), { written: true });
  const cookiesOf = (value: string) => value.split(/;\s*/).filter(Boolean);
  const authNames = authHeaderNames(rendered.authentication);
  const add = (name: string, value: string) => {
    const lower = name.toLowerCase();
    if (lower === 'cookie' || !value) {
      return;
    }
    const isLogin = CREDENTIAL_HEADER.test(name) || authNames.includes(lower);
    const kept = isLogin ? undefined : whose('header', name);
    if (isLogin || kept) {
      keep('header', lower, value, kept ? { [kept]: true } : written.has(`${lower}: ${value}`) ? {} : { made: true });
    }
  };
  // (the auth's headers are among them once it's sent; some are only libcurl's)
  const headers = rendered.headers.filter(({ disabled }) => !disabled);
  headers.forEach(({ name, value }) => add(name, value));
  headers.filter(({ name }) => /^cookie$/i.test(name)).forEach(({ value }) => cookiesOf(value).forEach(writeCookie));
  sent.forEach((value, name) => {
    // (libcurl's own headers aren't in the render: only its auth's are of use)
    if (CREDENTIAL_HEADER.test(name) || authNames.includes(name.toLowerCase())) {
      add(name, value);
    }
    if (name.toLowerCase() === 'cookie') {
      cookiesOf(value).filter(pair => !fromJar.has(pair)).forEach(writeCookie);
    }
  });
  if (rendered.settingSendCookies) {
    rendered.cookies.filter(({ disabled }) => !disabled).forEach(({ name, value }) => writeCookie(`${name}=${value}`));
  }
  const url = parse(finalUrl);
  if (url?.username || url?.password) {
    keep('url', 'userinfo', `${url.username}:${url.password}`);
  }
  const authParameters = getAuthQueryParamsList(rendered.authentication).map(({ name }) => name);
  url?.searchParams.forEach((value, name) => {
    const isLogin = SECRET_PARAM.test(name) || authParameters.includes(name);
    const kept = isLogin ? undefined : whose('query', name);
    if (value && (isLogin || kept)) {
      keep('url', name, value, kept ? { [kept]: true } : authParameters.includes(name) ? { made: true } : {});
    }
  });
  // (the collection's, so it doesn't say who the user is)
  if (hasCertificate) {
    keep('header', 'client certificate', '', { varies: true });
  }
  return [...found.values()];
};

const usedAuth = (authentication: RenderedRequest['authentication']) =>
  getAuthStrategies(authentication).filter(({ type, disabled }) => type && type !== 'none' && !disabled);

const authHashOf = (authentication: RenderedRequest['authentication']) => {
  const used = usedAuth(authentication);
  // (whatever order its settings were stored in)
  const settings = used.map(strategy => Object.entries(strategy).filter(([name]) => name !== 'disabled').sort(([a], [b]) => a < b ? -1 : 1));
  return used.length ? hash(JSON.stringify(settings)) : undefined;
};

// (each user signs in to these, with the same settings)
const USER_GRANTS = [GRANT_TYPE_AUTHORIZATION_CODE, GRANT_TYPE_IMPLICIT, GRANT_TYPE_DEVICE_CODE];
const authTokenOf = (authentication: RenderedRequest['authentication']) => {
  const oauth = usedAuth(authentication).filter(({ type }) => type === AUTH_OAUTH_2);
  return oauth.length ? oauth.some(({ grantType }) => USER_GRANTS.includes(String(grantType))) ? 'user' : 'settings' : undefined;
};

interface Exchange {
  request: Request;
  // the environment it's rendered with: the user's, or one to be signed out of
  environmentId: string;
  column: TestUserColumn;
  scope: TestScope;
  others: string[];
  // a sign-in: any method, redirects followed as it's set, and its answer kept,
  // for the tags that read the token from it
  isSignIn?: boolean;
}

async function exchange({ request, environmentId, column, scope: { checkUrl, signal }, others, isSignIn }: Exchange): Promise<TestExchange> {
  const isSignedOut = !column.environmentId;
  const { workspace, settings, clientCertificates, caCert } = await fetchRequestData(request._id);
  const result: TestExchange = { statusCode: 0, headers: [], body: '', url: '', method: request.method, credentials: [], removed: [] };
  // signed out, it's rendered as somebody signed in, so that its tags have what
  // they need, and what's theirs is taken out
  const cookieJar = isSignedOut ? clone(await models.cookieJar.getForSending(workspace._id, environmentId)) : column.jar;
  const sendScope: SendScope = { checkUrl, signal, cookieJar, freshConnection: true };
  const files: (string | undefined)[] = [];
  const stop = () => {
    cancelCurlAndWriteTimeline(request._id).catch(() => undefined);
  };
  signal?.addEventListener('abort', stop);
  try {
    if (isEventStreamRequest(request)) {
      throw new Error("An event stream isn't tested: it never ends");
    }
    const scripted = await runPreRequestScript(request, { environmentId: environmentId || null });
    const renderResult = await tryToInterpolateRequest(scripted.request, environmentId, RENDER_PURPOSE_SEND, undefined, scripted.variables, false, sendScope);
    const comparedWith = (await Promise.all(others.map(id => peek(request, workspace._id, id)))).filter((other): other is RenderedRequest => !!other);
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    // (with one user there's nobody to compare with: what the environment
    // itself gives the request is that user's)
    const alone = comparedWith.length || isSignIn ? null : await peek(request, workspace._id, base._id);
    let certificates: ClientCertificate[] = clientCertificates;
    let signedOut: SignedOut | undefined;
    let full: RenderedRequest | undefined;
    if (isSignedOut) {
      delete renderResult.request.testEnvironmentId;
      signedOut = new SignedOut(alone ? [alone] : comparedWith, !alone && comparedWith.length > 0, await ownValues(environmentId, others.length ? others : [base._id], cookieJar));
      full = clone(renderResult.request);
      signedOut.strip(renderResult.request);
    }
    const before = isSignedOut ? clone(renderResult.request) : renderResult.request;
    const rendered = await tryToTransformRequestWithPlugins(renderResult);
    if (signedOut) {
      signedOut.stripAdded(rendered, before);
      certificates = clientCertificates.filter(({ disabled, host }) => {
        if (!disabled && urlMatchesCertHost(setDefaultProtocol(host, 'https:'), rendered.url)) {
          signedOut.removed.add('client certificate');
        }
        return false;
      });
      result.removed = [...signedOut.removed];
      const beside = full ? takenBeside(signedOut.removed, full, rendered, await peek(request, workspace._id, environmentId), alone ? [alone] : comparedWith) : [];
      if (beside.length) {
        result.removedBeside = beside;
      }
    }
    if (!isSignIn) {
      rendered.settingFollowRedirects = 'off';
    }
    result.method = rendered.method;
    const { finalUrl, socketPath } = transformUrl(rendered.url, rendered.parameters, rendered.segmentParams, rendered.authentication, rendered.settingEncodeUrl);
    const shown = parse(transformUrl(rendered.url, rendered.parameters, rendered.segmentParams, [], rendered.settingEncodeUrl).finalUrl);
    if (shown) {
      shown.username = '';
      shown.password = '';
      result.url = shown.toString();
    }
    if (socketPath) {
      throw new Error("A request to a unix socket isn't tested");
    }
    if (!isSignIn && !isSafeToRepeat(rendered.method)) {
      throw new Error(`Only GET and HEAD are sent, and it's ${rendered.method}`);
    }
    if (signedOut?.leftOver(rendered)) {
      throw new Error("A secret or a cookie's value is in its address or body, so it can't be sent signed out");
    }
    // (the environment may have gone since, and what it was rendered with with it)
    if (column.environmentId) {
      await userOf(column.environmentId);
    }
    if (signal?.aborted) {
      throw new Error('Stopped');
    }

    // (before the answer changes the jar)
    const jarCookies = rendered.settingSendCookies && parse(finalUrl) ? jarFromCookies(rendered.cookieJar.cookies).getCookiesSync(finalUrl) : [];
    const written = new Set(rendered.headers.filter(({ disabled }) => !disabled).map(({ name, value }) => `${name.toLowerCase()}: ${value}`));
    result.authHash = authHashOf(rendered.authentication);
    result.authTokenOf = authTokenOf(rendered.authentication);
    const response = await sendCurlAndWriteTimeline(rendered, certificates, caCert, settings, signal, sendScope);
    files.push(response.timelinePath, 'bodyPath' in response ? response.bodyPath : undefined);
    let timeline: { name: string; value: string }[] = [];
    try {
      timeline = response.timelinePath ? JSON.parse(await fs.promises.readFile(response.timelinePath, 'utf8')) : [];
    } catch {
      // told from the request alone
    }
    // (signed out, what's left is what all send)
    const theirs = alone ? [alone] : comparedWith;
    const itself = !isSignedOut && theirs.length ? await peek(request, workspace._id, environmentId) : null;
    const whose = (kind: 'header' | 'query', name: string) => {
      const read = (one: RenderedRequest) => kind === 'header' ? headerOf(one, name) : queryOf(one, name);
      if (!itself || !read(rendered)) {
        return undefined;
      }
      return read(itself) !== read(rendered) ? 'varies' : theirs.some(other => read(other) !== read(rendered)) ? 'own' : undefined;
    };
    result.credentials = credentialsIn({
      rendered, finalUrl, sent: sentRequest(timeline).headers, written, jarCookies, whose,
      hasCertificate: certificates.some(({ disabled, host }) => !disabled && urlMatchesCertHost(setDefaultProtocol(host, 'https:'), rendered.url)),
    });
    if ('error' in response && response.error) {
      return { ...result, error: response.error };
    }
    const answer = response as { statusCode?: number; headers?: { name: string; value: string }[]; bodyPath?: string; bodyCompression?: 'zip' | null; url?: string };
    const { buffer, truncated } = answer.bodyPath ? await getBoundedBodyBuffer(answer, BODY_BYTES) : { buffer: Buffer.alloc(0), truncated: false };
    Object.assign(result, { statusCode: answer.statusCode || 0, headers: answer.headers || [], body: buffer.toString('utf8') }, truncated ? { bodyCut: true } : {});
    const location = result.statusCode >= 300 && result.statusCode < 400 ? result.headers.find(({ name }) => name.toLowerCase() === 'location')?.value : undefined;
    const target = location ? parse(location, answer.url || finalUrl) : null;
    if (target) {
      result.redirectTo = withoutQueryValues(target);
    }
    // the after-response script, which may keep a token the next request needs
    // (signed out, it would keep the answer's for the user it isn't)
    if (!isSignedOut) {
      const checked = await transformedResponse(response, environmentId, rendered, renderResult.context, { preRequestLogs: scripted.logs });
      files.push(checked.bodyPath);
      if (isSignIn) {
        await models.response.create(checked, settings.maxHistoryResponses);
        files.length = 0;
      }
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === GONE) {
      throw err;
    }
    return { ...result, error: message };
  } finally {
    signal?.removeEventListener('abort', stop);
    await Promise.all(files.map(remove));
  }
}

const unsent = (error: string): TestExchange => ({ statusCode: 0, headers: [], body: '', url: '', method: '', error, credentials: [], removed: [] });

/**
 * Sends a GET or HEAD request as the user, or signed out, and follows no
 * redirect. What couldn't be sent or got no answer has an `error`; it throws
 * when the user itself is gone. The cookies the answer sets go in the column's jar.
 */
export const sendAsTestUser = async (
  requestId: string,
  column: TestUserColumn,
  scope: TestScope,
  { signedOutLike, otherEnvironmentIds = [] }: {
    // signed out: the environment to render it with
    signedOutLike?: string;
    // the other users', to tell what's this one's own
    otherEnvironmentIds?: string[];
  } = {},
): Promise<TestExchange> => {
  if (column.environmentId) {
    await userOf(column.environmentId);
  }
  const request = await models.request.getById(requestId);
  if (!request || !isRequest(request)) {
    return unsent('The request was deleted');
  }
  const { workspace } = await fetchRequestData(requestId);
  const environmentId = column.environmentId || signedOutLike || (await models.environment.getOrCreateForParentId(workspace._id))._id;
  if (column.environmentId ? !await isTestUserOf(workspace._id, environmentId) : signedOutLike && !await models.environment.getById(signedOutLike)) {
    return unsent(column.environmentId ? "The request isn't in the test user's collection" : 'The environment to send it like was deleted');
  }
  return exchange({ request, environmentId, column, scope, others: [...new Set(otherEnvironmentIds)].filter(id => id !== environmentId) });
};

/**
 * Sends the user's sign-in request, starting from no cookies. With a column, the
 * cookies go in its jar only; without one, they replace the user's stored ones,
 * once there's an answer.
 */
export const signInTestUser = async (environmentId: string, scope: TestScope, column?: TestUserColumn): Promise<TestExchange> => {
  const { user } = await userOf(environmentId);
  if (!user.signInRequestId) {
    return unsent('No sign-in request is chosen for this test user');
  }
  const request = await models.request.getById(user.signInRequestId);
  if (!request || !isRequest(request)) {
    return unsent('The sign-in request was deleted');
  }
  const { workspace } = await fetchRequestData(request._id);
  if (!await isTestUserOf(workspace._id, environmentId)) {
    return unsent("The sign-in request isn't in the test user's collection");
  }
  const fresh: TestUserColumn = column || { environmentId, jar: emptyJar(environmentId) };
  fresh.jar.cookies = [];
  const answer = await exchange({ request, environmentId, column: fresh, scope, others: [], isSignIn: true });
  if (!column && !answer.error) {
    const stored = await models.cookieJar.getForSending(workspace._id, environmentId);
    if (stored.parentId === environmentId) {
      await changeCookies(stored._id, () => fresh.jar.cookies);
    }
  }
  return answer;
};

// the requests that a request's response tags may send again, or read from
const requestsInTags = (text: string) => [...text.matchAll(/{%-?\s*response\b/g)].map(({ index, 0: start }) => {
  const [, id, , trigger] = tagArguments(text, index + start.length);
  return {
    // null: it's worked out as the tag is rendered
    id: id ?? null,
    // (one whose trigger can't be told may send it)
    isSent: trigger?.toLowerCase() !== 'never',
  };
});

// what a tag is given, from where its name ends: each text as it's written, and
// null for anything else (a variable, an expression)
const tagArguments = (text: string, from: number) => {
  const found: (string | null)[] = [];
  let written = '';
  const done = () => {
    // (in a script's own text the quotes can be escaped)
    const [, quote, value] = /^\s*(\\?["'`])(.*)\1\s*$/s.exec(written) || [];
    found.push(quote && !/["'`\\]/.test(value) ? value : null);
    written = '';
  };
  let open = '';
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    const escaped = text[at] === '\\';
    const token = escaped ? text.slice(at, at + 2) : text[at];
    at += token.length - 1;
    if (open) {
      open = token === open ? '' : open;
    } else if (/["'`]$/.test(token)) {
      open = token;
    } else if (token === '%' && /^%}|^-%}/.test(text.slice(at, at + 3))) {
      break;
    } else if (token === ',' && !depth) {
      done();
      continue;
    } else {
      depth += '([{'.includes(token) ? 1 : ')]}'.includes(token) ? -1 : 0;
    }
    written += token;
  }
  // (a "-" before the end is the tag's)
  written = written.replace(/-\s*$/, '');
  done();
  return found;
};

// every text a tag of the request's can be in: its own, its folders', its environments'
const textsOf = async (request: Request, base: Environment, environments: (Environment | null)[]) => {
  const ancestors = await getRenderContextAncestors(request);
  return [withFolderSettings(request, ancestors), ancestors.filter(isRequestGroup).map(({ environment }) => environment), base.data, environments.map(environment => environment?.data)].flatMap(textsIn);
};

const hasTagInHost = (url: string) => /{[{%]/.test(url.replace(/^([^/]*\/\/[^/?#]*).*$/s, '$1'));

// a request that a tag sends and that may change something: not a GET or HEAD
export interface ChangingRequest {
  requestId: string;
  name: string;
  method: string;
  // without the values in its query
  url: string;
}

/**
 * The requests this one's response tags would send, or may, and theirs in turn.
 * Nothing is sent to find out. isUntold: there's a tag whose request can't be
 * told from its text, or can't be told not to be sent.
 */
export const requestsSentFor = async (requestId: string, environmentId: string): Promise<{ ids: Set<string>; isUntold: boolean }> => {
  const sent = new Set<string>();
  let isUntold = false;
  const queue = [requestId];
  const environment = await withSecretValues(await models.environment.getById(environmentId));
  for (const id of queue) {
    const request = await models.request.getById(id);
    if (request && isRequest(request)) {
      const { workspace } = await fetchRequestData(id);
      const base = await withSecretValues(await models.environment.getOrCreateForParentId(workspace._id));
      const globals = await getGlobalEnvironments(workspace.parentId, workspace._id);
      const { cookies } = await models.cookieJar.getForSending(workspace._id, environmentId);
      const others = [environment, await withSecretValues(globals.base), await withSecretValues(globals.active)];
      for (const each of [...await textsOf(request, base, others), ...textsIn(cookies)].flatMap(requestsInTags)) {
        if (each.isSent && each.id === null) {
          isUntold = true;
        } else if (each.isSent && each.id !== null && !sent.has(each.id)) {
          sent.add(each.id);
          queue.push(each.id);
        }
      }
    }
  }
  return { ids: sent, isUntold };
};

/**
 * The hosts these requests would go to, with each of these environments: their
 * own, their token requests', and those of the requests their response tags
 * send. Rendered only: nothing is sent and no script runs, so a host that a
 * script chooses isn't among them. unknown: requests whose host can't be told.
 * changing: requests a tag sends that may change something.
 */
export const hostsOf = async (requestIds: string[], environmentIds: string[]): Promise<{ hosts: string[]; unknown: { requestId: string; name: string }[]; changing: ChangingRequest[] }> => {
  const hosts = new Set<string>();
  const unknown = new Map<string, string>();
  const changing = new Map<string, ChangingRequest>();
  const sentByTags = new Set<string>();
  const environments = (await Promise.all([...new Set(environmentIds)].map(id => models.environment.getById(id)))).filter((one): one is Environment => !!one);
  const queue = [...new Set(requestIds)];
  const seen = new Set(queue);
  for (const requestId of queue) {
    const request = await models.request.getById(requestId);
    if (!request || !isRequest(request)) {
      continue;
    }
    const { workspace } = await fetchRequestData(requestId);
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    for (const { _id } of environments.length ? environments : [base]) {
      const rendered = await peek(request, workspace._id, _id);
      if (!isSafeToRepeat(request.method) && !changing.has(requestId)) {
        const url = rendered && parse(transformUrl(rendered.url, rendered.parameters, rendered.segmentParams, [], rendered.settingEncodeUrl).finalUrl);
        changing.set(requestId, { requestId, name: request.name, method: request.method, url: url ? withoutQueryValues(url) : request.url.replace(/[?#].*$/s, '') });
      }
      const add = (url: string) => {
        const host = hasTagInHost(url) ? null : testHostOf(url);
        if (host) {
          hosts.add(host);
        } else {
          unknown.set(requestId, request.name);
        }
      };
      // (as it's sent; one whose host has a tag left in it can't be told)
      const written = rendered ? transformUrl(rendered.url, [], rendered.segmentParams, [], false).finalUrl : '';
      add(rendered && !hasTagInHost(written) ? transformUrl(rendered.url, [], rendered.segmentParams, [], rendered.settingEncodeUrl).finalUrl : written);
      for (const strategy of getAuthStrategies(rendered?.authentication).filter(({ type, disabled }) => type === AUTH_OAUTH_2 && !disabled)) {
        [strategy.accessTokenUrl, strategy.grantType === GRANT_TYPE_DEVICE_CODE ? strategy.deviceAuthorizationUrl : undefined]
          .filter((url): url is string => typeof url === 'string' && url !== '')
          .forEach(url => add(setDefaultProtocol(url)));
      }
    }
    for (const { id, isSent } of requestsInTags((await textsOf(request, base, environments)).join('\n'))) {
      if (id === null) {
        continue;
      }
      if (isSent) {
        sentByTags.add(id);
      }
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return { hosts: [...hosts].sort(), unknown: [...unknown].map(([requestId, name]) => ({ requestId, name })), changing: [...changing.values()].filter(({ requestId }) => sentByTags.has(requestId)) };
};
