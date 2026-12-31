import crypto from 'crypto';
import type { OpenAPIV2 } from 'openapi-types';
import YAML from 'yaml';

import type { Converter, Header, ImportRequest } from '../entities';
import { reporter } from '../left-out';
import { asLiteralDocument, exampleOfSchema, exampleText, isObject, isSpecExtension, leaveOutOfSpec, parametersOf, pathWithParamsAsVariables, resolveRef } from '../openapi-shared';
import { unthrowableParseJson } from '../utils';

const SUPPORTED_SWAGGER_VERSION = '2.0';
const MIMETYPE_JSON = 'application/json';
const MIMETYPE_URLENCODED = 'application/x-www-form-urlencoded';
const MIMETYPE_MULTIPART = 'multipart/form-data';
const SUPPORTED_MIME_TYPES = [
  MIMETYPE_JSON,
  MIMETYPE_URLENCODED,
  MIMETYPE_MULTIPART,
];
const WORKSPACE_ID = '__WORKSPACE_ID__';
let requestCount = 1;
export const id = 'swagger2';
export const name = 'Swagger 2.0';
export const description = 'Importer for Swagger 2.0 specification (json/yaml)';


/**
 * Return Insomnium folder / request group
 */
const importFolderItem = (parentId: string) => (
  item: OpenAPIV2.TagObject,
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
 * Parse string data into swagger 2.0 object (https://github.com/OAI/OpenAPI-Specification/blob/master/versions/2.0.md#swagger-object)
 */
const parseDocument = (rawData: string) => {
  try {
    return unthrowableParseJson(rawData) || YAML.parse(rawData);
  } catch (err) {
    return null;
  }
};

/**
 * Create request definitions based on swagger document.
 */
const parseEndpoints = (document: OpenAPIV2.Document) => {
  const defaultParent = WORKSPACE_ID;
  const globalMimeTypes = document.consumes ?? [];
  const endpointsSchemas: OpenAPIV2.OperationObject[] = Object.keys(
    document.paths || {},
  )
    .filter(path => !isSpecExtension(path))
    .map((path: keyof OpenAPIV2.PathsObject) => {
      const pathItem = document.paths[path];
      const schemasPerMethod: OpenAPIV2.PathItemObject = resolveRef(pathItem, document) ?? pathItem;
      const methods = Object.keys(
        schemasPerMethod || {},
      ) as (keyof OpenAPIV2.PathItemObject)[];
      return methods
        // (not its parameters, a $ref or an extension)
        .filter(method => isObject(schemasPerMethod[method]) && !isSpecExtension(method))
        .map(method => ({
          ...(schemasPerMethod[method] as OpenAPIV2.OperationObject),
          parameters: parametersOf(schemasPerMethod, schemasPerMethod[method] as OpenAPIV2.OperationObject, document),
          path,
          method,
        }));
    })
    .flat();

  const tags = document.tags || [];

  const implicitTags = endpointsSchemas
    .map(endpointSchema => endpointSchema.tags)
    .flat()
    .reduce((distinct, value) => {
      // remove duplicates
      if (value !== undefined && !distinct.includes(value)) {
        distinct.push(value);
      }
      return distinct;
    }, [] as string[])
    .filter(tag => !tags.map(tag => tag.name).includes(tag))
    .map(name => ({ name, description: '' }));

  const folders = [...tags, ...implicitTags].filter((tag, index, all) => all.findIndex(({ name }) => name === tag.name) === index).map(
    importFolderItem(defaultParent),
  );

  const folderLookup = folders.reduce(
    (accumulator, { _id, name }) => ({
      ...accumulator,
      ...(name === undefined ? {} : { [name]: _id }),
    }),
    {} as { [name: string]: string | undefined },
  );

  const requests: ImportRequest[] = [];
  endpointsSchemas.map(endpointSchema => {
    let { tags } = endpointSchema;
    if (!tags || tags.length === 0) {
      tags = [''];
    }
    tags.forEach((tag, index) => {
      // its own: getA under a second tag is getA1, which can be another operation's name
      let requestId = endpointSchema.operationId
        ? `${endpointSchema.operationId}${index > 0 ? index : ''}`
        : `__REQUEST_${requestCount++}__`;
      while (requests.some(({ _id }) => _id === requestId)) {
        requestId = `${requestId}_`;
      }

      const parentId = folderLookup[tag] || defaultParent;
      requests.push(
        importRequest(
          document,
          endpointSchema,
          globalMimeTypes,
          requestId,
          parentId,
        ),
      );
    });
  });

  return [...folders, ...requests];
};

const importRequest = (
  document: OpenAPIV2.Document,
  endpointSchema: OpenAPIV2.OperationObject<{ method?: string; path?: string }>,
  globalMimeTypes: OpenAPIV2.MimeTypes,
  requestId: string,
  parentId: string,
): ImportRequest => {
  const name =
    endpointSchema.summary || `${endpointSchema.method} ${endpointSchema.path}`;

  const body = prepareBody(document, endpointSchema, globalMimeTypes);

  let headers = prepareHeaders(document, endpointSchema);
  const noContentTypeHeader = !headers?.find(
    header => header.name === 'Content-Type',
  );

  if (body.mimeType && noContentTypeHeader) {
    headers = [
      {
        name: 'Content-Type',
        disabled: false,
        value: body.mimeType,
      },
      ...headers,
    ];
  }

  const request: ImportRequest = {
    _type: 'request',
    _id: requestId,
    parentId: parentId,
    name,
    method: endpointSchema.method?.toUpperCase(),
    url: `{{ _.base_url }}${pathWithParamsAsVariables(endpointSchema.path)}`,
    body,
    description: endpointSchema.description || '',
    headers,
    parameters: prepareQueryParams(document, endpointSchema),
  };

  return setupAuthentication(
    document,
    // the operation's own security, an empty one too, or else the document's
    endpointSchema.security ?? document.security,
    request,
  );
};

/**
 * Populate Insomnium request with authentication
 */
const setupAuthentication = (
  document: OpenAPIV2.Document,
  security: OpenAPIV2.SecurityRequirementObject[] | undefined,
  request: ImportRequest,
) => {
  const { securityDefinitions } = document;
  if (!securityDefinitions) {
    return request;
  }

  if (!security?.length) {
    return request;
  }

  const usedDefinitions = security.reduce(
    (collect, requirement) => [
      ...collect,
      ...(Object.keys(requirement) as string[]),
    ],
    [] as string[],
  );

  const scopes = security.reduce((accumulator, security) => {
    for (const defname of Object.keys(security)) {
      if (security[defname].length === 0) {
        continue;
      }
      return accumulator.concat(security[defname]);
    }

    return accumulator;
  }, [] as string[]);

  for (const usedDefinition of usedDefinitions) {
    const securityScheme: OpenAPIV2.SecuritySchemeObject | undefined = resolveRef(securityDefinitions[usedDefinition], document);
    // (one the document doesn't define)
    if (!securityScheme) {
      continue;
    }

    if (securityScheme.type === 'basic') {
      request.authentication = {
        type: 'basic',
        disabled: false,
        password: '{{ _.password }}',
        username: '{{ _.username }}',
      };
    }

    if (securityScheme.type === 'apiKey') {
      if (securityScheme.in === 'header') {
        request.headers?.push({
          name: securityScheme.name,
          disabled: false,
          value: '{{ _.api_key }}',
        });
      }

      if (securityScheme.in === 'query') {
        request.parameters?.push({
          name: securityScheme.name,
          disabled: false,
          value: '{{ _.api_key }}',
        });
      }
    }

    if (securityScheme.type === 'oauth2') {
      if (securityScheme.flow === 'implicit') {
        request.authentication = {
          type: 'oauth2',
          grantType: 'implicit',
          disabled: false,
          authorizationUrl: securityScheme.authorizationUrl,
          clientId: '{{ _.client_id }}',
          scope: scopes.join(' '),
        };
      }

      if (securityScheme.flow === 'password') {
        request.authentication = {
          type: 'oauth2',
          grantType: 'password',
          disabled: false,
          accessTokenUrl: securityScheme.tokenUrl,
          username: '{{ _.username }}',
          password: '{{ _.password }}',
          clientId: '{{ _.client_id }}',
          clientSecret: '{{ _.client_secret }}',
          scope: scopes.join(' '),
        };
      }

      if (securityScheme.flow === 'application') {
        request.authentication = {
          type: 'oauth2',
          grantType: 'client_credentials',
          disabled: false,
          accessTokenUrl: securityScheme.tokenUrl,
          clientId: '{{ _.client_id }}',
          clientSecret: '{{ _.client_secret }}',
          scope: scopes.join(' '),
        };
      }

      if (securityScheme.flow === 'accessCode') {
        request.authentication = {
          type: 'oauth2',
          grantType: 'authorization_code',
          disabled: false,
          accessTokenUrl: securityScheme.tokenUrl,
          authorizationUrl: securityScheme.authorizationUrl,
          clientId: '{{ _.client_id }}',
          clientSecret: '{{ _.client_secret }}',
          scope: scopes.join(' '),
        };
      }
    }
  }

  return request;
};

/**
 * Imports insomnia definitions of query parameters.
 */
const prepareQueryParams = (document: OpenAPIV2.Document, endpointSchema: OpenAPIV2.OperationObject) => {
  return (
    convertParameters(
      ((endpointSchema.parameters as unknown) as OpenAPIV2.Parameter[])?.filter(
        parameter => parameter.in === 'query',
      ),
      document,
    ) || []
  );
};

/**
 * Imports insomnia definitions of header parameters.
 */
const prepareHeaders = (
  document: OpenAPIV2.Document,
  endpointSchema: OpenAPIV2.OperationObject,
): Header[] => {
  return (
    (convertParameters(
      ((endpointSchema.parameters as unknown) as OpenAPIV2.Parameter[])?.filter(
        parameter => parameter.in === 'header',
      ),
      document,
    ) as Header[]) || []
  );
};

/**
 * Imports insomnia request body definitions, including data mock (if available)
 *
 * If multiple types are available, the one for which an example can be generated will be selected first (i.e. application/json)
 */
const prepareBody = (
  document: OpenAPIV2.Document,
  endpointSchema: OpenAPIV2.OperationObject,
  globalMimeTypes: OpenAPIV2.MimeTypes,
  onMissing?: (ref: unknown) => void,
) => {
  const mimeTypes = endpointSchema.consumes || globalMimeTypes || [];

  const supportedMimeType = mimeTypes.find(reqMimeType => {
    return SUPPORTED_MIME_TYPES.some(supportedMimeType => {
      return reqMimeType.includes(supportedMimeType);
    });
  });

  if (supportedMimeType && supportedMimeType.includes(MIMETYPE_JSON)) {
    const parameters = endpointSchema.parameters || [];
    const bodyParameter = parameters.find(
      parameter => (parameter as OpenAPIV2.Parameter).in === 'body',
    );

    if (!bodyParameter) {
      return {};
    }

    const { schema } = bodyParameter as OpenAPIV2.ParameterObject;
    const text = JSON.stringify(exampleOfSchema(schema || bodyParameter, { document, onMissing }) ?? {}, null, 2);

    return {
      mimeType: supportedMimeType,
      text,
    };
  }

  if (supportedMimeType && (supportedMimeType.includes(MIMETYPE_URLENCODED) || supportedMimeType.includes(MIMETYPE_MULTIPART))) {
    const parameters = endpointSchema.parameters || [];
    const formDataParameters = ((parameters as unknown) as OpenAPIV2.Parameter[]).filter(
      parameter => parameter.in === 'formData',
    );

    if (formDataParameters.length === 0) {
      return {};
    }

    return {
      mimeType: supportedMimeType,
      params: convertParameters(formDataParameters, document),
    };
  }

  if (mimeTypes && mimeTypes.length) {
    return {
      mimeType: mimeTypes[0] || undefined,
    };
  } else {
    return {};
  }
};

/**
 * Converts swagger schema of parameters into insomnia one.
 */
const convertParameters = (parameters: OpenAPIV2.Parameter[] | undefined, document: OpenAPIV2.Document) => {
  return parameters?.map(parameter => {
    const { required, name, type } = parameter;

    if (type === 'file') {
      return {
        name,
        disabled: required !== true,
        type: 'file',
      };
    }

    return {
      name,
      disabled: required !== true,
      value: exampleText(exampleOfSchema(parameter, { document })),
    };
  });
};

export const convert: Converter = async (rawData, report) => {
  requestCount = 1;

  // Not a Swagger document, without parsing it: an OpenAPI 3 spec comes here
  // first, and parsing a large one took most of the time its import did
  if (!rawData.includes('swagger')) {
    return null;
  }
  const api = parseDocument(rawData);

  if (!api || api.swagger !== SUPPORTED_SWAGGER_VERSION) {
    return null;
  }

  asLiteralDocument(api);

  const workspace: ImportRequest = {
    _type: 'workspace',
    _id: WORKSPACE_ID,
    parentId: null,
    name: `${api.info.title} ${api.info.version}`,
    description: api.info.description || '', // scope is not set because it could be imported for design OR to generate requests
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

  const swaggerEnv: ImportRequest = {
    _type: 'environment',
    _id: 'env___BASE_ENVIRONMENT_ID___sub',
    parentId: baseEnv._id,
    name: 'Swagger env',
    data: {
      base_path: api.basePath || '',
      scheme: (api.schemes || ['http'])[0],
      host: api.host || '',
    },
  };
  const endpoints = parseEndpoints(api);
  leaveOutOfSpec(api, api.securityDefinitions || {}, ({ type }) => ['basic', 'apiKey', 'oauth2'].includes(type), operation => {
    const missing: unknown[] = [];
    prepareBody(api, operation as OpenAPIV2.OperationObject, api.consumes ?? [], ref => missing.push(ref));
    return missing;
  }, reporter(report));

  return [workspace, baseEnv, swaggerEnv, ...endpoints];
};
