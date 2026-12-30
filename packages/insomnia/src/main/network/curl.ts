import { Curl, CurlInfoDebug, type HeaderInfo } from '@getinsomnia/node-libcurl';
import electron, { BrowserWindow, ipcMain } from 'electron';
import { v4 as uuidV4 } from 'uuid';

import { describeByteSize, generateId, getSetCookieHeaders } from '../../common/misc';
import * as models from '../../models';
import type { Response } from '../../models/response';
import { metadataGuarded } from '../../network/metadata-hosts';
import { assertPlainUrl } from '../../network/plain-url';
import { hasRequestPolicy } from '../../network/request-policy';
import { urlMatchesCertHost } from '../../network/url-matches-cert-host';
import { setDefaultProtocol } from '../../utils/url/protocol';
import { getCaBundle } from './ca-bundle';
import { ConnectionLogs, findEvents, findEventsSince, headerList, saveErrorResponse, saveResponse, storeSetCookies } from './connection-log';
import { buildEventStreamCurlRequest, type EventStreamConnection } from './event-stream-request';
import { createConfiguredCurlInstance, setCurlMethod } from './libcurl-promise';
import { proxyFor } from './proxy';

interface CurlConnection extends Curl {
  _id: string;
  requestId: string;
}

interface CurlOpenEvent {
  _id: string;
  requestId: string;
  type: 'open';
  timestamp: number;
}

export interface CurlMessageEvent {
  _id: string;
  requestId: string;
  type: 'message';
  timestamp: number;
  data: string;
  direction: 'OUTGOING' | 'INCOMING';
}

interface CurlErrorEvent {
  _id: string;
  requestId: string;
  type: 'error';
  timestamp: number;
  message: string;
  error: Error;
}

interface CurlCloseEvent {
  _id: string;
  requestId: string;
  type: 'close';
  timestamp: number;
  statusCode: number;
  reason: string;
  wasClean: boolean;
  code: number;
}

export type CurlEvent =
  | CurlOpenEvent
  | CurlMessageEvent
  | CurlErrorEvent
  | CurlCloseEvent;

const CurlConnections = new Map<string, Curl>();
// asked for, but its connection isn't there yet
const Opening = new Set<string>();
// the window that connected each request (its webContents' id); none for an MCP client's
const OpenedBy = new Map<string, number>();
const logs = new ConnectionLogs();

const parseHeadersAndBuildTimeline = (url: string, headersWithStatus: HeaderInfo) => {
  const { result, ...headers } = headersWithStatus;
  const statusMessage = result?.reason || '';
  const statusCode = result?.code || 0;
  const httpVersion = result?.version;
  const responseHeaders = headerList(headers);
  const timeline = [
    { value: `Preparing request to ${url}`, name: 'Text', timestamp: Date.now() },
  ];
  return { timeline, responseHeaders, statusCode, statusMessage, httpVersion };
};
interface OpenCurlRequestOptions extends EventStreamConnection {
  requestId: string;
  workspaceId: string;
  initialPayload?: string;
}
const openCurlConnection = async (
  event: Electron.IpcMainInvokeEvent | null,
  options: OpenCurlRequestOptions
): Promise<void> => {
  if (CurlConnections.has(options.requestId) || Opening.has(options.requestId)) {
    // not the URL: it can carry an API key query param
    console.warn('Connection still open for ' + options.requestId);
    return;
  }
  if (event) {
    OpenedBy.set(options.requestId, event.sender.id);
  } else {
    OpenedBy.delete(options.requestId);
  }
  Opening.add(options.requestId);
  broadcastConnecting(options.requestId);
  try {
    await startCurlConnection(options);
  } finally {
    Opening.delete(options.requestId);
    broadcastConnecting(options.requestId);
  }
};

// asked for, and not answered yet: the window offers to stop it
const Answered = new Set<string>();
const isConnecting = (requestId: string) => Opening.has(requestId) || (CurlConnections.has(requestId) && !Answered.has(requestId));
const broadcastConnecting = (requestId: string) => {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(`curl.${requestId}.connecting`, isConnecting(requestId));
  }
};
const startCurlConnection = async (options: OpenCurlRequestOptions): Promise<void> => {
  const request = await models.request.getById(options.requestId);
  const responseId = generateId('res');
  if (!request) {
    console.warn('Could not find request for ' + options.requestId);
    return;
  }

  const { eventLogPath: responseBodyPath, timelinePath } = logs.open(options.requestId, responseId);

  const workspaceMeta = await models.workspaceMeta.getOrCreateByParentId(options.workspaceId);
  // as the workspace has it, as HTTP and WebSocket responses are saved: the
  // history is filtered by it
  const responseEnvironmentId = workspaceMeta.activeEnvironmentId ?? null;

  try {
    if (!options.url) {
      throw new Error('URL is required');
    }
    if ((metadataGuarded() || hasRequestPolicy()) && !options.socketPath) {
      assertPlainUrl(options.url);
    }
    const caCert = await models.caCertificate.findByParentId(options.workspaceId);
    const caCertficatePath = caCert?.disabled === false ? caCert.path : null;
    const readyStateChannel = `curl.${request._id}.readyState`;

    const settings = await models.settings.getOrCreate();
    const caCertificate = await getCaBundle(caCertficatePath, settings.useSystemCertificates);
    const systemProxy = !settings.proxyEnabled && settings.useSystemProxy ? await proxyFor(options.url, settings) : null;
    const start = performance.now();
    const clientCertificates = await models.clientCertificate.findByParentId(options.workspaceId);
    const filteredClientCertificates = clientCertificates.filter(c => !c.disabled && urlMatchesCertHost(setDefaultProtocol(c.host, 'https:'), options.url));
    const { req, requestBody, headerStrings } = buildEventStreamCurlRequest(options);
    const { curl, debugTimeline, refusedAddress } = createConfiguredCurlInstance({
      // (libcurl would show the certificate to wherever a redirect leads)
      req: filteredClientCertificates.length ? { ...req, settingFollowRedirects: 'off' } : req,
      finalUrl: options.url,
      settings,
      caCert: caCertificate,
      certificates: filteredClientCertificates,
      socketPath: options.socketPath,
      systemProxy,
      refuseMetadata: metadataGuarded(),
    });
    setCurlMethod(curl, req.method);
    // the request timeout still bounds connecting, so a dead host fails
    if (settings.timeout > 0) {
      curl.setOpt(Curl.option.CONNECTTIMEOUT_MS, settings.timeout);
    }
    if (requestBody !== undefined) {
      curl.setOpt(Curl.option.POSTFIELDS, requestBody);
    }
    debugTimeline.forEach(entry => logs.timeline(options.requestId, entry));
    CurlConnections.set(options.requestId, curl);
    CurlConnections.get(options.requestId)?.setOpt(Curl.option.HTTPHEADER, headerStrings);
    CurlConnections.get(options.requestId)?.on('error', async (curlError, errorCode) => {
      const refused = refusedAddress();
      const error = refused ? new Error(`Refusing to connect to ${refused}: cloud metadata addresses are blocked`) : curlError;
      const errorEvent: CurlErrorEvent = {
        _id: uuidV4(),
        requestId: options.requestId,
        message: error.message,
        type: 'error',
        error,
        timestamp: Date.now(),
      };
      console.error('curl - error: ', error, errorCode);
      deleteRequestMaps(request._id, error.message, errorEvent);
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(readyStateChannel, false);
      }
      curl.close();
      if (errorCode) {
        const res = await models.response.getById(responseId);
        if (!res) {
          createErrorResponse(responseId, request._id, responseEnvironmentId, timelinePath, error.message || 'Something went wrong');
        }
      }
    });

    // the stream opens as its request goes out: a model's first token and whole
    // reply are timed from here, not from the reply's first chunk
    let opened = false;
    CurlConnections.get(options.requestId)?.setOpt(Curl.option.DEBUGFUNCTION, (infoType, buffer) => {
      if (infoType === CurlInfoDebug.HeaderOut && !opened) {
        opened = true;
        const openEvent: CurlOpenEvent = { _id: uuidV4(), requestId: options.requestId, type: 'open', timestamp: Date.now() };
        logs.event(options.requestId, openEvent);
      }
      const isSSLData = infoType === CurlInfoDebug.SslDataIn || infoType === CurlInfoDebug.SslDataOut;
      const isEmpty = buffer.length === 0;
      // Don't show cookie setting because this will display every domain in the jar
      const isAddCookie = infoType === CurlInfoDebug.Text && buffer.toString('utf8').indexOf('Added cookie') === 0;
      if (isSSLData || isEmpty || isAddCookie) {
        return 0;
      }

      // NOTE: resolves "Text" from CurlInfoDebug[CurlInfoDebug.Text]
      let name = CurlInfoDebug[infoType] as keyof typeof CurlInfoDebug;
      let timelineMessage;
      const isRequestData = infoType === CurlInfoDebug.DataOut;
      if (isRequestData) {
        // Ignore large post data messages
        const isLessThan10KB = buffer.length / 1024 < (settings.maxTimelineDataSizeKB || 1);
        timelineMessage = isLessThan10KB ? buffer.toString('utf8') : `(${describeByteSize(buffer.length)} hidden)`;
      }
      const isResponseData = infoType === CurlInfoDebug.DataIn;
      if (isResponseData) {
        timelineMessage = `Received ${describeByteSize(buffer.length)} chunk`;
        name = 'Text';
      }
      const value = timelineMessage || buffer.toString('utf8');
      logs.timeline(options.requestId, { name, value, timestamp: Date.now() });
      return 0;
    });

    // The response, once its headers are in: with the body's first chunk, or at
    // the end when there's none. Each chunk goes to the event log as it arrives,
    // from WRITEFUNCTION: node-libcurl's StreamResponse pauses the transfer at
    // the first chunk and resumes it from the progress callback, which libcurl
    // 8.17+ doesn't call for a paused transfer, so a stream stalled there.
    let responded: Promise<void> | undefined;
    const respond = () => responded ??= (async () => {
      Answered.add(options.requestId);
      broadcastConnecting(options.requestId);
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(readyStateChannel, true);
      }
      // the last response's, after any redirects
      const allHeaders = (curl as unknown as { getHeaders: () => HeaderInfo[] }).getHeaders();
      const headersWithStatus = allHeaders[allHeaders.length - 1] || { result: { code: 0, reason: '', version: '' } } as HeaderInfo;
      const { timeline, responseHeaders, statusCode, statusMessage, httpVersion } = parseHeadersAndBuildTimeline(options.url, headersWithStatus);

      const responsePatch: Partial<Response> = {
        _id: responseId,
        parentId: request._id,
        environmentId: responseEnvironmentId,
        headers: responseHeaders,
        url: options.url,
        statusCode,
        statusMessage,
        httpVersion,
        elapsedTime: performance.now() - start,
        timelinePath,
        bodyPath: responseBodyPath,
        settingSendCookies: req.settingSendCookies,
        settingStoreCookies: req.settingStoreCookies,
        bodyCompression: null,
      };
      await saveResponse(models.response, request._id, responsePatch, settings.maxHistoryResponses);

      if (req.settingStoreCookies && getSetCookieHeaders(responseHeaders).length) {
        // the last hop's cookies are that URL's, after any redirects
        const currentUrl = String(curl.getInfo(Curl.info.EFFECTIVE_URL) || req.url);
        await storeSetCookies({ headers: responseHeaders, currentUrl, cookieJar: options.cookieJar, timeline });
      }
      timeline.forEach(entry => logs.timeline(options.requestId, entry));
    })();

    const decoder = new TextDecoder('utf-8');
    curl.setOpt(Curl.option.WRITEFUNCTION, (chunk: Buffer) => {
      respond();
      const messageEvent: CurlMessageEvent = {
        _id: uuidV4(),
        requestId: options.requestId,
        // a character split across chunks waits for the next one
        data: decoder.decode(chunk, { stream: true }),
        type: 'message',
        timestamp: Date.now(),
        direction: 'INCOMING',
      };
      logs.event(options.requestId, messageEvent);
      return chunk.length;
    });

    // the remote server closed the stream cleanly
    curl.on('end', async () => {
      await respond();
      deleteRequestMaps(request._id, 'Closed by the server');
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(readyStateChannel, false);
      }
      curl.close();
    });
    if (!Opening.has(options.requestId)) {
      // closed, or its request deleted, while it was getting ready
      curl.close();
      deleteRequestMaps(request._id, 'Closing connection');
      return;
    }
    curl.perform();
  } catch (e) {
    console.error('unhandled error:', e);

    deleteRequestMaps(request._id, e.message || 'Something went wrong');
    createErrorResponse(responseId, request._id, responseEnvironmentId, timelinePath, e.message || 'Something went wrong');
  }
};

const createErrorResponse = (responseId: string, requestId: string, environmentId: string | null, timelinePath: string, message: string) =>
  saveErrorResponse(models.response, responseId, requestId, environmentId, timelinePath, message);

const deleteRequestMaps = async (requestId: string, message: string, event?: CurlCloseEvent | CurlErrorEvent) => {
  logs.close(requestId, message, event);
  CurlConnections.delete(requestId);
  Answered.delete(requestId);
  broadcastConnecting(requestId);
};

const getCurlReadyState = async (
  options: { requestId: string }
): Promise<CurlConnection['isOpen']> => {
  return CurlConnections.get(options.requestId)?.isOpen ?? false;
};

const closeCurlConnection = (
  options: { requestId: string }
): void => {
  Opening.delete(options.requestId);
  if (!CurlConnections.get(options.requestId)) {
    return;
  }
  const readyStateChannel = `curl.${options.requestId}.readyState`;
  const statusCode = +(CurlConnections.get(options.requestId)?.getInfo(Curl.info.HTTP_CONNECTCODE) || 0);
  const closeEvent: CurlCloseEvent = {
    _id: uuidV4(),
    requestId: options.requestId,
    type: 'close',
    timestamp: Date.now(),
    statusCode,
    reason: '',
    code: 0,
    wasClean: true,
  };
  CurlConnections.get(options.requestId)?.close();
  deleteRequestMaps(options.requestId, 'Closing connection', closeEvent);
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(readyStateChannel, false);
  }
};

// (a closed connection left in the map would keep its request from connecting again)
const closeAllCurlConnections = (): void => new Set([...Opening, ...CurlConnections.keys()]).forEach(requestId => closeCurlConnection({ requestId }));

// the ones a window connected, not another window's or an MCP client's
export const closeCurlConnectionsOf = (senderId: number): void => [...Opening, ...CurlConnections.keys()]
  .filter(requestId => OpenedBy.get(requestId) === senderId)
  .forEach(requestId => closeCurlConnection({ requestId }));

const findMany = async (
  options: { responseId: string }
): Promise<CurlEvent[]> => {
  const response = await models.response.getById(options.responseId);
  return findEvents<CurlEvent>(response?.bodyPath);
};

// what a window polling the log doesn't have yet
const findSince = async (
  options: { responseId: string; known: number }
): Promise<{ total: number; added: CurlEvent[] }> => {
  const response = await models.response.getById(options.responseId);
  return findEventsSince<CurlEvent>(response?.bodyPath, options.known);
};

export interface CurlBridgeAPI {
  open: (options: OpenCurlRequestOptions) => void;
  close: (options: { requestId: string }) => void;
  closeAll: typeof closeAllCurlConnections;
  // only the ones this window connected
  closeOwn: () => void;
  readyState: {
    getCurrent: typeof getCurlReadyState;
    isConnecting: (options: { requestId: string }) => Promise<boolean>;
  };
  event: {
    findMany: typeof findMany;
    findSince: typeof findSince;
  };
}
// the same connections, for an MCP client (main/mcp/tools/streams.ts); the
// window sees them as it sees its own
export const eventStreams = {
  open: (options: OpenCurlRequestOptions) => openCurlConnection(null, options),
  close: (requestId: string) => closeCurlConnection({ requestId }),
  isOpen: (requestId: string) => getCurlReadyState({ requestId }),
  events: (responseId: string) => findMany({ responseId }),
};

export const registerCurlHandlers = () => {
  ipcMain.handle('curl.open', openCurlConnection);
  ipcMain.on('curl.close', (_, options: Parameters<typeof closeCurlConnection>[0]) => closeCurlConnection(options));
  ipcMain.on('curl.closeAll', closeAllCurlConnections);
  ipcMain.on('curl.closeOwn', event => closeCurlConnectionsOf(event.sender.id));
  ipcMain.handle('curl.readyState', (_, options: Parameters<typeof getCurlReadyState>[0]) => getCurlReadyState(options));
  ipcMain.handle('curl.connecting', (_, { requestId }: { requestId: string }) => isConnecting(requestId));
  ipcMain.handle('curl.event.findMany', (_, options: Parameters<typeof findMany>[0]) => findMany(options));
  ipcMain.handle('curl.event.findSince', (_, options: Parameters<typeof findSince>[0]) => findSince(options));
};

electron.app.on('window-all-closed', closeAllCurlConnections);
