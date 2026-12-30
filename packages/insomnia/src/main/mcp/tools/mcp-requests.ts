import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { getRenderContext, render, RENDER_PURPOSE_SEND } from '../../../common/render';
import * as models from '../../../models';
import type { RequestHeader } from '../../../models/request';
import { argsOf } from '../../../ui/components/mcp/arguments';
import type { McpCallOptions, McpConnectOptions, McpServerSummary } from '../../network/mcp-client';
import { assertSafeRequestUrl, findWorkspaceForRequest, json } from './util';

// what the app's MCP client (main/network/mcp-client.ts) offers the tools, and
// the question asked before a request's command runs
export interface McpRequestControls {
  connect: (options: McpConnectOptions) => Promise<McpServerSummary>;
  call: (options: McpCallOptions) => Promise<unknown>;
  disconnect: (options: { requestId: string }) => Promise<void>;
  // the request's connection now, if it has one: a new one each time it connects
  connection: (options: { requestId: string }) => object | undefined;
  // a stdio request runs a command on this computer: the user says yes first,
  // while the MCP request (the signal) still waits for the answer
  confirmCommand: (request: { request: string; command: string; args: string[] }, signal?: AbortSignal) => Promise<boolean>;
  // a client can use a connection once the user says yes to it
  confirmUse: (use: McpUse, signal?: AbortSignal) => Promise<boolean>;
}

export interface McpUse {
  request: string;
  kind: McpCallOptions['kind'];
  // the tool's or prompt's name, or the resource's URI
  name: string;
  args?: Record<string, unknown>;
}

// the connections the user has let clients use, until they close
const allowed = new WeakSet<object>();
// and those being asked about: calls that come meanwhile wait for the answer
const asking = new WeakMap<object, Promise<boolean>>();

const mayUse = (connection: object, ask: () => Promise<boolean>) => {
  if (allowed.has(connection)) {
    return Promise.resolve(true);
  }
  let answer = asking.get(connection);
  if (!answer) {
    answer = ask().then(yes => {
      if (yes === true) {
        allowed.add(connection);
      }
      return yes === true;
    }).finally(() => asking.delete(connection));
    asking.set(connection, answer);
  }
  return answer;
};

const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

// The app's only: an MCP request's connection to its server, as its Connect
// button opens it, and calls to the server's tools, prompts and resources.
// A command (stdio) is asked about every time, as the app asks.
export function registerMcpRequestTools(server: McpServer, mcp: McpRequestControls) {
  server.tool(
    'connect_mcp_server',
    "Connect an MCP request to its server, as its Connect button does, rendered with the workspace's active environment: over HTTP (streamable, or SSE), or by running its command (stdio), which the app asks the user about every time. Returns the server's name, instructions, and its tools, prompts and resources; call them with call_mcp_server.",
    { requestId: z.string() },
    async ({ requestId }, { signal }) => {
      const request = await models.mcpRequest.getById(requestId);
      if (!request) {
        return json({ error: 'MCP request not found' }, true);
      }
      const workspace = await findWorkspaceForRequest(request.parentId);
      if (!workspace) {
        return json({ error: "the request's workspace was not found" }, true);
      }
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspace._id);
      const environmentId = meta.activeEnvironmentId || (await models.environment.getOrCreateForParentId(workspace._id))._id;
      // a command's template tags would run (send requests, read secrets)
      // before the user is asked about it: an MCP client gets variables only
      if (request.transport === 'stdio' && /{%/.test([request.command, request.args].join(' '))) {
        return json({ error: 'its command has template tags, which an MCP client can\'t run: connect it in the app' }, true);
      }
      let options: McpConnectOptions;
      try {
        const context = await getRenderContext({ request: request as any, environmentId, purpose: RENDER_PURPOSE_SEND });
        const rendered = await render({ url: request.url, headers: request.headers, command: request.command, args: request.args }, context) as { url: string; headers: RequestHeader[]; command: string; args: string };
        options = {
          requestId,
          transport: request.transport,
          url: rendered.url,
          headers: Object.fromEntries(rendered.headers.filter(header => header.name && !header.disabled).map(header => [header.name, header.value])),
          command: rendered.command,
          args: argsOf(rendered.args),
        };
        if (request.transport !== 'stdio') {
          assertSafeRequestUrl(rendered.url);
        }
      } catch (err) {
        return json({ error: errorText(err) }, true);
      }
      if (request.transport === 'stdio') {
        const yes = await mcp.confirmCommand({ request: request.name, command: options.command || '', args: options.args || [] }, signal);
        console.log(`[mcp] connect_mcp_server ${requestId}: the user ${yes === true ? 'allowed' : 'declined'} its command`);
        if (yes !== true) {
          return json({ error: 'the user declined to run the command' }, true);
        }
      }
      try {
        const summary = await mcp.connect(options);
        const connection = mcp.connection({ requestId });
        if (connection && request.transport === 'stdio') {
          // the user said yes to it just now
          allowed.add(connection);
        }
        return json({
          ok: true,
          name: summary.name,
          version: summary.version,
          transport: summary.transport,
          ...(summary.instructions ? { instructions: summary.instructions } : {}),
          tools: summary.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
          prompts: summary.prompts.map(prompt => ({ name: prompt.name, description: prompt.description, arguments: prompt.arguments })),
          resources: summary.resources.map(resource => ({ uri: resource.uri, name: resource.name, description: resource.description })),
        });
      } catch (err) {
        return json({ error: errorText(err) }, true);
      }
    },
  );

  server.tool(
    'call_mcp_server',
    "On a connected MCP request (connect_mcp_server), call one of its server's tools (kind tool, name and args), get a prompt (kind prompt, name and string args), or read a resource (kind resource, uri). The app asks the user the first time a connection is used. Returns what the server answered.",
    {
      requestId: z.string(),
      kind: z.enum(['tool', 'prompt', 'resource']),
      name: z.string().optional(),
      uri: z.string().optional(),
      args: z.record(z.string(), z.unknown()).default({}),
    },
    async ({ requestId, kind, name, uri, args }, { signal }) => {
      const connection = mcp.connection({ requestId });
      if (!connection) {
        return json({ error: 'not connected: connect_mcp_server first' }, true);
      }
      let options: McpCallOptions;
      if (kind === 'resource') {
        if (!uri) {
          return json({ error: 'a resource needs its uri' }, true);
        }
        options = { requestId, kind, uri };
      } else {
        if (!name) {
          return json({ error: `a ${kind} needs its name` }, true);
        }
        options = kind === 'tool'
          ? { requestId, kind, name, args }
          : { requestId, kind, name, args: Object.fromEntries(Object.entries(args).map(([key, value]) => [key, String(value)])) };
      }
      const request = await models.mcpRequest.getById(requestId);
      const yes = await mayUse(connection, () => mcp.confirmUse({
        request: request?.name || requestId,
        kind,
        name: options.kind === 'resource' ? options.uri : options.name,
        ...(options.kind === 'resource' ? {} : { args: options.args }),
      }, signal));
      if (!yes) {
        return json({ error: 'the user declined to let a client use this connection' }, true);
      }
      if (signal.aborted || mcp.connection({ requestId }) !== connection) {
        return json({ error: 'the connection changed while the user was asked: try again' }, true);
      }
      try {
        const result = await mcp.call(options) as { isError?: boolean };
        return json(result, result?.isError === true);
      } catch (err) {
        return json({ error: errorText(err) }, true);
      }
    },
  );

  server.tool(
    'disconnect_mcp_server',
    'Disconnect an MCP request from its server (and stop the command a stdio one ran).',
    { requestId: z.string() },
    async ({ requestId }) => {
      const wasConnected = !!mcp.connection({ requestId });
      await mcp.disconnect({ requestId });
      return json({ ok: true, wasConnected });
    },
  );
}
