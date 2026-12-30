// The security checks over a whole folder or collection: each HTTP request in
// turn, as the response pane's Security tab does for one. A GET or HEAD is
// tested (security-tests.ts) and its answer looked at while it's there; any
// other request is never sent, so it gets what its last kept response showed.
// Nothing sent here is kept.
import { maskText } from '../common/mask-exchange';
import { type AuditFinding, type AuditSeverity, auditStoredResponse, mostSevereFirst } from '../common/response-audit';
import { withoutIgnored } from '../common/security-rules';
import { isSafeToRepeat, reportedCheck, type SecurityCheck, securityTestMaxRequests } from '../common/security-tests';
import { compareWithSpec, notInSpecFinding } from '../common/spec-inventory';
import * as models from '../models';
import { isEventStreamRequest } from '../models/request';
import { collectionSecrets } from './finding-secrets';
import { fetchRequestData } from './network';
import { type RunnableRequest, sleep } from './runner';
import { runRequestSecurityTests, type SecurityTestOptions, type SecurityTestRun } from './security-tests';

export interface SecurityRunItem {
  requestId: string;
  name: string;
  // the folders it's in, outermost first
  folders: string[];
  method: string;
  // as sent, for a request that was, and else as written; a credential in it is named by a finding, never shown here
  url: string;
  // tested: sent again and again, and its answer looked at; audited: its last
  // kept response looked at, nothing sent; skipped: neither, and note says why
  outcome: 'tested' | 'audited' | 'skipped';
  note?: string;
  // it should have been tested, and couldn't be (note says why): not the same
  // as a request that is never sent. One that was refused (an expired token)
  // still has what that answer showed
  failed?: boolean;
  // marked as for some users only: the one the less-privilege test is for
  restricted?: boolean;
  // what the response showed, then what the tests found, most severe first
  findings: AuditFinding[];
  // each test and what it saw, for a request that was tested
  checks: SecurityCheck[];
  // how many requests were sent for it
  requests: number;
}

export interface SecurityRunSummary {
  items: SecurityRunItem[];
  // how many findings of each severity
  findings: Record<AuditSeverity, number>;
  // how many requests were sent in all
  requests: number;
  // stopped by its signal
  stopped: boolean;
  // requests marked as for some users only that were tested without the
  // less-privilege test, no environment having been chosen for it
  restrictedUntried: number;
  // the requests against the design document's spec, when it has one: how
  // many operations the spec has, and those no request covers
  inventory?: { operations: number; uncovered: string[] };
}

export interface SecurityRunOptions extends Pick<SecurityTestOptions, 'environmentId' | 'otherEnvironmentId' | 'lowerEnvironmentId' | 'rateLimitRequests' | 'pause' | 'signal' | 'checkUrl'> {
  // in place of otherEnvironmentId and lowerEnvironmentId, when the requests are
  // of several collections, each with its own
  environmentsOf?: (requestId: string) => Pick<SecurityTestOptions, 'otherEnvironmentId' | 'lowerEnvironmentId'>;
  // whether environmentsOf has any with less privilege
  triesLower?: boolean;
  // the rules the collection ignores (common/security-rules.ts)
  ignored?: string[];
  // the design document's spec, to compare the requests with (common/spec-inventory.ts)
  spec?: string;
  // all the document's requests, when the run is over one folder of them: an
  // operation another folder's request covers isn't one with no request
  covering?: RunnableRequest[];
  onItem?: (item: SecurityRunItem) => void;
  // (the tests': replaced in tests)
  test?: (requestId: string, options: SecurityTestOptions) => Promise<SecurityTestRun>;
}

// the most a run over these requests may send: said before it starts
export const securityRunMaxRequests = (requests: RunnableRequest[], rateLimitRequests?: number | null) =>
  requests.filter(({ request }) => isSafeToRepeat(request.method) && !isEventStreamRequest(request)).length * securityTestMaxRequests(rateLimitRequests);

// a URL without its user name and password, and without its query's values. By
// its text, so that one that can't be parsed (it starts with a variable) or
// decoded (caf%E9) loses them too
export const shownUrl = (url: string) => {
  const bare = url
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i, '$1')
    .replace(/([?&#][^=&#]*=)[^&#]*/g, '$1…');
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
};

// for what leaves the app (a report, an AI client's answer): the API may echo
// what it was sent, and a secret can be in the path
const maskedUrl = (url: string, secrets: string[]) => {
  const [, address = '', rest = ''] = /^([^?#]*)(.*)$/s.exec(shownUrl(url)) || [];
  // (the values are gone from the rest, and a name can be a secret as well)
  return maskText(address, secrets) + rest.split(/([?&#]|=…)/).map(part => part && maskText(part, secrets)).join('');
};
export const maskedCheck = (check: SecurityCheck, secrets: string[]): SecurityCheck => ({ ...check, note: maskText(check.note, secrets) });
export const maskedFinding = (finding: AuditFinding, secrets: string[]): AuditFinding => ({
  ...finding,
  detail: maskText(finding.detail, secrets),
  ...(finding.evidence === undefined ? {} : { evidence: maskText(finding.evidence, secrets) }),
});

const secretsOf = async (requestId: string) => collectionSecrets((await fetchRequestData(requestId)).workspace._id, requestId);

const count = (items: SecurityRunItem[]) => {
  const findings: Record<AuditSeverity, number> = { high: 0, medium: 0, low: 0, info: 0 };
  items.forEach(item => item.findings.forEach(({ severity }) => findings[severity]++));
  return findings;
};

export async function runSecurityChecks(requests: RunnableRequest[], { ignored = [], spec, covering, onItem, signal, test = runRequestSecurityTests, ...options }: SecurityRunOptions = {}): Promise<SecurityRunSummary> {
  const items: SecurityRunItem[] = [];
  // With requests marked as for some users only, the less-privilege test is
  // theirs alone; with none marked, choosing the environment is what says the
  // run's requests are restricted, as before there was a marker
  const marked = requests.some(({ restricted }) => restricted);
  // which requests the spec doesn't describe: nothing is sent to find out, so
  // it covers the requests that are never sent as well
  const forSpec = (list: RunnableRequest[]) => list.map(({ request }) => ({ requestId: request._id, method: request.method, url: request.url }));
  const inventory = spec ? compareWithSpec(spec, forSpec(requests)) : null;
  const uncovered = spec && covering ? compareWithSpec(spec, forSpec(covering))?.uncovered : inventory?.uncovered;
  const notInSpec = new Map((inventory?.undocumented || []).map(({ requestId, operation }) => [requestId, operation]));
  let sentAny = false;
  for (const { request, folders, restricted } of requests) {
    if (signal?.aborted) {
      break;
    }
    const item: SecurityRunItem = {
      requestId: request._id,
      name: request.name,
      folders,
      method: request.method,
      url: shownUrl(request.url),
      outcome: 'skipped',
      ...(restricted ? { restricted: true } : {}),
      findings: [],
      checks: [],
      requests: 0,
    };
    if (isEventStreamRequest(request)) {
      item.note = "An event stream never ends, so it isn't sent.";
    } else if (isSafeToRepeat(request.method)) {
      try {
        // (each test waits between its own requests)
        if (sentAny && options.pause) {
          await sleep(options.pause, signal);
          if (signal?.aborted) {
            break;
          }
        }
        sentAny = true;
        const run = await test(request._id, { ...options, ...options.environmentsOf?.(request._id), ...(marked && !restricted ? { lowerEnvironmentId: null } : {}), signal });
        item.outcome = 'tested';
        // the API may echo what it was sent, and a secret can be in the path
        const masked = (text: string) => maskText(text, run.knownSecrets);
        item.url = maskedUrl(run.url, run.knownSecrets);
        item.checks = run.checks.map(check => maskedCheck(reportedCheck(check), run.knownSecrets));
        item.requests = run.requests;
        item.findings = mostSevereFirst(withoutIgnored([...run.responseFindings, ...run.findings], ignored)).map(finding => maskedFinding(finding, run.knownSecrets));
        // no successful answer to compare with (the API is down, the token has
        // expired): none of the tests ran, which mustn't pass for finding nothing
        const baseline = run.checks.find(({ id }) => id === 'baseline');
        if (baseline?.outcome === 'unclear' && !signal?.aborted) {
          item.outcome = 'skipped';
          item.failed = true;
          item.note = `It could not be tested: ${masked(baseline.note)}`;
        }
      } catch (err) {
        item.failed = true;
        item.note = maskText(`It could not be tested: ${err instanceof Error ? err.message : String(err)}`, await secretsOf(request._id));
      }
    } else {
      // never sent: it would change things. What its last kept response showed, if it has one
      const [latest] = (await models.response.findByParentId(request._id)).sort((a, b) => b.created - a.created);
      if (latest && !latest.error && latest.statusCode) {
        item.outcome = 'audited';
        // (what it was sent with isn't at hand: what the collection has)
        const secrets = await secretsOf(request._id);
        item.url = maskedUrl(latest.url, secrets);
        item.note = `A ${request.method} isn't sent again: this is from its last response.`;
        item.findings = withoutIgnored(await auditStoredResponse(latest), ignored).map(finding => maskedFinding(finding, secrets));
      } else {
        item.note = `A ${request.method} isn't sent again, and it has no response to look at: send it first.`;
      }
    }
    const operation = notInSpec.get(request._id);
    if (operation) {
      item.findings = mostSevereFirst([...item.findings, ...withoutIgnored([notInSpecFinding(operation)], ignored)]);
    }
    items.push(item);
    onItem?.(item);
  }
  return {
    items,
    findings: count(items),
    requests: items.reduce((sent, item) => sent + item.requests, 0),
    stopped: Boolean(signal?.aborted),
    restrictedUntried: options.lowerEnvironmentId || options.triesLower ? 0 : items.filter(item => item.restricted && item.outcome === 'tested').length,
    ...(inventory ? { inventory: { operations: inventory.operations, uncovered: uncovered || [] } } : {}),
  };
}
