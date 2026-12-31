import { parse as parseCommand } from 'shell-quote';
import YAML from 'yaml';

import { asLiteralField } from '../../../templating/literal';
import type { Converter, ImportRequest, UNKNOWN, UNKNOWN_OBJ } from '../entities';
import { KEPT_AS_TEXT, type LeaveOut, noSuchAuth, reporter } from '../left-out';
import { type InheritedScript, scriptAsText, withInheritedScripts } from '../scripts';

export const id = 'insomnia-5';
export const name = 'Insomnia v5';
export const description = 'Insomnia export format 5 (YAML)';

// Kong Insomnia's export since 11.0: one YAML file, folders nesting their
// children. An MCP client and a mock server are each a file of their own.
// (packages/insomnia/src/common/import-v5-parser.ts in Kong's repository)
const COLLECTION = 'collection.insomnia.rest/5.0';
const SPEC = 'spec.insomnia.rest/5.0';
const ENVIRONMENTS = 'environment.insomnia.rest/5.0';
const MOCK_SERVER = 'mock.insomnia.rest/5.0';
// (without .rest)
const MCP_CLIENT = 'mcpClient.insomnia/5.0';

interface Meta {
  id?: string;
  description?: string;
  sortKey?: number;
  isPrivate?: boolean;
}

interface Scripts {
  preRequest?: string;
  afterResponse?: string;
}

// the folders' scripts, for the requests under them
interface Inherited {
  preRequest: InheritedScript[];
  afterResponse: InheritedScript[];
}

interface Header {
  name: string;
  value: string;
  disabled?: boolean;
}

const isItem = (value: unknown): value is UNKNOWN_OBJ => !!value && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): UNKNOWN[] => Array.isArray(value) ? value.filter(isItem) : [];
const textOf = (value: unknown) => value === undefined || value === null || typeof value === 'object' ? '' : String(value);

const AUTH_TYPES = ['apikey', 'oauth2', 'oauth1', 'basic', 'digest', 'bearer', 'ntlm', 'hawk', 'iam', 'netrc', 'asap'];
const isKnownAuth = ({ type, grantType }: UNKNOWN_OBJ) => AUTH_TYPES.includes(type) && grantType !== 'mcp_auth_flow';

// Insomnia's "inherit from parent" is an auth without a type
const hasAuth = (authentication?: UNKNOWN_OBJ) => typeof authentication?.type === 'string';

// A value for each of the URL's :name segments, as the editor has them
// (request-segment-editor.tsx)
const segmentParams = (url: string, pathParameters?: { name?: string; value?: string }[]) => {
  if (!pathParameters?.length) {
    return undefined;
  }
  return [...url.matchAll(/\:([\w_-]*?)(?=($|[^[\w_-]))/g)]
    .map(match => match[1])
    .filter(name => name !== '' && Number.isNaN(parseInt(name)))
    .map((name, index) => ({
      name,
      value: pathParameters.find(param => param.name === name)?.value || '',
      disabled: false,
      id: `pair_ending${index}`,
    }));
};

const TEMPLATES = /\{\{[^{}]*\}\}|\{%[^{}]*%\}/g;

// Text as JSON, its templates left to render (they can have quotes in them)
const asJson = (text: string) => JSON.stringify(text).replace(TEMPLATES, template => JSON.parse(`"${template}"`));

// As Insomnia tells them apart: by the id, or else by what only Socket.IO has
const isSocketIo = (item: UNKNOWN_OBJ) => {
  const id = textOf(item.meta?.id);
  if (id.startsWith('socketio-req') || id.startsWith('ws-req')) {
    return id.startsWith('socketio-req');
  }
  return !!item.eventListeners || item.settings?.path !== undefined
    || isItem(item.body) && ['eventName', 'ack', 'args'].some(key => key in item.body);
};

// Insomnia has the namespace in the URL's path, as socket.io-client does, and
// the server's own path (/socket.io) in a setting. Here that path is the URL's.
const socketIoAddress = (item: UNKNOWN_OBJ) => {
  const url = textOf(item.url).trim();
  const masked = url.replace(TEMPLATES, template => 'x'.repeat(template.length));
  const start = masked.match(/^[a-z][a-z0-9+.-]*:\/\//i)?.[0].length ?? 0;
  const endOf = (from: number, end: RegExp) => {
    const at = masked.slice(from).search(end);
    return at === -1 ? url.length : from + at;
  };
  const hostEnd = endOf(start, /[/?#]/);
  const pathEnd = endOf(hostEnd, /[?#]/);
  const pathParameters = listOf(item.pathParameters);
  const namespace = url.slice(hostEnd, pathEnd)
    .replace(/(?<=\/):[^/]+/g, segment => textOf(pathParameters.find(({ name }) => name === segment.slice(1))?.value) || segment);
  const path = textOf(item.settings?.path).trim();
  return {
    url: [
      url.slice(0, hostEnd),
      path && !/^[/{]/.test(path) ? '/' : '',
      path,
      path && !path.endsWith('/') ? '/' : '',
      url.slice(pathEnd, endOf(pathEnd, /#/)),
    ].join(''),
    namespace: namespace || '/',
  };
};

// An event's arguments as the message editor has them: one, or a list of them
const socketIoMessage = (args: UNKNOWN[]) => {
  const values = args.map(({ value, mode }) => {
    const text = textOf(value);
    return (mode ?? 'application/json') === 'application/json' && text.trim() ? text : asJson(text);
  });
  if (args.length === 1) {
    if (!textOf(args[0].value)) {
      return '';
    }
    try {
      if (!Array.isArray(JSON.parse(values[0]))) {
        return values[0];
      }
    } catch {
      // (it has a variable, which could be a list)
    }
  }
  return values.length ? `[${values.join(', ')}]` : '';
};

// Insomnia keeps an MCP server's command as one line of shell text; here it's
// the program, and an argument to a line. null for one that can't be written so,
// or that a shell would change: a variable, or a backslash outside quotes, as in
// a Windows path. (Its templates stay in one piece.)
const splitCommand = (line: string) => {
  const MARK = '\ue000';
  if (line.includes(MARK)) {
    return null;
  }
  const templates: string[] = [];
  const masked = line.replace(TEMPLATES, template => `${MARK}${templates.push(template) - 1}${MARK}`);
  const unquoted = masked.replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, quoted =>
    quoted.startsWith('"') && quoted.replace(/\\[\s\S]/g, '').includes('$') ? '$' : '');
  if (/[\\$'"]/.test(unquoted)) {
    return null;
  }
  let parsed: ReturnType<typeof parseCommand>;
  try {
    parsed = parseCommand(masked);
  } catch {
    return null;
  }
  const parts = parsed
    .map(part => typeof part === 'string' ? part.replace(/\ue000(\d+)\ue000/g, (_match, index) => templates[index]) : '');
  return parts.length && parts.every(part => part && part === part.trim() && !part.includes('\n'))
    ? { command: parts[0], args: parts.slice(1).join('\n') }
    : null;
};

// An MCP request has headers but no auth, so an auth that's only a header is one
const mcpAuthHeader = (authentication: UNKNOWN_OBJ): Header | null => {
  switch (authentication.type) {
    case 'bearer':
      return { name: 'Authorization', value: `${textOf(authentication.prefix) || 'Bearer'} ${textOf(authentication.token)}` };
    case 'apikey':
      return { name: textOf(authentication.key), value: textOf(authentication.value) };
    case 'basic': {
      const user = `${textOf(authentication.username)}:${textOf(authentication.password)}`;
      // (what a variable is isn't known until it's rendered)
      return /\{[{%]/.test(user) ? null
        : { name: 'Authorization', value: `Basic ${Buffer.from(user, authentication.useISO88591 ? 'latin1' : 'utf8').toString('base64')}` };
    }
    default:
      return null;
  }
};

// What an MCP client connects with. Nothing here runs its command: the app
// asks first, on each connect.
const mcpConnection = (request: UNKNOWN_OBJ, name: string, leaveOut: LeaveOut) => {
  const line = textOf(request.url).trim();
  const isCommand = request.transportType === 'stdio';
  const split = isCommand && line ? splitCommand(line) : undefined;
  if (split === null) {
    leaveOut('MCP command', name, "Its command couldn't be split into a program and its arguments, so it's in one piece: put it right before you connect");
  }
  const headers: Header[] = listOf(request.headers).map(({ name, value, disabled }) => ({ name: textOf(name), value: textOf(value), ...(disabled ? { disabled: true } : {}) }));
  const authentication = isItem(request.authentication) ? request.authentication : {};
  if (!isCommand && hasAuth(authentication) && authentication.type !== 'none' && !authentication.disabled) {
    const header = mcpAuthHeader(authentication);
    if (header) {
      headers.push(header);
    } else {
      leaveOut('Auth', name, 'An MCP request has no auth of its own: put it in the headers');
    }
  }
  if (isCommand) {
    listOf(request.env).filter(({ name, enabled }) => name && enabled !== false)
      .forEach(variable => leaveOut('Environment variable', variable.name, "An MCP client's command runs without it: Insomnium passes on only the likes of PATH"));
  }
  if (listOf(request.roots).some(({ uri }) => uri)) {
    leaveOut('MCP root', name, "Insomnium doesn't tell a server which folders it can use");
  }
  return {
    transport: isCommand ? 'stdio' : 'http',
    url: isCommand ? '' : line,
    headers,
    command: isCommand ? split?.command ?? line : '',
    args: split?.args ?? '',
  };
};

// A folder's scripts are kept as text in its description too, and so are a
// gRPC or WebSocket request's, which Insomnium doesn't run
const withScripts = (description = '', scripts: Scripts | undefined, note: string) => {
  const blocks = ([['pre-request script', scripts?.preRequest], ['after-response script', scripts?.afterResponse]] as const)
    .flatMap(([title, script]) => {
      const code = (script || '').trim();
      return code ? [scriptAsText(`Insomnia ${title}`, note, code)] : [];
    });
  return [description, ...blocks].filter(Boolean).join('\n\n');
};

export const convert: Converter = (rawData, report) => {
  const leaveOut = reporter(report);
  let file: UNKNOWN;
  // Not this format, without parsing it (as insomnia-4.ts): its types end in
  // insomnia.rest/5.0, which JSON may write with an escaped /, but for one
  if (!rawData.includes('insomnia.rest') && !rawData.includes('mcpClient.insomnia')) {
    return null;
  }
  try {
    file = YAML.parse(rawData);
  } catch (error) {
    return null;
  }
  if (file?.type === MOCK_SERVER) {
    leaveOut('Mock server', file.name, "Insomnium's mock server answers with the examples saved with a collection's requests");
    return [];
  }
  if (![COLLECTION, SPEC, ENVIRONMENTS, MCP_CLIENT].includes(file?.type)) {
    return null;
  }
  const hasRequests = file.type === COLLECTION || file.type === SPEC;

  // ids are replaced on import; these only have to be unique and carry the
  // model's prefix (sub environments are found by their parent's)
  let count = 0;
  const idFor = (meta: Meta | undefined, prefix: string) =>
    typeof meta?.id === 'string' && meta.id ? meta.id : `${prefix}_insomnia5_${++count}`;

  const resources: UNKNOWN_OBJ[] = [];
  const workspaceId = idFor(file.meta, 'wrk');
  const spec = hasRequests ? file.spec : undefined;
  if (spec?.file) {
    leaveOut('API spec', file.name, "It's in a file of its own, which isn't in this one");
  }
  const specContents = spec?.contents && Object.keys(spec.contents).length ? spec.contents : undefined;
  resources.push({
    _id: workspaceId,
    _type: 'workspace',
    parentId: null,
    name: file.name || 'Imported Insomnia Collection',
    description: file.meta?.description || '',
    scope: file.type === SPEC || specContents ? 'design' : 'collection',
  });

  const leaveOutSecrets = (env: UNKNOWN_OBJ) => {
    if (isItem(env.data?.__insomnia_vault)) {
      Object.keys(env.data.__insomnia_vault).forEach(key => leaveOut('Secret variable', key, "It's in Insomnia's vault, which only Insomnia can read"));
    }
    if (Array.isArray(env.confidentialKeys)) {
      env.confidentialKeys.forEach(key => leaveOut('Secret variable', key, 'It comes in as an ordinary one: mark it as secret in the environment'));
    }
  };
  if (file.environments) {
    [file.environments, ...listOf(file.environments.subEnvironments)].forEach(leaveOutSecrets);
    const environment = (env: UNKNOWN, _id: string, parentId: string, fallbackName: string) => ({
      _id,
      _type: 'environment',
      parentId,
      name: env.name || fallbackName,
      data: env.data || {},
      dataPropertyOrder: env.dataPropertyOrder || null,
      color: env.color || null,
      isPrivate: !!env.meta?.isPrivate,
      metaSortKey: env.meta?.sortKey ?? 0,
    });
    const baseId = idFor(file.environments.meta, 'env');
    resources.push(environment(file.environments, baseId, workspaceId, 'Base Environment'));
    (file.environments.subEnvironments || []).forEach((env: UNKNOWN, index: number) => {
      resources.push(environment(env, idFor(env.meta, 'env'), baseId, `Environment ${index + 1}`));
    });
  }

  if (file.cookieJar) {
    resources.push({
      _id: idFor(file.cookieJar.meta, 'jar'),
      _type: 'cookie_jar',
      parentId: workspaceId,
      name: file.cookieJar.name || 'Default Jar',
      cookies: file.cookieJar.cookies || [],
    });
  }

  if (listOf(file.certificates).some(({ disabled }) => !disabled)) {
    leaveOut('CA certificate', file.name, "Only its path is in the file: choose it again in the collection's settings");
  }

  // said once, where it's set, and not for each request that inherits it
  const usableAuth = (authentication: UNKNOWN_OBJ, name: unknown) => {
    if (authentication.type === 'none' || isKnownAuth(authentication)) {
      return authentication;
    }
    if (!authentication.disabled) {
      leaveOut('Auth', name, noSuchAuth(authentication.grantType === 'mcp_auth_flow' ? authentication.grantType : authentication.type));
    }
    return { type: 'none' };
  };

  // Insomnium has no folder auth or headers yet, so the nearest folder's are
  // copied onto the requests under it, as Insomnia would send them
  const walk = (items: unknown, parentId: string, inheritedAuth: UNKNOWN_OBJ, inheritedHeaders: Header[], inheritedScripts: Inherited) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!isItem(item)) {
        leaveOut('Item of an unknown kind');
        continue;
      }
      const meta: Meta = item.meta || {};
      const isHttp = 'method' in item;
      const isSocket = !isHttp && isSocketIo(item);
      const common = {
        parentId,
        name: item.name || '',
        description: withScripts(meta.description, item.scripts, 'not run by Insomnium'),
        metaSortKey: meta.sortKey ?? 0,
        isPrivate: !!meta.isPrivate,
      };
      // (Socket.IO's is only a token, sent with the connect)
      const auth = hasAuth(item.authentication) && !isSocket ? usableAuth(item.authentication, item.name) : inheritedAuth;
      const authentication = auth.type === 'none' ? {} : auth;
      const ownHeaders: Header[] = item.headers || [];
      const sameName = (a: Header, b: Header) => (a.name || '').toLowerCase() === (b.name || '').toLowerCase();
      const headers = [
        ...ownHeaders,
        ...inheritedHeaders.filter(header => !ownHeaders.some(own => !own.disabled && sameName(own, header))),
      ];

      const leaveOutScripts = () => {
        if (textOf(item.scripts?.preRequest).trim()) {
          leaveOut('Pre-request script', item.name, KEPT_AS_TEXT);
        }
        if (textOf(item.scripts?.afterResponse).trim()) {
          leaveOut('After-response script', item.name, KEPT_AS_TEXT);
        }
      };

      if (!isHttp && !isSocket && !('reflectionApi' in item) && !('url' in item)) {
        const _id = idFor(meta, 'fld');
        resources.push({
          ...common,
          _id,
          _type: 'request_group',
          description: withScripts(meta.description, item.scripts, 'copied into each request under this folder, which runs it'),
          environment: item.environment || {},
          environmentPropertyOrder: item.environmentPropertyOrder || null,
        });
        const from = `Insomnia folder "${item.name || ''}"`;
        walk(item.children, _id, auth, headers.filter(header => !header.disabled), {
          preRequest: [...inheritedScripts.preRequest, { from, code: item.scripts?.preRequest || '' }],
          afterResponse: [...inheritedScripts.afterResponse, { from, code: item.scripts?.afterResponse || '' }],
        });
      } else if (isHttp) {
        const _id = idFor(meta, 'req');
        const settings = item.settings || {};
        const url = item.url || '';
        const params = segmentParams(url, item.pathParameters);
        const preRequestScript = withInheritedScripts(inheritedScripts.preRequest, item.scripts?.preRequest || '');
        const afterResponseScript = withInheritedScripts(inheritedScripts.afterResponse, item.scripts?.afterResponse || '');
        resources.push({
          ...common,
          _id,
          _type: 'request',
          description: meta.description || '',
          ...(preRequestScript.trim() ? { preRequestScript } : {}),
          ...(afterResponseScript.trim() ? { afterResponseScript } : {}),
          url,
          method: item.method || 'GET',
          body: item.body || {},
          parameters: item.parameters || [],
          headers,
          authentication,
          ...(params ? { segmentParams: params } : {}),
          settingDisableRenderRequestBody: settings.renderRequestBody === false,
          settingEncodeUrl: settings.encodeUrl ?? true,
          settingFollowRedirects: settings.followRedirects ?? 'global',
          settingSendCookies: settings.cookies?.send ?? true,
          settingStoreCookies: settings.cookies?.store ?? true,
          settingRebuildPath: settings.rebuildPath ?? true,
        });
        for (const { meta: exampleMeta, name, response = {} } of listOf(item.examples)) {
          resources.push({
            _id: idFor(exampleMeta, 'exp'),
            _type: 'response_example',
            parentId: _id,
            name: textOf(name) || 'Example',
            statusCode: response.statusCode || 200,
            statusMessage: response.statusMessage || '',
            headers: listOf(response.headers).map(({ name, value }) => ({ name: textOf(name), value: textOf(value) })),
            // (what looks like a template in an answer is text)
            body: asLiteralField(textOf(response.body)),
            metaSortKey: exampleMeta?.sortKey ?? 0,
          });
        }
      } else if (isSocket) {
        leaveOutScripts();
        const settings = item.settings || {};
        const { url, namespace } = socketIoAddress(item);
        const _id = idFor(meta, 'socketio-req');
        const { type, token, disabled } = item.authentication || {};
        const body = isItem(item.body) ? item.body : {};
        if (body.ack) {
          leaveOut('Socket.IO acknowledgement', item.name, "Insomnium sends the event without asking for the server's answer to it");
        }
        resources.push({
          ...common,
          _id,
          _type: 'websocket_request',
          url,
          headers,
          parameters: item.parameters || [],
          authentication: [],
          settingEncodeUrl: settings.encodeUrl ?? true,
          settingSendCookies: settings.cookies?.send ?? true,
          settingStoreCookies: settings.cookies?.store ?? true,
          socketIo: {
            enabled: true,
            namespace,
            auth: type === 'singleToken' && !disabled && token ? `{ "token": ${asJson(textOf(token))} }` : '',
            event: textOf(body.eventName) || 'message',
          },
        });
        const value = socketIoMessage(listOf(body.args));
        if (value) {
          resources.push({ _id: idFor(body.meta, 'ws-payload'), _type: 'websocket_payload', parentId: _id, name: 'New Payload', value, mode: 'application/json' });
        }
      } else if ('reflectionApi' in item || meta.id?.startsWith('greq')) {
        leaveOutScripts();
        if (item.protoFileId) {
          leaveOut('Proto file', item.name, "Insomnia's export doesn't have it: choose it again on the gRPC request");
        }
        if (item.reflectionApi?.enabled) {
          leaveOut('Buf reflection API', item.name, 'Insomnium asks the gRPC server itself, or reads a proto file');
        }
        resources.push({
          ...common,
          _id: idFor(meta, 'greq'),
          _type: 'grpc_request',
          url: item.url || '',
          protoFileId: item.protoFileId,
          protoMethodName: item.protoMethodName || '',
          metadata: item.metadata || [],
          body: item.body || { text: '{}' },
        });
      } else {
        leaveOutScripts();
        const _id = idFor(meta, 'ws-req');
        const settings = item.settings || {};
        const url = item.url || '';
        const params = segmentParams(url, item.pathParameters);
        resources.push({
          ...common,
          _id,
          _type: 'websocket_request',
          url,
          headers,
          parameters: item.parameters || [],
          authentication: hasAuth(authentication) ? [authentication] : [],
          ...(params ? { segmentParams: params } : {}),
          settingEncodeUrl: settings.encodeUrl ?? true,
          settingFollowRedirects: settings.followRedirects ?? 'global',
          settingSendCookies: settings.cookies?.send ?? true,
          settingStoreCookies: settings.cookies?.store ?? true,
        });
        if (item.body?.value) {
          resources.push({
            _id: idFor(item.body.meta, 'ws-payload'),
            _type: 'websocket_payload',
            parentId: _id,
            name: textOf(item.body.name) || 'New Payload',
            value: textOf(item.body.value),
            mode: textOf(item.body.mode) || 'application/json',
          });
        }
      }
    }
  };
  if (hasRequests) {
    // the collection's own auth, headers and scripts are every request's
    const from = `Insomnia collection "${file.name || ''}"`;
    walk(
      file.collection,
      workspaceId,
      hasAuth(file.authentication) ? usableAuth(file.authentication, file.name) : {},
      listOf(file.headers).filter(({ disabled }) => !disabled),
      {
        preRequest: [{ from, code: textOf(file.scripts?.preRequest) }],
        afterResponse: [{ from, code: textOf(file.scripts?.afterResponse) }],
      },
    );
  }

  if (file.type === MCP_CLIENT) {
    const request = isItem(file.mcpRequest) ? file.mcpRequest : {};
    const requestName = textOf(request.name) || textOf(file.name) || 'MCP Client';
    resources.push({
      _id: idFor(request.meta, 'mcp-req'),
      _type: 'mcp_request',
      parentId: workspaceId,
      name: requestName,
      description: textOf(request.description),
      metaSortKey: 0,
      ...mcpConnection(request, requestName, leaveOut),
    });
  }

  if (specContents) {
    resources.push({
      _id: idFor(spec.meta, 'spc'),
      _type: 'api_spec',
      parentId: workspaceId,
      fileName: file.name || '',
      contentType: 'yaml',
      contents: YAML.stringify(specContents),
    });
  }

  for (const suite of (hasRequests ? file.testSuites || [] : [])) {
    const suiteId = idFor(suite.meta, 'uts');
    resources.push({
      _id: suiteId,
      _type: 'unit_test_suite',
      parentId: workspaceId,
      name: suite.name || '',
      metaSortKey: suite.meta?.sortKey ?? 0,
    });
    for (const test of suite.tests || []) {
      resources.push({
        _id: idFor(test.meta, 'ut'),
        _type: 'unit_test',
        parentId: suiteId,
        name: test.name || '',
        code: test.code || '',
        requestId: test.requestId || null,
        metaSortKey: test.meta?.sortKey ?? 0,
      });
    }
  }

  return resources as ImportRequest[];
};
