import clone from 'clone';
import orderedJSON from 'json-order';

import * as models from '../models';
import type { CookieJar } from '../models/cookie-jar';
import type { Environment } from '../models/environment';
import type { GrpcRequest, GrpcRequestBody } from '../models/grpc-request';
import { isProject, type Project } from '../models/project';
import type { Request } from '../models/request';
import { isRequestGroup, type RequestGroup } from '../models/request-group';
import type { WebSocketRequest } from '../models/websocket-request';
import { isWorkspace, type Workspace } from '../models/workspace';
import * as templating from '../templating';
import { unmarked, withoutTags } from '../templating/literal';
import * as templatingUtils from '../templating/utils';
import { setDefaultProtocol } from '../utils/url/protocol';
import { CONTENT_TYPE_GRAPHQL, JSON_ORDER_SEPARATOR } from './constants';
import { database as db } from './database';
import { withSecretValues } from './environment-secrets';
import { withFolderSettings } from './folder-inheritance';
import { getGlobalEnvironments } from './global-environments';
import { parseJson } from './precise-json';
import { assertFilesAllowed } from './request-files';
import { isTestUserOf } from './test-users';

export const KEEP_ON_ERROR = 'keep';
const THROW_ON_ERROR = 'throw';
export type RenderPurpose = 'send' | 'general' | 'no-render';
export const RENDER_PURPOSE_SEND: RenderPurpose = 'send';
export const RENDER_PURPOSE_GENERAL: RenderPurpose = 'general';
export const RENDER_PURPOSE_NO_RENDER: RenderPurpose = 'no-render';

/** Key/value pairs to be provided to the render context */
export type ExtraRenderInfo = {
  name: string;
  value: any;
}[];

export type RenderedRequest = Request & {
  cookies: {
    name: string;
    value: string;
    disabled?: boolean;
  }[];
  cookieJar: CookieJar;
  // the test user's environment it's rendered with (common/test-users.ts), whose
  // own tokens its auth uses; no other environment is named here
  testEnvironmentId?: string;
  suppressUserAgent: boolean;
  // on a connection of its own (main/network/libcurl-promise.ts): the security tests' sends
  freshConnection?: boolean;
};

export type RenderedGrpcRequest = GrpcRequest & { testEnvironmentId?: string };

export type RenderedGrpcRequestBody = GrpcRequestBody;

interface RenderContextAndKeys {
  context: Record<string, any>;
  keys: {
    name: string;
    value: any;
  }[];
}

export type HandleGetRenderContext = () => Promise<RenderContextAndKeys>;

export type HandleRender = <T>(object: T, contextCacheKey?: string | null) => Promise<T>;

const isPlainObject = (value: unknown) => Object.prototype.toString.call(value) === '[object Object]';

// A value that uses the variable of this name: {{ name }}, {{name | upper}} and,
// for one at the root, which _ stands for, {{ _.name }} and {{ _['name'] }}
const refersTo = (name: string, isRoot: boolean) => {
  const escaped = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(`{{-?\\s*(?:${escaped}${isRoot ? `|_\\.${escaped}|_\\[(["'])${escaped}\\1\\]` : ''})(?![\\w$-])[^}]*}}`);
};

export async function buildRenderContext(
  {
    ancestors,
    rootEnvironment,
    subEnvironment,
    globalEnvironments = [],
    baseContext = {},
    iterationData,
  }: {
    ancestors?: RenderContextAncestor[];
    rootEnvironment?: Environment;
    subEnvironment?: Environment;
    // the project's global base environment and the global one in use, under
    // everything else (common/global-environments.ts)
    globalEnvironments?: Environment[];
    baseContext?: Record<string, any>;
    // a runner iteration's data row, over everything else
    iterationData?: Record<string, unknown>;
  },
) {
  const envObjects: Record<string, any>[] = [];

  for (const environment of globalEnvironments) {
    envObjects.push(orderedJSON.order(environment.data, environment.dataPropertyOrder, JSON_ORDER_SEPARATOR));
  }

  // Get root environment keys in correct order
  // Then get sub environment keys in correct order
  // Then get ancestor (folder) environment keys in correct order
  if (rootEnvironment) {
    const ordered = orderedJSON.order(
      rootEnvironment.data,
      rootEnvironment.dataPropertyOrder,
      JSON_ORDER_SEPARATOR,
    );
    envObjects.push(ordered);
  }

  if (subEnvironment) {
    const ordered = orderedJSON.order(
      subEnvironment.data,
      subEnvironment.dataPropertyOrder,
      JSON_ORDER_SEPARATOR,
    );
    envObjects.push(ordered);
  }

  for (const doc of (ancestors || []).reverse()) {
    const ancestor: any = doc;
    const { environment, environmentPropertyOrder } = ancestor;

    if (typeof environment === 'object' && environment !== null) {
      const ordered = orderedJSON.order(
        environment,
        environmentPropertyOrder,
        JSON_ORDER_SEPARATOR,
      );
      envObjects.push(ordered);
    }
  }

  if (iterationData) {
    // (a data file's, or set by a script, maybe from a response: no tag in it runs)
    envObjects.push(withoutTags(iterationData));
  }

  // At this point, environments is a list of environments ordered
  // from top-most parent to bottom-most child, and they keys in each environment
  // ordered by its property map.
  // Do an Object.assign, but render each property as it overwrites. This
  // way we can keep same-name variables from the parent context.
  let renderContext = baseContext;

  // Made the rendering into a recursive function to handle nested Objects
  async function renderSubContext(
    subObject: Record<string, any>,
    subContext: Record<string, any>,
    isRoot = false,
  ) {
    const keys = _getOrderedEnvironmentKeys(subObject);

    for (const key of keys) {
      /*
       * If we're overwriting a string, try to render it first using the same key from the base
       * environment to support same-variable recursion. This allows for the following scenario:
       *
       * base:  { base_url: 'google.com' }
       * obj:   { base_url: '{{ base_url }}/foo' }
       * final: { base_url: 'google.com/foo' }
       *
       * A regular Object.assign would yield { base_url: '{{ base_url }}/foo' } and the
       * original base_url of google.com would be lost.
       */
      if (Object.prototype.toString.call(subObject[key]) === '[object String]') {
        const isSelfRecursive = refersTo(key, isRoot).test(subObject[key]);

        if (isSelfRecursive) {
          // If we're overwriting a variable that contains itself, make sure we
          // render it first
          subContext[key] = await render(
            subObject[key],
            subContext, // Only render with key being overwritten
            null,
            KEEP_ON_ERROR,
            'Environment',
            true,
          );
        } else {
          // Otherwise it's just a regular replacement
          subContext[key] = subObject[key];
        }
      } else if (isPlainObject(subContext[key]) && isPlainObject(subObject[key])) {
        // Context is of Type object, Call this function recursively to handle nested objects.
        subContext[key] = await renderSubContext(subObject[key], subContext[key]);
      } else {
        // For all other Types, and an object that something else replaces (null, a
        // number, a list), add the Object to the Context.
        subContext[key] = subObject[key];
      }
    }

    return subContext;
  }

  for (const envObject of envObjects) {
    // For every environment render the Objects
    renderContext = await renderSubContext(envObject, renderContext, true);
  }

  // Render the context with itself to fill in the rest.
  const finalRenderContext = renderContext;

  const keys = _getOrderedEnvironmentKeys(finalRenderContext);

  // Render recursive references and tags.
  const skipNextTime: Record<string, boolean> = {};

  for (let i = 0; i < 3; i++) {
    for (const key of keys) {
      // Skip rendering keys that stayed the same multiple times. This is here because
      // a render failure will leave the tag as-is and thus the next iteration of the
      // loop will try to re-render it again. We don't want to keep erroring on these
      // because renders are expensive and potentially not idempotent.
      if (skipNextTime[key]) {
        continue;
      }

      const renderResult = await render(
        finalRenderContext[key],
        finalRenderContext,
        null,
        KEEP_ON_ERROR,
        'Environment',
        true,
      );

      // Result didn't change, so skip
      if (renderResult === finalRenderContext[key]) {
        skipNextTime[key] = true;
        continue;
      }

      finalRenderContext[key] = renderResult;
    }
  }

  return finalRenderContext;
}

/**
 * Recursively render any JS object and return a new one
 * @param {*} obj - object to render
 * @param {object} context - context to render against
 * @param blacklistPathRegex - don't render these paths
 * @param errorMode - how to handle errors
 * @param name - name to include in error message
 * @param keepMarks - for a value that's rendered again (templating/literal.ts)
 * @return {Promise.<*>}
 */
export async function render<T>(
  obj: T,
  context: Record<string, any> = {},
  blacklistPathRegex: RegExp | null = null,
  errorMode: string = THROW_ON_ERROR,
  name = '',
  keepMarks = false,
) {
  // Make a deep copy so no one gets mad :) (a string needs none). What is
  // rendered comes from JSON, so has no cycles to track, which clone does in
  // time quadratic in the objects.
  const newObj = typeof obj === 'object' && obj !== null ? clone(obj, false) : obj;

  async function next<T>(x: T, path: string, first = false) {
    if (blacklistPathRegex && path.match(blacklistPathRegex)) {
      return x;
    }

    const asStr = Object.prototype.toString.call(x);

    // Leave these types alone
    if (
      asStr === '[object Date]' ||
      asStr === '[object RegExp]' ||
      asStr === '[object Error]' ||
      asStr === '[object Boolean]' ||
      asStr === '[object Number]' ||
      asStr === '[object Null]' ||
      asStr === '[object Undefined]'
    ) {
      // Do nothing to these types
    } else if (typeof x === 'string') {
      try {
        // @ts-expect-error -- TSCONVERSION
        x = await templating.render(x, { context, path, keepMarks: true });

        // If the variable outputs a tag, render it again. This is a common use
        // case for environment variables:
        //   {{ foo }} => {% uuid 'v4' %} => dd265685-16a3-4d76-a59c-e8264c16835a
        // @ts-expect-error -- TSCONVERSION
        if (x.includes('{%')) {
          // @ts-expect-error -- TSCONVERSION
          x = await templating.render(x, { context, path, keepMarks: true });
        }
      } catch (err) {
        console.log(`Failed to render element ${path}`, x);
        if (errorMode !== KEEP_ON_ERROR) {
          throw err;
        }
      }
      if (!keepMarks) {
        x = unmarked(x);
      }
    } else if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) {
        x[i] = await next(x[i], `${path}[${i}]`);
      }
    } else if (typeof x === 'object' && x !== null) {
      // Don't even try rendering disabled objects
      // Note, this logic probably shouldn't be here, but w/e for now
      // @ts-expect-error -- TSCONVERSION
      if (x.disabled) {
        return x;
      }

      const keys = Object.keys(x);

      for (const key of keys) {
        if (first && key.indexOf('_') === 0) {
          // @ts-expect-error -- mapping unsoundness
          x[key] = await next(x[key], path);
        } else {
          const pathPrefix = path ? path + '.' : '';
          // @ts-expect-error -- mapping unsoundness
          x[key] = await next(x[key], `${pathPrefix}${key}`);
        }
      }
    }

    return x;
  }

  return next<T>(newObj, name, true);
}

interface RenderRequest<T extends Request | GrpcRequest | WebSocketRequest> {
  request: T;
}

// What a security test tool's send is held to, on its way through all it leads
// to: redirects, token requests, and the requests its tags and plugins send.
// Per send, and never part of the rendered request, which crosses to the main
// process.
export interface SendScope {
  // throws for a URL that mustn't be sent to
  checkUrl?: (url: string) => void;
  signal?: AbortSignal;
  // in place of the stored jar: read from, and given the cookies answers set
  cookieJar?: CookieJar;
  // each on a connection of its own, but for a request that says otherwise itself
  freshConnection?: boolean;
}

interface BaseRenderContextOptions {
  scope?: SendScope;
  environmentId?: string;
  purpose?: RenderPurpose;
  extraInfo?: ExtraRenderInfo;
  iterationData?: Record<string, unknown>;
}

interface RenderContextOptions extends BaseRenderContextOptions, Partial<RenderRequest<Request | GrpcRequest | WebSocketRequest>> {
  ancestors?: RenderContextAncestor[];
}
export async function getRenderContext(
  {
    request,
    environmentId,
    ancestors: _ancestors,
    purpose,
    extraInfo,
    iterationData,
    scope,
  }: RenderContextOptions,
): Promise<Record<string, any>> {
  const ancestors = _ancestors || await getRenderContextAncestors(request);

  const project = ancestors.find(isProject);
  const workspace = ancestors.find(isWorkspace);
  if (!workspace) {
    throw new Error('Failed to render. Could not find workspace');
  }

  // with their secret variables' values (environment-secrets.ts)
  const rootEnvironment = await withSecretValues(await models.environment.getOrCreateForParentId(
    workspace ? workspace._id : 'n/a',
  ));
  const subEnvironment = await withSecretValues(await models.environment.getById(environmentId || 'n/a'));
  const found = await getGlobalEnvironments(project?._id, workspace._id);
  const globals = { ...found, base: await withSecretValues(found.base), active: await withSecretValues(found.active) };
  const globalEnvironments = [globals.base, globals.active].filter((environment): environment is Environment => !!environment);
  // Where each variable comes from, for the editor's hover on a tag. Worked out
  // when first asked for rather than for every render: with a large
  // environment it took half of a send's render. The folders are taken now,
  // as buildRenderContext reverses the ancestors.
  const folders = (ancestors || []).filter((ancestor: any) =>
    isRequestGroup(ancestor) &&
    ancestor.hasOwnProperty('environment') &&
    ancestor.hasOwnProperty('name')
  ) as RequestGroup[];
  let keySource: Record<string, string> | undefined;
  const keySources = () => {
    if (keySource) {
      return keySource;
    }
    const sources: Record<string, string> = {};

    // Function that gets Keys and stores their Source location
    function getKeySource(subObject: string | Record<string, any>, inKey: string, inSource: string) {
      // Add key to map if it's not root
      if (inKey) {
        sources[templatingUtils.normalizeToDotAndBracketNotation(inKey)] = inSource;
      }

      // Recurse down for Objects and Arrays
      const typeStr = Object.prototype.toString.call(subObject);

      if (typeStr === '[object Object]') {
        for (const key of Object.keys(subObject)) {
          // @ts-expect-error -- mapping unsoundness
          getKeySource(subObject[key], templatingUtils.forceBracketNotation(inKey, key), inSource);
        }
      } else if (typeStr === '[object Array]') {
        for (let i = 0; i < subObject.length; i++) {
          // @ts-expect-error -- mapping unsoundness
          getKeySource(subObject[i], templatingUtils.forceBracketNotation(inKey, i), inSource);
        }
      }
    }

    const inKey = templating.NUNJUCKS_TEMPLATE_GLOBAL_PROPERTY_NAME;
    for (const environment of globalEnvironments) {
      getKeySource(environment.data || {}, inKey, environment === globals.base ? 'global' : `global: ${environment.name}`);
    }
    // Get Keys from root environment
    getKeySource((rootEnvironment || {}).data, inKey, 'root');

    // Get Keys from sub environment
    if (subEnvironment) {
      getKeySource(subEnvironment.data || {}, inKey, subEnvironment.name || '');
    }

    // Get Keys from ancestors (e.g. Folders)
    for (const folder of folders) {
      getKeySource(folder.environment || {}, inKey, folder.name || '');
    }
    keySource = sources;
    return sources;
  };

  // Add meta data helper function
  const baseContext: BaseRenderContext = {
    getMeta: () => ({
      requestId: request ? request._id : null,
      workspaceId: workspace ? workspace._id : 'n/a',
    }),
    getKeysContext: () => ({
      keyContext: keySources(),
    }),
    getPurpose: () => purpose,
    getExtraInfo: (key: string) => {
      if (!Array.isArray(extraInfo)) {
        return null;
      }

      const p = extraInfo.find(v => v.name === key);
      return p ? p.value : null;
    },
    getEnvironmentId: () => environmentId,
    ...(scope ? { getSendScope: () => scope } : {}),
    // It is possible for a project to not exist because this code path can be reached via Inso/insomnia-send-request which has no concept of a project.
    getProjectId: () => {
      return project?._id;
    },
  };

  // Generate the context we need to render
  return buildRenderContext({ ancestors, rootEnvironment, subEnvironment: subEnvironment || undefined, globalEnvironments, baseContext, iterationData });
}
interface BaseRenderContext {
  getMeta: () => object;
  getKeysContext: () => object;
  getPurpose: () => string | undefined;
  getExtraInfo: (key: string) => string | null;
  getEnvironmentId: () => string | undefined;
  getSendScope?: () => SendScope;
  getProjectId: () => string | undefined;
}
interface RenderGrpcRequestOptions extends BaseRenderContextOptions, RenderRequest<GrpcRequest> {
  skipBody?: boolean;
}
export async function getRenderedGrpcRequest(
  {
    purpose,
    extraInfo,
    request,
    environmentId,
    skipBody,
  }: RenderGrpcRequestOptions,
) {
  const renderContext = await getRenderContext({ request, environmentId, purpose, extraInfo });
  const description = request.description;
  // Render description separately because it's lower priority
  request.description = '';
  // Ignore body by default and only include if specified to
  const ignorePathRegex = skipBody ? /^body.*/ : null;
  // Render all request properties
  const renderedRequest: RenderedGrpcRequest = await render(
    request,
    renderContext,
    ignorePathRegex,
  );
  renderedRequest.description = await render(description, renderContext, null, KEEP_ON_ERROR);
  if (environmentId && await isTestUserOf(renderContext.getMeta().workspaceId, environmentId)) {
    renderedRequest.testEnvironmentId = environmentId;
  }
  return renderedRequest;
}

type RenderGrpcRequestMessageOptions = BaseRenderContextOptions & RenderRequest<GrpcRequest>;
export async function getRenderedGrpcRequestMessage(
  {
    environmentId,
    request,
    extraInfo,
    purpose,
  }: RenderGrpcRequestMessageOptions,
) {
  const renderContext = await getRenderContext({ request, environmentId, purpose, extraInfo });
  // Render request body
  const renderedBody: RenderedGrpcRequestBody = await render(request.body, renderContext);
  return renderedBody;
}

type RenderRequestOptions = BaseRenderContextOptions & RenderRequest<Request> & { literal?: boolean; errorMode?: string };
export interface RequestAndContext {
  request: RenderedRequest;
  context: Record<string, any>;
}
export async function getRenderedRequestAndContext(
  {
    request,
    environmentId,
    extraInfo,
    iterationData,
    purpose,
    literal,
    errorMode,
    scope,
  }: RenderRequestOptions,
): Promise<RequestAndContext> {
  const ancestors = await getRenderContextAncestors(request);
  // what the request's folders give it: their headers, and auth if it has none
  request = withFolderSettings(request, ancestors);
  assertFilesAllowed(request);
  // scripts are code, not templates: their {{ }} mustn't be rendered
  const { preRequestScript, afterResponseScript } = request;
  request = { ...request, preRequestScript: undefined, afterResponseScript: undefined };
  const workspace = ancestors.find(isWorkspace);
  const parentId = workspace ? workspace._id : 'n/a';
  const cookieJar = scope?.cookieJar ?? await models.cookieJar.getForSending(parentId, environmentId);
  // (the collection's jar is the collection's child, a test user's is its environment's)
  const testEnvironmentId = environmentId && cookieJar.parentId === environmentId ? environmentId : undefined;
  const renderContext = await getRenderContext({ request, environmentId, ancestors, purpose, extraInfo, iterationData, scope });

  // HACK: Switch '#}' to '# }' to prevent Nunjucks from barfing
  // https://github.com/Kong/insomnia/issues/895
  try {
    if (request.body.text && request.body.mimeType === CONTENT_TYPE_GRAPHQL) {
      const o = JSON.parse(request.body.text);
      o.query = o.query.replace(/#}/g, '# }');
      request.body.text = JSON.stringify(o);
    }
  } catch (err) { }

  // Render description separately because it's lower priority
  const description = request.description;
  request.description = '';
  // Render all request properties
  const renderResult = await render(
    {
      _request: request,
      _cookieJar: cookieJar,
    },
    renderContext,
    // a literal request: every path, from the top
    literal ? /^/ : request.settingDisableRenderRequestBody ? /^body.*/ : null,
    errorMode,
  );
  const renderedRequest = renderResult._request;
  const renderedCookieJar = renderResult._cookieJar;
  // a body that isn't rendered has no marks to keep it from being
  if (request.settingDisableRenderRequestBody && !literal) {
    renderedRequest.body = unmarked(renderedRequest.body);
  }
  // GraphQL variables that were only JSON once rendered ({"id": {{ id }}}) are
  // kept as text, and sent as the object they now are
  if (!literal && renderedRequest.body?.mimeType === CONTENT_TYPE_GRAPHQL && renderedRequest.body.text) {
    renderedRequest.body.text = withParsedVariables(renderedRequest.body.text);
  }
  renderedRequest.description = literal ? description : await render(description, renderContext, null, KEEP_ON_ERROR);
  const suppressUserAgent = request.headers.some(h => h.name.toLowerCase() === 'user-agent' && h.disabled === true);
  // Remove disabled params
  renderedRequest.parameters = renderedRequest.parameters.filter(p => !p.disabled);
  // Remove disabled headers
  renderedRequest.headers = renderedRequest.headers.filter(p => !p.disabled);

  // Remove disabled body params
  if (renderedRequest.body && Array.isArray(renderedRequest.body.params)) {
    renderedRequest.body.params = renderedRequest.body.params.filter(p => !p.disabled);
  }

  // Disabled is now per-strategy; filter inactive entries at the array level.
  if (Array.isArray(renderedRequest.authentication)) {
    renderedRequest.authentication = renderedRequest.authentication.filter(s => !s.disabled);
  } else if (renderedRequest.authentication && (renderedRequest.authentication as any).disabled) {
    renderedRequest.authentication = [];
  }

  // Default the proto if it doesn't exist
  renderedRequest.url = setDefaultProtocol(renderedRequest.url);

  // ARCHY NOTE: Recomposing the values here ?

  return {
    context: renderContext,
    request: {
      suppressUserAgent,
      cookieJar: renderedCookieJar,
      ...(testEnvironmentId ? { testEnvironmentId } : {}),
      cookies: [],
      isPrivate: false,
      _id: renderedRequest._id,
      authentication: renderedRequest.authentication,
      body: renderedRequest.body,
      created: renderedRequest.created,
      modified: renderedRequest.modified,
      description: renderedRequest.description,
      headers: renderedRequest.headers,
      metaSortKey: renderedRequest.metaSortKey,
      method: renderedRequest.method,
      name: renderedRequest.name,
      parameters: renderedRequest.parameters,
      parentId: renderedRequest.parentId,
      settingDisableRenderRequestBody: renderedRequest.settingDisableRenderRequestBody,
      settingEncodeUrl: renderedRequest.settingEncodeUrl,
      settingSendCookies: renderedRequest.settingSendCookies,
      settingStoreCookies: renderedRequest.settingStoreCookies,
      settingRebuildPath: renderedRequest.settingRebuildPath,
      settingFollowRedirects: renderedRequest.settingFollowRedirects,
      settingTimeout: renderedRequest.settingTimeout,
      settingValidateSSL: renderedRequest.settingValidateSSL,
      settingHttpVersion: renderedRequest.settingHttpVersion,
      segmentParams: renderedRequest.segmentParams,
      assertions: renderedRequest.assertions,
      // as written: they weren't rendered
      preRequestScript,
      afterResponseScript,
      type: renderedRequest.type,
      url: renderedRequest.url,
    },
  };
}

/**
 * Sort the keys that may have Nunjucks last, so that other keys get
 * defined first. Very important if env variables defined in same obj
 * (eg. {"foo": "{{ bar }}", "bar": "Hello World!"})
 *
 * @param v
 * @returns {number}
 */
function _nunjucksSortValue(v: string) {
  return v?.match?.(/({{|{%)/) ? 2 : 1;
}

function withParsedVariables(text: string) {
  try {
    // (keeping the digits of a number too large for JSON.parse)
    const { variables, ...rest } = parseJson(text) as Record<string, unknown>;
    return typeof variables === 'string' && variables.trim() ? JSON.stringify({ ...rest, variables: parseJson(variables) }) : text;
  } catch {
    return text;
  }
}

function _getOrderedEnvironmentKeys(finalRenderContext: Record<string, any>): string[] {
  return Object.keys(finalRenderContext).sort((k1, k2) => {
    const k1Sort = _nunjucksSortValue(finalRenderContext[k1]);

    const k2Sort = _nunjucksSortValue(finalRenderContext[k2]);

    return k1Sort - k2Sort;
  });
}

type RenderContextAncestor = Request | GrpcRequest | WebSocketRequest | RequestGroup | Workspace | Project;
export async function getRenderContextAncestors(base?: Request | GrpcRequest | WebSocketRequest | Workspace): Promise<RenderContextAncestor[]> {
  return await db.withAncestors<RenderContextAncestor>(base || null, [
    models.request.type,
    models.grpcRequest.type,
    models.webSocketRequest.type,
    models.requestGroup.type,
    models.workspace.type,
    models.project.type,
  ]);
}
