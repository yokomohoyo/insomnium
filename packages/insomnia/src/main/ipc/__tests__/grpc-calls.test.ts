/**
 * @jest-environment node
 */
import * as grpcJs from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { cancel, closeCallsOf, sendMessage, start } from '../grpc';

jest.unmock('@grpc/grpc-js');
jest.mock('worker_threads', () => (jest.requireActual('../../../__jest__/proto-worker') as { workerThreads: unknown }).workerThreads);

const PROTO = 'syntax = "proto3";\npackage p;\nmessage M { string x = 1; }\nservice S {\n  rpc Fails(M) returns (stream M);\n  rpc Chat(stream M) returns (stream M);\n  rpc Sum(stream M) returns (M);\n}\n';

// calls to a real server, and what the window's told of them
describe('gRPC calls', () => {
  let dir: string;
  let server: grpcJs.Server;
  let protoFileId: string;
  let port: number;
  let served: string[];
  let told: [string, any][];
  const event = { sender: { id: 1 }, reply: (channel: string, _id: string, value: unknown) => told.push([channel.replace('grpc.', ''), value]) } as any;
  const names = () => told.map(([name]) => name);
  const call = (method: string, text: string) => start(event, {
    request: { _id: 'greq_1', parentId: null, url: `127.0.0.1:${port}`, metadata: [], protoFileId, protoMethodName: `/p.S/${method}`, body: { text } } as any,
  });
  const until = async (done: () => boolean) => {
    for (let waited = 0; !done() && waited < 5000; waited += 20) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(done()).toBe(true);
  };

  beforeEach(async () => {
    await globalBeforeEach();
    told = [];
    served = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-grpc-calls-'));
    const file = path.join(dir, 's.proto');
    fs.writeFileSync(file, PROTO);
    const service = (grpcJs.loadPackageDefinition(protoLoader.loadSync(file)) as any).p.S.service;
    server = new grpcJs.Server();
    server.addService(service, {
      Fails: (stream: any) => {
        served.push('Fails');
        stream.emit('error', { code: grpcJs.status.UNAVAILABLE, details: 'down' });
      },
      Chat: (stream: any) => {
        served.push('Chat');
        stream.on('data', (message: unknown) => stream.write(message));
        stream.on('end', () => stream.end());
      },
      Sum: (stream: any, reply: any) => {
        served.push('Sum');
        stream.on('data', () => reply(null, { x: 'sum' }));
      },
    });
    port = await new Promise<number>((resolve, reject) => server.bindAsync('127.0.0.1:0', grpcJs.ServerCredentials.createInsecure(), (err, bound) => (err ? reject(err) : resolve(bound))));
    const workspace = await models.workspace.create();
    protoFileId = (await models.protoFile.create({ parentId: workspace._id, name: 's.proto', protoText: PROTO }))._id;
  });
  afterEach(() => {
    server.forceShutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([['Chat', 'hi'], ['Sum', 'sum']])('starts a streamed request with an empty body: %s', async (method, answer) => {
    await call(method, '');
    expect(names()).toContain('start');
    sendMessage(event, { requestId: 'greq_1', body: { text: '{"x":"hi"}' } });
    await until(() => names().includes('data'));
    expect(told.find(([name]) => name === 'data')?.[1]).toEqual({ x: answer });
    expect(names()).not.toContain('error');
    cancel('greq_1');
    await until(() => names().includes('end'));
  });

  it('says a call that failed ended once', async () => {
    await call('Fails', '{}');
    await until(() => names().includes('status'));
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(names().filter(name => name === 'error')).toHaveLength(1);
    expect(names().filter(name => name === 'end')).toHaveLength(1);
  });

  it("ends a window's calls without ending another window's", async () => {
    await call('Chat', '');
    closeCallsOf(2);
    sendMessage(event, { requestId: 'greq_1', body: { text: '{"x":"still open"}' } });
    await until(() => names().includes('data'));
    expect(names()).not.toContain('end');
    closeCallsOf(1);
    await until(() => names().includes('end'));
  });

  it("doesn't send a call cancelled before it was made", async () => {
    const starting = call('Chat', '');
    cancel('greq_1');
    await starting;
    expect(names()).toEqual(['end']);
    expect(served).toEqual([]);
  });
});
