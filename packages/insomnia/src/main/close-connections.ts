import { type ChangeBufferEvent, database } from '../common/database';
import { isGrpcRequest } from '../models/grpc-request';
import { isMcpRequest } from '../models/mcp-request';
import { isRequest } from '../models/request';
import { isWebSocketRequest } from '../models/websocket-request';
import { isWorkspace } from '../models/workspace';
import { cancel as cancelGrpcCall } from './ipc/grpc';
import { stopCollectionMock } from './mock-servers';
import { eventStreams } from './network/curl';
import { mcpDisconnect } from './network/mcp-client';
import { webSockets } from './network/websocket';

// A request's connection ends when the request is deleted, whoever deletes it
// (a window, an MCP client, a pull): nothing shows it any more, to close it by.
// So does a collection's mock server.
export const closeConnectionsOfDeleted = (changes: ChangeBufferEvent[]) => {
  for (const [event, doc] of changes) {
    if (event !== 'remove') {
      continue;
    }
    if (isRequest(doc)) {
      eventStreams.close(doc._id);
    } else if (isWebSocketRequest(doc)) {
      webSockets.close(doc._id);
    } else if (isGrpcRequest(doc)) {
      cancelGrpcCall(doc._id);
    } else if (isMcpRequest(doc)) {
      mcpDisconnect({ requestId: doc._id });
    } else if (isWorkspace(doc)) {
      stopCollectionMock(doc._id);
    }
  }
};

export const registerConnectionCleanup = () => database.onChange(closeConnectionsOfDeleted);
