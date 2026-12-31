import { quoteVariableNames, translateDynamicVariables } from '../../../templating/faker-functions';
import type { Converter, ImportRequest, Parameter } from '../entities';
import { KEPT_AS_TEXT, type LeaveOut, reporter, shownName, TOKEN_IN_HEADER } from '../left-out';
import { type InheritedScript, scriptAsText, withInheritedScripts } from '../scripts';
import { withTagsAsText } from '../utils';
import type {
  Auth as V200Auth,
  Folder as V200Folder,
  FormParameter as V200FormParameter,
  Header as V200Header,
  HttpsSchemaGetpostmanComJsonCollectionV200 as V200Schema,
  Item as V200Item,
  Request1 as V200Request1,
  Url,
  UrlEncodedParameter as V200UrlEncodedParameter,
  Variable2 as V200Variable2,
} from './postman-2.0.types';
import type {
  Auth as V210Auth,
  Auth1 as V210Auth1,
  Folder as V210Folder,
  FormParameter as V210FormParameter,
  Header as V210Header,
  HttpsSchemaGetpostmanComJsonCollectionV210 as V210Schema,
  Item as V210Item,
  QueryParam,
  Request1 as V210Request1,
  UrlEncodedParameter as V210UrlEncodedParameter,
  Variable2 as V210Variable2,
} from './postman-2.1.types';

export const id = 'postman';
export const name = 'Postman';
export const description = 'Importer for Postman collections';

type PostmanCollection = V200Schema | V210Schema;

type Variable = V200Variable2 | V210Variable2;

type Authetication = V200Auth | V210Auth;

type Body = V200Request1['body'] | V210Request1['body'];

type UrlEncodedParameter = V200UrlEncodedParameter | V210UrlEncodedParameter;

type FormParameter = V200FormParameter | V210FormParameter;

type Item = V200Item | V210Item;

type Folder = V200Folder | V210Folder;

type Header = V200Header | V210Header;

interface Event {
  listen: string;
  script?: { exec?: string[] | string };
  disabled?: boolean;
}

const SCRIPT_NAMES: Record<string, string> = {
  prerequest: 'pre-request script',
  test: 'test script',
};

// the collection's and folders' scripts, for the requests under them
interface Inherited {
  prerequest: InheritedScript[];
  test: InheritedScript[];
}

const codeOf = ({ script }: Event) => {
  const exec = script?.exec;
  return (Array.isArray(exec) ? exec.join('\n') : exec || '').trim();
};

let requestCount = 1;
let requestGroupCount = 1;
let exampleCount = 1;

interface SavedResponse {
  name?: string;
  code?: number;
  status?: string;
  header?: unknown;
  body?: string | null;
}

const POSTMAN_SCHEMA_V2_0 =
  'https://schema.getpostman.com/json/collection/v2.0.0/collection.json';
const POSTMAN_SCHEMA_V2_1 =
  'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

// Postman writes these headers itself as it sends, so its exports leave them out
const RAW_CONTENT_TYPES: Record<string, string> = {
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
  text: 'text/plain',
};

const TURNED_OFF = 'It was turned off in Postman';

// the bodies importBody and the auths importAuthentication bring in
const BODY_MODES = ['raw', 'urlencoded', 'formdata', 'graphql', 'file'];
const AUTH_TYPES = ['awsv4', 'basic', 'bearer', 'digest', 'oauth1', 'oauth2', 'apikey', 'jwt', 'edgegrid', 'hawk', 'ntlm'];

const isNamed = (name: string) => ({ key }: Header) => key?.toLowerCase() === name;

// a parameter says it's off with disabled, or in older exports enabled
const isOff = ({ enabled, disabled }: { enabled?: boolean; disabled?: boolean }) => disabled === true || enabled === false;

const mapGrantTypeToInsomniaGrantType = (grantType: string) => {
  if (grantType === 'authorization_code_with_pkce') {
    return 'authorization_code';
  }

  if (grantType === 'password_credentials') {
    return 'password';
  }

  return grantType;
};

export class ImportPostman {
  collection;
  leaveOut: LeaveOut;

  constructor(collection: PostmanCollection, leaveOut: LeaveOut = reporter()) {
    this.collection = collection;
    this.leaveOut = leaveOut;
  }

  importVariable = (variables: Variable[]) => {
    if (variables?.length === 0) {
      return null;
    }

    const variable: { [key: string]: Variable['value'] } = {};
    for (let i = 0; i < variables.length; i++) {
      const key = variables[i].key;
      // (one that's off has no value in Postman)
      if (key === undefined || isOff(variables[i] as { disabled?: boolean })) {
        if (key) {
          this.leaveOut('Variable', key, TURNED_OFF);
        }
        continue;
      }
      variable[key] = variables[i].value;
    }
    return variable;
  };

  // Postman's "inherit auth from parent" is a missing auth, so folder and
  // collection auth is passed down to the requests that don't set their own
  importItems = (
    items: PostmanCollection['item'],
    parentId = '__WORKSPACE_ID__',
    inheritedAuth?: Authetication | null,
    inheritedScripts: Inherited = { prerequest: [], test: [] },
  ): ImportRequest[] => {
    // @ts-expect-error this is because there are devergent behaviors for how the function treats this collection.  This is handled appropriately in the function itself in different branches.
    return (Array.isArray(items) ? items : []).reduce((accumulator: ImportRequest[], item: Item | Folder) => {
      if (!item || typeof item !== 'object') {
        this.leaveOut('Item of an unknown kind');
        return accumulator;
      }
      if (Object.prototype.hasOwnProperty.call(item, 'request')) {
        const request = this.importRequestItem(item as Item, parentId, inheritedAuth, inheritedScripts);
        return [...accumulator, request, ...this.importExamples((item as { response?: SavedResponse[] }).response, request._id)];
      }

      const requestGroup = this.importFolderItem(item as Folder, parentId);
      this.leaveOutAuth((item as Folder).auth, item.name);
      return [
        ...accumulator,
        requestGroup,
        ...this.importItems(
          item.item as PostmanCollection['item'],
          requestGroup._id,
          (item as Folder).auth ?? inheritedAuth,
          this.inherit(inheritedScripts, (item as Folder).event, `Postman folder "${item.name || ''}"`),
        ),
      ];
    }, []);
  };

  // A request's saved responses become its examples (models/response-example.ts)
  importExamples = (responses: SavedResponse[] | undefined, requestId?: string): ImportRequest[] => {
    if (!requestId || !Array.isArray(responses)) {
      return [];
    }
    return responses.map(({ name, code, status, header, body }) => ({
      _id: `__EX_${exampleCount++}__`,
      _type: 'response_example',
      parentId: requestId,
      name: name || `${code || ''} ${status || ''}`.trim() || 'Example',
      statusCode: code || 200,
      statusMessage: status || '',
      headers: (Array.isArray(header) ? header : [])
        .filter((entry): entry is { key: string; value?: string } => !!entry && typeof entry === 'object' && typeof entry.key === 'string')
        .map(({ key, value }) => ({ name: key, value: value ?? '' })),
      body: body || '',
    }) as unknown as ImportRequest);
  };

  // Said where it's set, and not for each request that inherits it
  leaveOutAuth = (auth: Authetication | null | undefined, name: unknown) => {
    const type = auth?.type as string | undefined;
    if (!type || type === 'noauth') {
      return;
    }
    const isWhole = type === 'hawk' ? this.importHawkAuthentication(auth) : type === 'ntlm' ? this.importNtlmAuthentication(auth) : true;
    if (!AUTH_TYPES.includes(type) || !isWhole) {
      this.leaveOut('Auth', name, `Its "${shownName(type)}" auth isn't imported: set it on the request`);
    } else if (type === 'oauth2' && auth?.oauth2 && this.collection.info.schema !== POSTMAN_SCHEMA_V2_1) {
      this.leaveOut('Auth', name, 'OAuth 2 comes in empty and turned off: export the collection as v2.1, or fill it in');
    } else if (type === 'oauth2' && auth?.oauth2) {
      this.oauth2Parameters(auth).others.forEach(key => this.leaveOut('OAuth 2 parameter', key, "Insomnium has no field for it, so it's not sent when it gets a token"));
      if (this.anyValueByKey(auth.oauth2, 'addTokenTo') === 'queryParams') {
        this.leaveOut('Auth', name, TOKEN_IN_HEADER);
      }
    }
  };

  // What a request has beside what's sent
  leaveOutOfRequest = (item: Item, request: V210Request1) => {
    const { name } = item;
    this.leaveOutAuth(request.auth as Authetication, name);
    if (request.certificate) {
      this.leaveOut('Client certificate', name, "Add it to the collection's certificates");
    }
    if (request.proxy && !request.proxy.disabled) {
      this.leaveOut('Proxy', name, 'Set it in Preferences');
    }
    const mode = request.body?.mode as string | undefined;
    if (mode && mode !== 'none' && !BODY_MODES.includes(mode)) {
      this.leaveOut('Request body', name, "It's of a kind that isn't imported");
    }
    const behavior = (item as { protocolProfileBehavior?: Record<string, unknown> }).protocolProfileBehavior;
    if (behavior && ['followRedirects', 'strictSSL', 'maxRedirects'].some(key => behavior[key] !== undefined)) {
      this.leaveOut('Request setting', name, 'Whether it follows redirects or checks certificates: set it on the request');
    }
  };

  // The settings of a request that are the same in the app
  importSettings = (item: Item) => {
    const behavior = (item as { protocolProfileBehavior?: Record<string, unknown> }).protocolProfileBehavior;
    return {
      // (Postman's neither sends the jar's cookies nor keeps new ones)
      ...(behavior?.disableCookies === true ? { settingSendCookies: false, settingStoreCookies: false } : {}),
      ...(behavior?.disableUrlEncoding === true ? { settingEncodeUrl: false } : {}),
    };
  };

  // the code of the enabled scripts that listen for an event
  scriptFor = (events: Event[] | undefined, listen: string) => (events || [])
    .filter(event => event.listen === listen && !event.disabled)
    .map(codeOf)
    .filter(Boolean)
    .join('\n\n');

  inherit = (inherited: Inherited, events: Event[] | undefined, from: string): Inherited => ({
    prerequest: [...inherited.prerequest, { from, code: this.scriptFor(events, 'prerequest') }],
    test: [...inherited.test, { from, code: this.scriptFor(events, 'test') }],
  });

  importRequestItem = (
    item: Item,
    parentId: string,
    inheritedAuth?: Authetication | null,
    inheritedScripts: Inherited = { prerequest: [], test: [] },
  ): ImportRequest => {
    const { request: given, name = '', event } = item;
    // just a URL is a GET of it
    const request = typeof given === 'string' ? { url: given, method: 'GET' } as V210Request1 : given;
    this.leaveOutOfRequest(item, request as V210Request1);

    const originalHeaders = Array.isArray(request.header) ? request.header as Header[] : [];
    // an Authorization header of its own is turned into its auth, as before
    const auth = request.auth ?? (originalHeaders.some(header => isNamed('authorization')(header) && !header.disabled) ? null : inheritedAuth);
    const { authentication, headers } = this.importAuthentication(auth, originalHeaders);
    const givenType = headers.find(header => isNamed('content-type')(header) && !header.disabled)?.value;
    const contentType = givenType ?? this.contentTypeOf(request.body);
    if (givenType === undefined && contentType) {
      headers.push({ key: 'Content-Type', value: contentType } as Header);
    }

    let parameters = [] as Parameter[];

    if (typeof request.url === 'object' && request.url.query) {
      parameters = this.importParameters(request.url?.query);
    }
    const url = this.importUrl(request.url);
    const segmentParams = typeof request.url === 'object' ? this.importPathVariables(url, request.url.variable) : undefined;
    // Postman's test scripts run on the response, as after-response scripts do
    const preRequestScript = withInheritedScripts(inheritedScripts.prerequest, this.scriptFor(event, 'prerequest'));
    const afterResponseScript = withInheritedScripts(inheritedScripts.test, this.scriptFor(event, 'test'));
    return {
      parentId,
      _id: `__REQ_${requestCount++}__`,
      _type: 'request',
      name,
      description: this.withScripts(name, request.description, event),
      ...(preRequestScript ? { preRequestScript } : {}),
      ...(afterResponseScript ? { afterResponseScript } : {}),
      url,
      ...(segmentParams ? { segmentParams } : {}),
      parameters: parameters,
      method: request.method || 'GET',
      headers: headers.map(({ key, value, disabled, description }) => ({
        name: key,
        value,
        ...(typeof disabled !== 'undefined' ? { disabled } : {}),
        ...(typeof description !== 'undefined' ? { description } : {}),
      })),
      body: this.importBody(request.body, contentType),
      authentication,
      ...this.importSettings(item),
    };
  };

  importParameters = (parameters: QueryParam[]): Parameter[] => {
    if (!parameters || parameters?.length === 0) {
      return [];
    }
    return parameters.map(({ key, value, disabled }) => ({
      name: key,
      value,
      disabled: disabled || false,
    }) as Parameter);
  };

  // A value for each of the URL's :name segments, as the editor has them
  // (request-segment-editor.tsx)
  importPathVariables = (url: string, variables?: { key?: string | null; value?: unknown }[]) => {
    if (!variables?.length) {
      return undefined;
    }
    const names = [...url.matchAll(/\:([\w_-]*?)(?=($|[^[\w_-]))/g)]
      .map(match => match[1])
      .filter(name => name !== '' && Number.isNaN(parseInt(name)));
    return names.map((name, index) => {
      const value = variables.find(({ key }) => key === name)?.value;
      return {
        name,
        value: value === undefined || value === null ? '' : String(value),
        disabled: false,
        id: `pair_ending${index}`,
      };
    });
  };

  // Scripts Insomnium doesn't run as written are kept as text in the
  // description: disabled ones, ones for other events, and a collection's or
  // folder's (copied into each request under it, which runs them). A
  // description is a string or { content }.
  withScripts = (name: unknown, description: unknown, events?: Event[], copied = false) => {
    const content = typeof description === 'string' ? description : (description as { content?: unknown } | null)?.content;
    const scripts = (events || []).flatMap(event => {
      const code = codeOf(event);
      const known = event.listen in SCRIPT_NAMES;
      if (!code || (known && !event.disabled && !copied)) {
        return [];
      }
      if (!known || event.disabled) {
        const kind = SCRIPT_NAMES[event.listen] || 'script';
        this.leaveOut(kind[0].toUpperCase() + kind.slice(1), name, event.disabled ? `${TURNED_OFF}: it's kept as text in the description` : KEPT_AS_TEXT);
      }
      const title = `Postman ${SCRIPT_NAMES[event.listen] || `${event.listen} script`}${event.disabled ? ' (disabled)' : ''}`;
      return [scriptAsText(title, known && !event.disabled ? 'copied into each request under this folder, which runs it' : 'not run by Insomnium', code)];
    });
    return [typeof content === 'string' ? content : '', ...scripts].filter(Boolean).join('\n\n');
  };

  importFolderItem = ({ name, description, event }: Folder, parentId: string) => {
    return {
      parentId,
      _id: `__GRP_${requestGroupCount++}__`,
      _type: 'request_group',
      name,
      description: this.withScripts(name, description, event, true),
    };
  };

  importCollection = (): ImportRequest[] => {
    const {
      item,
      info: { name, description },
      variable,
      auth,
      event,
    } = this.collection;

    const postmanVariable = this.importVariable(variable || []);
    const collectionFolder: ImportRequest = {
      parentId: '__WORKSPACE_ID__',
      _id: `__GRP_${requestGroupCount++}__`,
      _type: 'request_group',
      name,
      description: this.withScripts(name, description, event, true),
    };
    this.leaveOutAuth(auth, name);

    if (postmanVariable) {
      collectionFolder.variable = postmanVariable;
    }

    const scripts = this.inherit({ prerequest: [], test: [] }, event, `Postman collection "${name}"`);
    return [collectionFolder, ...this.importItems(item, collectionFolder._id, auth, scripts)];
  };

  importUrl = (url?: Url | string) => {
    if (!url) {
      return '';
    }

    // remove ? and everything after it if there are QueryParams strictly defined
    if (typeof url === 'object' && url.query && url.raw?.includes('?')) {
      return url.raw?.slice(0, url.raw.indexOf('?')) || '';
    }

    if (typeof url === 'object' && url.raw) {
      return url.raw;
    }

    if (typeof url === 'string') {
      return url;
    }
    // only its parts
    const joined = (parts: unknown, separator: string) => Array.isArray(parts)
      ? parts.map(part => typeof part === 'string' ? part : part?.value ?? '').join(separator)
      : typeof parts === 'string' ? parts : '';
    const host = joined(url.host, '.').replace(/\/$/, '');
    const path = joined(url.path, '/').replace(/^\//, '');
    return host ? `${url.protocol ? `${url.protocol.replace(/:?(\/\/)?$/, '')}://` : ''}${host}${url.port ? `:${url.port}` : ''}${path ? `/${path}` : ''}` : '';
  };

  // the Content-Type Postman sends a body with, when the request has none of its own
  contentTypeOf = (body: Body) => {
    switch (body?.mode) {
      case 'raw':
        return body.raw ? RAW_CONTENT_TYPES[(body as { options?: { raw?: { language?: string } } }).options?.raw?.language || ''] : undefined;
      case 'urlencoded':
        return 'application/x-www-form-urlencoded';
      case 'graphql':
        return 'application/json';
      default:
        return undefined;
    }
  };

  importBody = (body: Body, contentType? : string): ImportRequest['body'] => {
    if (!body) {
      return {};
    }

    switch (body.mode) {
      case 'raw':
        return this.importBodyRaw(body.raw, contentType);

      case 'urlencoded':
        return this.importBodyFormUrlEncoded(body.urlencoded);

      case 'formdata':
        // TODO: Handle this as properly as multipart/form-data
        return this.importBodyFormdata(body.formdata);

      case 'graphql':
        return this.importBodyGraphQL(body.graphql);

      case 'file': {
        const file = body.file as { src?: string | null } | string | undefined;
        return { mimeType: 'application/octet-stream', fileName: (typeof file === 'string' ? file : file?.src) || '' };
      }

      default:
        return {};
    }
  };

  importBodyFormdata = (formdata?: FormParameter[]) => {
    const params = formdata?.flatMap((param): Parameter[] => {
      const { key, value, type, src } = param;
      const item: Parameter = {
        type,
        name: key,
        disabled: isOff(param),
      };
      if (type !== 'file') {
        return [{ ...item, value: value as string }];
      }
      // several files under the one name are a part each
      const files = Array.isArray(src) && src.length ? src as string[] : [Array.isArray(src) ? '' : src as string];
      return files.map(fileName => ({ ...item, fileName }));
    });

    return {
      params,
      mimeType: 'multipart/form-data',
    };
  };

  importBodyFormUrlEncoded = (
    urlEncoded?: UrlEncodedParameter[],
  ): ImportRequest['body'] => {
    const params = urlEncoded?.map((param): Parameter => ({
      value: param.value,
      name: param.key,
      disabled: isOff(param),
    }));

    return {
      params,
      mimeType: 'application/x-www-form-urlencoded',
    };
  };

  importBodyRaw = (raw?: string, mimeType = '') => {
    if (raw === '') {
      return {};
    }

    return {
      mimeType,
      text: raw,
    };
  };

  importBodyGraphQL = (graphql?: Record<string, unknown>) => {
    if (!graphql) {
      return {};
    }

    // Postman keeps the variables as JSON text, and sends what it says
    const { variables, ...rest } = graphql;
    let sent = variables;
    if (typeof variables === 'string') {
      try {
        sent = variables.trim() ? JSON.parse(variables) : undefined;
      } catch {
        // not JSON until it's rendered: kept as it is
      }
    }
    return {
      mimeType: 'application/graphql',
      text: JSON.stringify({ ...rest, ...(sent === undefined ? {} : { variables: sent }) }),
    };
  };

  importAuthentication = (authentication?: Authetication | null, originalHeaders: Header[] = []) => {
    // (one that's off is only a header, kept as it is)
    const isAuthorizationHeader = (header: Header) => isNamed('authorization')(header) && !header.disabled;
    const authorizationHeader = originalHeaders.find(isAuthorizationHeader)?.value;

    // It is a business logic decision to remove the "Authorization" header.
    // If you think about it, this makes sense because if you've used Insomnium to fill out an Authorization form (e.g. Basic Auth), you wouldn't then also want the header to be added separately.
    // If users want to manually set up these headers they still absolutely can, of course, but we try to keep things simple and help users out.
    const headers = originalHeaders.filter(h => !isAuthorizationHeader(h));

    if (!authentication) {
      if (authorizationHeader) {
        const scheme = authorizationHeader.substring(0, authorizationHeader.indexOf(' '));
        // (Basic with a variable has no user name and password to read)
        switch (scheme === 'Basic' && authorizationHeader.includes('{{') ? '' : scheme) {

          case 'Bearer': // will work for OAuth2 as well
            return {
              authentication: this.importBearerAuthenticationFromHeader(authorizationHeader),
              headers,
            };

          case 'Basic':
            return {
              authentication: this.importBasicAuthenticationFromHeader(authorizationHeader),
              headers,
            };

          case 'AWS4-HMAC-SHA256':
            return this.importАwsv4AuthenticationFromHeader(authorizationHeader, headers);

          case 'Digest':
            return {
              authentication: this.importDigestAuthenticationFromHeader(authorizationHeader),
              headers,
            };

          case 'OAuth':
            return {
              authentication: this.importOauth1AuthenticationFromHeader(authorizationHeader),
              headers,
            };

          // a scheme of its own, or a variable: sent as it is
          default:
            return {
              authentication: {},
              headers: originalHeaders,
            };
        }
      }
      return {
        authentication: {},
        headers,
      };
    }

    // jwt is newer than the collection schema's types
    switch (authentication.type as string) {
      case 'awsv4':
        return {
          authentication: this.importAwsV4Authentication(authentication),
          headers,
        };

      case 'basic':
        return {
          authentication: this.importBasicAuthentication(authentication),
          headers,
        };

      case 'bearer':
        return {
          authentication: this.importBearerTokenAuthentication(authentication),
          headers,
        };

      case 'digest':
        return {
          authentication: this.importDigestAuthentication(authentication),
          headers,
        };

      case 'oauth1':
        return {
          authentication: this.importOauth1Authentication(authentication),
          headers,
        };

      case 'oauth2':
        return {
          authentication: this.importOauth2Authentication(authentication),
          headers,
        };

      case 'apikey':
        return {
          authentication: this.importApiKeyAuthentication(authentication),
          headers,
        };

      case 'jwt':
        return {
          authentication: this.importJwtAuthentication(authentication),
          headers,
        };

      case 'hawk':
        return {
          authentication: this.importHawkAuthentication(authentication) ?? {},
          headers,
        };

      case 'ntlm':
        return {
          authentication: this.importNtlmAuthentication(authentication) ?? {},
          headers,
        };

      case 'edgegrid':
        return {
          authentication: this.importEdgeGridAuthentication(authentication),
          headers,
        };

      default:
        return {
          authentication: {},
          headers: originalHeaders,
        };
    }
  };

  importAwsV4Authentication = (auth: Authetication) => {
    if (!auth.awsv4) {
      return {};
    }

    const item = {
      type: 'iam',
      disabled: false,
      accessKeyId: 'aws-access-key',
      region: 'aws-region',
      secretAccessKey: 'aws-secret-key',
      service: 'aws-service-name',
      sessionToken: 'aws-session-token',
    };

    const { schema } = this.collection.info;
    if (schema === POSTMAN_SCHEMA_V2_0) {
      const awsv4 = auth.awsv4 as V200Auth['awsv4'];
      item.accessKeyId = awsv4?.accessKey as string;
      item.region = awsv4?.region as string;
      item.secretAccessKey = awsv4?.secretKey as string;
      item.service = awsv4?.service as string;
      item.sessionToken = awsv4?.sessionToken as string;
    }

    if (schema === POSTMAN_SCHEMA_V2_1) {
      const awsv4 = auth.awsv4 as V210Auth['awsv4'];
      item.accessKeyId = this.findValueByKey(awsv4, 'accessKey');
      item.region = this.findValueByKey(awsv4, 'region');
      item.secretAccessKey = this.findValueByKey(awsv4, 'secretKey');
      item.service = this.findValueByKey(awsv4, 'service');
      item.sessionToken = this.findValueByKey(awsv4, 'sessionToken');
    }

    return item;
  };

  /**
   * example of AWS header:
   * @example AWS4-HMAC-SHA256 Credential=<accessKeyId>/20220110/<region>/<service>/aws4_request, SignedHeaders=accept;content-type;host;x-amz-date;x-amz-security-token, Signature=ed270ed6ad1cad3513f6edad9692e4496e321e44954c70a86504eea5e0ef1ff5
   */
  importАwsv4AuthenticationFromHeader = (authHeader: string, headers: Header[]) => {
    if (!authHeader) {
      return {
        authentication: {},
        headers,
      };
    }
    const isAMZSecurityTokenHeader = ({ key }: Header) => key === 'X-Amz-Security-Token';
    const sessionToken = headers?.find(isAMZSecurityTokenHeader)?.value;
    const credentials = RegExp(/(?<=Credential=).*/).exec(authHeader)?.[0].split('/');

    return {
      authentication: {
        type: 'iam',
        disabled: false,
        accessKeyId: credentials?.[0],
        region: credentials?.[2],
        secretAccessKey: '',
        service: credentials?.[3],
        ...(sessionToken ? { sessionToken } : {}),
      },
      headers: headers.filter(h => !isAMZSecurityTokenHeader(h)),
    };
  };

  importBasicAuthentication = (auth: Authetication) => {
    if (!auth.basic) {
      return {};
    }

    const item = {
      type: 'basic',
      disabled: false,
      username: '',
      password: '',
    };
    const { schema } = this.collection.info;

    if (schema === POSTMAN_SCHEMA_V2_0) {
      const basic = auth.basic as V200Auth['basic'];
      item.username = basic?.username as string;
      item.password = basic?.password as string;
    }

    if (schema === POSTMAN_SCHEMA_V2_1) {
      const basic = auth.basic as V210Auth['basic'];
      item.username = this.findValueByKey(basic, 'username');
      item.password = this.findValueByKey(basic, 'password');
    }

    return item;
  };

  importBasicAuthenticationFromHeader = (authHeader: string) => {
    if (!authHeader) {
      return {};
    }

    const authStringIndex = authHeader.trim().replace(/\s+/g, ' ').indexOf(' ');
    const hasEncodedAuthString = authStringIndex !== -1;
    const encodedAuthString = hasEncodedAuthString ? authHeader.substring(authStringIndex + 1) : '';
    const authString = Buffer.from(encodedAuthString, 'base64').toString();
    const item = {
      type: 'basic',
      disabled: false,
      username: RegExp(/.+?(?=\:)/).exec(authString)?.[0],
      password: RegExp(/(?<=\:).*/).exec(authString)?.[0],
    };

    return item;
  };

  importBearerTokenAuthentication = (auth: Authetication) => {
    if (!auth.bearer) {
      return {};
    }

    const item = {
      type: 'bearer',
      disabled: false,
      token: '',
      prefix: '',
    };
    const { schema } = this.collection.info;

    if (schema === POSTMAN_SCHEMA_V2_0) {
      item.token = (auth.bearer as V200Auth['bearer'])?.token as string;
    }

    if (schema === POSTMAN_SCHEMA_V2_1) {
      item.token = this.findValueByKey(
        auth.bearer as V210Auth['bearer'],
        'token',
      );
    }

    return item;
  };

  importBearerAuthenticationFromHeader = (authHeader: string) => {
    if (!authHeader) {
      return {};
    }
    const authHeader2 = authHeader.replace(/\s+/, ' ');
    const tokenIndex = authHeader.indexOf(' ');
    return {
      type: 'bearer',
      disabled: false,
      token: tokenIndex + 1 ? authHeader2.substring(tokenIndex + 1) : '',
      prefix: '',
    };
  };

  importDigestAuthentication = (auth: Authetication) => {
    if (!auth.digest) {
      return {};
    }

    const item = {
      type: 'digest',
      disabled: false,
      username: '',
      password: '',
    };

    const { schema } = this.collection.info;

    if (schema === POSTMAN_SCHEMA_V2_0) {
      const digest = auth.digest as V200Auth['digest'];
      item.username = digest?.username as string;
      item.password = digest?.password as string;
    }

    if (schema === POSTMAN_SCHEMA_V2_1) {
      const digest = auth.digest as V210Auth1[];
      item.username = this.findValueByKey<V210Auth1>(digest, 'username');
      item.password = this.findValueByKey<V210Auth1>(digest, 'password');
    }

    return item;
  };

  // example: Digest username="Username", realm="Realm", nonce="Nonce", uri="//api/v1/report?start_date_min=2019-01-01T00%3A00%3A00%2B00%3A00&start_date_max=2019-01-01T23%3A59%3A59%2B00%3A00&projects[]=%2Fprojects%2F1&include_child_projects=1&search_query=meeting&columns[]=project&include_project_data=1&sort[]=-duration", algorithm="MD5", response="f3f762321e158aefe103529eda4ddb7c", opaque="Opaque"
  importDigestAuthenticationFromHeader = (authHeader: string) => {
    const item = {
      type: 'digest',
      disabled: false,
      username: RegExp(/(?<=username=")(.*?)(?=")/).exec(authHeader)?.[0],
      password: '',
    };

    return item;
  };

  importOauth1Authentication = (auth: Authetication) => {
    if (!auth.oauth1) {
      return {};
    }

    const item = {
      type: 'oauth1',
      disabled: false,
      callback: '',
      consumerKey: '',
      consumerSecret: '',
      nonce: '',
      privateKey: '',
      realm: '',
      signatureMethod: '',
      timestamp: '',
      tokenKey: '',
      tokenSecret: '',
      verifier: '',
      version: '',
    };

    const { schema } = this.collection.info;
    if (schema === POSTMAN_SCHEMA_V2_0) {
      const oauth1 = auth.oauth1 as V200Auth['oauth1'];
      item.consumerKey = oauth1?.consumerKey as string;
      item.consumerSecret = oauth1?.consumerSecret as string;
      item.nonce = oauth1?.nonce as string;
      item.realm = oauth1?.realm as string;
      item.signatureMethod = oauth1?.signatureMethod as string;
      item.timestamp = oauth1?.timestamp as string;
      item.tokenKey = oauth1?.token as string;
      item.tokenSecret = oauth1?.tokenSecret as string;
      item.version = oauth1?.version as string;
      item.callback = (oauth1?.callback ?? '') as string;
      item.privateKey = (oauth1?.privateKey ?? '') as string;
      item.verifier = (oauth1?.verifier ?? '') as string;
    }

    if (schema === POSTMAN_SCHEMA_V2_1) {
      const oauth1 = auth.oauth1 as V210Auth['oauth1'];
      item.consumerKey = this.findValueByKey(oauth1, 'consumerKey');
      item.consumerSecret = this.findValueByKey(oauth1, 'consumerSecret');
      item.nonce = this.findValueByKey(oauth1, 'nonce');
      item.realm = this.findValueByKey(oauth1, 'realm');
      item.signatureMethod = this.findValueByKey(oauth1, 'signatureMethod');
      item.timestamp = this.findValueByKey(oauth1, 'timestamp');
      item.tokenKey = this.findValueByKey(oauth1, 'token');
      item.tokenSecret = this.findValueByKey(oauth1, 'tokenSecret');
      item.version = this.findValueByKey(oauth1, 'version');
      item.callback = this.findValueByKey(oauth1, 'callback');
      item.privateKey = this.findValueByKey(oauth1, 'privateKey');
      item.verifier = this.findValueByKey(oauth1, 'verifier');
    }

    return item;
  };

  // Example: OAuth realm="Realm",oauth_consumer_key="Consumer%20Key",oauth_token="Access%20Token",oauth_signature_method="HMAC-SHA1",oauth_timestamp="Timestamp",oauth_nonce="Nonce",oauth_version="Version",oauth_callback="Callback%20URL",oauth_verifier="Verifier",oauth_signature="TwJvZVasVWTL6X%2Bz3lmuiyvaX2Q%3D"
  importOauth1AuthenticationFromHeader = (authHeader: string) => {

    const item = {
      type: 'oauth1',
      disabled: false,
      callback: RegExp(/(?<=oauth_callback=")(.*?)(?=")/).exec(authHeader)?.[0],
      consumerKey: RegExp(/(?<=oauth_consumer_key=")(.*?)(?=")/).exec(authHeader)?.[0],
      consumerSecret: '',
      nonce: RegExp(/(?<=oauth_nonce=")(.*?)(?=")/).exec(authHeader)?.[0],
      privateKey: '',
      realm: RegExp(/(?<=realm=")(.*?)(?=")/).exec(authHeader)?.[0],
      signatureMethod: RegExp(/(?<=oauth_signature_method=")(.*?)(?=")/).exec(authHeader)?.[0],
      timestamp: RegExp(/(?<=oauth_timestamp=")(.*?)(?=")/).exec(authHeader)?.[0],
      tokenKey: RegExp(/(?<=oauth_token=")(.*?)(?=")/).exec(authHeader)?.[0],
      tokenSecret: '',
      verifier: RegExp(/(?<=oauth_verifier=")(.*?)(?=")/).exec(authHeader)?.[0],
      version: RegExp(/(?<=oauth_version=")(.*?)(?=")/).exec(authHeader)?.[0],
    };

    return item;

  };

  importApiKeyAuthentication = (auth: Authetication) => {
    if (!auth.apikey) {
      return {};
    }
    const apikey = auth.apikey as V210Auth['apikey'];
    return {
      type: 'apikey',
      key: this.findValueByKey(apikey, 'key'),
      value: this.findValueByKey(apikey, 'value'),
      addTo: this.findValueByKey(apikey, 'in')  === 'query' ? 'queryParams' : 'header',
      disabled: false,
    };
  };
  // a key's value, whatever its type (findValueByKey keeps only strings)
  // (v2.0 has an object of them, v2.1 a list of pairs)
  anyValueByKey = (pairs: unknown, key: string): unknown => Array.isArray(pairs)
    ? pairs.find(pair => pair && pair.key === key)?.value
    : (pairs as Record<string, unknown> | undefined)?.[key];

  importJwtAuthentication = (auth: Authetication) => {
    const jwt = (auth as { jwt?: unknown }).jwt;
    if (!jwt) {
      return {};
    }
    const text = (key: string) => {
      const value = this.anyValueByKey(jwt, key);
      return value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    };
    return {
      type: 'jwt',
      disabled: false,
      algorithm: text('algorithm') || 'HS256',
      secret: text('secret'),
      secretBase64: this.anyValueByKey(jwt, 'isSecretBase64Encoded') === true || text('isSecretBase64Encoded') === 'true',
      privateKey: text('privateKey'),
      payload: text('payload') || '{}',
      header: text('header') === '{}' ? '' : text('header'),
      expiresIn: '',
      addTo: text('addTokenTo') === 'queryParam' ? 'queryParams' : 'header',
      prefix: text('headerPrefix') || 'Bearer',
      queryParamKey: text('queryParamKey') || 'token',
    };
  };

  // null when it has something the app's Hawk hasn't
  importHawkAuthentication = (auth?: Authetication | null) => {
    if (!auth?.hawk) {
      return {};
    }
    const text = (key: string) => String(this.anyValueByKey(auth.hawk, key) ?? '');
    const algorithm = text('algorithm') || 'sha256';
    if (!['sha1', 'sha256'].includes(algorithm) || ['user', 'nonce', 'timestamp', 'app', 'delegation'].some(text)) {
      return null;
    }
    return {
      type: 'hawk',
      disabled: false,
      id: text('authId'),
      key: text('authKey'),
      algorithm,
      ext: text('extraData'),
      validatePayload: text('includePayloadHash') === 'true',
    };
  };

  // null when it names a workstation, which the app's NTLM can't
  importNtlmAuthentication = (auth?: Authetication | null) => {
    if (!auth?.ntlm) {
      return {};
    }
    const text = (key: string) => String(this.anyValueByKey(auth.ntlm, key) ?? '');
    if (text('workstation')) {
      return null;
    }
    const domain = text('domain');
    return {
      type: 'ntlm',
      disabled: false,
      username: domain ? `${domain}\\${text('username')}` : text('username'),
      password: text('password'),
    };
  };

  importEdgeGridAuthentication = (auth: Authetication) => {
    const edgegrid = (auth as { edgegrid?: unknown }).edgegrid;
    if (!edgegrid) {
      return {};
    }
    const text = (key: string) => {
      const value = this.anyValueByKey(edgegrid, key);
      return value === undefined || value === null ? '' : String(value);
    };
    return {
      type: 'edgegrid',
      disabled: false,
      clientToken: text('clientToken'),
      clientSecret: text('clientSecret'),
      accessToken: text('accessToken'),
      headersToSign: text('headersToSign'),
      maxBody: text('maxBody') || '131072',
    };
  };

  // The parameters an OAuth 2 sign-in sends beside its own: those the app has a
  // field for, where it sends them for the grant, and the names of the rest
  oauth2Parameters = ({ oauth2 }: Authetication) => {
    const grantType = mapGrantTypeToInsomniaGrantType(this.findValueByKey(oauth2 as V210Auth['oauth2'], 'grant_type'));
    const hasSignIn = grantType === 'authorization_code' || grantType === 'implicit';
    const fields = grantType === 'authorization_code' || grantType === 'client_credentials' ? ['audience', 'resource'] : ['audience'];
    const imported: Record<string, string> = {};
    const others = new Set<unknown>();
    const lists = [
      ...(hasSignIn ? ['authRequestParams'] : []),
      ...(grantType === 'implicit' ? [] : ['tokenRequestParams', 'refreshRequestParams']),
    ];
    for (const list of lists) {
      const parameters = this.anyValueByKey(oauth2, list);
      for (const parameter of Array.isArray(parameters) ? parameters : []) {
        if (!parameter?.key || parameter.enabled === false) {
          continue;
        }
        const { key, value, send_as: sendAs } = parameter;
        const isField = fields.includes(key) && typeof value === 'string' && list !== 'refreshRequestParams' && !/header/i.test(String(sendAs));
        if (isField && (imported[key] ?? value) === value) {
          imported[key] = value;
        } else {
          others.add(key);
        }
      }
    }
    return { imported, others: [...others] };
  };

  importOauth2Authentication = (auth: Authetication) => {
    if (!auth.oauth2) {
      return {};
    }
    const { schema } = this.collection.info;
    // Workaround for https://github.com/Kong/insomnia/issues/4437
    // Note: We only support importing OAuth2 configuration from Postman v2.1
    if (schema === POSTMAN_SCHEMA_V2_1) {
      const oauth2 = auth.oauth2 as V210Auth['oauth2'];
      const grantTypeField = this.findValueByKey(oauth2, 'grant_type');
      const grantType = mapGrantTypeToInsomniaGrantType(grantTypeField);

      return {
        type: 'oauth2',
        disabled: false,
        pkceMethod: this.findValueByKey(oauth2, 'challengeAlgorithm'),
        state: this.findValueByKey(oauth2, 'state'),
        scope: this.findValueByKey(oauth2, 'scope'),
        tokenPrefix: this.findValueByKey(oauth2, 'headerPrefix'),
        // (addTokenTo is where the token goes; exports without the other had only that)
        credentialsInBody: this.findValueByKey(oauth2, 'client_authentication')
          ? this.findValueByKey(oauth2, 'client_authentication') === 'body'
          : this.findValueByKey(oauth2, 'addTokenTo') !== 'header',
        accessTokenUrl: this.findValueByKey(oauth2, 'accessTokenUrl'),
        authorizationUrl: this.findValueByKey(oauth2, 'authUrl'),
        grantType,
        password: this.findValueByKey(oauth2, 'password'),
        username: this.findValueByKey(oauth2, 'username'),
        usePkce: grantTypeField === 'authorization_code_with_pkce' ? true : undefined,
        clientId: this.findValueByKey(oauth2, 'clientId'),
        clientSecret: this.findValueByKey(oauth2, 'clientSecret'),
        redirectUrl: this.findValueByKey(oauth2, 'redirect_uri'),
        ...this.oauth2Parameters(auth).imported,
      };
    }
    const item = {
      type: 'oauth2',
      disabled: true,
      accessTokenUrl: '',
      authorizationUrl: '',
      grantType: 'authorization_code',
      password: '',
      username: '',
    };
    return item;
  };

  findValueByKey = <T extends { key: string; value?: unknown }>(
    array?: T[],
    key?: keyof T,
  ) => {
    const value = this.anyValueByKey(array, key as string);
    return typeof value === 'string' ? value : '';
  };
}

export const convert: Converter = (rawData, report) => {
  requestCount = 1;
  requestGroupCount = 1;
  exampleCount = 1;

  try {
    const collection = JSON.parse(rawData) as PostmanCollection;

    if (
      collection.info.schema === POSTMAN_SCHEMA_V2_0 ||
      collection.info.schema === POSTMAN_SCHEMA_V2_1
    ) {
      return quoteVariableNames(translateDynamicVariables(withTagsAsText(new ImportPostman(collection, reporter(report)).importCollection())));
    }
  } catch (error) {
    // Nothing
  }

  return null;
};
