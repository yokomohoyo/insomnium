import { variableTag } from '../../../templating/faker-functions';
import type {
  Authentication,
  Body,
  Converter,
  Header,
  ImportRequest,
  Parameter,
} from '../entities';
import { type LeaveOut, noSuchAuth, reporter } from '../left-out';
import { withTagsAsText } from '../utils';

export const id = 'hoppscotch-2';
export const name = 'Hoppscotch v2';
export const description = 'Hoppscotch v2 format';

interface HoppscotchHeader {
  active: boolean;
  key: string;
  value: string;
}

interface HoppscotchAuth {
  authType: 'none' | 'inherit' | 'basic' | 'bearer' | 'oauth-2' | 'api-key';
  authActive: boolean;
  username?: string; // HoppRESTAuthBasic
  password?: string; // HoppRESTAuthBasic
  token?: string; // HoppRESTAuthBearer or HoppRESTAuthOAuth2
  oidcDiscoveryURL?: string; // HoppRESTAuthOAuth2
  authURL?: string; // HoppRESTAuthOAuth2
  accessTokenURL?: string; // HoppRESTAuthOAuth2
  clientID?: string; // HoppRESTAuthOAuth2
  scope?: string; // HoppRESTAuthOAuth2
  key?: string; // HoppRESTAuthAPIKey
  value?: string; // HoppRESTAuthAPIKey
  addTo?: 'Headers' | 'Query params'; // HoppRESTAuthAPIKey
}

interface HoppscotchRequestFormData {
  key: string;
  active: boolean;
  value: string | Blob;
  isFile: boolean;
}

interface HoppscotchRequestBody {
  contentType:
    | 'application/json'
    | 'application/ld+json'
    | 'application/hal+json'
    | 'application/vnd.api+json'
    | 'application/xml'
    | 'application/x-www-form-urlencoded'
    | 'multipart/form-data'
    | 'text/html'
    | 'text/plain';
  body: string | HoppscotchRequestFormData[] | null | undefined;
}

interface HoppscotchRequestParam {
  active: boolean;
  key: string;
  value: string;
}

interface HoppscotchRequest {
  v: 1;
  name: string;
  auth: HoppscotchAuth;
  method: string;
  body: HoppscotchRequestBody;
  headers: HoppscotchHeader[];
  params: HoppscotchRequestParam[];
  endpoint: string;
  preRequestScript: string;
  testScript: string;
  // of later versions
  requestVariables?: { key?: string; active?: boolean }[];
  responses?: Record<string, unknown>;
}

interface HoppscotchInheritableFolderProps {
  auth: HoppscotchAuth;
  headers: HoppscotchHeader[];
}

interface HoppscotchFolder {
  v: 2;
  headers: HoppscotchHeader[];
  auth: HoppscotchAuth;
  name: string;
  requests: HoppscotchRequest[];
  folders: HoppscotchFolder[];
}

const HoppscotchFolderIdMap = new WeakMap<HoppscotchFolder, string>();
const HoppscotchInheritableFolderPropsMap = new WeakMap<
  HoppscotchFolder,
  HoppscotchInheritableFolderProps
>();

let counter = 100_000;

const composeUid = (prefix: string): string => {
  counter++;
  return `__${prefix}_${counter.toString(36).slice(-5)}__`;
};

const replaceHoppscotchTokens = (input: string | undefined): string => {
  return typeof input === 'string'
    ? input.replace(/<<(.+?)>>/g, (_match, name) => variableTag(name.trim()))
    : '';
};

const importHoppscotchHeaders = (headers: HoppscotchHeader[]): Header[] => {
  return headers.map((header) => ({
    name: replaceHoppscotchTokens(header.key),
    value: replaceHoppscotchTokens(header.value),
    disabled: !header.active,
  }));
};

const importHoppscotchAuth = (auth: HoppscotchAuth): Authentication => {
  switch (auth.authType) {
    case 'basic':
      return {
        type: 'basic',
        username: replaceHoppscotchTokens(auth.username),
        password: replaceHoppscotchTokens(auth.password),
      };
    case 'api-key': {
      return {
        type: 'apikey',
        key: replaceHoppscotchTokens(auth.key),
        value: replaceHoppscotchTokens(auth.value),
        addTo: auth.addTo === 'Headers' ? 'header' : 'queryParams', // Only Headers and Query Params in current Hoppscotch format
      };
    }
    case 'oauth-2':
      return {
        type: 'oauth2',
        token: auth.token,
        accessTokenUrl: replaceHoppscotchTokens(auth.accessTokenURL),
        authorizationUrl: replaceHoppscotchTokens(auth.authURL),
        clientId: replaceHoppscotchTokens(auth.clientID),
        scope: replaceHoppscotchTokens(auth.scope),
      };
    case 'bearer':
      return {
        type: 'bearer',
        token: replaceHoppscotchTokens(auth.token),
      };
    case 'none':
    case 'inherit':
    default:
      return {
        disabled: true,
      };
  }
};

const importHoppscotchParams = (
  params: HoppscotchRequestParam[]
): Parameter[] => {
  return params.map((param) => ({
    disabled: !param.active,
    name: replaceHoppscotchTokens(param.key),
    value: replaceHoppscotchTokens(param.value),
  }));
};

// without the spaces and quotes around it
const trimQuoted = (text: string) => {
  let start = 0;
  let end = text.length;
  while (start < end && ' "'.includes(text[start])) {
    start++;
  }
  while (end > start && ' "'.includes(text[end - 1])) {
    end--;
  }
  return text.slice(start, end);
};

const importHoppscotchBody = (body: HoppscotchRequestBody): Body => {
  switch (body.contentType) {
    case 'multipart/form-data':
      return {
        mimeType: body.contentType,
        // (a file's contents aren't in the export, so it's to be chosen again)
        params: (Array.isArray(body.body) ? body.body : []).map(field => ({
          name: replaceHoppscotchTokens(field.key),
          ...(field.isFile ? { type: 'file', fileName: '' } : { value: replaceHoppscotchTokens(field.value as string) }),
          disabled: !field.active,
        })),
      };
    case 'application/x-www-form-urlencoded':
      if (typeof body.body === 'string') {
        const params = body.body
          .split('\n')
          ?.map((line) => {
            // (one with a # in front is off)
            const colon = line.indexOf(':');
            const name = colon === -1 ? '' : trimQuoted(line.slice(0, colon));
            return /^[^#\s]/.test(name) && {
              name: replaceHoppscotchTokens(name),
              value: replaceHoppscotchTokens(trimQuoted(line.slice(colon + 1).replace(/\r$/, ''))),
            };
          })
          .filter(Boolean) as Parameter[];

        return {
          mimeType: body.contentType,
          params: params ?? null,
        };
      }
    default:
      return {
        mimeType: body.contentType,
        text: replaceHoppscotchTokens(body.body as string),
      };
  }
};

const importHoppscotchRequest = (
  request: HoppscotchRequest,
  parent: HoppscotchFolder
): ImportRequest => {
  const inheritedProps = HoppscotchInheritableFolderPropsMap.get(parent);
  const { headers, auth } = inheritedProps
    ? mergeInheritedFolderProps(request, inheritedProps)
    : { headers: request.headers, auth: request.auth };
  const _id = composeUid('REQ');

  return {
    _id,
    _type: 'request',
    name: request.name ?? `Imported request ${_id}`,
    method: request.method,
    body: importHoppscotchBody(request.body),
    url: replaceHoppscotchTokens(request.endpoint),
    parentId: HoppscotchFolderIdMap.get(parent),
    authentication: importHoppscotchAuth(auth),
    headers: importHoppscotchHeaders(headers),
    parameters: importHoppscotchParams(request.params),
  };
};

const importHoppscotchFolder = (
  current: HoppscotchFolder,
  parent: HoppscotchFolder
): ImportRequest => {
  if (!parent?.name) {
    const _id = composeUid('WRK');
    HoppscotchFolderIdMap.set(current, _id);
    HoppscotchInheritableFolderPropsMap.set(current, {
      headers: current.headers,
      auth: current.auth,
    });

    return {
      _id,
      _type: 'workspace',
      name: current.name ?? `Imported Folder ${_id}`,
      parentId: null,
    };
  }

  const _id = composeUid('GRP');
  HoppscotchFolderIdMap.set(current, _id);
  setInheritedFolderProps(current, parent);

  return {
    _id,
    _type: 'request_group',
    name: current.name || '',
    environment: {},
    parentId: HoppscotchFolderIdMap.get(parent) ?? '__WORKSPACE_ID__',
  };
};

const mergeInheritedFolderProps = (
  childProps: HoppscotchInheritableFolderProps,
  parentProps: HoppscotchInheritableFolderProps
): HoppscotchInheritableFolderProps => {
  const headers = [...childProps.headers] as HoppscotchHeader[];

  for (const parentHeader of parentProps.headers) {
    if (!headers.find((v) => v.key === parentHeader.key)) {
      headers.push(parentHeader);
    }
  }

  const auth =
    childProps.auth.authType === 'inherit'
      ? { ...parentProps.auth }
      : childProps.auth;

  return {
    auth,
    headers,
  };
};

const setInheritedFolderProps = (
  child: HoppscotchFolder,
  parent: HoppscotchFolder
) => {
  const childProps = { auth: child.auth, headers: child.headers };
  const parentProps = HoppscotchInheritableFolderPropsMap.get(parent);
  const mergedProps = mergeInheritedFolderProps(
    childProps,
    parentProps ?? childProps
  );
  HoppscotchInheritableFolderPropsMap.set(child, mergedProps);
};

const AUTH_TYPES = ['none', 'inherit', 'basic', 'bearer', 'oauth-2', 'api-key'];

const leaveOutAuth = (leaveOut: LeaveOut, auth: HoppscotchAuth | undefined, name: unknown) => {
  if (!auth || auth.authActive === false) {
    return;
  }
  if (!AUTH_TYPES.includes(auth.authType)) {
    leaveOut('Auth', name, noSuchAuth(auth.authType));
  } else if (auth.authType === 'oauth-2' && 'grantTypeInfo' in auth) {
    leaveOut('Auth', name, "OAuth 2 from this version of Hoppscotch isn't imported: fill it in on the request");
  }
};

// (an empty script of a later version has an export, for its editor)
const hasCode = (script: unknown) => typeof script === 'string' && !/^\s*(export\s*\{\s*\};?\s*)?$/.test(script);

const leaveOutOfRequest = (leaveOut: LeaveOut, request: HoppscotchRequest) => {
  const { name, body, requestVariables, responses } = request;
  leaveOutAuth(leaveOut, request.auth, name);
  if (hasCode(request.preRequestScript)) {
    leaveOut('Pre-request script', name, "Insomnium doesn't run Hoppscotch's scripts");
  }
  if (hasCode(request.testScript)) {
    leaveOut('Test script', name, "Insomnium doesn't run Hoppscotch's scripts");
  }
  if (Array.isArray(body?.body) && body.body.some(field => field?.isFile && field.active)) {
    leaveOut('File to upload', name, "Hoppscotch's export doesn't have it: choose it again on the request");
  }
  if (Array.isArray(requestVariables)) {
    requestVariables.filter(variable => variable?.key && variable.active !== false)
      .forEach(({ key }) => leaveOut('Request variable', key, 'Insomnium has none on a request: add it to the environment'));
  }
  if (responses && typeof responses === 'object') {
    Object.keys(responses).forEach(response => leaveOut('Response example', response));
  }
};

const importHoppscotchFolderRecursive = (
  current: HoppscotchFolder,
  items: ImportRequest[],
  parent: HoppscotchFolder,
  leaveOut: LeaveOut,
): ImportRequest[] => {
  items.push(importHoppscotchFolder(current, parent));
  leaveOutAuth(leaveOut, current.auth, current.name);

  for (const request of current.requests) {
    try {
      items.push(importHoppscotchRequest(request, current));
      leaveOutOfRequest(leaveOut, request);
    } catch (error) {
      console.error('Import request failed', { request });
      leaveOut('Request', request?.name, "It couldn't be read");
    }
  }

  for (const folder of current.folders) {
    importHoppscotchFolderRecursive(folder, items, current, leaveOut);
  }

  return items;
};

const isHoppscotchFolder = (obj: HoppscotchFolder, version = 2) => {
  if (typeof obj?.name !== 'string') return false;
  if (typeof obj?.headers !== 'object') return false;
  if (typeof obj?.auth === 'undefined') return false;
  if (typeof obj?.requests !== 'object') return false;
  if (typeof obj?.folders !== 'object') return false;
  if (obj?.v !== version) return false;

  return true;
};

export const convert: Converter = (rawData, report) => {
  let data;

  try {
    data = JSON.parse(rawData) as HoppscotchFolder;
  } catch (error) {
    return null;
  }

  if (!isHoppscotchFolder(data)) {
    // Early return if it's not the required format
    return null;
  }

  return withTagsAsText(importHoppscotchFolderRecursive(
    data,
    [] as ImportRequest[],
    {} as HoppscotchFolder,
    reporter(report),
  ));
};
