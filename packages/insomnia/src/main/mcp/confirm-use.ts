import { codeText, oneLine } from '../../common/shown-text';
import { askInApp } from './ask-in-app';
import type { McpUse } from './tools/mcp-requests';

// Asks the user, in the app, the first time an MCP client calls a server an MCP
// request is connected to: it's with the access that connection has. Declining
// is the default, and so is a request the client gives up on.
export async function confirmMcpUse({ request, kind, name, args }: McpUse, signal?: AbortSignal): Promise<boolean> {
  const first = kind === 'tool' ? 'call the tool' : kind === 'prompt' ? 'get the prompt' : 'read the resource';
  const hasArgs = !!args && Object.keys(args).length > 0;
  return askInApp({
    type: 'warning',
    title: 'Let MCP clients use this server?',
    message: `An MCP client wants to use "${oneLine(request)}", an MCP server connected in the app, to ${first} "${oneLine(name, 200)}"${hasArgs ? ' with these arguments' : ''}.`,
    detail: "If you allow it, clients can use all of this server's tools, prompts and resources, with your connection's access, until it disconnects.",
    ...(hasArgs ? { code: [{ name: oneLine(name), text: codeText(JSON.stringify(args, null, 2)) }] } : {}),
    buttons: ['Allow', "Don't Allow"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }, signal);
}
