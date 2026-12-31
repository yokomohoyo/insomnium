import { env as processEnv } from 'node:process';

import clone from 'clone';
import electron from 'electron';
import fs from 'fs';
import { join as pathJoin } from 'path';
import { v4 as uuidv4 } from 'uuid';

import { entryFor, recordSend } from '../common/console-log';
import { database as db } from '../common/database';
import {
  getContentTypeHeader,
  getLocationHeader,
  getSetCookieHeaders,
} from '../common/misc';
import type { ExtraRenderInfo, RenderedRequest, RenderPurpose, RequestAndContext, SendScope } from '../common/render';
import {
  getRenderedRequestAndContext,
  RENDER_PURPOSE_NO_RENDER,
  RENDER_PURPOSE_SEND,
} from '../common/render';
import type { EventStreamConnection } from '../main/network/event-stream-request';
import type { HeaderResult, ResponsePatch, ResponseTimelineEntry } from '../main/network/libcurl-promise';
import type { BaseModel } from '../models';
import * as models from '../models';
import type { CaCertificate } from '../models/ca-certificate';
import type { ClientCertificate } from '../models/client-certificate';
import type { Request, RequestAuthentication, RequestParameter, RequestSegment } from '../models/request';
import { getAuthStrategies } from '../models/request';
import type { Settings } from '../models/settings';
import { isWorkspace } from '../models/workspace';
import { isPluginStrategy, pluginAuthValues } from '../plugins/auth-providers';
import * as pluginContexts from '../plugins/context/index';
import * as plugins from '../plugins/index';
import { runAfterResponseScript } from '../scripting/request-scripts';
import type { ScriptLog } from '../scripting/sandbox';
import { guard } from '../utils/guard';
import { setDefaultProtocol } from '../utils/url/protocol';
import {
  addSegValuesToUrl,
  buildQueryStringFromParams,
  joinUrlAndQueryString,
  smartEncodeUrl,
} from '../utils/url/querystring';
import { evaluateAssertions } from './assertions';
import { getAuthHeaders, getAuthQueryParamsList } from './authentication';
import { cancellableCurlRequest, cancelRequestById } from './cancellation';
import { assertSafeHeaders } from './header-injection';
import { assertNotMetadataUrl, metadataGuarded } from './metadata-hosts';
import { assertPlainUrl } from './plain-url';
import { checkRequestPolicy, hasRequestPolicy } from './request-policy';
import { addSetCookiesToToughCookieJar, storeResponseCookies, withResponseCookies } from './set-cookie-util';
import { urlMatchesCertHost } from './url-matches-cert-host';

export const fetchRequestData = async (requestId: string) => {
  const request = await models.request.getById(requestId);
  guard(request, 'failed to find request');
  const ancestors = await db.withAncestors(request, [
    models.request.type,
    models.requestGroup.type,
    models.workspace.type,
  ]);
  const workspaceDoc = ancestors.find(isWorkspace);
  const workspaceId = workspaceDoc ? workspaceDoc._id : 'n/a';
  const workspace = await models.workspace.getById(workspaceId);
  guard(workspace, 'failed to find workspace');
  const workspaceMeta = await models.workspaceMeta.getOrCreateByParentId(workspace._id);

  // fallback to base environment
  const activeEnvironmentId = workspaceMeta.activeEnvironmentId;
  const activeEnvironment = activeEnvironmentId && await models.environment.getById(activeEnvironmentId);
  const environment = activeEnvironment || await models.environment.getOrCreateForParentId(workspace._id);
  guard(environment, 'failed to find environment ' + activeEnvironmentId);

  const settings = await models.settings.getOrCreate();
  guard(settings, 'failed to create settings');
  const clientCertificates = await models.clientCertificate.findByParentId(workspaceId);
  const caCert = await models.caCertificate.findByParentId(workspaceId);

  return { request, workspace, environment, settings, clientCertificates, caCert, activeEnvironmentId };
};

// literal: sent as it is, with nothing in it rendered
export const tryToInterpolateRequest = async (request: Request, environmentId: string, purpose?: RenderPurpose, extraInfo?: ExtraRenderInfo, iterationData?: Record<string, unknown>, literal = false, scope?: SendScope) => {
  try {
    return await getRenderedRequestAndContext({
      request: request,
      environmentId,
      purpose,
      extraInfo,
      iterationData,
      literal,
      scope,
    });
  } catch (err) {
    if ('type' in err && err.type === 'render') {
      throw err;
    }
    throw new Error(`Failed to render request: ${request._id}`);
  }
};
export const tryToTransformRequestWithPlugins = async (renderResult: RequestAndContext) => {
  const { request, context } = renderResult;
  try {
    return await _applyRequestPluginHooks(request, context);
  } catch (err) {
    // with why, such as a plugin's auth whose plugin is gone
    throw new Error(`Failed to transform request with plugins: ${request._id}: ${err instanceof Error ? err.message : String(err)}`);
  }
};
// what libcurl is given as a custom method, and keeps through every redirect
const repeatsItsMethod = (method: string) => !['GET', 'HEAD', 'POST'].includes(method.toUpperCase());

// null for one that isn't a URL: the redirect is shown rather than followed
const resolveUrl = (url: string, base: string) => {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
};

export async function sendCurlAndWriteTimeline(
  renderedRequest: RenderedRequest,
  clientCertificates: ClientCertificate[],
  caCert: CaCertificate | null,
  settings: Settings,
  // cancelling reaches a request that's on its way; this, one that isn't yet
  signal?: AbortSignal,
  // what a security test tool's send is held to
  scope?: SendScope,
) {
  const requestId = renderedRequest._id;
  const timeline: ResponseTimelineEntry[] = [];

  const { finalUrl, socketPath } = transformUrl(renderedRequest.url, renderedRequest.parameters, renderedRequest.segmentParams, renderedRequest.authentication, renderedRequest.settingEncodeUrl);
  // here rather than in callers, so chained sends (the response tag) are checked too
  checkRequestPolicy(socketPath ? `unix:${socketPath}` : finalUrl);
  const checkUrl = scope?.checkUrl;
  checkUrl?.(socketPath ? `unix:${socketPath}` : finalUrl);
  // (libcurl checks each address it connects to, as well: libcurl-promise.ts)
  const refuseMetadata = metadataGuarded();
  if (refuseMetadata) {
    assertNotMetadataUrl(finalUrl);
  }
  // (what checks nothing sends what it's given, as ever)
  const isChecked = !!checkUrl || refuseMetadata || hasRequestPolicy();
  if (isChecked && !socketPath) {
    assertPlainUrl(finalUrl);
  }

  timeline.push({ value: `Preparing request to ${finalUrl}`, name: 'Text', timestamp: Date.now() });
  timeline.push({ value: `Current time is ${new Date().toISOString()}`, name: 'Text', timestamp: Date.now() });
  timeline.push({ value: `${renderedRequest.settingEncodeUrl ? 'Enable' : 'Disable'} automatic URL encoding`, name: 'Text', timestamp: Date.now() });

  if (!renderedRequest.settingSendCookies) {
    timeline.push({ value: 'Disable cookie sending due to user setting', name: 'Text', timestamp: Date.now() });
  }

  // Resolve every enabled auth strategy. Push each emitted header into the
  // request headers list so libcurl/parse-header-strings see them uniformly;
  // digest/ntlm/aws-iam strategies don't emit headers here (curl-native or
  // signed separately in parse-header-strings) and so don't conflict.
  const authHeaders = await getAuthHeaders(renderedRequest, finalUrl, scope);
  authHeaders.forEach(h => renderedRequest.headers.push(h));
  // Validate the final list (incl. auth-derived headers) so a CR/LF in any
  // header or auth-strategy field can't inject into libcurl's HTTPHEADER.
  assertSafeHeaders(renderedRequest.headers);
  const certificatesFor = (url: string) => clientCertificates.filter(c => !c.disabled && urlMatchesCertHost(setDefaultProtocol(c.host, 'https:'), url));
  const certificates = certificatesFor(renderedRequest.url);
  // A redirect to another origin gets neither the auth headers libcurl keeps
  // for every host (it drops only Authorization and Cookie), such as an API
  // key's, nor a client certificate: with either, redirects are followed here,
  // one at a time, rather than by libcurl.
  const originBound = authHeaders.filter(({ name }) => !['authorization', 'cookie'].includes(name.toLowerCase()));
  const follows = !hasRequestPolicy() && settings.maxRedirects !== 0 && ({ off: false, on: true, global: settings.followRedirects }[renderedRequest.settingFollowRedirects] ?? true);
  // And one whose method libcurl is told (setCurlMethod): it would use it again
  // after a 303, which asks for a GET: a second DELETE, of what it points to.
  // And any that may only go to some hosts.
  const hopByHop = follows && (Boolean(checkUrl) || originBound.length > 0 || certificates.length > 0 || repeatsItsMethod(renderedRequest.method));
  const wanted = renderedRequest.freshConnection === undefined && scope?.freshConnection ? { ...renderedRequest, freshConnection: true } : renderedRequest;
  const requestOptions = {
    requestId,
    // under a policy a redirect could leave what it allows, and it only sees this url
    req: hasRequestPolicy() || hopByHop ? { ...wanted, settingFollowRedirects: 'off' as const } : wanted,
    finalUrl,
    socketPath,
    settings,
    certificates,
    caCertficatePath: caCert?.disabled === false ? caCert.path : null,
    refuseMetadata,
  };

  // NOTE: conditionally use ipc bridge, renderer cannot import native modules directly
  const nodejsCurlRequest = process.type === 'renderer'
    ? cancellableCurlRequest
    : (await import('../main/network/libcurl-promise')).curlRequest;
  const notStopped = () => {
    if (signal?.aborted) {
      throw new Error('Stopped');
    }
  };
  // (its auth may have waited for a token)
  notStopped();
  let output = await nodejsCurlRequest(requestOptions);
  // the redirects followed here: each one's headers, before the last response's
  const redirects: HeaderResult[] = [];
  let hopOptions = requestOptions;
  // (with no limit set, one all the same: each has its own timeout, so a loop never ends)
  for (let hop = 0; hopByHop && !('error' in output); hop++) {
    const last = output.headerResults[output.headerResults.length - 1];
    const location = last && [301, 302, 303, 307, 308].includes(last.code) ? last.headers.find(({ name }) => name.toLowerCase() === 'location')?.value : undefined;
    const next = location ? resolveUrl(location, hopOptions.finalUrl) : null;
    if (!next || !['http:', 'https:'].includes(next.protocol) || hop >= (settings.maxRedirects >= 0 ? settings.maxRedirects : 1000)) {
      break;
    }
    checkRequestPolicy(next.toString());
    checkUrl?.(next.toString());
    if (refuseMetadata) {
      assertNotMetadataUrl(next.toString());
    }
    if (isChecked) {
      assertPlainUrl(next.toString());
    }
    const sameOrigin = next.origin === new URL(hopOptions.finalUrl).origin;
    const { req } = hopOptions;
    // as libcurl and browsers do: 303, and 301 and 302 after a POST, go on as a GET without the body
    const method = req.method.toUpperCase();
    const asGet = (last.code === 303 && method !== 'HEAD') || ([301, 302].includes(last.code) && method === 'POST');
    timeline.push(...output.debugTimeline);
    timeline.push({ value: `Following the redirect to ${next}${sameOrigin ? '' : ', without the credentials and client certificate for the origin it left'}`, name: 'Text', timestamp: Date.now() });
    redirects.push(...output.headerResults);
    // the cookies it set go with the next, as they do when libcurl follows it
    const setCookieStrings = output.headerResults.flatMap(({ headers }) => getSetCookiesFromResponseHeaders(headers));
    const cookieJar = setCookieStrings.length
      ? { ...req.cookieJar, cookies: (await addSetCookiesToToughCookieJar({ setCookieStrings, currentUrl: hopOptions.finalUrl, cookieJar: req.cookieJar })).cookies }
      : req.cookieJar;
    if (output.responseBodyPath) {
      await fs.promises.rm(output.responseBodyPath, { force: true }).catch(() => undefined);
    }
    hopOptions = {
      ...hopOptions,
      finalUrl: next.toString(),
      certificates: certificatesFor(next.toString()),
      req: {
        ...req,
        cookieJar,
        ...(sameOrigin ? {} : {
          headers: req.headers.filter(header => !originBound.includes(header) && !['authorization', 'cookie'].includes(header.name.toLowerCase())),
          authentication: [],
          // set for the request by a plugin, not by a host
          cookies: [],
        }),
        ...(asGet ? { method: 'GET', body: {} } : {}),
      },
    };
    notStopped();
    output = await nodejsCurlRequest(hopOptions);
  }
  if (!('error' in output) && redirects.length) {
    output = { ...output, headerResults: [...redirects, ...output.headerResults] };
  }

  if ('error' in output) {
    const timelinePath = await storeTimeline(timeline);

    return {
      parentId: requestId,
      url: hopOptions.finalUrl,
      error: output.error,
      elapsedTime: 0, // 0 because this path is hit during plugin calls
      bytesRead: 0,
      statusMessage: output.statusMessage,
      timelinePath,
    };
  }
  const { patch, debugTimeline, headerResults, responseBodyPath } = output;
  timeline.push(...debugTimeline);
  // transform output
  const { set, rejectedCookies, totalSetCookies } = await extractCookies(headerResults, renderedRequest.cookieJar, finalUrl, patch.url, renderedRequest.settingStoreCookies);
  rejectedCookies.forEach(errorMessage => timeline.push({ value: `Rejected cookie: ${errorMessage}`, name: 'Text', timestamp: Date.now() }));
  const saved = totalSetCookies - rejectedCookies.length;
  if (saved) {
    if (scope?.cookieJar) {
      scope.cookieJar.cookies = await withResponseCookies(scope.cookieJar.cookies, renderedRequest.cookieJar, set);
    } else {
      await storeResponseCookies(renderedRequest.cookieJar, set);
    }
    timeline.push({ value: `Saved ${saved} ${saved === 1 ? 'cookie' : 'cookies'}`, name: 'Text', timestamp: Date.now() });
  }
  const timelinePath = await storeTimeline(timeline);
  const lastRedirect = headerResults[headerResults.length - 1];

  return {
    parentId: renderedRequest._id,
    timelinePath,
    bodyPath: responseBodyPath,
    contentType: getContentTypeHeader(lastRedirect.headers)?.value || '',
    headers: lastRedirect.headers,
    httpVersion: lastRedirect.version,
    statusCode: lastRedirect.code,
    statusMessage: lastRedirect.reason,
    ...patch,
  };
}
// cancels a sendCurlAndWriteTimeline in flight, wherever it runs
export async function cancelCurlAndWriteTimeline(requestId: string) {
  try {
    if (process.type === 'renderer') {
      await cancelRequestById(requestId);
    } else {
      (await import('../main/network/libcurl-promise')).cancelCurlRequest(requestId);
    }
  } catch {
    // nothing in flight: it was still rendering or running its script
  }
}
// Server-sent events stream from the main process, which uses the result as
// given. Resolve it the way a send does (render, plugin hooks, final URL with
// params/path segments/auth query params, auth headers), method and body
// included, so what's signed is what's sent.
export async function renderEventStreamConnection(request: Request, environmentId: string): Promise<EventStreamConnection> {
  const renderResult = await tryToInterpolateRequest(request, environmentId, RENDER_PURPOSE_SEND);
  const renderedRequest = await tryToTransformRequestWithPlugins(renderResult);
  const { finalUrl, socketPath } = transformUrl(renderedRequest.url, renderedRequest.parameters, renderedRequest.segmentParams, renderedRequest.authentication, renderedRequest.settingEncodeUrl);
  const authHeaders = await getAuthHeaders(renderedRequest, finalUrl);
  const headers = [...renderedRequest.headers, ...authHeaders];
  assertSafeHeaders(headers);
  // libcurl follows a stream's redirects itself, keeping headers other than
  // Authorization and Cookie for every host: with auth's (an API key's), none.
  // Nor with a method it would use again after a 303.
  const keptForEveryHost = repeatsItsMethod(renderedRequest.method) || authHeaders.some(({ name }) => !['authorization', 'cookie'].includes(name.toLowerCase()));
  return {
    url: finalUrl,
    socketPath,
    method: renderedRequest.method,
    body: renderedRequest.body,
    headers,
    authentication: renderedRequest.authentication,
    cookieJar: renderedRequest.cookieJar,
    cookies: renderedRequest.cookies,
    suppressUserAgent: renderedRequest.suppressUserAgent,
    settingSendCookies: renderedRequest.settingSendCookies,
    settingStoreCookies: renderedRequest.settingStoreCookies,
    settingFollowRedirects: keptForEveryHost ? 'off' : renderedRequest.settingFollowRedirects,
    settingRebuildPath: renderedRequest.settingRebuildPath,
  };
}
interface AfterResponseContext {
  preRequestLogs?: ScriptLog[];
  iterationData?: Record<string, unknown>;
  iteration?: number;
}
export const responseTransform = async (patch: ResponsePatch, environmentId: string | null, renderedRequest: RenderedRequest, context: Record<string, any>, scriptContext: AfterResponseContext = {}) => {
  const finished = await transformedResponse(patch, environmentId, renderedRequest, context, scriptContext);
  // the app's console (common/console-log.ts); the main process has none
  if (process.type === 'renderer') {
    recordSend(entryFor(renderedRequest, finished));
  }
  return finished;
};

// the response with its plugin hooks, assertions and after-response script, as
// responseTransform without the console: a load test sends too many for it
export const transformedResponse = async (patch: ResponsePatch, environmentId: string | null, renderedRequest: RenderedRequest, context: Record<string, any>, scriptContext: AfterResponseContext = {}) => {
  const response: ResponsePatch = {
    ...patch,
    // important for filter by responses
    environmentId,
    bodyCompression: null,
    settingSendCookies: renderedRequest.settingSendCookies,
    settingStoreCookies: renderedRequest.settingStoreCookies,
  };

  if (response.error) {
    console.log(`[network] Response failed req=${patch.parentId} err=${response.error || 'n/a'}`);
    return withAfterResponseScript(renderedRequest, await withAssertionResults(renderedRequest, response), environmentId, scriptContext);
  }
  console.log(`[network] Response succeeded req=${patch.parentId} status=${response.statusCode || '?'}`,);
  const checked = await withAssertionResults(renderedRequest, await _applyResponsePluginHooks(
    response,
    renderedRequest,
    context,
  ));
  return withAfterResponseScript(renderedRequest, checked, environmentId, scriptContext);
};

// The after-response script's tests join the assertions' results, and what
// the scripts logged (the pre-request one's too) is kept with the response
const withAfterResponseScript = async (
  renderedRequest: RenderedRequest,
  response: ResponsePatch,
  environmentId: string | null,
  { preRequestLogs = [], iterationData, iteration }: AfterResponseContext = {},
): Promise<ResponsePatch> => {
  const { results, logs, visualization } = await runAfterResponseScript(renderedRequest, response, { environmentId, iterationData, iteration });
  const scriptLogs = [...preRequestLogs, ...logs];
  return {
    ...response,
    ...(results.length ? { assertionResults: [...(response.assertionResults || []), ...results] } : {}),
    ...(scriptLogs.length ? { scriptLogs } : {}),
    ...(visualization ? { visualization } : {}),
  };
};

// The response with the request's assertions checked against it (the final
// response, after plugin hooks). A failed send fails them rather than skipping.
// The API spec of the request's workspace, for assertions that check against it
const specFor = async (requestId: string) => {
  const request = await models.request.getById(requestId);
  const ancestors: BaseModel[] = request ? await db.withAncestors<BaseModel>(request, [models.requestGroup.type, models.workspace.type]) : [];
  const workspace = ancestors.find(isWorkspace);
  return workspace ? (await models.apiSpec.getByParentId(workspace._id))?.contents || '' : '';
};

const withAssertionResults = async (renderedRequest: Pick<RenderedRequest, '_id' | 'method' | 'assertions'>, response: ResponsePatch): Promise<ResponsePatch> => {
  if (!renderedRequest.assertions?.some(assertion => !assertion.disabled)) {
    return response;
  }
  const body = models.response.getBodyBuffer(response, '')?.toString() || '';
  const usesSpec = renderedRequest.assertions.some(assertion => !assertion.disabled && assertion.operator === 'matchesSpec');
  return {
    ...response,
    assertionResults: evaluateAssertions(renderedRequest.assertions, {
      statusCode: response.statusCode,
      headers: response.headers,
      elapsedTime: response.elapsedTime,
      body,
      method: renderedRequest.method,
      url: response.url,
      spec: usesSpec ? await specFor(renderedRequest._id) : undefined,
    }),
  };
};
// ARCHY NOTE: HERE IS THE ACTUAL CALL
export const transformUrl = (url: string, params: RequestParameter[], segs: RequestSegment[], authentication: RequestAuthentication, shouldEncode: boolean) => {
  const authQueryParams = getAuthQueryParamsList(authentication);
  const customUrl = addSegValuesToUrl(joinUrlAndQueryString(url, buildQueryStringFromParams(authQueryParams.length ? params.concat(authQueryParams) : params)), segs, shouldEncode);
  const isUnixSocket = customUrl.match(/https?:\/\/unix:\//);
  if (!isUnixSocket) {
    return { finalUrl: smartEncodeUrl(customUrl, shouldEncode) };
  }
  // URL prep will convert "unix:/path" hostname to "unix/path"
  const match = smartEncodeUrl(customUrl, shouldEncode).match(/(https?:)\/\/unix:?(\/[^:]+):\/(.+)/);
  const protocol = (match && match[1]) || '';
  const socketPath = (match && match[2]) || '';
  const socketUrl = (match && match[3]) || '';
  return { finalUrl: `${protocol}//${socketUrl}`, socketPath };
};

const extractCookies = async (headerResults: HeaderResult[], cookieJar: any, finalUrl: string, lastUrl: string | undefined, settingStoreCookies: boolean) => {
  // add set-cookie headers to file(cookiejar) and database
  if (settingStoreCookies) {
    // Scope each hop's Set-Cookie to THAT hop's url, not the final one, else an
    // intermediate host's cookie gets attributed to the final host.
    let hopUrl = finalUrl;
    let cookies = cookieJar.cookies;
    const rejectedCookies: string[] = [];
    let totalSetCookies = 0;
    const set: { setCookieStrings: string[]; currentUrl: string }[] = [];
    for (const [index, result] of headerResults.entries()) {
      // the last response is from the URL that was reached
      if (lastUrl && index === headerResults.length - 1) {
        hopUrl = lastUrl;
      }
      const setCookieStrings = getSetCookiesFromResponseHeaders(result.headers);
      totalSetCookies += setCookieStrings.length;
      if (setCookieStrings.length) {
        set.push({ setCookieStrings, currentUrl: hopUrl });
        const added = await addSetCookiesToToughCookieJar({ setCookieStrings, currentUrl: hopUrl, cookieJar: { cookies } });
        cookies = added.cookies;
        rejectedCookies.push(...added.rejectedCookies);
      }
      // Advance to the next hop's request url via this hop's Location header.
      // (libcurl follows it in any 3xx, and in nothing else: not a 103 or a 401)
      const location = result.code >= 300 && result.code < 400 ? getLocationHeader(result.headers) : null;
      if (location && location.value) {
        try {
          hopUrl = new URL(location.value, hopUrl).toString();
        } catch { /* keep current hopUrl */ }
      }
    }
    return { set, rejectedCookies, totalSetCookies };
  }
  return { set: [], rejectedCookies: [], totalSetCookies: 0 };
};

export const getSetCookiesFromResponseHeaders = (headers: any[]) => getSetCookieHeaders(headers).map(h => h.value);

// what a plugin sends, on the way of a test user's request or one that may only
// go to some hosts, is held to the same
const networkContext = ({ testEnvironmentId }: RenderedRequest, renderedContext: Record<string, any>) =>
  pluginContexts.network.init(testEnvironmentId, renderedContext.getSendScope?.());

async function _applyRequestPluginHooks(
  renderedRequest: RenderedRequest,
  renderedContext: Record<string, any>,
) {
  const newRenderedRequest = clone(renderedRequest);

  // auth from plugins (plugins/auth-providers.ts), before the hooks: each
  // enabled strategy's provider changes the request with its rendered values
  const strategies = getAuthStrategies(newRenderedRequest.authentication).filter(strategy => !strategy.disabled && isPluginStrategy(strategy));
  if (strategies.length) {
    const providers = await plugins.getAuthProviders();
    for (const strategy of strategies) {
      const found = providers.find(({ plugin, provider }) => plugin.name === strategy.plugin && provider.name === strategy.provider);
      if (!found) {
        throw new Error(`The auth ${strategy.provider} comes from the plugin ${strategy.plugin}, which isn't installed or is turned off`);
      }
      const context = {
        ...(pluginContexts.app.init(RENDER_PURPOSE_NO_RENDER) as Record<string, any>),
        ...pluginContexts.data.init(renderedContext.getProjectId()),
        ...(pluginContexts.store.init(found.plugin) as Record<string, any>),
        ...(pluginContexts.request.init(newRenderedRequest, renderedContext) as Record<string, any>),
        ...(networkContext(renderedRequest, renderedContext) as Record<string, any>),
      };
      try {
        await found.apply(context, pluginAuthValues(strategy, found.provider.fields));
      } catch (err) {
        err.plugin = found.plugin;
        throw err;
      }
    }
  }

  for (const { plugin, hook } of await plugins.getRequestHooks()) {

    const context = {
      ...(pluginContexts.app.init(RENDER_PURPOSE_NO_RENDER) as Record<string, any>),
      ...pluginContexts.data.init(renderedContext.getProjectId()),
      ...(pluginContexts.store.init(plugin) as Record<string, any>),
      ...(pluginContexts.request.init(newRenderedRequest, renderedContext) as Record<string, any>),
      ...(networkContext(renderedRequest, renderedContext) as Record<string, any>),
    };

    try {
      console.log('[plugin] applying ', plugin);
      await hook(context);
    } catch (err) {
      err.plugin = plugin;
      throw err;
    }
  }

  return newRenderedRequest;
}

async function _applyResponsePluginHooks(
  response: ResponsePatch,
  renderedRequest: RenderedRequest,
  renderedContext: Record<string, any>,
): Promise<ResponsePatch> {
  try {
    const newResponse = clone(response);
    const newRequest = clone(renderedRequest);
    for (const { plugin, hook } of await plugins.getResponseHooks()) {
      const context = {
        ...(pluginContexts.app.init(RENDER_PURPOSE_NO_RENDER) as Record<string, any>),
        ...pluginContexts.data.init(renderedContext.getProjectId()),
        ...(pluginContexts.store.init(plugin) as Record<string, any>),
        ...(pluginContexts.response.init(newResponse) as Record<string, any>),
        ...(pluginContexts.request.init(newRequest, renderedContext, true) as Record<string, any>),
        ...(networkContext(renderedRequest, renderedContext) as Record<string, any>),
      };

      try {
        await hook(context);
      } catch (err) {
        err.plugin = plugin;
        throw err;
      }
    }

    return newResponse;
  } catch (err) {
    console.log('[plugin] Response hook failed', err, response);
    return {
      url: renderedRequest.url,
      error: `[plugin] Response hook failed plugin=${err.plugin?.name} err=${err.message}`,
      elapsedTime: 0, // 0 because this path is hit during plugin calls
      statusMessage: 'Error',
      settingSendCookies: renderedRequest.settingSendCookies,
      settingStoreCookies: renderedRequest.settingStoreCookies,
    };
  }

}

function storeTimeline(timeline: ResponseTimelineEntry[]): Promise<string> {
  const timelineStr = JSON.stringify(timeline, null, '\t');
  const timelineHash = uuidv4();
  const responsesDir = pathJoin(processEnv['INSOMNIA_DATA_PATH'] || (process.type === 'renderer' ? window : electron).app.getPath('userData'), 'responses');

  fs.mkdirSync(responsesDir, { recursive: true });

  const timelinePath = pathJoin(responsesDir, timelineHash + '.timeline');
  if (process.type === 'renderer') {
    return window.main.writeFile({ path: timelinePath, content: timelineStr });
  }
  return new Promise<string>((resolve, reject) => {
    fs.writeFile(timelinePath, timelineStr, err => {
      if (err != null) {
        return reject(err);
      }
      resolve(timelinePath);
    });
  });
}
