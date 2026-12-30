import { oneLine, someOf } from '../../common/shown-text';
import { askInApp } from './ask-in-app';
import type { FuzzRequest } from './tools/fuzz';

// Asks the user, in the app, before an MCP client fuzzes a request: it sends
// the request many times with payloads made to break things, which is only
// for an API the user may test, and a request that changes data changes it
// every time. Declining is the default, and so is a request the client gives
// up on.
const SPREAD = {
  one: 'once for each payload in each position',
  together: 'once for each payload, put in every position at once',
  combinations: 'once for each combination of payloads over the positions',
};

export async function confirmFuzz({ request, method, url, workspace, requests, positions, lists, mode, changesData, hosts, alsoSent = [] }: FuzzRequest, signal?: AbortSignal): Promise<boolean> {
  return askInApp({
    type: 'warning',
    title: 'Fuzz this request?',
    message: `An MCP client wants to fuzz "${oneLine(request)}"${workspace ? ` (${oneLine(workspace)})` : ''}.`,
    detail: [
      oneLine(`${method} ${url}`, 300),
      `Sent to: ${someOf(hosts, hosts.length, 255)}, and to no other host.`,
      ...(alsoSent.length ? [`Also sent, by a response tag, and may change something: ${someOf(alsoSent, alsoSent.length, 255)}`] : []),
      '',
      `${requests} requests are sent: the request as it is, then ${SPREAD[mode]}.`,
      `Positions: ${someOf(positions)}`,
      `Payloads: ${lists.length ? someOf(lists) : 'none'}`,
      '',
      ...(changesData ? [`A ${method} changes data: every attempt the server accepts makes or changes something. Allow it only if that can be put right.`, ''] : []),
      "Allow it only for an API you're allowed to test.",
    ].join('\n'),
    buttons: ['Fuzz It', "Don't Fuzz"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }, signal);
}
