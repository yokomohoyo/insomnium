import { type Call, type Client, type ClientDuplexStream, type ClientReadableStream, makeGenericClientConstructor, Metadata, type ServiceError, status, type StatusObject } from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import electron, { ipcMain, type IpcMainEvent } from 'electron';
import * as grpcReflection from 'grpc-reflection-js';

import type { RenderedGrpcRequest, RenderedGrpcRequestBody } from '../../common/render';
import * as models from '../../models';
import type { GrpcRequest, GrpcRequestHeader } from '../../models/grpc-request';
import { getAuthHeaders } from '../../network/authentication';
import { parseGrpcUrl } from '../../network/grpc/parse-grpc-url';
import { type FetchedProto, fetchProto, type ProtoFetchTokens } from '../../network/grpc/proto-fetcher';
import { writeProtoFile } from '../../network/grpc/write-proto-file';
import { checkGrpcPolicy } from '../../network/request-policy';
import { guard } from '../../utils/guard';
import { assertGrpcAuthSupported, getGrpcCredentials } from '../network/grpc-credentials';
import { type GrpcStatus, plainMetadata } from '../network/grpc-metadata';
import { makeGrpcClient } from '../network/proxy';
import { asServiceDefinition, grpcOptions, loadMethod, loadProto, validateProto } from '../proto-worker';
import { generateRequestTemplate, mockRequestMethods } from './automock';

// What a response sends besides its messages: its headers (the initial
// metadata), and its status with the trailers
export const forwardStatusAndMetadata = (event: Pick<IpcMainEvent, 'reply'>, call: Pick<Call, 'on'>, requestId: string) => {
  call.on('metadata', (metadata: Metadata) => event.reply('grpc.metadata', requestId, plainMetadata(metadata)));
  call.on('status', (status: StatusObject) => event.reply('grpc.status', requestId, { ...status, metadata: plainMetadata(status.metadata) } satisfies GrpcStatus));
};

const grpcCalls = new Map<string, Call>();
// requests whose call isn't made yet: the method's loading, or the client's connecting
const startingCalls = new Map<string, { cancelled: boolean }>();
// the window that started each request's latest call (its webContents' id)
const startedBy = new Map<string, number>();
interface GrpcIpcRequestParams {
  request: RenderedGrpcRequest;
}

interface GrpcIpcMessageParams {
  requestId: string;
  body: RenderedGrpcRequestBody;
}
export interface gRPCBridgeAPI {
  start: (options: GrpcIpcRequestParams) => void;
  sendMessage: (options: GrpcIpcMessageParams) => void;
  commit: typeof commit;
  cancel: typeof cancel;
  loadMethods: typeof loadMethods;
  loadMethodsFromReflection: typeof loadMethodsFromReflection;
  fetchProto: (url: string, tokens?: ProtoFetchTokens) => Promise<FetchedProto>;
  validateProto: typeof validateProto;
  // the calls this window started
  closeOwn: () => void;
}
export function registergRPCHandlers() {
  ipcMain.on('grpc.start', start);
  ipcMain.on('grpc.sendMessage', sendMessage);
  ipcMain.on('grpc.commit', (_, requestId) => commit(requestId));
  ipcMain.on('grpc.cancel', (_, requestId) => cancel(requestId));
  ipcMain.on('grpc.closeOwn', event => closeCallsOf(event.sender.id));
  ipcMain.handle('grpc.loadMethods', (_, requestId) => loadMethods(requestId));
  ipcMain.handle('grpc.loadMethodsFromReflection', (_, requestId) => loadMethodsFromReflection(requestId));
  ipcMain.handle('grpc.fetchProto', (_, url: string, tokens?: ProtoFetchTokens) => fetchProto(url, tokens));
  ipcMain.handle('grpc.validateProto', (_, filePath: string, includeDirs: string[]) => validateProto(filePath, includeDirs));
}
export const loadMethods = async (protoFileId: string): Promise<GrpcMethodInfo[]> => {
  const protoFile = await models.protoFile.getById(protoFileId);
  guard(protoFile, `Proto file ${protoFileId} not found`);
  const { filePath, dirs } = await writeProtoFile(protoFile);
  // Parsed on the proto worker thread, which also walks the protobufjs Type
  // tree for the request-body templates.
  const { methods, examples } = await loadProto(filePath, dirs);
  return methods.map(method => ({
    type: getMethodType(method),
    fullPath: method.path,
    example: examples[method.path],
  }));
};

export interface MethodDefs {
  path: string;
  requestStream: boolean;
  responseStream: boolean;
  requestSerialize: (value: any) => Buffer;
  responseDeserialize: (value: Buffer) => any;
  example?: Record<string, any>;
}
const getMethodsFromReflection = async (host: string, metadata: GrpcRequestHeader[], parentId?: string | null): Promise<MethodDefs[]> => {
  const { url, enableTls } = parseGrpcUrl(host);
  checkGrpcPolicy(url, enableTls);
  const credentials = await getGrpcCredentials(url, enableTls, parentId);
  const client = await makeGrpcClient(url, enableTls, await models.settings.getOrCreate(), options =>
    new grpcReflection.Client(url, credentials, { ...grpcOptions, ...options }, filterDisabledMetaData(metadata)));
  try {
    const services = await client.listServices();
    const methodsPromises = services.map(async service => {
      const fileContainingSymbol = await client.fileContainingSymbol(service);
      const fullService = fileContainingSymbol.lookupService(service);
      // Prefer skeleton templates; fall back to mock data per-method on failure.
      const templates: { [name: string]: object } = {};
      for (const methodName of Object.keys(fullService.methods)) {
        try {
          templates[methodName] = generateRequestTemplate(fullService, methodName);
        } catch (err) {
          console.warn('[grpc] template generation failed for', methodName, err);
        }
      }
      const mockedRequestMethods = mockRequestMethods(fullService);
      const descriptorMessage = fileContainingSymbol.toDescriptor('proto3');
      const packageDefinition = protoLoader.loadFileDescriptorSetFromObject(descriptorMessage, {});
      const tryToGetMethods = () => {
        try {
          console.log('[grpc] loading service from reflection:', service);
          const serviceDefinition = asServiceDefinition(packageDefinition[service]);
          guard(serviceDefinition, `'${service}' was not a valid ServiceDefinition`);
          const serviceMethods = Object.values(serviceDefinition);
          return serviceMethods.map(m => {
            const methodName = Object.keys(mockedRequestMethods).find(name => m.path.endsWith(`/${name}`));
            if (!methodName) {
              return m;
            }
            return {
              ...m,
              example: templates[methodName] ?? mockedRequestMethods[methodName]().plain,
            };
          });
        } catch (e) {
          console.error(e);
          return [];
        }
      };
      const methods = tryToGetMethods();
      return methods;
    });
    return (await Promise.all(methodsPromises)).flat();
  } finally {
    // Close the underlying grpc-js client so the reflection channel/sockets
    // don't leak on every load.
    try {
 (client as any).grpcClient?.close?.();
} catch { /* noop */ }
  }
};
// options is the rendered request, so parentId leads to its workspace's certificates
export const loadMethodsFromReflection = async (options: { url: string; metadata: GrpcRequestHeader[]; parentId?: string | null }): Promise<GrpcMethodInfo[]> => {
  guard(options.url, 'gRPC request url not provided');
  const methods = await getMethodsFromReflection(options.url, options.metadata, options.parentId);
  return methods.map(method => ({
    type: getMethodType(method),
    fullPath: method.path,
    example: method.example,
  }));
};
export interface GrpcMethodInfo {
  type: GrpcMethodType;
  fullPath: string;
  example?: Record<string, any>;
}
export const getMethodType = ({ requestStream, responseStream }: any): GrpcMethodType => {
  if (requestStream && responseStream) {
    return 'bidi';
  }
  if (requestStream) {
    return 'client';
  }
  if (responseStream) {
    return 'server';
  }
  return 'unary';
};

export const getSelectedMethod = async (request: GrpcRequest): Promise<MethodDefs | undefined> => {
  if (request.protoFileId) {
    const protoFile = await models.protoFile.getById(request.protoFileId);
    guard(protoFile?.protoText, `No proto file found for gRPC request ${request._id}`);
    const { filePath, dirs } = await writeProtoFile(protoFile);
    return loadMethod(filePath, dirs, request.protoMethodName ?? '');
  }
  const methods = await getMethodsFromReflection(request.url, request.metadata, request.parentId);
  guard(methods, 'No reflection methods found');
  return methods.find(c => c.path === request.protoMethodName);
};
export const start = async (
  event: IpcMainEvent,
  { request }: GrpcIpcRequestParams,
) => {
  const requestId = request._id;
  // until the call is made, what cancel marks
  const pending = { cancelled: false };
  startingCalls.set(requestId, pending);
  startedBy.set(requestId, event.sender.id);
  let client: Client | undefined;
  try {
    const method = await getSelectedMethod(request);
    if (!method) {
      throw new Error(`The gRPC method ${request.protoMethodName} could not be found`);
    }
    const methodType = getMethodType(method);
    const { url, enableTls } = parseGrpcUrl(request.url);
    if (!url) {
      throw new Error('URL not specified');
    }
    console.log(`[gRPC] connecting to url=${url} ${enableTls ? 'with' : 'without'} TLS`);
    // @ts-expect-error -- TSCONVERSION second argument should be provided, send an empty string? Needs testing
    const Client = makeGenericClientConstructor({});
    const [channelCredentials, metadata, settings] = await Promise.all([getGrpcCredentials(url, enableTls, request.parentId), buildGrpcMetadata(request), models.settings.getOrCreate()]);
    // a streamed request's messages are sent once it's open (sendMessage), so its body may be empty
    const messageBody = method.requestStream ? undefined : JSON.parse(request.body.text || '');
    const made = client = await makeGrpcClient(url, enableTls, settings, options => new Client(url, channelCredentials, options));
    if (pending.cancelled) {
      made.close();
      event.reply('grpc.end', requestId);
      return;
    }
    let call: Call;
    const onUnary = onUnaryResponse(event, requestId, () => endCall(event, requestId, call, made));
    switch (methodType) {
      case 'unary':
        call = made.makeUnaryRequest(method.path, method.requestSerialize, method.responseDeserialize, messageBody, metadata, onUnary);
        forwardStatusAndMetadata(event, call, requestId);
        break;
      case 'client':
        call = made.makeClientStreamRequest(method.path, method.requestSerialize, method.responseDeserialize, metadata, onUnary);
        forwardStatusAndMetadata(event, call, requestId);
        break;
      case 'server': {
        const serverCall = made.makeServerStreamRequest(method.path, method.requestSerialize, method.responseDeserialize, messageBody, metadata);
        onStreamingResponse(event, serverCall, requestId, () => endCall(event, requestId, serverCall, made));
        call = serverCall;
        break;
      }
      default: {
        const bidiCall = made.makeBidiStreamRequest(method.path, method.requestSerialize, method.responseDeserialize, metadata);
        onStreamingResponse(event, bidiCall, requestId, () => endCall(event, requestId, bidiCall, made));
        call = bidiCall;
        break;
      }
    }
    grpcCalls.set(requestId, call);
    // Update request stats
    models.stats.incrementExecutedRequests();
    event.reply('grpc.start', requestId);
  } catch (error) {
    // no call was made: close the client, so it doesn't leak
    client?.close();
    event.reply('grpc.error', requestId, error);
  } finally {
    if (startingCalls.get(requestId) === pending) {
      startingCalls.delete(requestId);
    }
  }
};

export const sendMessage = (
  event: IpcMainEvent,
  { body, requestId }: GrpcIpcMessageParams,
) => {
  try {
    const messageBody = JSON.parse(body.text || '');
    // HACK BUT DO NOT REMOVE
    // this must happen in the next tick otherwise the stream does not flush correctly
    // Try removing it and using a bidi RPC and notice messages don't send consistently
    process.nextTick(() => {
      const call = grpcCalls.get(requestId);
      // Only client-streaming / bidi calls are writable; calling write() on a
      // unary/server call would throw an uncaught TypeError out of nextTick.
      if (call && typeof (call as any).write === 'function') {
        (call as any).write(messageBody, (err: Error | null) => {
          if (err) {
            console.error('[gRPC] Error when writing to stream', err);
          }
        });
      } else {
        event.reply('grpc.error', requestId, new Error('Cannot send a message: this gRPC call is not writable (only client-streaming and bidi accept messages)'));
      }
    });
  } catch (error) {
    event.reply('grpc.error', requestId, error);
  }
};

// @ts-expect-error -- TSCONVERSION only end if the call is ClientWritableStream | ClientDuplexStream
export const commit = (requestId: string): void => grpcCalls.get(requestId)?.end();
export const cancel = (requestId: string): void => {
  const pending = startingCalls.get(requestId);
  if (pending) {
    pending.cancelled = true;
  }
  grpcCalls.get(requestId)?.cancel();
};

// Tells the window a call is over, and closes its connection
const endCall = (event: IpcMainEvent, requestId: string, call: Call, client: Client) => {
  event.reply('grpc.end', requestId);
  client.close();
  // (the request may have been sent again since)
  if (grpcCalls.get(requestId) === call) {
    grpcCalls.delete(requestId);
  }
};

const onStreamingResponse = (event: IpcMainEvent, call: ClientReadableStream<any> | ClientDuplexStream<any, any>, requestId: string, onEnd: () => void) => {
  forwardStatusAndMetadata(event, call, requestId);
  call.on('data', data => event.reply('grpc.data', requestId, data));
  // some errors end the stream as well as fail it: it's over once
  let ended = false;
  const end = () => {
    if (!ended) {
      ended = true;
      onEnd();
    }
  };
  call.on('error', (error: ServiceError) => {
    if (error && error.code !== status.CANCELLED) {
      event.reply('grpc.error', requestId, error);
      // Taken through inspiration from other implementation, needs validation
      if (error.code === status.UNKNOWN || error.code === status.UNAVAILABLE) {
        end();
      }
    }
  });
  call.on('end', end);
};

const onUnaryResponse = (event: IpcMainEvent, requestId: string, onEnd: () => void) => (err: ServiceError | null, value?: Record<string, any>) => {
  if (!err) {
    event.reply('grpc.data', requestId, value);
  }
  if (err && err.code !== status.CANCELLED) {
    event.reply('grpc.error', requestId, err);
  }
  onEnd();
};

const filterDisabledMetaData = (metadata: GrpcRequestHeader[],): Metadata => {
  const grpcMetadata = new Metadata();
  for (const entry of metadata) {
    if (!entry.disabled) {
      grpcMetadata.add(entry.name, entry.value);
    }
  }
  return grpcMetadata;
};

// Resolve auth strategies on a gRPC request and append the emitted headers
// to its metadata, matching how HTTP injects them into request.headers. Auth
// values arrive pre-rendered (nunjucks already applied by getRenderedGrpcRequest).
async function buildGrpcMetadata(request: RenderedGrpcRequest): Promise<Metadata> {
  assertGrpcAuthSupported((request as any).authentication);
  const base = filterDisabledMetaData(request.metadata);
  const authHeaders = await getAuthHeaders(
    { _id: request._id, method: '', body: {}, authentication: (request as any).authentication, testEnvironmentId: request.testEnvironmentId } as any,
    request.url,
  );
  for (const h of authHeaders) {
    base.add(h.name, h.value);
  }
  return base;
}

export type GrpcMethodType = 'unary' | 'server' | 'client' | 'bidi';
// the calls a window started, not another window's
export const closeCallsOf = (senderId: number): void => [...startingCalls.keys(), ...grpcCalls.keys()]
  .filter(requestId => startedBy.get(requestId) === senderId)
  .forEach(cancel);
const closeAll = (): void => [...startingCalls.keys(), ...grpcCalls.keys()].forEach(cancel);

if (typeof electron.app.on === 'function') {
  electron.app.on('window-all-closed', closeAll);
} else {
  console.warn('electron.app.on is not a function. Are you running a test?');
}
