import { type ApiSpec, isApiSpec } from '../models/api-spec';
import { type CookieJar, isCookieJar } from '../models/cookie-jar';
import { type BaseEnvironment, type Environment, isEnvironment } from '../models/environment';
import { isFlow, remapRequests } from '../models/flow';
import { type GrpcRequest, isGrpcRequest } from '../models/grpc-request';
import { type BaseModel, getModel } from '../models/index';
import * as models from '../models/index';
import { isMcpRequest, type McpRequest } from '../models/mcp-request';
import { isRequest, type Request } from '../models/request';
import { isUnitTest, type UnitTest } from '../models/unit-test';
import { isUnitTestSuite, type UnitTestSuite } from '../models/unit-test-suite';
import {
  isWebSocketRequest,
  type WebSocketRequest,
} from '../models/websocket-request';
import { isWorkspace, type Workspace } from '../models/workspace';
import { guard } from '../utils/guard';
import { convert, type InsomniaImporter } from '../utils/importers/convert';
import { refusalTextOf } from './access-matrix';
import { getAppVersion } from './constants';
import { database as db } from './database';
import { importGlobalEnvironments } from './global-environments';
import { importResourcesToProject } from './importResourcesToProject';
import { generateId } from './misc';
import { remapTemplateIds } from './remap-template-ids';
import { testUserOf } from './test-users';

interface ExportedModel extends BaseModel {
  _type: string;
}

interface ConvertResult {
  type: InsomniaImporter;
  data: {
    resources: ExportedModel[];
  };
}

export const isSubEnvironmentResource = (environment: Environment) => {
  return !environment.parentId || environment.parentId.startsWith(models.environment.prefix) || environment.parentId.startsWith('__BASE_ENVIRONMENT_ID__');
};

export { remapTemplateIds };

// A test user's sign-in and check requests, by their new ids: only requests of
// its own collection (`requests`), and one that isn't there is left out
export const remapTestUser = <T extends BaseModel>(resource: T, ids: Map<string, string>, requests: Set<string>): T => {
  const user = isEnvironment(resource) ? testUserOf(resource) : null;
  if (!user) {
    return resource;
  }
  const idOf = (id?: string) => id && requests.has(id) ? ids.get(id) : undefined;
  const signInRequestId = idOf(user.signInRequestId);
  const checkRequestId = idOf(user.checkRequestId);
  return { ...resource, testUser: { role: user.role, ...(signInRequestId ? { signInRequestId } : {}), ...(checkRequestId ? { checkRequestId } : {}) } };
};

export const requestIdsOf = (resources: BaseModel[]) => new Set(resources.filter(isRequest).map(({ _id }) => _id));

// A test user's cookies are who it's signed in as: they're not taken from a file
// (an environment's id in a file can be anything, and the environment missing)
export const testUserJarsIn = (resources: BaseModel[]) => {
  const environments = new Set(resources.filter(isEnvironment).map(({ _id }) => _id));
  return new Set(resources.filter(resource => isCookieJar(resource)
    && (environments.has(resource.parentId) || /^(env_|__BASE_ENVIRONMENT_ID__)/.test(resource.parentId || ''))));
};

// In the order they came: a sort key each for the resources a format gives
// none (a curl list, a Postman collection, a hand-written export), as the same
// millisecond's -Date.now() would tie and sort by id
export const sortKeyer = () => {
  const sortBase = -Date.now();
  return <T extends BaseModel & { metaSortKey?: number }>(resource: T, index: number): T =>
    resource.metaSortKey === undefined && 'metaSortKey' in (getModel(resource.type)?.init() || {})
      ? { ...resource, metaSortKey: sortBase + index }
      : resource;
};

export async function fetchImportContentFromURI(
  { uri, allowLocalFiles = false }: { uri: string; allowLocalFiles?: boolean },
) {
  const url = new URL(uri);

  if (url.origin === 'https://github.com') {
    uri = uri
      .replace('https://github.com', 'https://raw.githubusercontent.com')
      .replace('blob/', '');
  }

  if (uri.match(/^https?:\/\//)) {
    const response = await fetch(uri);
    // an error's page isn't what was asked for
    if (!response.ok) {
      throw new Error(`Nothing was imported: the server answered ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`);
    }
    const content = await response.text();

    return content;
  } else if (uri.match(/^file:\/\//)) {
    // file:// is opt-in. Callers reachable from untrusted input (deep links,
    // anything driven by `params.uri` from a `shell:open` event) must NOT set
    // allowLocalFiles; otherwise a `insomnia://app/import?uri=file:///...` link
    // would read arbitrary user-readable files into the workspace.
    // Trusted callers (the plugin context's `data.import.uri`) opt in.
    if (!allowLocalFiles) {
      throw new Error('Unsupported import URI scheme. Only http(s) URLs are allowed.');
    }
    const path = uri.replace(/^file:\/\//, '');
    const { readFile } = await import('fs/promises');
    return readFile(path, 'utf8');
  } else if (uri.match(/^[a-z][a-z0-9+.-]*:\/\//i)) {
    // Any other scheme (data:, ftp:, javascript:, etc.) is always rejected.
    throw new Error('Unsupported import URI scheme. Only http(s) URLs are allowed.');
  } else {
    // Treat everything else (no scheme) as raw text - preserves the "paste
    // YAML/JSON into the URL field" UX.
    const content = decodeURIComponent(uri);

    return content;
  }
}

export interface ScanResult {
  requests?: (Request | WebSocketRequest | GrpcRequest | McpRequest)[];
  workspaces?: Workspace[];
  environments?: BaseEnvironment[];
  apiSpecs?: ApiSpec[];
  cookieJars?: CookieJar[];
  unitTests?: UnitTest[];
  unitTestSuites?: UnitTestSuite[];
  type?: InsomniaImporter;
  // what the scan found, for a caller that imports it straight away
  resources?: BaseModel[];
  errors: string[];
}

// Each resource with an id of its own: a file can have one twice (or none), and
// the database holds one document of an id. What refers to it means the first.
export const withOwnIds = <T extends BaseModel>(resources: T[]): T[] => {
  const seen = new Set<string>();
  return resources.map(resource => {
    let _id = resource._id;
    for (let count = 2; !_id || seen.has(_id); count++) {
      _id = `${resource._id || '__NO_ID__'}__${count}`;
    }
    seen.add(_id);
    return _id === resource._id ? resource : { ...resource, _id };
  });
};

export let ResourceCache: {
  content: string;
  resources: BaseModel[];
  type: InsomniaImporter;
} | null = null;

export async function scanResources({
  content,
}: {
  content: string;
}): Promise<ScanResult> {
  let results: ConvertResult | null = null;

  try {
    results = (await convert(content)) as unknown as ConvertResult;
  } catch (err: unknown) {
    if (err instanceof Error) {
      return {
        errors: [err.message],
      };
    }
  }

  if (!results) {
    return {
      errors: ['No resources found to import.'],
    };
  }

  const { type, data } = results;

  // (a type a later version exports is left out)
  const resources = data.resources.flatMap(r => {
    const { _type, ...model } = r;
    const exported = _type ? models.MODELS_BY_EXPORT_TYPE[_type] : undefined;
    return exported ? [{ ...model, type: exported.type }] : [];
  });

  ResourceCache = {
    resources,
    type,
    content,
  };

  const requests = resources.filter(isRequest);
  const websocketRequests = resources.filter(isWebSocketRequest);
  const mcpRequests = resources.filter(isMcpRequest);
  const grpcRequests = resources.filter(isGrpcRequest);
  const environments = resources.filter(isEnvironment);
  const unitTests = resources.filter(isUnitTest);
  const unitTestSuites = resources.filter(isUnitTestSuite);
  const apiSpecs = resources.filter(isApiSpec);
  const workspaces = resources.filter(isWorkspace);
  const cookieJars = resources.filter(isCookieJar);

  return {
    type,
    unitTests,
    unitTestSuites,
    requests: [...requests, ...websocketRequests, ...grpcRequests, ...mcpRequests],
    workspaces,
    environments,
    apiSpecs,
    cookieJars,
    resources,
    errors: [],
  };
}

export const importPure = async (json: { resources: BaseModel[] } & any) => {
  const _resources = json.resources;
  // console.log("importPure", json);
  return await importResourcesToProject({ _resources });
};

// resources: what a scan returned; left out, what the last scan found (the
// import dialog scans in one step and imports in the next)
export const importResourcesToWorkspace = async ({ workspaceId, resources: scanned }: { workspaceId: string; resources?: BaseModel[] }) => {
  const resources = scanned || ResourceCache?.resources;
  guard(resources, 'No resources to import');
  return await importToWorkspace({ workspaceId, resources });
};

export const importToWorkspace = async ({ workspaceId, resources: imported }: { workspaceId: string; resources: BaseModel[] }) => {

  const bufferId = await db.bufferChanges();
  const ResourceIdMap = new Map();
  const existingWorkspace = await models.workspace.getById(workspaceId);

  guard(
    existingWorkspace,
    `Could not find workspace with id ${workspaceId}`
  );
  const own = withOwnIds(imported);
  const resources = existingWorkspace.parentId ? await importGlobalEnvironments(existingWorkspace.parentId, own) : own;
  // Map new IDs
  ResourceIdMap.set(workspaceId, existingWorkspace._id);
  ResourceIdMap.set('__WORKSPACE_ID__', existingWorkspace._id);
  // (an import can have several collections, which all go in this one)
  resources.filter(isWorkspace).forEach(({ _id }) => ResourceIdMap.set(_id, existingWorkspace._id));

  const optionalResources = resources.filter(
    resource =>
      !isWorkspace(resource) &&
      !isApiSpec(resource) &&
      !isCookieJar(resource) &&
      !isEnvironment(resource)
  );

  // Create new ids for each resource below optionalResources, and the sub
  // environments, first: their strings' tags are pointed at them
  for (const resource of optionalResources) {
    const model = getModel(resource.type);
    if (model) {
      ResourceIdMap.set(resource._id, generateId(model.prefix));
    }
  }
  for (const environment of resources.filter(isEnvironment).filter(isSubEnvironmentResource)) {
    const model = getModel(environment.type);
    if (model) {
      ResourceIdMap.set(environment._id, generateId(model.prefix));
    }
  }

  const baseEnvironment = await models.environment.getOrCreateForParentId(workspaceId);
  guard(baseEnvironment, 'Could not create base environment');

  // the imported collections' own variables (their base environments): those this
  // workspace doesn't have yet, so an import adds them without changing a
  // value set here
  const importedBases = resources.filter(isEnvironment).filter(environment => !isSubEnvironmentResource(environment));
  const importedData = Object.assign({}, ...importedBases.reverse().map(environment => remapTemplateIds(environment, ResourceIdMap).data));
  const added = Object.keys(importedData).filter(key => !(key in (baseEnvironment.data || {})));
  const importedSecrets = new Set(importedBases.flatMap(({ secretKeys }) => Array.isArray(secretKeys) ? secretKeys : []));
  const addedSecrets = added.filter(key => importedSecrets.has(key));
  if (added.length) {
    const order = baseEnvironment.dataPropertyOrder;
    await models.environment.update(baseEnvironment, {
      data: { ...importedData, ...baseEnvironment.data },
      // the editor's key order, when it keeps one, with the new keys after
      ...(order?.['&'] ? { dataPropertyOrder: { ...order, '&': [...order['&'], ...added] } } : {}),
      // a secret variable stays one, so that the value typed for it is encrypted
      ...(addedSecrets.length ? { secretKeys: [...(baseEnvironment.secretKeys || []), ...addedSecrets] } : {}),
    });
  }

  // the text that means a refusal, unless this collection has its own
  const refusalText = resources.filter(isWorkspace).map(refusalTextOf).find(Boolean);
  if (refusalText && !refusalTextOf(existingWorkspace)) {
    await models.workspace.update(existingWorkspace, { accessRefusalText: refusalText });
  }

  const subEnvironments = resources.filter(isEnvironment).filter(isSubEnvironmentResource) || [];
  const requestIds = requestIdsOf(resources);

  for (const environment of subEnvironments) {
    await db.docCreate(environment.type, {
      ...remapTestUser(remapTemplateIds(environment, ResourceIdMap), ResourceIdMap, requestIds),
      _id: ResourceIdMap.get(environment._id),
      parentId: baseEnvironment._id,
    });
  }

  const sortKeyed = sortKeyer();
  // what says no parent, or one that isn't in the import, goes in the collection itself
  const parentOf = (resource: BaseModel) => ResourceIdMap.get(resource.parentId) || existingWorkspace._id;

  // Preserve optionalResource relationships
  for (const [index, unsorted] of optionalResources.entries()) {
    const resource = remapTemplateIds(sortKeyed(unsorted, index), ResourceIdMap);
    const model = getModel(resource.type);
    if (model) {
      // Make sure we point to the new proto file
      if (isGrpcRequest(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          protoFileId: ResourceIdMap.get(resource.protoFileId),
          parentId: parentOf(resource),
        });

        // Make sure we point unit test to the new request
      } else if (isUnitTest(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          requestId: ResourceIdMap.get(resource.requestId),
          parentId: parentOf(resource),
        });

        // and a flow to the new requests
      } else if (isFlow(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          graph: resource.graph && remapRequests(resource.graph, id => ResourceIdMap.get(id)),
          parentId: parentOf(resource),
        });
      } else {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          parentId: parentOf(resource),
        });
      }
    }
  }

  await db.flushChanges(bufferId);

  return {
    resources: resources.map(r => ({
      ...r,
      _id: ResourceIdMap.get(r._id),
      parentId: ResourceIdMap.get(r.parentId),
    })),
    workspace: existingWorkspace,
  };
};
export const isApiSpecImport = ({ id }: Pick<InsomniaImporter, 'id'>) =>
  id === 'openapi3' || id === 'swagger2';

export const dummyStartingWorkspace = () => {
  const currentUnixTime = Date.now();
  const oneSec = 1000;
  const wId = generateId(models.workspace.prefix);
  const rId = generateId(models.request.prefix);
  const eId = generateId(models.environment.prefix);
  const jId = generateId(models.cookieJar.prefix);
  return [({
    '_type': 'export',
    '__export_format': 4,
    '__export_date': '2023-10-04T20:25:03.318Z',
    '__export_source': 'insomnia.desktop.app:v0.1.3',
    'resources': [
      {
        '_id': rId,
        'parentId': wId,
        'modified': currentUnixTime - oneSec * 3,
        'created': currentUnixTime - oneSec * 3,
        'url': '',
        'name': 'New Request',
        'description': '',
        'method': 'GET',
        'body': {},
        'parameters': [],
        'headers': [{ 'name': 'User-Agent', 'value': 'insomnium/' + getAppVersion() }],
        'authentication': {},
        'metaSortKey': -(currentUnixTime - oneSec * 3 - 1),
        'isPrivate': false,
        'settingStoreCookies': true,
        'settingSendCookies': true,
        'settingDisableRenderRequestBody': false,
        'settingEncodeUrl': true,
        'settingRebuildPath': true,
        'settingFollowRedirects': 'global',
        'type': 'Request',
      },
      {
        '_id': wId,
        'parentId': null,
        'modified': currentUnixTime - oneSec * 2,
        'created': currentUnixTime - oneSec * 2,
        'name': 'My Collection',
        'description': '',
        'scope': 'collection',
        // "_type": "workspace",
        'type': 'Workspace',
        // hmm where is the fn for import field transfromation from Insomnia
      },
      {
        '_id': eId,
        'parentId': wId,
        'modified': currentUnixTime - oneSec * 1,
        'created': currentUnixTime - oneSec * 1,
        'name': 'Base Environment',
        'data': {},
        'dataPropertyOrder': null,
        'color': null,
        'isPrivate': false,
        'metaSortKey': currentUnixTime - oneSec * 1,
        'type': 'Environment',
      },
      {
        '_id': jId,
        'parentId': wId,
        'modified': currentUnixTime,
        'created': currentUnixTime,
        'name': 'Default Jar',
        'cookies': [],
        'type': 'CookieJar',
      },
    ],
  }), wId, rId];
};
