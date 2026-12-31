import { camelCase } from 'change-case';
import crypto from 'crypto';
import type { OpenAPIV3 } from 'openapi-types';
import { parse as urlParse } from 'url';
import YAML from 'yaml';

import type { Authentication, Converter, Header, ImportRequest, Parameter } from '../entities';
import { reporter } from '../left-out';
import { asLiteralDocument, exampleOfSchema, exampleText, givenValue, isObject, isSpecExtension, leaveOutOfSpec, parametersOf, pathWithParamsAsVariables, propertiesOf, resolveRef, typeOf } from '../openapi-shared';
import { unthrowableParseJson } from '../utils';

export const id = 'openapi3';
export const name = 'OpenAPI 3.0';
export const description = 'Importer for OpenAPI 3.0 specification (json/yaml)';

function isPlainObject(value: any) {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return (prototype === null || prototype === Object.prototype || Object.getPrototypeOf(prototype) === null) && !(Symbol.toStringTag in value) && !(Symbol.iterator in value);
}


const SUPPORTED_OPENAPI_VERSION = /^3\.\d+\.\d+$/;

// 3.x.x
const MIMETYPE_JSON = 'application/json';
const MIMETYPE_LITERALLY_ANYTHING = '*/*';
const SUPPORTED_MIME_TYPES = [MIMETYPE_JSON, MIMETYPE_LITERALLY_ANYTHING];
const FORM_MIME_TYPES = ['application/x-www-form-urlencoded', 'multipart/form-data'];
const WORKSPACE_ID = '__WORKSPACE_ID__';
const SECURITY_TYPE = {
  HTTP: 'http',
  API_KEY: 'apiKey',
  OAUTH: 'oauth2',
  OPEN_ID: 'openIdConnect',
};
const HTTP_AUTH_SCHEME = {
  BASIC: 'basic',
  BEARER: 'bearer',
};
const OAUTH_FLOWS = {
  AUTHORIZATION_CODE: 'authorizationCode',
  CLIENT_CREDENTIALS: 'clientCredentials',
  IMPLICIT: 'implicit',
  PASSWORD: 'password',
} as const;
const SUPPORTED_SECURITY_TYPES = [
  SECURITY_TYPE.HTTP,
  SECURITY_TYPE.API_KEY,
  SECURITY_TYPE.OAUTH,
];
const SUPPORTED_HTTP_AUTH_SCHEMES = [
  HTTP_AUTH_SCHEME.BASIC,
  HTTP_AUTH_SCHEME.BEARER,
];
let requestCounts: Record<string, number> = {};

const EXAMPLE_SERVER = 'http://example.com/';

/**
 * A server's URL with its host, or nothing for one relative to where the
 * specification is served
 */
const withHost = (url: string) => {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return url;
  }
  if (url.startsWith('//')) {
    return `http:${url}`;
  }
  // (a host without its scheme: api.example.com/v1, localhost:3000)
  return /^(localhost|\d+(\.\d+){3}|([\w-]+\.)+[a-z]{2,})(:\d+)?(\/|$)/i.test(url) ? `http://${url}` : undefined;
};

/**
 * Gets a server's URL, its variables resolved. One relative to where the
 * specification is served, which isn't known here, goes on the example server
 */
const getServerUrl = (server?: OpenAPIV3.ServerObject) => {
  const url = server?.url ? resolveVariables(server) : EXAMPLE_SERVER;
  return urlParse(withHost(url) ?? `${EXAMPLE_SERVER}${url.replace(/^(\.{0,2}\/)+/, '')}`);
};

/**
 * Where an operation is sent: to the environment's server, or to the one that
 * it or its path has instead
 */
const baseUrlOf = (server: OpenAPIV3.ServerObject | undefined, document: OpenAPIV3.Document) => {
  const url = server?.url && server.url !== document.servers?.[0]?.url ? resolveVariables(server) : '';
  if (!url) {
    return '{{ _.base_url }}';
  }
  const { protocol, host, pathname } = getServerUrl(server);
  // (a relative one is on the environment's host)
  return `${withHost(url) ? `${protocol}//${host}` : '{{ _.scheme }}://{{ _.host }}'}${(pathname || '').replace(/\/$/, '')}`;
};

/**
 * Resolve the variables of a server url: to their defaults, or else their
 * first allowed value, or else their names, to fill in
 */
const resolveVariables = ({ url, variables }: OpenAPIV3.ServerObject) =>
  url.replace(/{([^}]+)}/g, (_match, name: string) => String(variables?.[name]?.default ?? variables?.[name]?.enum?.[0] ?? name));

/**
 * Parse string data into openapi 3 object (https://github.com/OAI/OpenAPI-Specification/blob/master/versions/3.0.0.md#oasObject)
 */
const parseDocument = (rawData: string): OpenAPIV3.Document | null => {
  try {
    return (unthrowableParseJson(rawData) ||
      YAML.parse(rawData)) as OpenAPIV3.Document;
  } catch (err) {
    return null;
  }
};

/**
 * The document's security schemes, by name
 */
const securitySchemesOf = (document: OpenAPIV3.Document) =>
  Object.fromEntries(Object.entries(document.components?.securitySchemes || {})
    .map(([name, scheme]) => [name, resolveRef(scheme, document)])
    .filter(([, scheme]) => isObject(scheme))) as unknown as OpenAPIV3.SecuritySchemeObject;

/**
 * Create env definitions based on openapi document.
 */
const parseEnvs = (baseEnv: ImportRequest, document?: OpenAPIV3.Document | null) => {
  if (!document) {
    return [];
  }

  const servers: OpenAPIV3.ServerObject[] = document.servers?.length ? document.servers : [{ url: EXAMPLE_SERVER }];

  const securityVariables = getSecurityEnvVariables(securitySchemesOf(document));

  return servers
    .filter((server, index) => servers.findIndex(({ url }) => url === server.url) === index)
    .map(server => {
      const currentServerUrl = getServerUrl(server);
      const protocol = currentServerUrl.protocol || '';

      // Base path is pulled out of the URL, and the trailing slash is removed
      const basePath = (currentServerUrl.pathname || '').replace(/\/$/, '');

      const hash = crypto
        .createHash('sha1')
        .update(server.url)
        .digest('hex')
        .slice(0, 8);
      const openapiEnv: ImportRequest = {
        _type: 'environment',
        _id: `env___BASE_ENVIRONMENT_ID___sub__${hash}`,
        parentId: baseEnv._id,
        name: `OpenAPI env ${currentServerUrl.host}`,
        data: {
          // note: `URL.protocol` returns with trailing `:` (i.e. "https:")
          scheme: protocol.replace(/:$/, '') || 'http',
          base_path: basePath,
          host: currentServerUrl.host || '',
          ...securityVariables,
        },
      };

      return openapiEnv;
    }) || [];
};

/**
 * Create request definitions based on openapi document.
 */
const parseEndpoints = (document?: OpenAPIV3.Document | null) => {
  if (!document) {
    return [];
  }

  const rootSecurity = document.security;
  const securitySchemes = securitySchemesOf(document);
  const defaultParent = WORKSPACE_ID;

  const endpointsSchemas: ({
    path: string;
    method: string;
    tags?: string[];
  } & OpenAPIV3.SchemaObject)[] = Object.keys(document.paths || {})
    .filter(path => !isSpecExtension(path))
    .map(path => {
      const pathItem = document.paths[path];
      const schemasPerMethod: OpenAPIV3.PathItemObject | undefined = resolveRef(pathItem, document) ?? pathItem;

      if (!schemasPerMethod) {
        return [];
      }

      const methods = Object.entries(schemasPerMethod)
        // Only keep entries that are plain objects and not spec extensions
        .filter(([key, value]) => isPlainObject(value) && !isSpecExtension(key));

      return methods.map(([method]) => ({
        ...((schemasPerMethod as Record<string, OpenAPIV3.SchemaObject>)[method]),
        parameters: parametersOf(schemasPerMethod, (schemasPerMethod as Record<string, OpenAPIV3.OperationObject>)[method], document),
        // (its own, over its path's)
        servers: [(schemasPerMethod as Record<string, OpenAPIV3.OperationObject>)[method].servers, schemasPerMethod.servers].find(servers => servers?.length),
        path,
        method,
      }));
    })
    .flat();

  // a folder for each tag, those that only the operations name after the document's
  const declaredTags: OpenAPIV3.TagObject[] = document.tags || [];
  const usedTags = new Set(endpointsSchemas.flatMap(({ tags }) => tags || []));
  const folders = [
    ...declaredTags.filter((tag, index) => declaredTags.findIndex(({ name }) => name === tag.name) === index),
    ...[...usedTags].filter(name => name && !declaredTags.some(tag => tag.name === name)).map(name => ({ name })),
  ].map(importFolderItem(defaultParent));
  const folderLookup = folders.reduce((accumulator, folder) => ({
    ...accumulator,
    ...(folder.name ? { [folder.name]: folder._id } : {}),
  }), {} as Record<OpenAPIV3.TagObject['name'], string | undefined>);

  const requests: ImportRequest[] = [];
  endpointsSchemas.forEach(endpointSchema => {
    let { tags } = endpointSchema;

    if (!tags || tags.length === 0) {
      tags = [''];
    }

    tags.forEach(tag => {
      const parentId = folderLookup[tag] || defaultParent;
      const resolvedSecurity = (endpointSchema as unknown as OpenAPIV3.Document).security || rootSecurity;
      requests.push(
        importRequest(
          endpointSchema,
          parentId,
          document,
          resolvedSecurity,
          securitySchemes,
        ),
      );
    });
  });

  return [
    ...folders,
    ...requests,
  ];
};

/**
 * Return Insomnium folder / request group
 */
const importFolderItem = (parentId: string) => (
  item: OpenAPIV3.TagObject,
): ImportRequest => {
  const hash = crypto
    .createHash('sha1')
    .update(item.name)
    .digest('hex')
    .slice(0, 8);
  return {
    parentId,
    _id: `fld___WORKSPACE_ID__${hash}`,
    _type: 'request_group',
    name: item.name || 'Folder {requestGroupCount}',
    description: item.description || '',
  };
};

/**
 * Return Insomnium request
 */
const importRequest = (
  endpointSchema: OpenAPIV3.SchemaObject & { summary?: string; path?: string; method?: string; servers?: OpenAPIV3.ServerObject[] },
  parentId: string,
  document: OpenAPIV3.Document,
  security?: OpenAPIV3.SecurityRequirementObject[],
  securitySchemes?: OpenAPIV3.SecuritySchemeObject,
): ImportRequest => {
  const name = endpointSchema.summary || endpointSchema.path;
  const id = generateUniqueRequestId(endpointSchema as OpenAPIV3.OperationObject);
  const body = prepareBody(endpointSchema as OpenAPIV3.OperationObject, document);
  const paramHeaders = prepareHeaders(endpointSchema, body, document);
  const {
    authentication,
    headers: securityHeaders,
    parameters: securityParams,
  } = parseSecurity(security, securitySchemes);
  return {
    _type: 'request',
    _id: id,
    parentId: parentId,
    name,
    ...(endpointSchema.description ? { description: endpointSchema.description } : {}),
    method: endpointSchema.method?.toUpperCase(),
    url: `${baseUrlOf(endpointSchema.servers?.[0], document)}${pathWithParamsAsVariables(endpointSchema.path)}`,
    body: body,
    headers: withCookies([...paramHeaders, ...securityHeaders], convertParameters(parametersIn('cookie', endpointSchema), document), authentication as Authentication),
    authentication: authentication as Authentication,
    parameters: [...prepareQueryParams(endpointSchema, document), ...securityParams],
  };
};

/**
 * The headers with the cookie parameters, in the Cookie header that signs in if
 * there's one. Those that aren't required are in one that's off
 */
const withCookies = (headers: Header[], cookies: Parameter[], authentication: Authentication): Header[] => {
  const signIn = headers.find(({ name }) => name.toLowerCase() === 'cookie');
  const signInNames = [authentication.addTo === 'cookie' ? authentication.key : '', ...String(signIn?.value ?? '').split('; ').map(pair => pair.split('=')[0])];
  const textOf = (isOff: boolean) => cookies
    .filter(({ name, disabled }) => disabled === isOff && !signInNames.includes(name))
    .map(({ name, value }) => `${name}=${value}`)
    .join('; ');
  const value = [signIn?.value, textOf(false)].filter(Boolean).join('; ');
  const optional = textOf(true);
  return [
    ...headers.filter(header => header !== signIn),
    ...(value ? [{ name: 'Cookie', disabled: false, value }] : []),
    ...(optional ? [{ name: 'Cookie', disabled: true, value: optional }] : []),
  ];
};

/**
 * Imports insomnia definitions of query parameters.
 */
const prepareQueryParams = (endpointSchema: OpenAPIV3.PathItemObject, document: OpenAPIV3.Document) =>
  convertParameters(parametersIn('query', endpointSchema), document);

const parametersIn = (place: string, { parameters }: OpenAPIV3.PathItemObject) =>
  (parameters as OpenAPIV3.ParameterObject[] || []).filter(parameter => parameter.in === place);

/**
 * Imports insomnia definitions of header parameters.
 */
const prepareHeaders = (endpointSchema: OpenAPIV3.PathItemObject, body: any, document: OpenAPIV3.Document) => {
  let paramHeaders = convertParameters(parametersIn('header', endpointSchema), document);

  const noContentTypeHeader = !paramHeaders?.find(
    header => header.name === 'Content-Type',
  );

  if (body && body.mimeType && noContentTypeHeader) {
    paramHeaders = [
      {
        name: 'Content-Type',
        disabled: false,
        value: body.mimeType,
      },
      ...paramHeaders,
    ];
  }
  return paramHeaders;
};

/**
 * An HTTP scheme's name, which is case-insensitive: Bearer is bearer
 */
const httpScheme = ({ scheme }: { scheme?: string }) => String(scheme || '').toLowerCase();

/**
 * Parse OpenAPI 3 securitySchemes into insomnia definitions of authentication, headers and parameters
 * @returns headers or basic|bearer http authentication details
 */
const parseSecurity = (
  security?: OpenAPIV3.SecurityRequirementObject[],
  securitySchemes?: OpenAPIV3.SecuritySchemeObject,
) => {
  if (!security || !securitySchemes) {
    return {
      authentication: {},
      headers: [],
      parameters: [],
    };
  }

  const supportedSchemes = security
    .flatMap(securityPolicy => {
      return Object.keys(securityPolicy).map((securityRequirement: string | number) => {
        return {
          // @ts-expect-error the base types do not include an index but from what I can tell, they should
          schemeDetails: securitySchemes[securityRequirement],
          securityScopes: securityPolicy[securityRequirement],
        };
      });
    })
    .filter(({ schemeDetails }) => (
      schemeDetails && SUPPORTED_SECURITY_TYPES.includes(schemeDetails.type)
    ));
  const apiKeySchemes = supportedSchemes.filter(scheme => (
    scheme.schemeDetails.type === SECURITY_TYPE.API_KEY
  ));
  const apiKeyHeaders = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'header')
    .map(scheme => {
      const variableName = camelCase(scheme.schemeDetails.name);
      return {
        name: scheme.schemeDetails.name,
        disabled: false,
        value: `{{ _.${variableName} }}`,
      };
    });
  const apiKeyCookies = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'cookie')
    .map(scheme => {
      const variableName = camelCase(scheme.schemeDetails.name);
      return `${scheme.schemeDetails.name}={{ _.${variableName} }}`;
    });
  const apiKeyCookieHeader = {
    name: 'Cookie',
    disabled: false,
    value: apiKeyCookies.join('; '),
  };
  const apiKeyParams = apiKeySchemes
    .filter(scheme => scheme.schemeDetails.in === 'query')
    .map(scheme => {
      const variableName = camelCase(scheme.schemeDetails.name);
      return {
        name: scheme.schemeDetails.name,
        disabled: false,
        value: `{{ _.${variableName} }}`,
      };
    });

  const apiKeySecuritySchemas = apiKeyHeaders.length + apiKeyCookies.length + apiKeyParams.length;

  if (apiKeyCookies.length > 0) {
    apiKeyHeaders.push(apiKeyCookieHeader);
  }

  const authentication = (() => {
    const authScheme = supportedSchemes.find(
      scheme =>
        SUPPORTED_SECURITY_TYPES.includes(scheme.schemeDetails.type) &&
        (scheme.schemeDetails.type === SECURITY_TYPE.OAUTH
          || (apiKeySecuritySchemas === 1 && scheme.schemeDetails.type === SECURITY_TYPE.API_KEY)
          || SUPPORTED_HTTP_AUTH_SCHEMES.includes(httpScheme(scheme.schemeDetails))),
    );

    if (!authScheme) {
      return {};
    }

    switch (authScheme.schemeDetails.type) {
      case SECURITY_TYPE.HTTP:
        return parseHttpAuth(
          httpScheme(authScheme.schemeDetails),
        );

      case SECURITY_TYPE.OAUTH:
        return parseOAuth2(authScheme.schemeDetails as OpenAPIV3.OAuth2SecurityScheme, authScheme.securityScopes);

      case SECURITY_TYPE.API_KEY:
        return parseApiKeyAuth(authScheme.schemeDetails as OpenAPIV3.ApiKeySecurityScheme);

      default:
        return {};
    }
  })();

  const isApiKeyAuth = authentication?.type?.toLowerCase() === SECURITY_TYPE.API_KEY.toLowerCase();
  return {
    authentication: authentication,
    headers: isApiKeyAuth ? [] : apiKeyHeaders,
    parameters: isApiKeyAuth ? [] : apiKeyParams,
  };
};

/**
 * Get Insomnium environment variables for OpenAPI securitySchemes
 *
 * @returns Insomnium environment variables containing security information
 */
const getSecurityEnvVariables = (securitySchemeObject?: OpenAPIV3.SecuritySchemeObject) => {
  if (!securitySchemeObject) {
    return {};
  }

  const securitySchemes = Object.values(securitySchemeObject);

  const apiKeyVariableNames = securitySchemes
    .filter(scheme => scheme.type === SECURITY_TYPE.API_KEY)
    .map(scheme => camelCase(scheme.name));
  const variables: Record<string, string> = {};
  Array.from(new Set(apiKeyVariableNames)).forEach(name => {
    variables[name] = name;
  });

  const hasHttpBasicScheme = securitySchemes.some(scheme => (
    scheme.type === SECURITY_TYPE.HTTP && httpScheme(scheme) === HTTP_AUTH_SCHEME.BASIC
  ));
  if (hasHttpBasicScheme) {
    variables.httpUsername = 'username';
    variables.httpPassword = 'password';
  }
  const hasHttpBearerScheme = securitySchemes.some(scheme => (
    scheme.type === SECURITY_TYPE.HTTP && httpScheme(scheme) === HTTP_AUTH_SCHEME.BEARER
  ));
  if (hasHttpBearerScheme) {
    variables.bearerToken = 'bearerToken';
  }

  const oauth2Variables = securitySchemes.reduce((accumulator, scheme) => {
    if (scheme.type === SECURITY_TYPE.OAUTH) {
      accumulator.oauth2ClientId = 'clientId';
      const flows = scheme.flows || {};

      if (
        flows.authorizationCode ||
        flows.implicit
      ) {
        accumulator.oauth2RedirectUrl = 'http://localhost/';
      }

      if (
        flows.authorizationCode ||
        flows.clientCredentials ||
        flows.password
      ) {
        accumulator.oauth2ClientSecret = 'clientSecret';
      }

      if (flows.password) {
        accumulator.oauth2Username = 'username';
        accumulator.oauth2Password = 'password';
      }
    }

    return accumulator;
  }, {});

  return {
    ...variables,
    ...oauth2Variables,
  };
};

/**
 * Imports insomnia request body definitions, including data mock (if available)
 *
 * If multiple types are available, the one for which an example can be generated will be selected first (i.e. application/json)
 */
const prepareBody = (endpointSchema: OpenAPIV3.OperationObject, document: OpenAPIV3.Document, onMissing?: (ref: unknown) => void): ImportRequest['body'] => {
  const content: OpenAPIV3.RequestBodyObject['content'] = resolveRef(endpointSchema.requestBody, document)?.content || {};

  const mimeTypes = Object.keys(content);
  const supportedMimeType = mimeTypes.find(reqMimeType => {
    return SUPPORTED_MIME_TYPES.some(supportedMimeType => {
      return reqMimeType.includes(supportedMimeType);
    });
  });

  if (supportedMimeType && supportedMimeType.includes(MIMETYPE_JSON)) {
    let isMissing = false;
    const found = exampleOfMedia(content[supportedMimeType], document, ref => {
      isMissing = true;
      onMissing?.(ref);
    });
    // (nothing's known of a body that's all in another file)
    const example = isMissing && found === null ? undefined : found;
    // (an example can be given as the JSON's text)
    const text = typeof example === 'string' && isObject(unthrowableParseJson(example)) ? example : JSON.stringify(example, null, 2);
    return {
      mimeType: MIMETYPE_JSON,
      ...(text === undefined ? {} : { text }),
    };
  }

  const [mimeType] = mimeTypes;
  if (!mimeType || mimeType === MIMETYPE_LITERALLY_ANYTHING) {
    return {};
  }
  const params = FORM_MIME_TYPES.includes(mimeType) ? formFields(content[mimeType], document, onMissing) : [];
  return {
    mimeType,
    ...(params.length ? { params } : {}),
  };
};

const exampleOfMedia = (media: OpenAPIV3.MediaTypeObject | undefined, document: OpenAPIV3.Document, onMissing?: (ref: unknown) => void) =>
  givenExample(media, document) ?? exampleOfSchema(media?.schema, { document, skipReadOnly: true, onMissing });

/**
 * The example a parameter or a body gives for itself, over its schema's
 */
const givenExample = (item: Pick<OpenAPIV3.MediaTypeObject, 'example' | 'examples'> | undefined, document: OpenAPIV3.Document) =>
  givenValue(item?.example ?? resolveRef(Object.values(item?.examples || {})[0], document)?.value, document) as any;

/**
 * A form's fields, from the properties of its schema
 */
const formFields = (media: OpenAPIV3.MediaTypeObject | undefined, document: OpenAPIV3.Document, onMissing?: (ref: unknown) => void): Parameter[] => {
  if (onMissing) {
    exampleOfSchema(media?.schema, { document, skipReadOnly: true, onMissing });
  }
  const { properties, required } = propertiesOf(media?.schema, document);
  const given = givenExample(media, document);
  const values = isObject(given) ? given : {};
  return Object.entries(properties).flatMap(([name, unresolved]): Parameter[] => {
    const property = resolveRef(unresolved, document) || {};
    if (property.readOnly) {
      return [];
    }
    const disabled = !required.includes(name) && !(name in values);
    const item = typeOf(property) === 'array' ? resolveRef(property.items, document) || {} : property;
    // (3.1 says a file by its media type instead)
    if (item.format === 'binary' || item.contentMediaType === 'application/octet-stream') {
      return [{ name, disabled, type: 'file' }];
    }
    return [{ name, disabled, value: exampleText(values[name] ?? exampleOfSchema(property, { document, skipReadOnly: true })) }];
  });
};

/**
 * Converts openapi schema of parameters into insomnia one.
 */
const convertParameters = (parameters: OpenAPIV3.ParameterObject[], document: OpenAPIV3.Document) => {
  return parameters.map(parameter => {
    const { required, name, schema, content } = parameter;
    // (a parameter has a schema, or else content of one type: JSON, mostly)
    const media = Object.values(content || {})[0];
    const example = givenExample(parameter, document) ?? (media ? exampleOfMedia(media, document) : exampleOfSchema(schema, { document, skipReadOnly: true }));
    return {
      name,
      disabled: required !== true,
      value: media && typeof example === 'object' ? JSON.stringify(example) : exampleText(example),
    };
  });
};

/**
 * Generates a unique and deterministic request ID based on the endpoint schema
 */
const generateUniqueRequestId = (
  endpointSchema: OpenAPIV3.OperationObject<{ method?: string; path?: string }>,
) => {
  // `operationId` is already unique to the workspace, so we can just use that, combined with the workspace id to get something globally unique
  const uniqueKey = endpointSchema.operationId || `[${endpointSchema.method}]${endpointSchema.path}`;

  const hash = crypto
    .createHash('sha1')
    .update(uniqueKey)
    .digest('hex')
    .slice(0, 8);

  // Suffix the ID with a counter in case we try creating two with the same hash
  if (requestCounts.hasOwnProperty(hash)) {
    requestCounts[hash] += 1;
  } else {
    requestCounts[hash] = 0;
  }

  return `req_${WORKSPACE_ID}${hash}${requestCounts[hash] || ''}`;
};

const parseHttpAuth = (scheme: string) => {
  switch (scheme) {
    case HTTP_AUTH_SCHEME.BASIC:
      return {
        type: 'basic',
        username: '{{ _.httpUsername }}',
        password: '{{ _.httpPassword }}',
      };

    case HTTP_AUTH_SCHEME.BEARER:
      return {
        type: 'bearer',
        token: '{{ _.bearerToken }}',
        prefix: '',
      };

    default:
      return {};
  }
};

const parseApiKeyAuth = (schemeDetails: OpenAPIV3.ApiKeySecurityScheme) => {
  const variableName = camelCase(schemeDetails.name);
  return {
    type: SECURITY_TYPE.API_KEY.toLowerCase(),
    key: schemeDetails.name,
    value: `{{ _.${variableName} }}`,
    // (header and cookie are the same words here)
    addTo: schemeDetails.in === 'query' ? 'queryParams' : schemeDetails.in,
  };
};

const parseOAuth2Scopes = (
  flow: OpenAPIV3.OAuth2SecurityScheme['flows'][keyof OpenAPIV3.OAuth2SecurityScheme['flows']],
  selectedScopes: string[]
) => {
  if (!flow?.scopes) {
    return '';
  }

  const scopes = Object.keys(flow.scopes || {});
  return scopes.filter(scope => selectedScopes.includes(scope)).join(' ');
};

const mapOAuth2GrantType = (
  grantType: keyof OpenAPIV3.OAuth2SecurityScheme['flows'],
) => {
  const types = {
    [OAUTH_FLOWS.AUTHORIZATION_CODE]: 'authorization_code',
    [OAUTH_FLOWS.CLIENT_CREDENTIALS]: 'client_credentials',
    [OAUTH_FLOWS.IMPLICIT]: 'implicit',
    [OAUTH_FLOWS.PASSWORD]: 'password',
  };
  return types[grantType];
};

const parseOAuth2 = (scheme: OpenAPIV3.OAuth2SecurityScheme, selectedScopes: string[]) => {
  const flows = Object.keys(
    scheme.flows,
  ) as (keyof OpenAPIV3.OAuth2SecurityScheme['flows'])[];

  if (!flows.length) {
    return {};
  }

  const grantType = flows[0];
  const flow = scheme.flows[grantType];

  if (!flow) {
    return {};
  }

  const base = {
    clientId: '{{ _.oauth2ClientId }}',
    grantType: mapOAuth2GrantType(grantType),
    scope: parseOAuth2Scopes(flow, selectedScopes),
    type: 'oauth2',
  };

  switch (grantType) {
    case OAUTH_FLOWS.AUTHORIZATION_CODE:
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        redirectUrl: '{{ _.oauth2RedirectUrl }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.AUTHORIZATION_CODE])?.tokenUrl,
        authorizationUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.AUTHORIZATION_CODE])?.authorizationUrl,
      };

    case OAUTH_FLOWS.CLIENT_CREDENTIALS:
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.CLIENT_CREDENTIALS])?.tokenUrl,
      };

    case OAUTH_FLOWS.IMPLICIT:
      return {
        ...base,
        redirectUrl: '{{ _.oauth2RedirectUrl }}',
        authorizationUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.IMPLICIT])?.authorizationUrl,
      };

    case OAUTH_FLOWS.PASSWORD:
      return {
        ...base,
        clientSecret: '{{ _.oauth2ClientSecret }}',
        username: '{{ _.oauth2Username }}',
        password: '{{ _.oauth2Password }}',
        accessTokenUrl: (flow as OpenAPIV3.OAuth2SecurityScheme['flows'][typeof OAUTH_FLOWS.PASSWORD])?.tokenUrl,
      };

    default:
      return {};
  }
};

export const convert: Converter = async (rawData, report) => {
  // Reset
  requestCounts = {};

  const apiDocument = parseDocument(rawData);

  if (!apiDocument || !SUPPORTED_OPENAPI_VERSION.test(apiDocument.openapi)) {
    return null;
  }

  asLiteralDocument(apiDocument);

  // Import
  const workspace: ImportRequest = {
    _type: 'workspace',
    _id: WORKSPACE_ID,
    parentId: null,
    name: `${apiDocument.info.title} ${apiDocument.info.version}`,
    description: apiDocument.info.description || '', // scope is not set because it could be imported for design OR to generate requests
  };

  const baseEnv: ImportRequest = {
    _type: 'environment',
    _id: '__BASE_ENVIRONMENT_ID__',
    parentId: WORKSPACE_ID,
    name: 'Base environment',
    data: {
      base_url: '{{ _.scheme }}://{{ _.host }}{{ _.base_path }}',
    },
  };

  const openapiEnvs = parseEnvs(baseEnv, apiDocument);
  const endpoints = parseEndpoints(apiDocument);
  leaveOutOfSpec(apiDocument, apiDocument.components?.securitySchemes || {}, scheme => {
    switch (scheme.type) {
      case SECURITY_TYPE.HTTP:
        return SUPPORTED_HTTP_AUTH_SCHEMES.includes(httpScheme(scheme));
      case SECURITY_TYPE.OAUTH:
        return Object.values(OAUTH_FLOWS).some(flow => flow === Object.keys(scheme.flows || {})[0]);
      default:
        return SUPPORTED_SECURITY_TYPES.includes(scheme.type);
    }
  }, operation => {
    const missing: unknown[] = [];
    prepareBody(operation as OpenAPIV3.OperationObject, apiDocument, ref => missing.push(ref));
    return missing;
  }, reporter(report));

  return [
    workspace,
    baseEnv,
    ...openapiEnvs,
    ...endpoints,
  ];
};
