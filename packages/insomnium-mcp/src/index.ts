#!/usr/bin/env node
// stdio MCP launcher: relays JSON-RPC between an MCP client (stdio) and a
// running Insomnium app's loopback HTTP+SSE server, located via its discovery
// file. Enable "MCP automation server" in Insomnium, then run `npx insomnium-mcp`.

import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import { authHeaders, DiscoveryError, endpointUrl, readDiscovery } from './discovery.js';

function die(message: string): never {
  process.stderr.write(`insomnium-mcp: ${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const disc = await readDiscovery();
  const endpoint = new URL(endpointUrl(disc));
  // --minimal: only the core tools, for a client with little room for them
  if (process.argv.includes('--minimal')) {
    endpoint.searchParams.set('tools', 'minimal');
  }

  // requestInit.headers is applied to both the SSE stream and POST messages.
  const upstream = new SSEClientTransport(endpoint, {
    requestInit: { headers: authHeaders(disc) },
  });
  const downstream = new StdioServerTransport();

  let closing = false;
  const shutdown = (code: number): void => {
    if (closing) {
      return;
    }
    closing = true;
    void upstream.close().catch(() => { /* noop */ });
    void downstream.close().catch(() => { /* noop */ });
    process.exit(code);
  };

  // Relay each side's messages verbatim; the initialize handshake passes through.
  upstream.onmessage = (msg: JSONRPCMessage) => {
    void downstream.send(msg).catch(err => {
      process.stderr.write(`insomnium-mcp: stdout write failed: ${String(err)}\n`);
    });
  };
  downstream.onmessage = (msg: JSONRPCMessage) => {
    void upstream.send(msg).catch(err => {
      process.stderr.write(`insomnium-mcp: upstream send failed: ${String(err)}\n`);
      // a request gets an answer, or its client waits for one until it gives up
      if ('method' in msg && 'id' in msg) {
        void downstream.send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: `The request could not be passed on to Insomnium: ${err instanceof Error ? err.message : String(err)}` },
        }).catch(() => { /* stdout is gone, and with it the client */ });
      }
    });
  };

  upstream.onclose = () => shutdown(0);
  downstream.onclose = () => shutdown(0);
  upstream.onerror = err => process.stderr.write(`insomnium-mcp: upstream error: ${String(err)}\n`);
  downstream.onerror = err => process.stderr.write(`insomnium-mcp: stdio error: ${String(err)}\n`);

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  // The client went away: it closed our stdin, or our stdout broke (EPIPE)
  // while the app was still sending. That's the end of the session, not a
  // crash, and nothing else would stop this process
  process.stdin.on('end', () => shutdown(0));
  process.stdout.on('error', () => shutdown(0));

  try {
    // Connect SSE; resolves once the app sends the message endpoint.
    await upstream.start();
  } catch (err) {
    return die(
      `failed to connect to Insomnium at ${endpoint.href}: ${String(err)}. `
      + 'Make sure the app is running and the MCP server is enabled.',
    );
  }
  // Read stdin only once upstream is ready.
  await downstream.start();
}

main().catch(err => die(err instanceof DiscoveryError ? err.message : String(err)));
