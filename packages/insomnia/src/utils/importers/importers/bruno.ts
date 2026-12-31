import type { AssertionOperator, RequestAssertion } from '../../../network/assertions';
import { translateDynamicVariables } from '../../../templating/faker-functions';
import type { Converter, Header, ImportRequest, Parameter, UNKNOWN, UNKNOWN_OBJ } from '../entities';
import { KEPT_AS_TEXT, type LeaveOut, noSuchAuth, reporter, TOKEN_IN_HEADER } from '../left-out';
import { mapStrings, withTagsAsText } from '../utils';

export const id = 'bruno';
export const name = 'Bruno';
export const description = 'Bruno collection or environment export (JSON)';

// Bruno's collection export (Share > Bruno Collection): one JSON file whose
// items nest folders and requests. The collection and each folder keep their
// auth, headers, variables and scripts in `root.request`. gRPC and WebSocket
// requests are left out, which the import says.

interface KeyValue {
  name?: string;
  value?: unknown;
  enabled?: boolean;
  type?: string;
  contentType?: string;
}

interface BrunoRequest {
  url?: string;
  method?: string;
  headers?: KeyValue[];
  params?: KeyValue[];
  // exports from before params had a type
  query?: KeyValue[];
  body?: UNKNOWN_OBJ;
  auth?: UNKNOWN_OBJ;
  script?: { req?: string; res?: string };
  vars?: { req?: KeyValue[]; res?: KeyValue[] };
  assertions?: KeyValue[];
  tests?: string;
  docs?: string;
}

interface Item {
  type?: string;
  name?: string;
  seq?: number;
  settings?: UNKNOWN_OBJ;
  request?: BrunoRequest;
  root?: { request?: BrunoRequest; docs?: string };
  docs?: string;
  examples?: unknown[];
  items?: Item[];
}

const HTTP = ['http', 'http-request', 'graphql', 'graphql-request'];

// what an item that isn't imported is called
const OTHER_KINDS: Record<string, string> = {
  grpc: 'gRPC request',
  'grpc-request': 'gRPC request',
  ws: 'WebSocket request',
  'ws-request': 'WebSocket request',
  js: 'Script file',
};

const AUTH_MODES = ['basic', 'bearer', 'digest', 'ntlm', 'awsv4', 'apikey', 'oauth1', 'oauth2'];
const BODY_MODES = ['json', 'text', 'xml', 'sparql', 'formUrlEncoded', 'multipartForm', 'graphql', 'file'];

const TURNED_OFF = 'It was turned off in Bruno';

const isEnabled = (pair: KeyValue) => pair.enabled !== false;
const text = (value: unknown) => value === undefined || value === null ? '' : String(value);
const variables = (pairs: KeyValue[] = []) =>
  Object.fromEntries(pairs.filter(pair => isEnabled(pair) && pair.name).map(pair => [pair.name, text(pair.value)]));

// Bruno sends a Content-Type for the body's mode unless the request sets one;
// Insomnium only sends the headers the request has
const CONTENT_TYPES: Record<string, string> = {
  json: 'application/json',
  text: 'text/plain',
  xml: 'application/xml',
  sparql: 'application/sparql-query',
  formUrlEncoded: 'application/x-www-form-urlencoded',
  multipartForm: 'multipart/form-data',
  graphql: 'application/json',
};

const importBody = (body: UNKNOWN_OBJ = {}): ImportRequest['body'] => {
  switch (body.mode) {
    case 'json':
    case 'text':
    case 'xml':
    case 'sparql':
      return body[body.mode] ? { mimeType: CONTENT_TYPES[body.mode], text: text(body[body.mode]) } : {};
    case 'formUrlEncoded':
      return {
        mimeType: CONTENT_TYPES.formUrlEncoded,
        params: (body.formUrlEncoded || []).map((pair: KeyValue) => ({ name: text(pair.name), value: text(pair.value), disabled: !isEnabled(pair) })),
      };
    case 'multipartForm':
      return {
        mimeType: CONTENT_TYPES.multipartForm,
        params: (body.multipartForm || []).flatMap((pair: KeyValue): Parameter[] => pair.type === 'file'
          // a file field can hold several files
          ? [pair.value].flat().filter(Boolean).map(file => ({ name: text(pair.name), type: 'file', fileName: text(file), disabled: !isEnabled(pair) }))
          : [{ name: text(pair.name), value: text(pair.value), disabled: !isEnabled(pair) }]),
      };
    case 'graphql': {
      const { query = '', variables: graphqlVariables = '' } = body.graphql || {};
      let parsed: unknown;
      try {
        parsed = graphqlVariables.trim() ? JSON.parse(graphqlVariables) : undefined;
      } catch {
        // not JSON until it's rendered ({"id": {{id}}}): kept as it is
        parsed = graphqlVariables;
      }
      return { mimeType: 'application/graphql', text: JSON.stringify({ query, ...(parsed ? { variables: parsed } : {}) }) };
    }
    case 'file': {
      const selected = (body.file || []).find((file: UNKNOWN_OBJ) => file.selected) || (body.file || [])[0];
      return selected?.filePath ? { mimeType: selected.contentType || 'application/octet-stream', fileName: selected.filePath } as ImportRequest['body'] : {};
    }
    default:
      return {};
  }
};

// Bruno's "inherit" auth is resolved here, to the nearest folder's or the
// collection's, since Insomnium has no folder auth yet
const importAuth = (auth: UNKNOWN_OBJ = {}): UNKNOWN_OBJ => {
  switch (auth.mode) {
    case 'basic':
      return { type: 'basic', username: auth.basic?.username || '', password: auth.basic?.password || '', disabled: false };
    case 'bearer':
      return { type: 'bearer', token: auth.bearer?.token || '', prefix: '', disabled: false };
    case 'digest':
      return { type: 'digest', username: auth.digest?.username || '', password: auth.digest?.password || '', disabled: false };
    case 'ntlm': {
      const { username = '', password = '', domain = '' } = auth.ntlm || {};
      return { type: 'ntlm', username: domain ? `${domain}\\${username}` : username, password, disabled: false };
    }
    case 'awsv4': {
      const { accessKeyId = '', secretAccessKey = '', sessionToken = '', region = '', service = '' } = auth.awsv4 || {};
      return { type: 'iam', accessKeyId, secretAccessKey, sessionToken, region, service, disabled: false };
    }
    case 'apikey':
      return {
        type: 'apikey',
        key: auth.apikey?.key || '',
        value: auth.apikey?.value || '',
        addTo: auth.apikey?.placement === 'queryparams' ? 'queryParams' : 'header',
        disabled: false,
      };
    case 'oauth1': {
      const oauth1 = auth.oauth1 || {};
      return {
        type: 'oauth1',
        consumerKey: oauth1.consumerKey || '',
        consumerSecret: oauth1.consumerSecret || '',
        tokenKey: oauth1.accessToken || '',
        tokenSecret: oauth1.accessTokenSecret || '',
        callback: oauth1.callbackUrl || '',
        verifier: oauth1.verifier || '',
        signatureMethod: oauth1.signatureMethod || 'HMAC-SHA1',
        privateKey: oauth1.privateKey || '',
        timestamp: oauth1.timestamp || '',
        nonce: oauth1.nonce || '',
        version: oauth1.version || '1.0',
        realm: oauth1.realm || '',
        disabled: false,
      };
    }
    case 'oauth2': {
      const oauth2 = auth.oauth2 || {};
      return {
        type: 'oauth2',
        grantType: oauth2.grantType || 'authorization_code',
        accessTokenUrl: oauth2.accessTokenUrl || '',
        authorizationUrl: oauth2.authorizationUrl || '',
        clientId: oauth2.clientId || '',
        clientSecret: oauth2.clientSecret || '',
        scope: oauth2.scope || '',
        state: oauth2.state || '',
        redirectUrl: oauth2.callbackUrl || '',
        username: oauth2.username || '',
        password: oauth2.password || '',
        usePkce: !!oauth2.pkce,
        credentialsInBody: (oauth2.credentialsPlacement || 'body') === 'body',
        tokenPrefix: oauth2.tokenHeaderPrefix || '',
        disabled: false,
      };
    }
    default:
      return {};
  }
};

// Bruno's assertion operators that have an Insomnium one; the rest are kept as
// text. A value with no operator word means eq.
const OPERATORS: Record<string, AssertionOperator> = {
  eq: 'equals',
  neq: 'notEquals',
  gt: 'greaterThan',
  lt: 'lessThan',
  contains: 'contains',
  notContains: 'notContains',
  isDefined: 'exists',
  isUndefined: 'notExists',
};
const BRUNO_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'notIn', 'contains', 'notContains', 'length', 'matches', 'notMatches', 'startsWith', 'endsWith', 'between'];
const UNARY_OPERATORS = ['isEmpty', 'isNotEmpty', 'isNull', 'isUndefined', 'isDefined', 'isTruthy', 'isFalsy', 'isJson', 'isNumber', 'isString', 'isBoolean', 'isArray'];

const parseOperator = (expression: string) => {
  const [word, ...rest] = expression.trim().split(' ');
  if (UNARY_OPERATORS.includes(word)) {
    return { operator: word, value: '' };
  }
  return BRUNO_OPERATORS.includes(word) ? { operator: word, value: rest.join(' ') } : { operator: 'eq', value: expression };
};

// Bruno's right-hand side is a JS literal: "a string", 200, true
const unquote = (value: string) => {
  const trimmed = value.trim();
  return /^(["'`]).*\1$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
};

// res.status, res.body, res.body.data[0].id, res.headers['content-type']
const assertionTarget = (expression = ''): Pick<RequestAssertion, 'source' | 'property'> | null => {
  const left = expression.trim();
  if (/^res\.(status|getStatus\(\))$/.test(left)) {
    return { source: 'status' };
  }
  if (/^res\.(responseTime|getResponseTime\(\))$/.test(left)) {
    return { source: 'responseTime' };
  }
  if (/^res\.(body|getBody\(\))$/.test(left)) {
    return { source: 'body' };
  }
  const path = left.match(/^res\.body((?:\.[A-Za-z_$][\w$]*|\[\d+\]|\["[^"]*"\]|\['[^']*'\])+)$/);
  if (path) {
    return { source: 'jsonpath', property: `$${path[1]}` };
  }
  const header = left.match(/^res\.headers\.([A-Za-z_$][\w$]*)$/)
    || left.match(/^res\.headers\[(["'])(.+?)\1\]$/)
    || left.match(/^res\.getHeader\((["'])(.+?)\1\)$/);
  if (header) {
    return { source: 'header', property: header[2] ?? header[1] };
  }
  return null;
};

const importAssertions = (assertions: KeyValue[] = []) => {
  const converted: RequestAssertion[] = [];
  const kept: string[] = [];
  assertions.forEach(assertion => {
    const { operator, value } = parseOperator(text(assertion.value));
    const target = assertionTarget(assertion.name);
    if (target && OPERATORS[operator]) {
      converted.push({
        id: `asrt_bruno${converted.length + 1}`,
        ...(isEnabled(assertion) ? {} : { disabled: true }),
        ...target,
        operator: OPERATORS[operator],
        ...(value ? { value: unquote(value) } : {}),
      });
    } else {
      kept.push(`${assertion.name}: ${text(assertion.value)}${isEnabled(assertion) ? '' : ' (disabled)'}`);
    }
  });
  return { converted, kept };
};

// Insomnium can't run Bruno's scripts and tests, so they're kept as text in
// the description, like the assertions and variables it has no place for
const block = (title: string, code?: string, language = 'js') => {
  const trimmed = (code || '').trim();
  if (!trimmed) {
    return [];
  }
  const fence = '`'.repeat(Math.max(3, ...(trimmed.match(/`+/g) || []).map(run => run.length + 1)));
  return [`**Bruno ${title}**, not run by Insomnium:\n\n${fence}${language}\n${trimmed}\n${fence}`];
};

const withNotes = (docs: string | undefined, request: BrunoRequest = {}, keptAssertions: string[] = []) => [
  (docs || '').trim(),
  ...block('pre-request script', request.script?.req),
  ...block('post-response script', request.script?.res),
  ...block('tests', request.tests),
  ...block('post-response variables', (request.vars?.res || []).map(pair => `${pair.name}: ${text(pair.value)}`).join('\n'), ''),
  ...block('assertions', keptAssertions.join('\n'), ''),
].filter(Boolean).join('\n\n');

// What a request, a folder or the collection has that doesn't run or isn't sent
const leaveOutOf = (leaveOut: LeaveOut, name: unknown, request: BrunoRequest = {}, keptAssertions = 0) => {
  if (text(request.script?.req).trim()) {
    leaveOut('Pre-request script', name, KEPT_AS_TEXT);
  }
  if (text(request.script?.res).trim()) {
    leaveOut('Post-response script', name, KEPT_AS_TEXT);
  }
  if (text(request.tests).trim()) {
    leaveOut('Test script', name, KEPT_AS_TEXT);
  }
  request.vars?.res?.filter(isEnabled).forEach(pair => leaveOut('Post-response variable', pair.name, "Insomnium doesn't set it: it's kept as text in the description"));
  for (let count = 0; count < keptAssertions; count++) {
    leaveOut('Assertion', name, "Insomnium has no check like it: it's kept as text in the description");
  }
  request.vars?.req?.filter(pair => !isEnabled(pair)).forEach(pair => leaveOut('Variable', pair.name, TURNED_OFF));
  const { mode } = request.auth || {};
  if (mode && mode !== 'none' && mode !== 'inherit' && !AUTH_MODES.includes(mode)) {
    leaveOut('Auth', name, noSuchAuth(mode));
  }
  if (mode === 'oauth2') {
    const { additionalParameters, tokenPlacement } = request.auth?.oauth2 || {};
    const parameters: KeyValue[] = Object.values(additionalParameters || {}).flat().filter((pair): pair is KeyValue => !!pair && isEnabled(pair) && !!(pair as KeyValue).name);
    new Set(parameters.map(pair => pair.name)).forEach(parameter =>
      leaveOut('OAuth 2 parameter', parameter, "Insomnium has no field for it, so it's not sent when it gets a token"));
    if (tokenPlacement === 'url') {
      leaveOut('Auth', name, TOKEN_IN_HEADER);
    }
  }
};

// A request's own variables come first in Bruno, before the folder's and the
// environment's. Insomnium has no request variables, so they're put in place.
const withRequestVariables = <T>(value: T, values: Record<string, string>): T => !Object.keys(values).length ? value : mapStrings(value, text =>
  text.replace(/{{\s*([\w.-]+)\s*}}/g, (match, variable) => Object.prototype.hasOwnProperty.call(values, variable) ? values[variable] : match));

// Bruno reads the OS environment with {{process.env.NAME}}; Insomnium's env
// tag does, for the names allowed in Preferences. Descriptions, which hold the
// scripts, keep theirs.
const withEnvTags = <T>(value: T): T => mapStrings(value, text =>
  text.replace(/{{\s*process\.env\.([A-Za-z_][\w.-]*)\s*}}/g, (_match, variable) => `{% env '${variable}' %}`), 'description');

// A value for each of the URL's :name segments, as the editor has them
// (request-segment-editor.tsx)
const segmentParams = (url: string, params: KeyValue[]) => {
  if (!params.length) {
    return undefined;
  }
  return [...url.matchAll(/\:([\w_-]*?)(?=($|[^[\w_-]))/g)]
    .map(match => match[1])
    .filter(name => name !== '' && Number.isNaN(parseInt(name)))
    .map((name, index) => ({
      name,
      value: text(params.find(param => param.name === name)?.value),
      disabled: false,
      id: `pair_ending${index}`,
    }));
};

const sameName = (a: Header, b: Header) => (a.name || '').toLowerCase() === (b.name || '').toLowerCase();

const isEnvironment = (environment: UNKNOWN) =>
  typeof environment?.name === 'string'
  && Array.isArray(environment.variables)
  && environment.variables.every((variable: UNKNOWN) => typeof variable?.name === 'string');

// An environment on its own has nothing else, so other formats with a name
// and variables (a Hoppscotch collection) aren't taken for one
const ENVIRONMENT_KEYS = ['uid', 'name', 'variables', 'color', 'extends'];
const isLoneEnvironment = (environment: UNKNOWN) =>
  isEnvironment(environment) && Object.keys(environment).every(key => ENVIRONMENT_KEYS.includes(key));

// Bruno environments become sub environments: each also gets the collection's
// variables as defaults, which Bruno puts below the environment's
const importEnvironments = (environments: UNKNOWN[], defaults: Record<string, string>, leaveOut: LeaveOut): ImportRequest[] => {
  environments.flatMap(({ variables }) => variables).forEach((variable: KeyValue & { secret?: boolean }) => {
    if (!isEnabled(variable)) {
      leaveOut('Variable', variable.name, TURNED_OFF);
    } else if (variable.secret && !text(variable.value)) {
      leaveOut('Secret variable', variable.name, "Bruno's export doesn't have its value: fill it in");
    }
  });
  return environments.map((environment, index) => ({
    _id: `__ENV_${index + 1}__`,
    _type: 'environment',
    parentId: '__BASE_ENVIRONMENT_ID__',
    name: environment.name || `Environment ${index + 1}`,
    data: { ...defaults, ...variables(environment.variables) },
    ...(typeof environment.color === 'string' ? { color: environment.color } : {}),
  }));
};

// Bruno takes Postman's dynamic variables too, {{$randomInt}}, and the OS
// environment
const translated = (resources: ImportRequest[]) => withEnvTags(translateDynamicVariables(withTagsAsText(resources)));

export const convert: Converter = (rawData, report) => {
  const leaveOut = reporter(report);
  let collection: UNKNOWN;
  try {
    collection = JSON.parse(rawData);
  } catch {
    return null;
  }

  // An environment export: a file of them, a list, or one
  if (collection?.info?.type === 'bruno-environment' && Array.isArray(collection.environments) && collection.environments.every(isEnvironment)) {
    return translated(importEnvironments(collection.environments, {}, leaveOut));
  }
  const list = Array.isArray(collection) ? collection : [collection];
  if (list.length && list.every(isLoneEnvironment)) {
    return translated(importEnvironments(list, {}, leaveOut));
  }

  if (
    typeof collection?.version !== 'string'
    || typeof collection.name !== 'string'
    || !Array.isArray(collection.items)
    || !Array.isArray(collection.environments ?? [])
    || 'info' in collection
  ) {
    return null;
  }

  let count = 0;
  const root: BrunoRequest = collection.root?.request || {};
  const collectionVariables = variables(root.vars?.req);
  const environments: UNKNOWN[] = (collection.environments || []).filter(isEnvironment);
  // the collection's variables go in the collection folder when there's no
  // environment to hold them (an import into a workspace keeps its own base)
  const resources = importEnvironments(environments, collectionVariables, leaveOut);
  leaveOutOf(leaveOut, collection.name, root);
  const { proxy, clientCertificates } = collection.brunoConfig || {};
  // (later versions say it with inherit and disabled)
  if (proxy?.enabled === true || proxy?.inherit === false && proxy.disabled !== true) {
    leaveOut('Proxy', collection.name, 'Set it in Preferences');
  }
  if (clientCertificates?.enabled !== false && clientCertificates?.certs?.length) {
    leaveOut('Client certificate', collection.name, "Add it to the collection's certificates");
  }

  const collectionFolderId = `__GRP_${++count}__`;
  resources.push({
    _id: collectionFolderId,
    _type: 'request_group',
    parentId: '__WORKSPACE_ID__',
    name: collection.name,
    description: withNotes(collection.root?.docs, root),
    environment: environments.length ? {} : collectionVariables,
  });

  const walk = (items: Item[], parentId: string, inheritedAuth: UNKNOWN_OBJ, inheritedHeaders: Header[]) => {
    [...items]
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .forEach((item, index) => {
        if (item.type === 'folder') {
          const folder: BrunoRequest = item.root?.request || {};
          const folderHeaders = (folder.headers || []).filter(isEnabled).map(({ name, value }) => ({ name: text(name), value: text(value) }));
          const _id = `__GRP_${++count}__`;
          leaveOutOf(leaveOut, item.name, folder);
          resources.push({
            _id,
            _type: 'request_group',
            parentId,
            name: item.name || '',
            description: withNotes(item.root?.docs, folder),
            environment: variables(folder.vars?.req),
            metaSortKey: index,
          } as ImportRequest);
          walk(
            item.items || [],
            _id,
            folder.auth?.mode && folder.auth.mode !== 'inherit' ? folder.auth : inheritedAuth,
            [...folderHeaders, ...inheritedHeaders.filter(header => !folderHeaders.some(own => sameName(own, header)))],
          );
          return;
        }
        if (!HTTP.includes(item.type || '') || !item.request) {
          const kind = Object.prototype.hasOwnProperty.call(OTHER_KINDS, item.type || '') ? OTHER_KINDS[item.type || ''] : undefined;
          leaveOut(kind || 'Item of an unknown kind', item.name);
          return;
        }

        const request = item.request;
        const params = request.params || (request.query || []).map(pair => ({ ...pair, type: 'query' }));
        const queryParams = params.filter(param => param.type !== 'path');
        // the URL keeps the query string the params already hold
        let url = text(request.url);
        if (queryParams.length && url.includes('?')) {
          url = url.slice(0, url.indexOf('?'));
        }
        const ownHeaders: Header[] = (request.headers || []).map(header => ({
          name: text(header.name),
          value: text(header.value),
          ...(isEnabled(header) ? {} : { disabled: true }),
        }));
        const headers = [
          ...inheritedHeaders.filter(header => !ownHeaders.some(own => !own.disabled && sameName(own, header))),
          ...ownHeaders,
        ];
        const body = importBody(request.body);
        const contentType = CONTENT_TYPES[request.body?.mode];
        if (contentType && body && typeof body === 'object' && (body.text || body.params?.length) && !headers.some(header => !header.disabled && sameName(header, { name: 'Content-Type', value: '' }))) {
          headers.push({ name: 'Content-Type', value: contentType });
        }
        // the export writes none for a request with no auth
        const auth = request.auth?.mode === 'inherit' ? inheritedAuth : request.auth;
        const { converted, kept } = importAssertions(request.assertions);
        leaveOutOf(leaveOut, item.name, request, kept.filter(assertion => !assertion.endsWith(' (disabled)')).length);
        if (request.body?.mode && request.body.mode !== 'none' && !BODY_MODES.includes(request.body.mode)) {
          leaveOut('Request body', item.name, "It's of a kind that isn't imported");
        }
        if (Array.isArray(item.examples)) {
          item.examples.forEach(example => leaveOut('Response example', (example as { name?: unknown } | null)?.name));
        }
        const settings = item.settings || {};
        const segments = segmentParams(url, params.filter(param => param.type === 'path'));

        resources.push(withRequestVariables({
          _id: `__REQ_${++count}__`,
          _type: 'request',
          parentId,
          name: item.name || '',
          description: withNotes(request.docs ?? item.docs, request, kept),
          method: (request.method || (item.type?.startsWith('graphql') ? 'POST' : 'GET')).toUpperCase(),
          url,
          parameters: queryParams.map(param => ({ name: text(param.name), value: text(param.value), disabled: !isEnabled(param) })),
          ...(segments ? { segmentParams: segments } : {}),
          headers,
          body,
          authentication: importAuth(auth),
          ...(converted.length ? { assertions: converted } : {}),
          ...(typeof settings.encodeUrl === 'boolean' ? { settingEncodeUrl: settings.encodeUrl } : {}),
          ...(typeof settings.followRedirects === 'boolean' ? { settingFollowRedirects: settings.followRedirects ? 'on' : 'off' } : {}),
          ...(Number(settings.timeout) > 0 ? { settingTimeout: Number(settings.timeout) } : {}),
          metaSortKey: index,
        } as ImportRequest, variables(request.vars?.req)));
      });
  };

  const rootHeaders = (root.headers || []).filter(isEnabled).map(({ name, value }) => ({ name: text(name), value: text(value) }));
  walk(collection.items, collectionFolderId, root.auth?.mode ? root.auth : {}, rootHeaders);
  return translated(resources);
};
