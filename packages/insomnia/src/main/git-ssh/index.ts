// Git over SSH for the app's windows (see transport.ts): the agents of this
// OS, the app's own list of trusted hosts, and a question, in the app's own dialog, for one not seen before.
import { app, BrowserWindow, ipcMain, type WebContents } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { env, platform } from 'process';

import { askInApp } from '../mcp/ask-in-app';
import { type GitSshRequest, gitSshRequest, type HostToTrust } from './transport';

const WINDOWS_OPENSSH_AGENT = '\\\\.\\pipe\\openssh-ssh-agent';

// the SSH agent: SSH_AUTH_SOCK's, or on Windows OpenSSH's service, then Pageant
export function agentsHere() {
  if (platform === 'win32') {
    return [...(fs.existsSync(WINDOWS_OPENSSH_AGENT) ? [WINDOWS_OPENSSH_AGENT] : []), 'pageant'];
  }
  return env.SSH_AUTH_SOCK ? [env.SSH_AUTH_SOCK] : [];
}

// hosts turned down this session, not asked about again until the app restarts
// (the Git Sync menu fetches every five minutes)
const declined = new Set<string>();

// aborts when one of the pages closes, crashes or reloads: a question asked
// there, or for it, can't be answered any more
function whilePagesLast(pages: (WebContents | undefined)[]) {
  const controller = new AbortController();
  const gone = () => controller.abort();
  const events = ['destroyed', 'render-process-gone', 'did-navigate'] as const;
  const watched = [...new Set(pages)].filter((page): page is WebContents => !!page && !page.isDestroyed());
  watched.forEach(page => events.forEach(event => page.on(event as 'destroyed', gone)));
  return {
    signal: controller.signal,
    done: () => watched.filter(page => !page.isDestroyed()).forEach(page => events.forEach(event => page.removeListener(event as 'destroyed', gone))),
  };
}

export async function askToTrust(window: BrowserWindow | null, host: HostToTrust, listFile: string) {
  const asked = `${host.host} ${host.fingerprint}`;
  if (declined.has(asked)) {
    return false;
  }
  // (the window askInApp asks in)
  const asking = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const pages = whilePagesLast([window, asking].map(shown => (shown && !shown.isDestroyed() ? shown.webContents : undefined)));
  const trusted = await askInApp({
    type: 'question',
    buttons: ['Trust and Connect', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Connect over SSH',
    message: `Trust ${host.host}?`,
    detail: [
      `Insomnium hasn't connected to ${host.host} before${host.otherTypesKnown ? ' with this type of key (it knows others for it)' : ''}, and it isn't in your known_hosts.`,
      '',
      `Its ${host.keyType} key's fingerprint is`,
      host.fingerprint,
      '',
      'Check it against the fingerprints the host publishes (GitHub, GitLab and Bitbucket list theirs in their docs) before trusting it.',
      '',
      `If you trust it, Insomnium remembers this key and won't ask about it again. To undo that, delete the host's line in ${listFile}.`,
      '',
      "If you cancel, Insomnium doesn't connect, and won't ask about this key again until it restarts.",
    ].join('\n'),
  }, pages.signal).finally(pages.done);
  // (a page that went away didn't turn it down)
  if (!trusted && !pages.signal.aborted) {
    declined.add(asked);
  }
  return trusted;
}

const appKnownHostsFile = () => path.join(app.getPath('userData'), 'ssh', 'known_hosts');

// an SSH request, for `window`'s page (or for none of them: the MCP server's)
export const gitSshRequestFrom = (window: BrowserWindow | null) => (request: GitSshRequest) => gitSshRequest(request, {
  home: os.homedir(),
  agents: agentsHere(),
  appKnownHostsFile: appKnownHostsFile(),
  askToTrust: host => askToTrust(window, host, appKnownHostsFile()),
});

export function registerGitSshHandlers() {
  ipcMain.handle('gitSshRequest', (event, request: GitSshRequest) => gitSshRequestFrom(BrowserWindow.fromWebContents(event.sender))(request));
}
