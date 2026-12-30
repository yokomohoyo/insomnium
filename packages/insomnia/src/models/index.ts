import { generateId } from '../common/misc';
import * as _apiSpec from './api-spec';
import * as _caCertificate from './ca-certificate';
import * as _clientCertificate from './client-certificate';
import * as _cookieJar from './cookie-jar';
import * as _environment from './environment';
import * as _environmentSecret from './environment-secret';
import * as _flow from './flow';
import * as _gitRepository from './git-repository';
import * as _grpcRequest from './grpc-request';
import * as _grpcRequestMeta from './grpc-request-meta';
import * as _mcpRequest from './mcp-request';
import * as _oAuth2Token from './o-auth-2-token';
import * as _pluginData from './plugin-data';
import * as _project from './project';
import * as _protoDirectory from './proto-directory';
import * as _protoFile from './proto-file';
import * as _request from './request';
import * as _requestGroup from './request-group';
import * as _requestGroupMeta from './request-group-meta';
import * as _requestMeta from './request-meta';
import * as _requestVersion from './request-version';
import * as _response from './response';
import * as _responseExample from './response-example';
import * as _securityFinding from './security-finding';
import * as _settings from './settings';
import * as _stats from './stats';
import * as _unitTest from './unit-test';
import * as _unitTestResult from './unit-test-result';
import * as _unitTestSuite from './unit-test-suite';
import * as _webSocketPayload from './websocket-payload';
import * as _webSocketRequest from './websocket-request';
import * as _webSocketResponse from './websocket-response';
import * as _workspace from './workspace';
import * as _workspaceMeta from './workspace-meta';

export interface BaseModel {
  _id: string;
  type: string;
  // TSCONVERSION -- parentId is always required for all models, except 4:
  //   - Stats, Settings, and Project, which never have a parentId
  //   - Workspace optionally has a parentId (which will be the id of a Project)
  parentId: string; // or null
  modified: number;
  created: number;
  isPrivate: boolean;
  name: string;
}

// Reference to each model
export const apiSpec = _apiSpec;
export const clientCertificate = _clientCertificate;
export const caCertificate = _caCertificate;
export const cookieJar = _cookieJar;
export const environment = _environment;
export const environmentSecret = _environmentSecret;
export const flow = _flow;
export const gitRepository = _gitRepository;
export const oAuth2Token = _oAuth2Token;
export const pluginData = _pluginData;
export const request = _request;
export const requestGroup = _requestGroup;
export const requestGroupMeta = _requestGroupMeta;
export const requestMeta = _requestMeta;
export const requestVersion = _requestVersion;
export const response = _response;
export const securityFinding = _securityFinding;
export const settings = _settings;
export const project = _project;
export const stats = _stats;
export const unitTest = _unitTest;
export const unitTestSuite = _unitTestSuite;
export const unitTestResult = _unitTestResult;
export const protoFile = _protoFile;
export const protoDirectory = _protoDirectory;
export const grpcRequest = _grpcRequest;
export const grpcRequestMeta = _grpcRequestMeta;
export const webSocketPayload = _webSocketPayload;
export const responseExample = _responseExample;
export const webSocketRequest = _webSocketRequest;
export const mcpRequest = _mcpRequest;
export const webSocketResponse = _webSocketResponse;
export const workspace = _workspace;
export const workspaceMeta = _workspaceMeta;

export function all() {
  // NOTE: This list should be from most to least specific (ie. parents above children)
  // For example, stats, settings, project and workspace are global models, with project and workspace being the top-most parents,
  // so they must be at the top
  return [
    stats,
    settings,
    project,
    workspace,
    workspaceMeta,
    securityFinding,
    environment,
    environmentSecret,
    gitRepository,
    cookieJar,
    apiSpec,
    requestGroup,
    requestGroupMeta,
    request,
    requestVersion,
    requestMeta,
    response,
    oAuth2Token,
    caCertificate,
    clientCertificate,
    pluginData,
    unitTestSuite,
    unitTestResult,
    unitTest,
    flow,
    protoFile,
    protoDirectory,
    grpcRequest,
    grpcRequestMeta,
    webSocketPayload,
    webSocketRequest,
    webSocketResponse,
    responseExample,
    mcpRequest,
  ] as const;
}

export function types() {
  return all().map(model => model.type);
}

export function canSync(d: BaseModel) {
  if (d.isPrivate) {
    return false;
  }

  const m = getModel(d.type);

  if (!m) {
    return false;
  }

  return m.canSync || false;
}

export function getModel(type: string) {
  return all().find(m => m.type === type) || null;
}

export function mustGetModel(type: string) {
  const model = getModel(type);

  if (!model) {
    throw new Error(`The model type ${type} must exist but could not be found.`);
  }

  return model;
}

export function canDuplicate(type: string) {
  const model = getModel(type);
  return model ? model.canDuplicate : false;
}

// A document from a file (an import, a synced folder, Git) can hold anything:
// `name: 404` and an empty `headers:` are a number and null in YAML. What isn't
// what the model has there is made so, or the model's default, once, here,
// rather than in everything that reads it.
function withModelTypes(doc: Record<string, any>, defaults: Record<string, any>) {
  for (const [key, standard] of Object.entries(defaults)) {
    const value = doc[key];
    if (standard === null || standard === undefined || value === undefined || key === 'parentId') {
      continue;
    }
    if (typeof standard === 'string') {
      if (typeof value !== 'string') {
        doc[key] = value === null || typeof value === 'object' ? standard : String(value);
      }
    } else if (Array.isArray(standard)) {
      // (authentication was one strategy once, still read as such)
      if (!Array.isArray(value) && !(key === 'authentication' && value && typeof value === 'object')) {
        doc[key] = standard;
      } else if (Array.isArray(value) && value.some(item => item === null || item === undefined)) {
        doc[key] = value.filter(item => item !== null && item !== undefined);
      }
    } else if (typeof standard === 'object') {
      // (a request's body was text once: its migration takes it)
      if (value === null || (typeof value !== 'object' && !(key === 'body' && typeof value === 'string'))) {
        doc[key] = standard;
      }
    } else if (value === null || (typeof standard === 'number' && typeof value !== 'number')) {
      doc[key] = standard;
    }
  }
}

export async function initModel<T extends BaseModel>(type: string, ...sources: Record<string, any>[]): Promise<T> {
  const model = getModel(type);

  if (!model) {
    const choices = all()
      .map(m => m.type)
      .join(', ');
    throw new Error(`Tried to init invalid model "${type}". Choices are ${choices}`);
  }

  // Define global default fields
  const objectDefaults = Object.assign(
    {},
    {
      _id: null,
      type: type,
      parentId: null,
      modified: Date.now(),
      created: Date.now(),
    },
    model.init(),
  );
  const fullObject = Object.assign({}, objectDefaults, ...sources);
  if (model.canSync || isExportedModelType(type)) {
    withModelTypes(fullObject, objectDefaults);
  }

  // Generate an _id if there isn't one yet
  if (!fullObject._id) {
    fullObject._id = generateId(model.prefix);
  }

  // Migrate the model
  // NOTE: Do migration before pruning because we might need to look at those fields
  const migratedDoc = model.migrate(fullObject);

  // Prune extra keys from doc, but keep the model's optional keys: they have
  // no default, so docs that never set them (and their synced YAML) stay as
  // they were
  const optionalKeys: string[] = (model as { optionalKeys?: string[] }).optionalKeys || [];
  for (const key of Object.keys(migratedDoc)) {
    if (!objectDefaults.hasOwnProperty(key) && !optionalKeys.includes(key)) {
      // @ts-expect-error -- mapping unsoundness
      delete migratedDoc[key];
    }
  }

  // @ts-expect-error -- TSCONVERSION not sure why this error is occurring
  return migratedDoc;
}

// The `_type` a document of each exported model has in an Insomnia v4 export.
// A model that is not here is not exported, nor imported.
export const EXPORT_TYPE_BY_MODEL_TYPE = {
  [request.type]: 'request',
  [webSocketPayload.type]: 'websocket_payload',
  [responseExample.type]: 'response_example',
  [webSocketRequest.type]: 'websocket_request',
  [mcpRequest.type]: 'mcp_request',
  [grpcRequest.type]: 'grpc_request',
  [requestGroup.type]: 'request_group',
  [unitTestSuite.type]: 'unit_test_suite',
  [unitTest.type]: 'unit_test',
  [flow.type]: 'flow',
  [workspace.type]: 'workspace',
  [cookieJar.type]: 'cookie_jar',
  [environment.type]: 'environment',
  [apiSpec.type]: 'api_spec',
  [protoFile.type]: 'proto_file',
  [protoDirectory.type]: 'proto_directory',
} as const;

type ExportedModelType = keyof typeof EXPORT_TYPE_BY_MODEL_TYPE;
export type ExportType = typeof EXPORT_TYPE_BY_MODEL_TYPE[ExportedModelType];
type ExportedModel = Extract<ReturnType<typeof all>[number], { type: ExportedModelType }>;

const isExportedModelType = (type: string): type is ExportedModelType =>
  Object.prototype.hasOwnProperty.call(EXPORT_TYPE_BY_MODEL_TYPE, type);

export const getExportType = (modelType: string): ExportType | undefined =>
  isExportedModelType(modelType) ? EXPORT_TYPE_BY_MODEL_TYPE[modelType] : undefined;

export const MODELS_BY_EXPORT_TYPE: Partial<Record<string, ExportedModel>> = Object.fromEntries(
  all()
    .filter((model): model is ExportedModel => isExportedModelType(model.type))
    .map(model => [EXPORT_TYPE_BY_MODEL_TYPE[model.type], model]),
);
