import { oneLine } from '../../../common/shown-text';
import { checkTestHosts } from '../../../common/test-hosts';
import * as models from '../../../models';
import { fetchRequestData } from '../../../network/network';
import { hostsOf } from '../../../network/test-send';
import { assertSafeRequestUrl } from './util';

// as many as the question shows, by name: the user allows what they've read
export const MOST_HOSTS_ASKED = 12;
const LONGEST_HOST = 253;

/**
 * Where a test run goes, for the question the user is asked, or why it can't
 * be asked: a yes covers exactly the hosts it names, so each has to be known
 * and shown. environmentIds as a tool takes them: undefined is the active one,
 * null none but the base.
 */
export async function hostsToAsk(requestIds: string[], environmentIds: (string | null | undefined)[]): Promise<{ hosts: string[]; alsoSent?: string[] } | { error: string }> {
  if (!requestIds.length) {
    return { hosts: [] };
  }
  const { workspace, environment } = await fetchRequestData(requestIds[0]);
  const base = await models.environment.getOrCreateForParentId(workspace._id);
  const { hosts, unknown, changing } = await hostsOf(requestIds, environmentIds.map(id => id === undefined ? environment._id : id || base._id));
  if (unknown.length) {
    return { error: `nothing was sent: the host of ${unknown.slice(0, 5).map(({ name }) => `"${name}"`).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''} can't be worked out beforehand, so the user can't be asked about it` };
  }
  if (hosts.length > MOST_HOSTS_ASKED || hosts.some(host => host.length > LONGEST_HOST)) {
    return { error: `nothing was sent: it would go to ${hosts.length} hosts, more than the user can be asked about at once (${MOST_HOSTS_ASKED}). Run a folder at a time.` };
  }
  if (changing.length > MOST_HOSTS_ASKED) {
    return { error: `nothing was sent: response tags would also send ${changing.length} requests that may change something, more than the user can be asked about at once (${MOST_HOSTS_ASKED}). Run a folder at a time.` };
  }
  return { hosts, ...(changing.length ? { alsoSent: changing.map(({ name, method, url }) => `${method} ${url} (${oneLine(name)})`) } : {}) };
}

/** The run's check: only the hosts the user was asked about, and never one a client mustn't send to */
export const checkAskedHosts = (hosts: string[]) => {
  const check = checkTestHosts(hosts);
  return (url: string) => {
    assertSafeRequestUrl(url);
    check(url);
  };
};

/** The pause between a run's requests that's set for the collection, in milliseconds */
export const testPauseOf = async (workspaceId?: string) =>
  (workspaceId ? await models.workspaceMeta.getByParentId(workspaceId) : null)?.testPause || 0;
