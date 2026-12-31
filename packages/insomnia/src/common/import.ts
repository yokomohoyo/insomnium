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
import { isDesign, isWorkspace, type Workspace } from '../models/workspace';
import { changeCookies } from '../network/set-cookie-util';
import { guard } from '../utils/guard';
import { convert, type InsomniaImporter } from '../utils/importers/convert';
import { type LeftOut, shownName } from '../utils/importers/left-out';
import { refusalTextOf } from './access-matrix';
import { getAppVersion } from './constants';
import { database as db } from './database';
import { importGlobalEnvironments } from './global-environments';
import { mergeCookies, usableCookies } from './imported-cookies';
import { importResourcesToProject } from './importResourcesToProject';
import { generateId } from './misc';
import { remapTemplateIds } from './remap-template-ids';
import { operationKey } from './spec-sync';
import { testUserOf } from './test-users';

interface ExportedModel extends BaseModel {
  _type: string;
}

interface ConvertResult {
  type: InsomniaImporter;
  data: {
    resources: ExportedModel[];
  };
  notImported: LeftOut[];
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
    && (!!resource.testUserRole || environments.has(resource.parentId) || /^(env_|__BASE_ENVIRONMENT_ID__)/.test(resource.parentId || ''))));
};

/** A spec's text, or '' for none (a file's can be anything) */
export const specTextOf = (spec?: Pick<ApiSpec, 'contents'> | null) =>
  typeof spec?.contents === 'string' && spec.contents.trim() ? spec.contents : '';

// JSON stays JSON
export const specFields = (spec: ApiSpec): Pick<ApiSpec, 'contents' | 'contentType'> => {
  const contents = specTextOf(spec);
  return { contents, contentType: ['json', 'yaml'].includes(spec.contentType) ? spec.contentType : /^\s*[{[]/.test(contents) ? 'json' : 'yaml' };
};

const leftOut = (what: string, name: unknown, why: string): LeftOut => {
  const shown = shownName(name);
  return { what, ...(shown ? { name: shown } : {}), why };
};

const leftOutSpec = ({ fileName }: ApiSpec, why: string) => leftOut('API spec', fileName, why);

// Which of an import's specs goes in a workspace that's there: one, in a design
// document without a spec. The rest are left out.
const specForWorkspace = async (specs: ApiSpec[], workspace: Workspace) => {
  const withText = specs.filter(specTextOf);
  const current = specTextOf(await models.apiSpec.getByParentId(workspace._id));
  const spec = isDesign(workspace) && !current ? withText[0] : undefined;
  const why = !isDesign(workspace) ? 'only a design document has one: import the file as new to keep it'
    : current ? 'the design document already has a spec, which an import does not replace'
      : 'a design document has only one';
  return { spec, current, leftOut: withText.filter(other => other !== spec).map(other => leftOutSpec(other, why)) };
};

/** What adding a scan to this workspace leaves out, besides its notImported */
export const leftOutOfWorkspace = async (
  { apiSpecs = [], cookieJars = [], workspaces = [] }: Pick<ScanResult, 'apiSpecs' | 'cookieJars' | 'workspaces'>,
  workspaceId: string,
): Promise<LeftOut[]> => {
  const workspace = await models.workspace.getById(workspaceId);
  if (!workspace) {
    return [];
  }
  const jar = await db.getWhere<CookieJar>(models.cookieJar.type, { parentId: workspaceId });
  const refusalText = refusalTextOf(workspace);
  return [
    ...(await specForWorkspace(apiSpecs, workspace)).leftOut,
    ...mergeCookies(jar?.cookies || [], cookieJars).leftOut,
    ...(workspaces.map(refusalTextOf).some(text => text && text !== refusalText)
      ? [{ what: 'Refusal text', why: 'it decides what the access matrix counts as refused, so set it there yourself' }]
      : []),
  ];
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
  // what the file has that isn't imported, wherever it goes
  notImported?: LeftOut[];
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

// What the import dialog scanned, for its next step, which imports it. Every
// other import is given its scan's own resources.
export let ResourceCache: { resources: BaseModel[] } | null = null;

export const cacheScan = ({ resources }: Pick<ScanResult, 'resources'>) => {
  ResourceCache = resources ? { resources } : null;
};

const idIn = (id: unknown) => (typeof id === 'number' ? String(id) : typeof id === 'string' ? id : null);

// What Insomnia exports that this app has no type for, where the type's name
// doesn't read well by itself, and what is part of one of those
const TYPE_NAMES = new Map([['socketio_request', 'Socket.IO request']]);
const TYPES_OF_PARTS = ['mock_route', 'socketio_payload'];

const typeName = (type: unknown) => {
  const words = shownName(type).replace(/[\s_-]+/g, ' ').trim().slice(0, 60);
  return TYPE_NAMES.get(type as string) || (words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Item of an unknown kind');
};

// (a type a later version exports is left out: those of a type are together)
const splitByType = (exported: ExportedModel[]) => {
  const resources: BaseModel[] = [];
  const unknown = new Map<string, LeftOut[]>();
  for (const item of exported) {
    const { _type, ...model } = item || {};
    const known = typeof _type === 'string' && Object.hasOwn(models.MODELS_BY_EXPORT_TYPE, _type) ? models.MODELS_BY_EXPORT_TYPE[_type] : undefined;
    if (known) {
      // an id is text, or none
      resources.push({ ...model, _id: idIn(model._id) as string, parentId: idIn(model.parentId) as string, type: known.type });
    } else if (item && !TYPES_OF_PARTS.includes(_type)) {
      const what = typeName(_type);
      const items = unknown.get(what) || [];
      items.push(leftOut(what, model.name, 'this version of the app does not have it'));
      unknown.set(what, items);
    }
  }
  return { resources, unknown: [...unknown.values()].flat() };
};

// An OpenAPI or Swagger file is a design document: its own text is the spec,
// and its requests are those generated from it, which the Spec tab finds again
// by their operations
const withSpec = (resources: BaseModel[], content: string): BaseModel[] => {
  const workspace = resources.find(isWorkspace);
  const spec = {
    _id: '__API_SPEC__',
    type: models.apiSpec.type,
    parentId: workspace?._id,
    fileName: workspace?.name,
    contents: content,
    contentType: /^\s*[{[]/.test(content) ? 'json' : 'yaml',
  } as ApiSpec;
  return [
    ...resources.map(resource => (resource === workspace ? { ...resource, scope: 'design' }
      : isRequest(resource) ? { ...resource, specRequestId: operationKey(resource) }
        : resource)),
    spec,
  ];
};

// The specs that go nowhere, whichever way the file is imported, with why
const strayedSpecs = (resources: BaseModel[]) => {
  const workspaces = resources.filter(isWorkspace);
  // (the first of an id twice)
  const byId = new Map([...workspaces].reverse().map(workspace => [workspace._id, workspace]));
  const owners = new Set<Workspace | undefined>();
  const strayed = new Map<BaseModel, LeftOut>();
  for (const spec of resources.filter(isApiSpec)) {
    if (!specTextOf(spec)) {
      // (an empty one is what a design document starts with)
      if (spec.contents && typeof spec.contents !== 'string') {
        strayed.set(spec, leftOutSpec(spec, 'its contents are not text'));
      }
      continue;
    }
    const owner = byId.get(spec.parentId) || workspaces[0];
    // (the scopes older versions wrote for a design document too)
    if (owner && !['design', 'designer', 'spec'].includes(owner.scope)) {
      strayed.set(spec, leftOutSpec(spec, 'its collection is not a design document'));
    } else if (owners.has(owner)) {
      strayed.set(spec, leftOutSpec(spec, 'a design document has only one'));
    } else {
      owners.add(owner);
    }
  }
  return strayed;
};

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

  const { type, data, notImported } = results;

  const { resources: known, unknown } = splitByType(data.resources);
  const strayed = strayedSpecs(known);
  const own = known.filter(resource => !strayed.has(resource));
  const testUserJars = testUserJarsIn(own);
  const badCookies: LeftOut[][] = [];
  const clean: BaseModel[] = [];
  for (const resource of own) {
    if (isCookieJar(resource) && !testUserJars.has(resource)) {
      const { cookies, leftOut } = await usableCookies(resource);
      badCookies.push(leftOut);
      clean.push({ ...resource, cookies } as CookieJar);
    } else {
      clean.push(resource);
    }
  }
  const resources = isApiSpecImport(type) ? withSpec(clean, content) : clean;

  const requests = resources.filter(isRequest);
  const websocketRequests = resources.filter(isWebSocketRequest);
  const mcpRequests = resources.filter(isMcpRequest);
  const grpcRequests = resources.filter(isGrpcRequest);
  const environments = resources.filter(isEnvironment);
  const unitTests = resources.filter(isUnitTest);
  const unitTestSuites = resources.filter(isUnitTestSuite);
  const apiSpecs = resources.filter(isApiSpec);
  const workspaces = resources.filter(isWorkspace);
  const cookieJars = resources.filter(isCookieJar).filter(jar => !testUserJars.has(jar));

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
    notImported: [
      ...notImported,
      ...unknown,
      ...strayed.values(),
      ...badCookies.flat(),
      ...[...testUserJars].filter(jar => isCookieJar(jar) && Array.isArray(jar.cookies) && jar.cookies.length)
        .map(jar => leftOut("Test user's cookies", jar.name, 'a test user signs in again')),
    ],
    errors: [],
  };
}

export const importPure = async (json: { resources: BaseModel[] } & any) => {
  const _resources = json.resources;
  // console.log("importPure", json);
  return await importResourcesToProject({ _resources });
};

// resources: what a scan returned
export const importResourcesToWorkspace = async ({ workspaceId, resources: imported }: { workspaceId: string; resources: BaseModel[] }) => {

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
  const added = Object.keys(importedData).filter(key => !Object.hasOwn(baseEnvironment.data || {}, key));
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

  const specs = resources.filter(isApiSpec).filter(specTextOf);
  const { spec, current } = await specForWorkspace(specs, existingWorkspace);
  if (spec) {
    await models.apiSpec.updateOrCreateForParentId(workspaceId, { ...specFields(spec), fileName: existingWorkspace.name });
  }
  // A request's operation is one of its own spec's: with another spec here (or
  // none), generating requests would take it for one of this one's
  const keepsOperations = specs.length === 1 && (!!spec || specTextOf(specs[0]) === current);

  const testUserJars = testUserJarsIn(own);
  const jars = resources.filter(isCookieJar).filter(jar => !testUserJars.has(jar));
  if (mergeCookies([], jars).added.length) {
    const jar = await models.cookieJar.getOrCreateForParentId(workspaceId);
    await changeCookies(jar._id, cookies => [...cookies, ...mergeCookies(cookies, jars).added]);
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
    const { specRequestId, ...remapped } = remapTemplateIds(sortKeyed(unsorted, index), ResourceIdMap) as BaseModel & { specRequestId?: string };
    const resource: BaseModel = { ...remapped, ...(specRequestId && keepsOperations ? { specRequestId } : {}) };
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
