// Tests a kept finding again (common/findings.ts says what its answer means):
// the one check that found it, on the same request, as the same user. Nothing
// is saved unless there's an answer to it, and what's saved is judged against
// the finding as it is by then.
import { database as db } from '../common/database';
import { judgeRetest, placeSent, type RetestVerdict, whyNoRetest } from '../common/findings';
import { maskText, shorten } from '../common/mask-exchange';
import { RATE_LIMIT_REQUESTS, rateLimitBurst, securityTestMaxRequests } from '../common/security-tests';
import * as models from '../models';
import type { Request } from '../models/request';
import type { SecurityFinding } from '../models/security-finding';
import { collectionSecrets } from './finding-secrets';
import { requestAsSent, requestAsWritten } from './request-as-written';
import { runRequestSecurityTests, type SecurityTestOptions } from './security-tests';

export interface RetestPlan {
  request: Request | null;
  // why it can't be tested again, when it can't
  why: string;
  // as it will be sent; environmentNow: the finding's own environment is gone,
  // so it's the active one
  environmentId: string;
  environmentName: string;
  isOther: boolean;
  // the other user's, for a test with one
  userEnvironmentId: string;
  userName: string;
  rateLimitRequests: number;
  // the most that's sent
  requests: number;
}

const inCollection = async (id: string, type: string, workspaceId: string) => {
  const doc = id ? await db.get<models.BaseModel>(type, id) : null;
  return doc && (await db.withAncestors(doc)).some(({ _id }) => _id === workspaceId) ? doc : null;
};

const WITH_OTHER = ['other-user', 'lower-privilege'];

/** The finding's request, unless it's gone from the collection */
export const requestOf = async (finding: SecurityFinding, workspaceId: string) => await inCollection(finding.requestId, models.request.type, workspaceId) as Request | null;

/** What a retest would send, and as whom */
export async function planRetest(finding: SecurityFinding, workspaceId: string, activeEnvironmentId: string): Promise<RetestPlan> {
  const request = await requestOf(finding, workspaceId);
  const own = await inCollection(finding.environmentId, models.environment.type, workspaceId);
  const environment = own || await models.environment.getById(activeEnvironmentId);
  const needsUser = WITH_OTHER.includes(finding.ruleId);
  const user = needsUser ? await inCollection(finding.userEnvironmentId, models.environment.type, workspaceId) : null;
  const rateLimitRequests = rateLimitBurst(Number(/^(\d+) requests in a row/.exec(finding.evidence)?.[1] || RATE_LIMIT_REQUESTS));
  return {
    request,
    why: whyNoRetest(finding, Boolean(request)) || (needsUser && !user ? "The environment of the user it was found with is gone, so it can't be tested as them." : ''),
    environmentId: environment?._id || '',
    environmentName: environment?.name || '',
    isOther: !own,
    userEnvironmentId: user?._id || '',
    userName: user?.name || '',
    rateLimitRequests,
    requests: securityTestMaxRequests(rateLimitRequests, finding.ruleId),
  };
}

export interface RetestResult {
  // unsaved: it was stopped, or couldn't be sent; gone: it was deleted meanwhile
  outcome: RetestVerdict['outcome'] | 'unsaved' | 'gone';
  said: string;
}

export async function retestFinding(
  finding: SecurityFinding,
  plan: RetestPlan,
  workspaceId: string,
  { checkUrl, pause, signal }: Pick<SecurityTestOptions, 'checkUrl' | 'pause' | 'signal'>,
  run: typeof runRequestSecurityTests = runRequestSecurityTests,
): Promise<RetestResult> {
  if (plan.why || !plan.request) {
    return { outcome: 'unsaved', said: plan.why };
  }
  const { ruleId } = finding;
  const alsoSecret = await collectionSecrets(workspaceId, plan.request._id);
  const before = await requestAsWritten(plan.request._id);
  let done;
  try {
    done = await run(plan.request._id, {
      environmentId: plan.environmentId,
      ...(ruleId === 'other-user' ? { otherEnvironmentId: plan.userEnvironmentId } : {}),
      ...(ruleId === 'lower-privilege' ? { lowerEnvironmentId: plan.userEnvironmentId } : {}),
      rateLimitRequests: plan.rateLimitRequests,
      only: ruleId,
      ...(ruleId === 'quote-in-parameter' ? { part: finding.part } : {}),
      checkUrl, pause, signal,
    });
  } catch (err) {
    return { outcome: 'unsaved', said: signal?.aborted ? 'Stopped.' : maskText(err instanceof Error ? err.message : String(err), alsoSecret) };
  }
  if (signal?.aborted) {
    return { outcome: 'unsaved', said: 'Stopped.' };
  }
  const { baseline, url, knownSecrets, checks } = done;
  // the finding may have been kept with less known of what's secret: its place
  // is the same if it is either way
  const places = [knownSecrets, null].map(secrets => placeSent({ baseline, url, secrets, alsoSecret }));
  const place = places.find(({ origin, path }) => origin === finding.origin && path === finding.path) || places[0];
  const { outcome, said } = judgeRetest(finding, {
    baseline: checks.find(({ id }) => id === 'baseline'),
    check: checks.find(({ id }) => id === ruleId),
    place: { ...place, method: (baseline?.method || plan.request.method).toUpperCase() },
    asWritten: await requestAsWritten(plan.request._id) === before ? before : '',
    asSent: await requestAsSent(plan.request._id, baseline, [...knownSecrets, ...alsoSecret]),
    environmentId: plan.environmentId,
    userEnvironmentId: plan.userEnvironmentId || plan.environmentId,
  });
  const retestSaid = shorten(maskText(said, [...knownSecrets, ...alsoSecret]), 1000);

  const now = await models.securityFinding.getById(finding._id);
  const saved = now && await models.securityFinding.update(now, {
    retested: Date.now(),
    retestSaid,
    // (what the user said of it meanwhile stands)
    ...(now.state !== finding.state ? {}
      : outcome === 'fixed' ? { state: 'fixed', fixedBy: 'retest', acceptedSeverity: '' }
        : outcome === 'found' && now.state === 'fixed' ? { state: 'open', fixedBy: '' } : {}),
    ...(outcome === 'found' ? { found: Date.now() } : {}),
  });
  return saved ? { outcome, said: retestSaid } : { outcome: 'gone', said: retestSaid };
}
