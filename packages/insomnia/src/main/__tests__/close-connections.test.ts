/** @jest-environment node */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ChangeBufferEvent } from '../../common/database';
import { closeConnectionsOfDeleted } from '../close-connections';

const mockClosed: string[] = [];
jest.mock('../ipc/grpc', () => ({ cancel: (id: string) => mockClosed.push(`grpc ${id}`) }));
jest.mock('../mock-servers', () => ({ stopCollectionMock: (id: string) => mockClosed.push(`mock ${id}`) }));
jest.mock('../network/curl', () => ({ eventStreams: { close: (id: string) => mockClosed.push(`stream ${id}`) } }));
jest.mock('../network/websocket', () => ({ webSockets: { close: (id: string) => mockClosed.push(`socket ${id}`) } }));
jest.mock('../network/mcp-client', () => ({ mcpDisconnect: ({ requestId }: { requestId: string }) => mockClosed.push(`mcp ${requestId}`) }));

describe('closeConnectionsOfDeleted()', () => {
  beforeEach(() => {
    mockClosed.length = 0;
  });
  const docs = [['Request', 'req_1'], ['WebSocketRequest', 'ws-req_1'], ['GrpcRequest', 'greq_1'], ['McpRequest', 'mcp-req_1'], ['Workspace', 'wrk_1'], ['Environment', 'env_1']];
  const changes = (event: string) => docs.map(([type, _id]) => [event, { type, _id }, false]) as unknown as ChangeBufferEvent[];

  it("ends a deleted request's connection, and a deleted collection's mock server", () => {
    closeConnectionsOfDeleted(changes('remove'));
    expect(mockClosed).toEqual(['stream req_1', 'socket ws-req_1', 'grpc greq_1', 'mcp mcp-req_1', 'mock wrk_1']);
  });

  it('leaves them alone on any other change', () => {
    closeConnectionsOfDeleted([...changes('update'), ...changes('insert')]);
    expect(mockClosed).toEqual([]);
  });
});
