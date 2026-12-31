// Security findings that are kept (models/security-finding.ts): what one is
// made of, which of a request's findings have one, and what a retest says of
// it. Two rules hold throughout. Nothing stored has a secret in it
// (mask-exchange.ts); and one is only "fixed" when a retest showed it, or the
// user says so: whatever leaves that open is "could not tell", with why.
import { type BaseSecurityFinding, type FindingSource, type FindingState, isWorse, type SecurityFinding } from '../models/security-finding';
import { type KnownSecrets, MASK, type MaskedExchange, maskExchange, maskPlace, maskText, maskUrl, secretsIn, type SentExchange, shorten } from './mask-exchange';
import type { AuditFinding, AuditSeverity } from './response-audit';
import type { SecurityCheck } from './security-tests';

export type FindingDraft = Omit<BaseSecurityFinding, 'state' | 'reason' | 'acceptedSeverity' | 'fixedBy' | 'retested' | 'retestSaid'>;

const TESTS = new Set(['no-credentials', 'token-signature', 'token-unsigned', 'other-user', 'lower-privilege', 'cors-any-origin', 'answers-plain-http', 'quote-in-parameter', 'rate-limit']);

/** Where a rule's findings come from: only a security test can be run again alone */
export const sourceOfRule = (ruleId: string): FindingSource =>
  TESTS.has(ruleId) ? 'test'
    : ruleId === 'not-in-spec' ? 'spec'
      : ruleId === 'session-after-sign-out' ? 'signOut'
        : ruleId.startsWith('token-') ? 'token'
          : 'response';

// whose credentials a test sent, when it's not the request's own user
export interface OtherUsers {
  otherEnvironmentId?: string | null;
  lowerEnvironmentId?: string | null;
}

/** The environment whose user showed a rule's finding, when it isn't the request's own */
export const otherUserOf = (ruleId: string, { otherEnvironmentId, lowerEnvironmentId }: OtherUsers) =>
  (ruleId === 'other-user' ? otherEnvironmentId : ruleId === 'lower-privilege' ? lowerEnvironmentId : null) || '';

/**
 * What tells two of one rule's findings on a request apart, the same in every
 * run: never what was measured (a version, a burst), which changes.
 */
export const partOfRule = ({ id, evidence = '' }: Pick<AuditFinding, 'id' | 'evidence'>, users: OtherUsers = {}): string => {
  switch (id) {
    case 'quote-in-parameter':
    case 'cookie-flags':
      return evidence;
    case 'secret-in-url':
    case 'sensitive-fields':
      return evidence.split(', ').sort().join(', ');
    case 'jwt-unsigned':
    case 'jwt-no-expiry':
      return evidence.includes('response') ? 'response' : 'request';
    default:
      return otherUserOf(id, users);
  }
};

// a document's id (an environment's) is no secret, though it looks like one
const DOCUMENT_ID = /^[a-z]{2,8}_[\da-f]{32}$/;
const storedPart = (part: string, secrets: KnownSecrets) => DOCUMENT_ID.test(part) ? part : shorten(maskText(part, secrets), 200);

interface Sent {
  // the request's URL as it went, when no exchange has it
  url?: string;
  exchange?: SentExchange;
  baseline?: SentExchange;
  // the credentials that went; null when nobody knows which did
  secrets: KnownSecrets;
  // others that are known all the same: the collection's own
  alsoSecret?: readonly string[];
}

const secretsOf = ({ exchange, baseline, secrets, alsoSecret = [] }: Sent) => [...secrets || [], ...alsoSecret, ...[exchange, baseline].flatMap(each => each ? secretsIn(each) : [])];
// (one nobody knows the secrets of loses more, then what is known)
const maskAddress = (url: string, secrets: KnownSecrets, all: string[]) => maskUrl(secrets === null ? maskUrl(url, null) : url, all);

/** Where it went, by what's kept of a URL: a finding's place, and a retest's */
export const placeSent = (sent: Sent, all = secretsOf(sent)) => {
  const url = sent.baseline?.url || sent.url || sent.exchange?.url || '';
  return url ? maskPlace(maskAddress(url, sent.secrets, all), all) : { origin: '', path: '' };
};

export interface FindingInput extends Sent {
  request: { _id: string; name: string; method: string };
  finding: Pick<AuditFinding, 'id' | 'severity' | 'title' | 'detail' | 'owasp' | 'evidence'>;
  source: FindingSource;
  part: string;
  said?: string;
  environmentId: string;
  userEnvironmentId: string;
  user: string;
  // the request's digests, as it was when this was found
  asWritten?: string;
  asSent?: string;
  now?: number;
}

// what the user makes of it: a title is only theirs for a note
export interface Written {
  title?: string;
  severity?: AuditSeverity;
  note?: string;
}

// as much as a record may have
const MOST_BYTES = 32 * 1024;
const MOST = { requestName: 300, title: 200, detail: 2000, evidence: 500, said: 1000, note: 4000, user: 100, owasp: 100 };
/** The longest note that's kept */
export const MOST_NOTE = MOST.note;

type Remask = (value: string, kind: 'text' | 'url') => string;
const TEXTS = ['requestName', 'title', 'detail', 'evidence', 'said', 'user', 'owasp'] as const;

// every string of an exchange, once more
const sweep = (exchange: MaskedExchange | null, again: Remask): MaskedExchange | null => exchange && {
  ...exchange,
  url: again(exchange.url, 'url'),
  sent: exchange.sent.map(({ name, value }) => ({ name: again(name, 'text'), value: again(value, 'text') })),
  headers: exchange.headers.map(({ name, value }) => ({ name: again(name, 'text'), value: again(value, 'text') })),
  body: again(exchange.body, 'text'),
  error: again(exchange.error, 'text'),
};

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// what can go when a record is too large, the least needed first
const SMALLER: ((draft: FindingDraft) => void)[] = [
  draft => draft.baseline && Object.assign(draft.baseline, { body: shorten(draft.baseline.body, 2000) }),
  draft => draft.exchange && Object.assign(draft.exchange, { body: shorten(draft.exchange.body, 4000) }),
  draft => draft.baseline && Object.assign(draft.baseline, { sent: [], headers: draft.baseline.headers.slice(0, 10), body: '' }),
  draft => draft.exchange && Object.assign(draft.exchange, { sent: draft.exchange.sent.slice(0, 20), headers: draft.exchange.headers.slice(0, 20) }),
  draft => Object.assign(draft, { detail: shorten(draft.detail, 500), note: shorten(draft.note, 2000) }),
];

/**
 * Gives a finding as it's stored, masked, with what the user wrote: what a
 * preview shows is this, and so is what's saved. The exchanges are masked once,
 * for however many times it's asked.
 */
export const findingDrafter = (input: FindingInput) => {
  const { request, url, finding, source, part, said = '', exchange, baseline, environmentId, userEnvironmentId, user, asWritten = '', asSent = '', secrets, now = Date.now() } = input;
  const all = secretsOf(input);
  const text = (value: string) => maskText(value, all);
  // The finished text once more: one that still has something in it says nothing at all
  const again: Remask = (value, kind) => (kind === 'url' ? maskUrl(value, all) : text(value)) === value ? value : MASK;
  const masked = (each?: SentExchange) => sweep(each ? maskExchange(each, secrets && all) : null, again);
  const { origin, path } = placeSent(input, all);

  const base: FindingDraft = {
    requestId: request._id,
    requestName: text(request.name),
    source,
    ruleId: /^[a-z-]{1,40}$/.test(finding.id) ? finding.id : '',
    part: storedPart(part, all),
    title: '',
    severity: finding.severity,
    foundSeverity: finding.severity,
    owasp: text(finding.owasp),
    detail: text(finding.detail),
    evidence: text(finding.evidence || ''),
    said: text(said),
    note: '',
    method: /^[A-Za-z]{1,20}$/.test(request.method) ? request.method.toUpperCase() : '',
    origin: origin && again(origin, 'url'),
    path: path && again(path, 'url'),
    asWritten,
    asSent,
    environmentId,
    userEnvironmentId,
    user: text(user),
    exchange: masked(exchange) || (url ? { method: request.method.toUpperCase(), url: again(maskAddress(url, secrets, all), 'url'), sent: [], statusCode: 0, headers: [], body: '', error: '' } : null),
    baseline: masked(baseline),
    found: now,
  };

  return ({ title, severity, note = '' }: Written = {}): FindingDraft => {
    const written = maskText(note, all, { emails: false }).trim();
    const draft: FindingDraft = {
      ...base,
      title: text(title ?? finding.title).replace(/\s*\n\s*/g, ' ').trim() || 'Finding',
      severity: severity || base.severity,
      note: maskText(written, all, { emails: false }) === written ? written : MASK,
      exchange: base.exchange && { ...base.exchange },
      baseline: base.baseline && { ...base.baseline },
    };
    TEXTS.forEach(name => {
      draft[name] = again(draft[name], 'text');
    });
    // and only then cut: a cut can hide a secret from what looks for it
    (Object.keys(MOST) as (keyof typeof MOST)[]).forEach(name => {
      draft[name] = shorten(draft[name], MOST[name]);
    });
    for (const cut of SMALLER) {
      if (bytes(draft) <= MOST_BYTES) {
        break;
      }
      cut(draft);
    }
    return bytes(draft) <= MOST_BYTES ? draft : { ...draft, exchange: null, baseline: null };
  };
};

/** The finding that's kept for a rule and its part on a request, if there is one */
export const keptFinding = (kept: readonly SecurityFinding[], requestId: string, source: FindingSource, ruleId: string, part: string) =>
  kept.find(finding => finding.requestId === requestId && finding.source === source && finding.ruleId === ruleId && finding.part === storedPart(part, []));

const isSettled = ({ state }: Pick<SecurityFinding, 'state'>) => state === 'accepted' || state === 'falsePositive';

/** Whether a finding isn't to be shown on its request: accepted or a false positive, and no worse than when that was said */
export const isSettledAs = (kept: SecurityFinding | undefined, severity: AuditSeverity) =>
  Boolean(kept && isSettled(kept) && !isWorse(severity, kept.acceptedSeverity));

/** The longest reason that's kept */
export const MOST_REASON = 1000;

/** The patch for a state the user chose. Accepting needs a reason */
export const statePatch = (finding: Pick<SecurityFinding, 'severity' | 'foundSeverity'>, state: FindingState, reason = '', secrets: readonly string[] = []): Partial<SecurityFinding> => {
  const written = shorten(maskText(reason, secrets, { emails: false }).trim(), MOST_REASON);
  if (state === 'accepted' && !written) {
    throw new Error('Say why it is accepted.');
  }
  const settles = state === 'accepted' || state === 'falsePositive';
  return {
    state,
    reason: settles ? written : '',
    acceptedSeverity: settles ? (isWorse(finding.severity, finding.foundSeverity) ? finding.severity : finding.foundSeverity) : '',
    fixedBy: state === 'fixed' ? 'you' : '',
  };
};

// ~~~~~~ //
// Retest //
// ~~~~~~ //

/** Why a finding can't be tested again on its own; empty when it can */
export const whyNoRetest = ({ source }: Pick<SecurityFinding, 'source'>, hasRequest: boolean) => !hasRequest ? 'Its request is gone from this collection.' : ({
  test: '',
  response: 'It came from a response: send the request again, and look at its Security tab.',
  spec: "It came from the spec: the request's Security tab says whether the spec describes it now.",
  token: "It needs the key, which isn't kept: run Check Token on the request again.",
  signOut: 'It ends a session: run Check Sign-Out on the request again.',
  matrix: 'It came from the access matrix: run that again.',
  fuzz: 'It came from a fuzz run: run that again.',
  note: 'You wrote it: look at the request again.',
})[source];

export interface Retested {
  // the request as it is, and the one check
  baseline?: SecurityCheck;
  check?: SecurityCheck;
  // the place it went to, masked as the finding's was
  place: { method: string; origin: string; path: string };
  // the request's digest, as it was sent; empty when it was edited meanwhile
  asWritten: string;
  // and of what went, with the environment's values
  asSent: string;
  environmentId: string;
  userEnvironmentId: string;
}

export interface RetestVerdict {
  // unclear: nothing about the finding changes
  outcome: 'fixed' | 'found' | 'unclear';
  said: string;
}

const placeOf = ({ method, origin, path }: { method: string; origin: string; path: string }) => `${method} ${origin}${path}`;

/** What a retest says of a finding. Fixed for one combination alone: the same request, the same user, answered as before, and the check shown to pass */
export const judgeRetest = (finding: Pick<SecurityFinding, 'ruleId' | 'method' | 'origin' | 'path' | 'asWritten' | 'asSent' | 'environmentId' | 'userEnvironmentId'>, { baseline, check, place, asWritten, asSent, environmentId, userEnvironmentId }: Retested): RetestVerdict => {
  const unclear = (said: string): RetestVerdict => ({ outcome: 'unclear', said });
  if (baseline?.outcome !== 'passed') {
    return unclear(baseline?.note || 'The request as it is got no answer to compare with.');
  }
  if (!check || !['found', 'passed', 'refused'].includes(check.outcome)) {
    return unclear(check?.note || "The test wasn't run.");
  }
  const seen = check.outcome === 'found' ? 'Found' : 'Not seen';
  if (place.method !== finding.method || place.origin.toLowerCase() !== finding.origin.toLowerCase() || place.path !== finding.path) {
    return unclear(`${seen} at ${placeOf(place)}, but it was kept for ${placeOf(finding)}.`);
  }
  if (environmentId !== finding.environmentId || userEnvironmentId !== finding.userEnvironmentId) {
    return unclear(`${seen} with this environment, but it was kept for another one's user.`);
  }
  if (check.outcome === 'found') {
    return { outcome: 'found', said: check.note };
  }
  if (finding.ruleId === 'other-user' || finding.ruleId === 'lower-privilege') {
    // (the environment may be another user's by now, which nothing here says)
    return unclear(check.shown
      ? `${check.note} If the environment is still the same user's, mark it as fixed.`
      : `${check.note} If that user was signed in, mark it as fixed: a refusal may only be a login that has ended.`);
  }
  // (the same address can be another request: ?action=me, not ?action=listUsers)
  if (!asWritten || asWritten !== finding.asWritten) {
    return unclear(`${check.note} But the request or a folder it's in was edited since it was found, so this may not be the same test. If it is, mark it as fixed.`);
  }
  if (!asSent || asSent !== finding.asSent) {
    return unclear(`${check.note} But what was sent isn't the same as when it was found, or can't be compared. A value from the environment may have changed, or one that is new on every send, such as a time or a random id. If it still tests the same thing, mark it as fixed.`);
  }
  if (!check.shown) {
    return unclear(`${check.note} Nothing was seen this time, which doesn't show that it's fixed.`);
  }
  if (finding.path.includes(MASK) || finding.origin.includes(MASK)) {
    return unclear(`${check.note} Part of the address is masked, so whether this is the same one can't be told: if it is, mark it as fixed.`);
  }
  return { outcome: 'fixed', said: check.note };
};

// ~~~~~~~ //
// As text //
// ~~~~~~~ //

const lines = (headers: MaskedExchange['headers']) => headers.map(({ name, value }) => `${name}: ${value}`);

/** What was sent, and what came back */
export const requestText = ({ method, url, sent }: MaskedExchange) => [`${method} ${url}`.trim(), ...lines(sent)].join('\n');
export const answerText = ({ statusCode, headers, body, error }: MaskedExchange) =>
  [statusCode ? String(statusCode) : error || 'No answer', ...lines(headers), ...(body ? ['', body] : [])].join('\n');
/** Whether there's an answer to show: some findings only know where it was */
export const hasAnswer = ({ statusCode, error }: MaskedExchange) => statusCode > 0 || error !== '';
