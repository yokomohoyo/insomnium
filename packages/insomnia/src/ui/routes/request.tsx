import path from 'node:path';

import * as contentDisposition from 'content-disposition';
import { extension as mimeExtension } from 'mime-types';
import { type ActionFunction, type LoaderFunction, redirect } from 'react-router-dom';

import { version } from '../../../package.json';
import { CONTENT_TYPE_EVENT_STREAM, CONTENT_TYPE_GRAPHQL, CONTENT_TYPE_JSON, METHOD_GET, METHOD_POST } from '../../common/constants';
import { getContentDispositionHeader } from '../../common/misc';
import { RENDER_PURPOSE_SEND, type RenderedRequest } from '../../common/render';
import { writeToFile } from '../../common/write-to-file';
import type { EventStreamConnection } from '../../main/network/event-stream-request';
import type { GraphqlSubscription } from '../../main/network/graphql-ws';
import type { ResponsePatch } from '../../main/network/libcurl-promise';
import type { MqttOptions } from '../../main/network/mqtt';
import type { SocketIoOptions } from '../../main/network/socket-io';
import type { BinaryEncoding } from '../../main/network/websocket-frames';
import type { BaseModel } from '../../models';
import * as models from '../../models';
import type { CookieJar } from '../../models/cookie-jar';
import { type GrpcRequest, isGrpcRequestId } from '../../models/grpc-request';
import type { GrpcRequestMeta } from '../../models/grpc-request-meta';
import * as requestOperations from '../../models/helpers/request-operations';
import { removeFiles } from '../../models/helpers/response-history';
import { isMcpRequestId, type McpRequest } from '../../models/mcp-request';
import { isEventStreamRequest, isRequest, type Request, type RequestAuthentication, type RequestBody, type RequestHeader, type RequestParameter } from '../../models/request';
import type { RequestMeta } from '../../models/request-meta';
import type { RequestVersion } from '../../models/request-version';
import type { Response } from '../../models/response';
import type { ResponseExample } from '../../models/response-example';
import { isWebSocketRequestId, type WebSocketRequest } from '../../models/websocket-request';
import type { WebSocketResponse } from '../../models/websocket-response';
import { fetchRequestData, responseTransform, sendCurlAndWriteTimeline, tryToInterpolateRequest } from '../../network/network';
import type { ScriptLog } from '../../scripting/sandbox';
import { guard } from '../../utils/guard';
import { updateMimeType } from '../components/dropdowns/content-type-dropdown';
import type { CreateRequestType } from '../hooks/use-request';
import { asOwnEdit } from '../own-edits';
import { debugPath, requestPath } from './paths';

export interface McpRequestLoaderData {
  activeRequest: McpRequest;
  activeRequestMeta: RequestMeta;
  activeResponse: null;
  responses: [];
  requestVersions: [];
}

export interface WebSocketRequestLoaderData {
  activeRequest: WebSocketRequest;
  activeRequestMeta: RequestMeta;
  activeResponse: WebSocketResponse | null;
  responses: WebSocketResponse[];
  requestVersions: RequestVersion[];
}
export interface GrpcRequestLoaderData {
  activeRequest: GrpcRequest;
  activeRequestMeta: GrpcRequestMeta;
  activeResponse: null;
  responses: [];
  requestVersions: RequestVersion[];
}
export interface RequestLoaderData {
  activeRequest: Request;
  activeRequestMeta: RequestMeta;
  activeResponse: Response | null;
  responses: Response[];
  requestVersions: RequestVersion[];
  // saved responses, for the Examples tab and the mock server
  examples?: ResponseExample[];
}

// A Content-Disposition header's file name, without any folders a server puts
// in it (../../etc/passwd), or '' without one. Many servers send headers that
// don't parse (filename=my file.pdf, or a ; at the end), so then it's looked for.
export const dispositionFilename = (header: string) => {
  let filename = '';
  try {
    filename = contentDisposition.parse(header).parameters.filename || '';
  } catch {
    const at = header.toLowerCase().indexOf('filename=');
    const value = at === -1 ? '' : header.slice(at + 'filename='.length).trim();
    filename = (value.startsWith('"') ? value.slice(1).split('"')[0] : value.split(';')[0]).trim();
  }
  const name = path.basename(filename);
  return name === '.' || name === '..' ? '' : name;
};

const LAST_ACTIVE_EVERY_MS = 60_000;

export const loader: LoaderFunction = async ({ params }): Promise<RequestLoaderData | WebSocketRequestLoaderData | GrpcRequestLoaderData | McpRequestLoaderData> => {
  const { organizationId, projectId, requestId, workspaceId } = params;
  guard(requestId, 'Request ID is required');
  guard(workspaceId, 'Workspace ID is required');
  const activeRequest = await requestOperations.getById(requestId);
  if (!activeRequest) {
    throw redirect(debugPath({ organizationId, projectId, workspaceId }));
  }
  const activeWorkspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);

  guard(activeWorkspaceMeta, 'Active workspace meta not found');
  // NOTE: loaders shouldnt mutate data, this should be moved somewhere else
  // That this request is the one open, and when it last was (the request
  // switcher's recent order): written when another was open, and otherwise at
  // most once a minute. The loader runs on every revalidation, every save in
  // the window, and each write is sent to every window.
  const switched = activeWorkspaceMeta.activeRequestId !== requestId;
  if (switched) {
    await models.workspaceMeta.update(activeWorkspaceMeta, { activeRequestId: requestId });
  }
  const fresh = (meta: { lastActive: number } | null) => !!meta && !switched && Date.now() - meta.lastActive < LAST_ACTIVE_EVERY_MS;
  if (isGrpcRequestId(requestId)) {
    const meta = await models.grpcRequestMeta.getByParentId(requestId);
    return {
      activeRequest,
      activeRequestMeta: meta && fresh(meta) ? meta : await models.grpcRequestMeta.updateOrCreateByParentId(requestId, { lastActive: Date.now() }),
      activeResponse: null,
      responses: [],
      requestVersions: [],
    } as GrpcRequestLoaderData;
  }
  const meta = await models.requestMeta.getByParentId(requestId);
  const activeRequestMeta = meta && fresh(meta) ? meta : await models.requestMeta.updateOrCreateByParentId(requestId, { lastActive: Date.now() });
  guard(activeRequestMeta, 'Request meta not found');
  // its results stay in the pane, rather than a response history
  if (isMcpRequestId(requestId)) {
    return { activeRequest, activeRequestMeta, activeResponse: null, responses: [], requestVersions: [] } as McpRequestLoaderData;
  }
  const { filterResponsesByEnv } = await models.settings.getOrCreate();

  const responseModelName = isWebSocketRequestId(requestId) ? 'webSocketResponse' : 'response';
  const activeResponse = activeRequestMeta.activeResponseId
    ? await models[responseModelName].getById(activeRequestMeta.activeResponseId)
    : await models[responseModelName].getLatestForRequest(requestId, activeWorkspaceMeta.activeEnvironmentId);
  const allResponses = await models[responseModelName].findByParentId(requestId) as (Response | WebSocketResponse)[];
  const filteredResponses = allResponses
    .filter((r: Response | WebSocketResponse) => r.environmentId === activeWorkspaceMeta.activeEnvironmentId);
  const responses = (filterResponsesByEnv ? filteredResponses : allResponses)
    .sort((a: BaseModel, b: BaseModel) => (a.created > b.created ? -1 : 1));
  return {
    activeRequest,
    activeRequestMeta,
    activeResponse,
    responses,
    requestVersions: await models.requestVersion.findByParentId(requestId),
    ...(responseModelName === 'response' ? { examples: await models.responseExample.findByParentId(requestId) } : {}),
  } as RequestLoaderData | WebSocketRequestLoaderData;
};

export const createRequestAction: ActionFunction = async ({ request, params }) => {
  const { organizationId, projectId, workspaceId } = params;
  guard(typeof workspaceId === 'string', 'Workspace ID is required');
  const { requestType, parentId, req } = await request.json() as { requestType: CreateRequestType; parentId?: string; req?: Request };

  let activeRequestId;
  if (requestType === 'HTTP') {
    activeRequestId = (await models.request.create({
      parentId: parentId || workspaceId,
      method: METHOD_GET,
      name: 'New Request',
      headers: [{ name: 'User-Agent', value: `insomnium/${version}` }],
    }))._id;
  }
  if (requestType === 'gRPC') {
    activeRequestId = (await models.grpcRequest.create({
      parentId: parentId || workspaceId,
      name: 'New Request',
    }))._id;
  }
  if (requestType === 'GraphQL') {
    activeRequestId = (await models.request.create({
      parentId: parentId || workspaceId,
      method: METHOD_POST,
      headers: [
        { name: 'User-Agent', value: `insomnium/${version}` },
        { name: 'Content-Type', value: CONTENT_TYPE_JSON },
      ],
      body: {
        mimeType: CONTENT_TYPE_GRAPHQL,
        text: '',
      },
      name: 'New Request',
    }))._id;
  }
  if (requestType === 'Event Stream') {
    activeRequestId = (await models.request.create({
      parentId: parentId || workspaceId,
      method: METHOD_GET,
      url: '',
      headers: [
        { name: 'User-Agent', value: `insomnium/${version}` },
        { name: 'Accept', value: CONTENT_TYPE_EVENT_STREAM },
      ],
      name: 'New Event Stream',
    }))._id;
  }
  // a streamed chat completion: an Event Stream request to the AI assistant's
  // endpoint, or Ollama's, without its key (requests are exported and synced)
  if (requestType === 'LLM') {
    const settings = await models.settings.getOrCreate();
    const base = (settings.aiBaseUrl || '').trim().replace(/\/+$/, '') || 'http://localhost:11434/v1';
    activeRequestId = (await models.request.create({
      parentId: parentId || workspaceId,
      name: 'New LLM Request',
      method: METHOD_POST,
      url: `${base}/chat/completions`,
      headers: [
        { name: 'User-Agent', value: `insomnium/${version}` },
        { name: 'Accept', value: CONTENT_TYPE_EVENT_STREAM },
        { name: 'Content-Type', value: CONTENT_TYPE_JSON },
      ],
      body: {
        mimeType: CONTENT_TYPE_JSON,
        text: JSON.stringify({
          model: settings.aiModel || 'llama3.2',
          stream: true,
          stream_options: { include_usage: true },
          messages: [{ role: 'user', content: 'Say hello in five words.' }],
        }, null, 2),
      },
    }))._id;
  }
  if (requestType === 'MCP') {
    activeRequestId = (await models.mcpRequest.create({
      parentId: parentId || workspaceId,
      name: 'New MCP Request',
    }))._id;
  }
  if (requestType === 'WebSocket') {
    activeRequestId = (await models.webSocketRequest.create({
      parentId: parentId || workspaceId,
      name: 'New WebSocket Request',
      headers: [{ name: 'User-Agent', value: `insomnium/${version}` }],
    }))._id;
  }
  if (requestType === 'From Curl') {
    if (!req) {
      return null;
    }
    try {
      activeRequestId = (await models.request.create({
        parentId: parentId || workspaceId,
        // from a description, the model names it
        ...(req.name ? { name: req.name } : {}),
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body as RequestBody,
        authentication: req.authentication,
        parameters: req.parameters as RequestParameter[],
      }))._id;
    } catch (error) {
      console.error(error);
      return null;
    }
  }
  guard(typeof activeRequestId === 'string', 'Request ID is required');
  models.stats.incrementCreatedRequests();

  return redirect(requestPath({ organizationId, projectId, workspaceId }, activeRequestId));
};

// a body of the same type with another charset is an edit of it, not another kind of body
const withoutParameters = (mimeType?: string | null) => typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : mimeType;

// ARCHY NOTE: ACTUAL REQUEST UPDATE IS HERE after
export const updateRequestAction: ActionFunction = async ({ request, params }) => {
  const { requestId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const req = await requestOperations.getById(requestId);
  guard(req, 'Request not found');
  const patch = await request.json();

  // TODO: if gRPC, we should also copy the protofile to the destination workspace - INS-267
  const isMimeTypeChanged = isRequest(req) && patch.body && withoutParameters(patch.body.mimeType) !== withoutParameters(req.body.mimeType);
  if (isMimeTypeChanged) {
    // (the headers change under their editor, so this one isn't an editor's own edit)
    await requestOperations.update(req, { ...patch, ...updateMimeType(req, patch.body?.mimeType) });
    return null;
  }

  await asOwnEdit(requestId, () => requestOperations.update(req, patch));
  return null;
};

export const deleteRequestAction: ActionFunction = async ({ request, params }) => {
  const { organizationId, projectId, workspaceId } = params;
  guard(typeof workspaceId === 'string', 'Workspace ID is required');
  const formData = await request.formData();
  const id = formData.get('id') as string;
  const req = await requestOperations.getById(id);
  guard(req, 'Request not found');
  models.stats.incrementDeletedRequests();
  await requestOperations.remove(req);
  const workspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);
  guard(workspaceMeta, 'Workspace meta not found');
  if (workspaceMeta.activeRequestId === id) {
    await models.workspaceMeta.updateByParentId(workspaceId, { activeRequestId: null });
    return redirect(debugPath({ organizationId, projectId, workspaceId }));
  }
  return null;
};

export const duplicateRequestAction: ActionFunction = async ({ request, params }) => {
  const { workspaceId, requestId } = params;
  guard(typeof workspaceId === 'string', 'Workspace ID is required');
  guard(typeof requestId === 'string', 'Request ID is required');
  const { name, parentId } = await request.json();

  const req = await requestOperations.getById(requestId);
  guard(req, 'Request not found');
  if (parentId) {
    const workspace = await models.workspace.getById(parentId);
    guard(workspace, 'Workspace is required');
    // TODO: if gRPC, we should also copy the protofile to the destination workspace - INS-267
    // Move to top of sort order
    const newRequest = await requestOperations.duplicate(req, { name, parentId, metaSortKey: -1e9 });
    guard(newRequest, 'Failed to duplicate request');
    models.stats.incrementCreatedRequests();
    return null;
  }
  const newRequest = await requestOperations.duplicate(req, { name });
  guard(newRequest, 'Failed to duplicate request');
  models.stats.incrementCreatedRequests();
  // opened by the caller: a redirect from here is dropped, as the database's
  // change (which arrives first) revalidates the routes
  return { duplicatedId: newRequest._id };
};

export const updateRequestMetaAction: ActionFunction = async ({ request, params }) => {
  const { requestId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const patch = await request.json() as Partial<RequestMeta | GrpcRequestMeta>;
  if (isGrpcRequestId(requestId)) {
    await models.grpcRequestMeta.updateOrCreateByParentId(requestId, patch);
    return null;
  }
  await models.requestMeta.updateOrCreateByParentId(requestId, patch);
  return null;
};
interface WebSocketConnectParams {
  url: string;
  headers: RequestHeader[];
  authentication: RequestAuthentication;
  cookieJar: CookieJar;
  suppressUserAgent: boolean;
  graphqlSubscription?: GraphqlSubscription;
  socketIo?: SocketIoOptions;
  mqtt?: MqttOptions;
  // sent once connected: the message editor's, when Send connects
  initialPayload?: string;
  initialPayloadBinary?: BinaryEncoding;
}
export type ConnectActionParams = WebSocketConnectParams | EventStreamConnection;
export const connectAction: ActionFunction = async ({ request, params }) => {
  const { requestId, workspaceId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const req = await requestOperations.getById(requestId);
  guard(req, 'Request not found');
  guard(workspaceId, 'Workspace ID is required');
  const rendered = await request.json() as ConnectActionParams;
  if (isWebSocketRequestId(requestId)) {
    // (not waited for: a server may never answer, and the response shows once
    // there is one: revalidate-on-changes.ts)
    window.main.webSocket.open({
      requestId,
      workspaceId,
      url: rendered.url,
      headers: rendered.headers,
      authentication: rendered.authentication,
      cookieJar: rendered.cookieJar,
      graphqlSubscription: 'graphqlSubscription' in rendered ? rendered.graphqlSubscription : undefined,
      socketIo: 'socketIo' in rendered ? rendered.socketIo : undefined,
      mqtt: 'mqtt' in rendered ? rendered.mqtt : undefined,
      initialPayload: 'initialPayload' in rendered ? rendered.initialPayload : undefined,
      initialPayloadBinary: 'initialPayloadBinary' in rendered ? rendered.initialPayloadBinary : undefined,
    });
  }
  if (isEventStreamRequest(req)) {
    // the url bar sends a renderEventStreamConnection result for event streams
    window.main.curl.open({ requestId, workspaceId, ...rendered as EventStreamConnection });
  }
  return null;
};
const writeToDownloadPath = async (downloadPathAndName: string, responsePatch: ResponsePatch, requestMeta: RequestMeta, maxHistoryResponses: number) => {
  guard(downloadPathAndName, 'filename should be set by now');

  const readStream = models.response.getBodyStream(responsePatch);
  const error = !readStream || typeof readStream === 'string'
    ? new Error('the response body could not be read')
    : await writeToFile(downloadPathAndName, readStream);

  if (error) {
    console.warn('Failed to download request after sending', downloadPathAndName, error);
  }
  responsePatch.error = error
    ? `Failed to save to ${downloadPathAndName}: ${error.message}`
    : `Saved to ${downloadPathAndName}`;
  const response = await models.response.create(responsePatch, maxHistoryResponses);
  await models.requestMeta.update(requestMeta, { activeResponseId: response._id });
  return null;
};
export interface SendActionParams {
  renderedRequest: RenderedRequest;
  shouldPromptForPathAfterResponse?: boolean;
  // what the pre-request script logged, kept with the response
  preRequestLogs?: ScriptLog[];
  // the variables it set, for rendering the request again here
  scriptVariables?: Record<string, unknown>;
}
export const sendAction: ActionFunction = async ({ request, params }) => {
  const { requestId, workspaceId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const req = await requestOperations.getById(requestId) as Request;
  guard(req, 'Request not found');
  guard(workspaceId, 'Workspace ID is required');
  const {
    environment,
    settings,
    clientCertificates,
    caCert,
    activeEnvironmentId } = await fetchRequestData(requestId);
  const { renderedRequest, shouldPromptForPathAfterResponse, preRequestLogs, scriptVariables } = await request.json() as SendActionParams;
  // the context for the response hooks, rendered with the variables the send was
  const renderResult = await tryToInterpolateRequest(req, environment._id, RENDER_PURPOSE_SEND, undefined, scriptVariables);

  const response = await sendCurlAndWriteTimeline(
    renderedRequest,
    clientCertificates,
    caCert,
    settings,
  );
  const responsePatch = await responseTransform(response, activeEnvironmentId, renderedRequest, renderResult.context, { preRequestLogs });
  if (!await requestOperations.getById(requestId)) {
    // deleted while it was under way: nothing would delete these with it
    removeFiles(responsePatch.bodyPath || '', responsePatch.timelinePath || '');
    return null;
  }
  const requestMeta = await models.requestMeta.getOrCreateByParentId(requestId);
  const is2XXWithBodyPath = responsePatch.statusCode && responsePatch.statusCode >= 200 && responsePatch.statusCode < 300 && responsePatch.bodyPath;
  // asked for now (Send And Download), or for each send (Download After Send)
  const shouldWriteToFile = (shouldPromptForPathAfterResponse || requestMeta.downloadPath) && is2XXWithBodyPath;
  const header = getContentDispositionHeader(responsePatch.headers || []);
  const name = (header && dispositionFilename(header.value))
    || `${req.name.replace(/\s/g, '-').toLowerCase()}.${responsePatch.contentType && mimeExtension(responsePatch.contentType) || 'unknown'}`;
  const showResponse = async () => {
    const response = await models.response.create(responsePatch, settings.maxHistoryResponses);
    await models.requestMeta.update(requestMeta, { activeResponseId: response._id });
    return null;
  };
  if (!shouldWriteToFile) {
    return showResponse();
  }
  if (requestMeta.downloadPath) {
    return writeToDownloadPath(path.join(requestMeta.downloadPath, name), responsePatch, requestMeta, settings.maxHistoryResponses);
  } else {
    // the last file saved: the next is offered beside it
    const last = window.localStorage.getItem('insomnia.sendAndDownloadLocation');
    const defaultPath = last ? path.join(path.dirname(last), name) : name;
    const { filePath } = await window.dialog.showSaveDialog({
      title: 'Select Download Location',
      buttonLabel: 'Save',
      defaultPath,
    });
    if (!filePath) {
      // it was sent all the same: only the file isn't wanted
      return showResponse();
    }
    window.localStorage.setItem('insomnia.sendAndDownloadLocation', filePath);
    return writeToDownloadPath(filePath, responsePatch, requestMeta, settings.maxHistoryResponses);
  }
};
export const deleteAllResponsesAction: ActionFunction = async ({ params }) => {
  const { workspaceId, requestId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const req = await requestOperations.getById(requestId);
  guard(req, 'Request not found');
  guard(workspaceId, 'Workspace ID is required');
  const workspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);
  guard(workspaceMeta, 'Active workspace meta not found');
  if (isWebSocketRequestId(requestId)) {
    await models.webSocketResponse.removeForRequest(requestId, workspaceMeta.activeEnvironmentId);
  } else {
    await models.response.removeForRequest(requestId, workspaceMeta.activeEnvironmentId);
  }
  return null;
};

export const deleteResponseAction: ActionFunction = async ({ request, params }) => {
  const { workspaceId, requestId } = params;
  guard(typeof requestId === 'string', 'Request ID is required');
  const req = await requestOperations.getById(requestId);
  guard(req, 'Request not found');
  const { responseId } = await request.json();
  guard(typeof responseId === 'string', 'Response ID is required');
  guard(workspaceId, 'Workspace ID is required');
  const workspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);
  guard(workspaceMeta, 'Active workspace meta not found');
  // the request goes back to what the next response was sent with, unless that loses edits
  const unsentEdits = await models.requestVersion.hasUnsentEdits(req);
  if (isWebSocketRequestId(requestId)) {
    const res = await models.webSocketResponse.getById(responseId);
    guard(res, 'Response not found');
    await models.webSocketResponse.remove(res);
    const response = await models.webSocketResponse.getLatestForRequest(requestId, workspaceMeta.activeEnvironmentId);
    if (response?.requestVersionId && !unsentEdits) {
      await models.requestVersion.restore(response.requestVersionId);
    }
    await models.requestMeta.updateOrCreateByParentId(requestId, { activeResponseId: response?._id || null });
  } else {
    const res = await models.response.getById(responseId);
    guard(res, 'Response not found');
    await models.response.remove(res);
    const response = await models.response.getLatestForRequest(requestId, workspaceMeta.activeEnvironmentId);
    if (response?.requestVersionId && !unsentEdits) {
      await models.requestVersion.restore(response.requestVersionId);
    }
    await models.requestMeta.updateOrCreateByParentId(requestId, { activeResponseId: response?._id || null });
  }

  return null;
};
