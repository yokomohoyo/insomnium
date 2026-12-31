import { database as db } from '../common/database';
import type { MaskedExchange } from '../common/mask-exchange';
import { generateId } from '../common/misc';
import type { AuditSeverity } from '../common/response-audit';
import type { BaseModel } from './index';

// A security problem the user chose to keep (common/findings.ts makes one from
// what a test or a response showed): what was found, where, the exchange that
// showed it with every value masked, and what became of it.
//
// It's this computer's: never synced, exported or copied with its collection.
// Its parentId isn't a document's but `<workspaceId>.findings`, so whatever
// walks a collection's documents doesn't read them; they're deleted with the
// collection by name (common/database.ts).
export const name = 'Security Finding';

export const type = 'SecurityFinding';

export const prefix = 'sfn';

export const canDuplicate = false;

export const canSync = false;

export type FindingSource = 'response' | 'spec' | 'test' | 'token' | 'signOut' | 'matrix' | 'fuzz' | 'note';
export type FindingState = 'open' | 'accepted' | 'falsePositive' | 'fixed';

export interface BaseSecurityFinding {
  requestId: string;
  // kept for when the request is gone
  requestName: string;
  source: FindingSource;
  // the rule's id (common/security-rules.ts); none for the matrix, a fuzz attempt or a note
  ruleId: string;
  // what tells two of one rule apart: a parameter, a role (common/findings.ts)
  part: string;
  title: string;
  severity: AuditSeverity;
  // as it was found, whatever the user made of it
  foundSeverity: AuditSeverity;
  owasp: string;
  detail: string;
  evidence: string;
  // what came back, in the test's words
  said: string;
  note: string;
  // where, for telling whether a retest was of the same thing
  method: string;
  origin: string;
  path: string;
  // the request's digests, as it's written and as it went
  // (network/request-as-written.ts); empty when it isn't known
  asWritten: string;
  asSent: string;
  // the environment it was sent with, and whose credentials showed it: the
  // same one, unless it was as another user. Both by id, and the user by name
  environmentId: string;
  userEnvironmentId: string;
  user: string;
  state: FindingState;
  // why it's accepted
  reason: string;
  // the worst it was when it was accepted: worse than that is news
  acceptedSeverity: AuditSeverity | '';
  fixedBy: 'retest' | 'you' | '';
  // what showed it, and the request as it is
  exchange: MaskedExchange | null;
  baseline: MaskedExchange | null;
  found: number;
  retested: number | null;
  retestSaid: string;
}

export type SecurityFinding = BaseModel & BaseSecurityFinding;

export const isSecurityFinding = (model: Pick<BaseModel, 'type'>): model is SecurityFinding => (
  model.type === type
);

export function init(): BaseSecurityFinding {
  return {
    requestId: '',
    requestName: '',
    source: 'note',
    ruleId: '',
    part: '',
    title: '',
    severity: 'medium',
    foundSeverity: 'medium',
    owasp: '',
    detail: '',
    evidence: '',
    said: '',
    note: '',
    method: '',
    origin: '',
    path: '',
    asWritten: '',
    asSent: '',
    environmentId: '',
    userEnvironmentId: '',
    user: '',
    state: 'open',
    reason: '',
    acceptedSeverity: '',
    fixedBy: '',
    exchange: null,
    baseline: null,
    found: 0,
    retested: null,
    retestSaid: '',
  };
}

export function migrate(doc: SecurityFinding) {
  return doc;
}

/** The parentId of a collection's findings */
export const parentIdOf = (workspaceId: string) => `${workspaceId}.findings`;

// a collection's findings, at most: one more is refused, not an old one dropped
export const MOST_FINDINGS = 500;

const SEVERITIES: AuditSeverity[] = ['info', 'low', 'medium', 'high'];
export const isWorse = (a: AuditSeverity, b: AuditSeverity | '') => SEVERITIES.indexOf(a) > (b ? SEVERITIES.indexOf(b) : -1);
const worst = (a: AuditSeverity, b: AuditSeverity) => isWorse(b, a) ? b : a;

export function create(patch: Partial<SecurityFinding> = {}) {
  if (!patch.parentId) {
    throw new Error('New SecurityFinding missing `parentId`');
  }
  return db.docCreate<SecurityFinding>(type, patch);
}

export const getById = (id: string) => db.get<SecurityFinding>(type, id);

export const findByWorkspaceId = (workspaceId: string) => db.find<SecurityFinding>(type, { parentId: parentIdOf(workspaceId) });

/** Null when it was deleted meanwhile: nothing is saved then */
export async function update(finding: SecurityFinding, patch: Partial<SecurityFinding>) {
  const updated = await db.docUpdate<SecurityFinding>(finding, patch);
  return await getById(finding._id) ? updated : null;
}

export const remove = (finding: SecurityFinding) => db.remove(finding);

export const removeByWorkspaceId = (workspaceId: string) => db.removeWhere(type, { parentId: parentIdOf(workspaceId) });

export interface Kept {
  finding: SecurityFinding;
  // reopened: it was fixed, or is worse than what was accepted. settled: it was
  // accepted or is a false positive, and stays so
  outcome: 'kept' | 'updated' | 'reopened' | 'settled';
}

/**
 * Keeps a finding, once for each request, source, rule and part. One that's
 * kept already gets the new evidence and date, and the worse severity; the
 * user's note and reason stay.
 */
export async function keep(workspaceId: string, finding: Omit<BaseSecurityFinding, 'state' | 'reason' | 'acceptedSeverity' | 'fixedBy' | 'retested' | 'retestSaid'>): Promise<Kept> {
  const parentId = parentIdOf(workspaceId);
  const { requestId, source, ruleId, part } = finding;
  const _id = generateId(prefix);
  const stored = await db.getOrCreateChild<SecurityFinding>(type, parentId, { ...finding, _id }, { requestId, source, ruleId, part });
  if (stored._id === _id) {
    // (made before it's counted, so of two at once only the one too many goes)
    const all = (await db.findStamps(type, { parentId })).sort((a, b) => a.created - b.created || (a._id < b._id ? -1 : 1));
    if (all.findIndex(({ _id: id }) => id === _id) >= MOST_FINDINGS) {
      await db.remove(stored);
      throw new Error(`This collection has ${MOST_FINDINGS} findings, which is the most it can keep. Delete some first.`);
    }
    return { finding: stored, outcome: 'kept' };
  }
  const isSettled = stored.state === 'accepted' || stored.state === 'falsePositive';
  const reopens = stored.state === 'fixed' || (isSettled && isWorse(finding.foundSeverity, stored.acceptedSeverity));
  const updated = await update(stored, {
    ...finding,
    severity: worst(stored.severity, finding.severity),
    note: finding.note || stored.note,
    ...(reopens ? { state: 'open', fixedBy: '', acceptedSeverity: '' } : {}),
  });
  return updated
    ? { finding: updated, outcome: reopens ? 'reopened' : isSettled ? 'settled' : 'updated' }
    // deleted between the two: kept anew
    : keep(workspaceId, finding);
}
