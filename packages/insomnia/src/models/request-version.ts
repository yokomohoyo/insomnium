import deepEqual from 'deep-equal';

import { database as db } from '../common/database';
import { compressObject, decompressObject } from '../common/misc';
import * as requestOperations from '../models/helpers/request-operations';
import type { GrpcRequest } from './grpc-request';
import type { BaseModel } from './index';
import type { McpRequest } from './mcp-request';
import { isRequest, optionalKeys as requestOptionalKeys, type Request } from './request';
import { isWebSocketRequest, optionalKeys as webSocketOptionalKeys, type WebSocketRequest } from './websocket-request';

export const name = 'Request Version';

export const type = 'RequestVersion';

export const prefix = 'rvr';

export const canDuplicate = false;

export const canSync = false;

interface BaseRequestVersion {
  compressedRequest: string | null;
}

export type RequestVersion = BaseModel & BaseRequestVersion;

const FIELDS_TO_IGNORE = [
  '_id',
  'type',
  'created',
  'modified',
  'metaSortKey',
  'description',
  'parentId',
  'name',
  // what the request is to its spec and to the security checks, not what was sent
  'specRequestId',
  'securityRestricted',
  'access',
] as const;

// not removed by restoring a version from before there were any
const KEPT_KEYS = ['savedMessages'];

// The request as a version keeps it: an optional field it doesn't have is null,
// so restoring the version can tell it had none from a version made before
// that field was compared, which says nothing about it
const asVersioned = (request: Request | WebSocketRequest) => {
  const optional = (isRequest(request) ? requestOptionalKeys : webSocketOptionalKeys)
    .filter(key => !KEPT_KEYS.includes(key) && !FIELDS_TO_IGNORE.some(ignored => ignored === key));
  return { ...Object.fromEntries(optional.map(key => [key, null])), ...withoutUndefined(request) } as Request | WebSocketRequest;
};

const withoutUndefined = (request: object) => Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined));

export const isRequestVersion = (model: Pick<BaseModel, 'type'>): model is RequestVersion => (
  model.type === type
);

export function init() {
  return {
    compressedRequest: null,
  };
}

export function migrate(doc: RequestVersion) {
  return doc;
}

export function getById(id: string) {
  return db.get<RequestVersion>(type, id);
}

export function findByParentId(parentId: string) {
  return db.find<RequestVersion>(type, { parentId });
}

// an MCP request has no versions: its results aren't kept as responses
export async function create(request: Request | WebSocketRequest | GrpcRequest | McpRequest) {
  if (!isRequest(request) && !isWebSocketRequest(request)) {
    throw new Error(`New ${type} was not given a valid ${request.type} instance`);
  }

  const parentId = request._id;
  const latestRequestVersion: RequestVersion | null = await getLatestByParentId(parentId);
  const latestRequest = latestRequestVersion
    ? decompressObject<Request | WebSocketRequest>(latestRequestVersion.compressedRequest)
    : null;

  const versioned = asVersioned(request);
  const hasChanged = _diffRequests(latestRequest, versioned);

  if (hasChanged || !latestRequestVersion) {
    // Create a new version if the request has been modified
    const compressedRequest = compressObject(versioned);
    return db.docCreate<RequestVersion>(type, {
      parentId,
      compressedRequest,
    });
  } else {
    // Re-use the latest version if not modified since
    return latestRequestVersion;
  }
}

// Each send of an edited request adds a version, but only the request's last
// few responses are kept: remove the versions that none of them refers to.
export async function removeUnused(parentId: string, responseType: string) {
  const responses = await db.find<BaseModel & { requestVersionId: string | null }>(responseType, { parentId });
  const used = responses.flatMap(({ requestVersionId }) => requestVersionId ? [requestVersionId] : []);
  await db.removeWhere(type, { parentId, _id: { $nin: used } });
}

export function getLatestByParentId(parentId: string) {
  return db.getMostRecentlyModified<RequestVersion>(type, { parentId });
}

/** Whether the request has edits that no version has: restoring one would lose them */
export async function hasUnsentEdits(request: BaseModel) {
  if (!isRequest(request) && !isWebSocketRequest(request)) {
    return false;
  }
  const versions = await findByParentId(request._id);
  const now = asVersioned(request);
  return versions.length > 0 && versions.every(({ compressedRequest }) =>
    _diffRequests(decompressObject<Request | WebSocketRequest>(compressedRequest), now));
}

export async function restore(requestVersionId: string) {
  const requestVersion = await getById(requestVersionId);

  // Older responses won't have versions saved with them
  if (!requestVersion) {
    return null;
  }

  const requestPatch = decompressObject<Request | WebSocketRequest | GrpcRequest>(requestVersion.compressedRequest);

  if (!requestPatch) {
    return null;
  }

  const originalRequest = await requestOperations.getById(requestPatch._id);

  if (!originalRequest) {
    return null;
  }

  // Only restore fields that aren't blacklisted
  for (const field of FIELDS_TO_IGNORE) {
    if (field in requestPatch) {
      delete (requestPatch as Partial<Record<typeof field, unknown>>)[field];
    }
  }

  // (null is a field the request didn't have, which undefined removes)
  const patch = Object.fromEntries(Object.entries(requestPatch).map(([key, value]) =>
    [key, value === null && [...requestOptionalKeys, ...webSocketOptionalKeys].includes(key) ? undefined : value]));
  return requestOperations.update(originalRequest, patch);
}
function _diffRequests(rOld: Request | WebSocketRequest | null, rNew: Request | WebSocketRequest) {
  if (!rOld) {
    return true;
  }

  for (const key of new Set([...Object.keys(rOld), ...Object.keys(rNew)] as (keyof typeof rOld)[])) {
    // Skip fields that aren't useful
    if (FIELDS_TO_IGNORE.find(field => field === key)) {
      continue;
    }
    if (key in rOld !== key in rNew || !deepEqual(rOld[key], rNew[key])) {
      return true;
    }
  }

  return false;
}

export function all() {
  return db.all<RequestVersion>(type);
}
