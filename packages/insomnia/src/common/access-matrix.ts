// The access matrix: which users may make which requests, as the collection
// says, against what the API answered each of them. This file decides what the
// answers mean and sends nothing (network/access-matrix-run.ts does).
//
// It never says "refused, as expected" unless the user was signed in and was
// really refused. Whatever leaves that open is unclear, and says why.
import * as models from '../models';
import { isRequest, type Request } from '../models/request';
import type { Workspace } from '../models/workspace';
import { database as db } from './database';
import { isSafeToRepeat } from './security-tests';

export type AccessExpectation = 'allowed' | 'refused';

// the signed out column's key in a request's `access`: no user can have it, as
// one without a role isn't a test user
export const SIGNED_OUT_ROLE = '';

const isExpectation = (value: unknown): value is AccessExpectation => value === 'allowed' || value === 'refused';

// What a request says of each role, by its own keys only (a role can be called
// "constructor"). It can come from a file: what isn't an expectation is left out
export const accessEntries = (access: unknown): [string, AccessExpectation][] =>
  access && typeof access === 'object' && !Array.isArray(access)
    ? Object.entries(access).filter((entry): entry is [string, AccessExpectation] => isExpectation(entry[1]))
    : [];

export const storedExpectation = (access: unknown, role: string): AccessExpectation | undefined =>
  accessEntries(access).find(([name]) => name === role)?.[1];

// A request marked as for some users only starts as refused for a signed out
// caller: shown, and judged by, but not stored
export const expectationFor = ({ access, restricted }: { access?: unknown; restricted?: boolean }, role: string): AccessExpectation | undefined =>
  storedExpectation(access, role) ?? (role === SIGNED_OUT_ROLE && restricted ? 'refused' : undefined);

// `access` with one role's expectation set, or taken out. With none left there
// is no `access`, so the request is again as it was before there was any
export const withExpectation = (access: unknown, role: string, expectation?: AccessExpectation): Record<string, AccessExpectation> | undefined => {
  const entries = accessEntries(access).filter(([name]) => name !== role);
  if (expectation) {
    entries.push([role, expectation]);
  }
  return entries.length ? Object.fromEntries(entries) : undefined;
};

// a 2xx whose body has this text is a refusal; blank is none, since every body has that
export const refusalTextOf = (workspace?: Pick<Workspace, 'accessRefusalText'> | null) =>
  typeof workspace?.accessRefusalText === 'string' ? workspace.accessRefusalText.trim() : '';

/** The roles the requests have expectations for that no test user has */
export const rolesWithoutUser = (requests: { access?: unknown }[], roles: string[]) => {
  const known = new Set([SIGNED_OUT_ROLE, ...roles]);
  return [...new Set(requests.flatMap(({ access }) => accessEntries(access).map(([role]) => role)))].filter(role => !known.has(role)).sort();
};

const requestsWithRole = async (workspaceId: string, role: string) => {
  const workspace = await models.workspace.getById(workspaceId);
  return workspace
    ? (await db.withDescendants(workspace)).filter(isRequest).filter(({ access }) => storedExpectation(access, role) !== undefined)
    : [];
};

/** How many of the collection's requests have an expectation for a role */
export const countAccessRole = async (workspaceId: string, role: string) => (await requestsWithRole(workspaceId, role)).length;

/** Moves the expectations of a role that was renamed. One the new role has already stays as it is. Returns how many requests changed. */
export async function moveAccessRole(workspaceId: string, from: string, to: string) {
  if (from === to || !from.trim() || !to.trim()) {
    return 0;
  }
  const requests = await requestsWithRole(workspaceId, from);
  const modified = Date.now();
  await db.batchModifyDocs({
    upsert: requests.map(request => ({
      ...request,
      modified,
      access: withExpectation(withExpectation(request.access, from), to, storedExpectation(request.access, to) ?? storedExpectation(request.access, from)),
    })),
    remove: [],
  });
  return requests.length;
}

// What a request was sent with that may say who the user is
// (network/test-send.ts), by a hash of it
export interface SentCredential {
  // (a cookie may only be the server's own housekeeping)
  kind: 'cookie' | 'header' | 'url';
  // the header (in lower case), cookie or parameter it's in, or userinfo
  name: string;
  hash: string;
  // a cookie that's in the request itself, not from the jar
  written?: boolean;
  // the domain and path of one from the jar: elsewhere, the same name is another
  place?: string;
  // the auth's own, and not in the request as it's written
  made?: boolean;
  // Not known to be a login. The user's own value, which may be one (a header
  // the API made up) or not (a tenant)
  own?: boolean;
  // Or one that isn't the same each time, or that a script or a plugin made
  varies?: boolean;
}

// what came back for one request as one user
export interface MatrixAnswer {
  // 0 when nothing did, and `error` says why
  statusCode: number;
  method: string;
  url: string;
  credentials: SentCredential[];
  // a hash of its auth settings, as rendered; left out when it has none
  authHash?: string;
  // OAuth: whether the token says who the user is, or the settings do
  authTokenOf?: 'user' | 'settings';
  // the names of the cookies the answer set
  cookiesGiven?: string[];
  // signed out: the user's own values, not known to be a login, that were taken
  // out along with a login (a tenant), and so may be why it's refused
  removedBeside?: string[];
  error?: string;
  // why it wasn't sent, when that is this request's doing and not the answer's
  notSent?: string;
  redirectTo?: string;
  // whether the collection's refusal text was in the body; unknown when the
  // body wasn't all read. Left out when the collection has none
  refusalText?: 'found' | 'absent' | 'unknown';
}

export interface MatrixRow {
  requestId: string;
  name: string;
  // the folders it's in, outermost first
  folders: string[];
  method: string;
  // as written, without its query's values
  url: string;
  access?: unknown;
  restricted?: boolean;
  // why it's never sent, when it isn't
  notSent?: string;
}

export interface MatrixColumn {
  // the environment's id, or '' for signed out
  key: string;
  // the environment's name
  name: string;
  role: string;
  // why the user could not be tested, whatever was answered
  error?: string;
  // the request that shows the user is signed in, sent before the rows and
  // after them; chosen by the user's environment, or else found (see proofRow)
  check?: { requestId: string; name: string; chosen: boolean };
  before?: MatrixAnswer;
  after?: MatrixAnswer;
}

export interface MatrixFacts {
  rows: MatrixRow[];
  columns: MatrixColumn[];
  // by column key, then by request id. The signed out column's has the check
  // requests' as well
  answers: Map<string, Map<string, MatrixAnswer>>;
  // why the run ended before the last request, when it did
  stopped?: string;
}

export type CellState =
  // the answer is what was expected of this user
  | 'expected'
  // it isn't
  | 'unexpected'
  // the answer doesn't say whether the user was refused
  | 'unclear'
  // nothing was sent, or what was says nothing about this user
  | 'untested'
  // nothing was expected: what came back is all there is
  | 'unset';

export type Outcome = AccessExpectation | 'unclear' | 'none';

export interface MatrixCell {
  state: CellState;
  expectation?: AccessExpectation;
  // the expectation isn't stored: the request is marked as for some users only
  assumed?: boolean;
  outcome: Outcome;
  statusCode?: number;
  note: string;
}

const isSuccess = ({ statusCode }: MatrixAnswer) => statusCode >= 200 && statusCode < 300;

// What an answer says by itself, before asking who was signed in. A 404 can be
// a refusal, or a thing that isn't there: `exists` says that someone else was
// given it. `textMeansNothing`: a user who is allowed got the refusal text too
const readAnswer = (answer: MatrixAnswer, exists: () => boolean, textMeansNothing: boolean): { outcome: AccessExpectation | 'unclear'; note: string } => {
  const { statusCode, error, refusalText, redirectTo, method } = answer;
  if (!statusCode) {
    return { outcome: 'unclear', note: `No answer: ${error || 'nothing came back'}` };
  }
  if (isSuccess(answer)) {
    if (refusalText && method.toUpperCase() === 'HEAD') {
      return { outcome: 'unclear', note: `Answered ${statusCode}, and a HEAD has no body to look for the refusal text in.` };
    }
    if (refusalText === 'unknown') {
      return { outcome: 'unclear', note: `Answered ${statusCode}, with a body too long to look through for the refusal text.` };
    }
    if (refusalText === 'found') {
      return textMeansNothing
        ? { outcome: 'unclear', note: `Answered ${statusCode} with the refusal text, which a user who should be allowed got as well.` }
        : { outcome: 'refused', note: `Refused by its text: answered ${statusCode}, with the refusal text in the body.` };
    }
    return { outcome: 'allowed', note: `Answered ${statusCode}.` };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { outcome: 'refused', note: `Refused with ${statusCode}.` };
  }
  if (statusCode === 404) {
    return exists()
      ? { outcome: 'refused', note: 'Refused with 404: another user was given the same address.' }
      : { outcome: 'unclear', note: 'Answered 404, and no other user was given the same address: it may not be there at all.' };
  }
  if (statusCode >= 300 && statusCode < 400) {
    return { outcome: 'unclear', note: `Answered ${statusCode}${redirectTo ? `, a redirect to ${redirectTo}, which wasn't followed` : ''}.` };
  }
  return { outcome: 'unclear', note: `Answered ${statusCode}, which doesn't say whether the user is refused.` };
};

const isAllowed = (answer?: MatrixAnswer) => Boolean(answer && readAnswer(answer, () => false, false).outcome === 'allowed');

export type Proof =
  // signed in throughout
  | { state: 'proved'; note: string }
  // nothing shows it either way: a refusal may only be a missing sign-in
  | { state: 'unproved'; note: string }
  // signed out, or gone: the column says nothing
  | { state: 'failed'; note: string };

// the redirects an API sends a caller away with, to sign in
const isRedirect = ({ statusCode }: MatrixAnswer) => [301, 302, 303, 307, 308].includes(statusCode);

// refused, or sent to sign in: not a 503 or a 429, which say nothing about who asked
const isTurnedAway = (answer: MatrixAnswer) => isRedirect(answer) || readAnswer(answer, () => false, false).outcome === 'refused';

/** Whether a column's user was signed in: its check request answered it before and after its rows, and doesn't answer a signed out caller */
export const proofOf = (facts: Pick<MatrixFacts, 'answers'>, column: MatrixColumn): Proof => {
  if (column.error) {
    return { state: 'failed', note: column.error };
  }
  if (column.key === SIGNED_OUT_ROLE) {
    return { state: 'proved', note: 'Sent without credentials.' };
  }
  const { check, before, after } = column;
  if (!check) {
    return { state: 'unproved', note: 'Nothing shows that this user was signed in: it has no check request, and no GET that it may make was refused to a signed out caller.' };
  }
  for (const [answer, when] of [[before, 'before'], [after, 'after']] as const) {
    if (!answer) {
      return { state: 'unproved', note: `"${check.name}" wasn't sent ${when} this user's requests, so nothing shows that the user was signed in.` };
    }
    const { outcome, note } = readAnswer(answer, () => false, false);
    if (outcome !== 'allowed') {
      // (a success that can't be looked through for the refusal text is neither)
      return isSuccess(answer) && outcome === 'unclear'
        ? { state: 'unproved', note: `"${check.name}" doesn't show that this user was signed in. ${note}` }
        : { state: 'failed', note: `This user was not signed in ${when} its requests, by "${check.name}". ${note}` };
    }
  }
  const signedOut = facts.answers.get(SIGNED_OUT_ROLE)?.get(check.requestId);
  if (!signedOut?.statusCode) {
    return { state: 'unproved', note: `"${check.name}" got no answer when signed out, so it doesn't show that this user was signed in.` };
  }
  if (!isTurnedAway(signedOut)) {
    return { state: 'unproved', note: isSuccess(signedOut)
      ? `"${check.name}" answers a signed out caller too, so it doesn't show that this user was signed in.`
      : `"${check.name}" answered a signed out caller ${signedOut.statusCode}, which isn't a refusal, so it doesn't show that this user was signed in.` };
  }
  return { state: 'proved', note: `"${check.name}" answered this user before and after, and not a signed out caller.` };
};

/** For a user with no check request: the first GET it's expected to be allowed that a signed out caller was refused in this run, for want of a login and nothing else */
export const proofRow = (rows: MatrixRow[], role: string, signedOut?: Map<string, MatrixAnswer>) =>
  rows.find(row => {
    const nobody = signedOut?.get(row.requestId);
    return !row.notSent && row.method.toUpperCase() === 'GET' && expectationFor(row, role) === 'allowed' && [401, 403].includes(nobody?.statusCode || 0) && !nobody?.removedBeside;
  });

const CERTIFICATE = 'client certificate';
const within = (credentials: SentCredential[], others: SentCredential[]) => credentials.every(({ hash }) => others.some(other => other.hash === hash));
const same = (a: SentCredential[], b: SentCredential[]) => within(a, b) && within(b, a);
const isCsrf = ({ kind, name }: SentCredential) => kind !== 'cookie' && /csrf|xsrf/i.test(name);
// the logins in a request's headers and URL, without what a signed out caller
// sent too (a gateway's key)
const loginsIn = (credentials: SentCredential[], signedOut: SentCredential[]) =>
  credentials.filter(one => one.kind !== 'cookie' && !one.own && !one.varies && !isCsrf(one) && !within([one], signedOut));

const signedOutSent = ({ answers }: Pick<MatrixFacts, 'answers'>, requestId: string) => answers.get(SIGNED_OUT_ROLE)?.get(requestId)?.credentials || [];

// Credentials with what a script or a plugin made marked as the user's own, when
// both of the user's checks had the same. (The collection's certificate is
// everyone's)
const ownMarked = (credentials: SentCredential[], { before, after }: MatrixColumn) => credentials.map(one =>
  one.varies && one.name !== CERTIFICATE && [before, after].every(check => check && within([one], check.credentials)) ? { ...one, own: true } : one);

// the cookies anyone is given (a load balancer's), so having one shows nothing
const cookiesForAnyone = ({ answers }: MatrixFacts) => new Set([...answers.get(SIGNED_OUT_ROLE)?.values() || []].flatMap(({ cookiesGiven }) => cookiesGiven || []));

interface Sent {
  answer: MatrixAnswer;
  // what a signed out caller sent with the same request
  signedOut: SentCredential[];
}

// Whether two users were sent as one. By their logins when either has one,
// whatever else differs: a load balancer's cookies do, and a user's ID in the
// query, and two tokens fetched with the same settings
const isSameUser = (a: Sent, b: Sent, forAnyone: Set<string>) => {
  const [mine, theirs] = [a, b].map(({ answer, signedOut }) => loginsIn(answer.credentials, signedOut));
  if (mine.length || theirs.length) {
    const besidesAuth = (credentials: SentCredential[]) => credentials.filter(({ made }) => !made);
    return same(mine, theirs) || (Boolean(a.answer.authHash) && a.answer.authHash === b.answer.authHash && a.answer.authTokenOf !== 'user' && same(besidesAuth(mine), besidesAuth(theirs)));
  }
  // then by their sessions, then by the values that are only their own
  const ways: ((one: SentCredential) => boolean | undefined)[] = [
    ({ kind, name }) => kind === 'cookie' && !forAnyone.has(name),
    ({ own }) => own,
    ({ kind }) => kind === 'cookie',
  ];
  for (const isOne of ways) {
    const [ofA, ofB] = [a, b].map(({ answer }) => answer.credentials.filter(isOne));
    if (ofA.length || ofB.length) {
      return same(ofA, ofB);
    }
  }
  return false;
};

// Why a request's credentials weren't the column's own, when they weren't.
// (none: it went without any, rather than with someone else's)
const notItsOwn = (facts: MatrixFacts, column: MatrixColumn, requestId: string, answer: MatrixAnswer): { none: boolean; note: string } | null => {
  const { columns, answers } = facts;
  const credentials = ownMarked(answer.credentials, column);
  const forAnyone = cookiesForAnyone(facts);
  const others = columns.filter(({ key, role }) => key !== SIGNED_OUT_ROLE && key !== column.key && role !== column.role);
  const sentBy = (key: string) => answers.get(key)?.get(requestId);
  const setOf = (other: MatrixColumn) => ownMarked(sentBy(other.key)?.credentials || [], other);
  if (column.key === SIGNED_OUT_ROLE) {
    // what every user sends (a gateway's key) stays when signed out; it's
    // someone's own when no user sends more than that
    const sets = others.some(({ key }) => sentBy(key)?.credentials.length) ? others.map(setOf) : [];
    const isMore = (set: SentCredential[]) => set.some(one => (!one.varies || one.own) && !within([one], credentials) && !(one.kind === 'cookie' && forAnyone.has(one.name)));
    return credentials.length && sets.some(set => within(credentials, set) && !isMore(set)) && !sets.some(set => within(credentials, set) && isMore(set))
      ? { none: false, note: "A user's credentials could not be taken out of it, so it wasn't sent as a signed out caller would." }
      : null;
  }
  const nobodys = signedOutSent(facts, requestId);
  if (within(credentials.filter(({ varies, own }) => !varies || own), nobodys)) {
    const names = [...new Set(credentials.filter(one => one.varies && one.name !== CERTIFICATE && !within([one], nobodys)).map(({ name }) => name))];
    if (names.length) {
      return { none: true, note: `All that was sent for this user is ${names.join(', ')}, which changes, or was made by a script or a plugin and isn't what the user's check had. So nothing shows that it was the user's login.` };
    }
    return { none: true, note: "This user's credentials weren't sent with it: check the request's auth and headers, and the user's environment." };
  }
  // by the check as well: whom it was sent as there, it's sent as everywhere
  const checkOf = (of: MatrixColumn): Sent | undefined => {
    const { check, before, after } = of;
    const sent = before || after;
    return check && sent && { answer: { ...sent, credentials: ownMarked(sent.credentials, of) }, signedOut: signedOutSent(facts, check.requestId) };
  };
  const rowOf = (of: MatrixColumn, sent?: MatrixAnswer): Sent | undefined =>
    sent && !sent.notSent ? { answer: { ...sent, credentials: ownMarked(sent.credentials, of) }, signedOut: nobodys } : undefined;
  const isTwin = (a?: Sent, b?: Sent) => Boolean(a && b && isSameUser(a, b, forAnyone));
  const twin = others.find(other => isTwin(rowOf(column, answer), rowOf(other, sentBy(other.key))) || isTwin(checkOf(column), checkOf(other)));
  return twin ? { none: false, note: `It was sent with the same credentials as ${twin.name} (${twin.role}), so it says nothing about this user.` } : null;
};

type HadLogin = 'yes' | 'no' | 'another token';

// Whether a request had everything the check was answered with. Which of it is
// the login isn't known, so nothing else stands in for any of it
const hadLogin = (check: MatrixAnswer, { credentials, authHash, authTokenOf, statusCode }: MatrixAnswer): HadLogin => {
  let isOtherToken = false;
  const hasIt = check.credentials.every(needed => {
    const named = credentials.filter(({ kind, name }) => kind === needed.kind && name === needed.name);
    if (needed.varies || isCsrf(needed)) {
      return named.length > 0;
    }
    const wanted = check.credentials.filter(({ kind, name }) => kind === needed.kind && name === needed.name);
    // a session's value may change with each answer, so a cookie from the jar
    // goes by where it's from; one that's written in the request never changes
    const isSame = (one: SentCredential, other: SentCredential) => one.hash === other.hash
      || (needed.kind === 'cookie' && !one.written && !other.written && one.place === other.place);
    // (and with another of its name, the API may have gone by that one)
    if (named.some(one => isSame(one, needed)) && named.every(one => wanted.some(other => isSame(one, other)))) {
      return true;
    }
    // the same auth, made anew: a signature is as good as the check's, but a
    // token of its own may be a dead one, which a 403 alone rules out
    const isMadeAnew = Boolean(needed.made && check.authHash) && check.authHash === authHash && named.length > 0 && named.every(({ made }) => made);
    isOtherToken ||= isMadeAnew && Boolean(authTokenOf);
    return isMadeAnew && (!authTokenOf || statusCode === 403);
  });
  return check.credentials.length && hasIt ? 'yes' : isOtherToken ? 'another token' : 'no';
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

// Why a refusal may be of a request that didn't have the user's login, when it
// may: null when it had what the check was sent with, where that's a login
const withoutLogin = (facts: MatrixFacts, { key, check, before, after }: MatrixColumn, requestId: string, answer: MatrixAnswer): string | null => {
  if (key === SIGNED_OUT_ROLE) {
    return answer.removedBeside ? `It was also sent without ${answer.removedBeside.join(', ')}, which may be why.` : null;
  }
  if (!check) {
    return null;
  }
  // (as either check was sent: a token may have been renewed between them)
  const checks = [before, after].filter((sent): sent is MatrixAnswer => Boolean(sent));
  const had = (row: MatrixAnswer) => checks.map(sent => hadLogin(sent, row));
  const results = had(answer);
  if (!results.includes('yes')) {
    return results.includes('another token')
      ? `It was sent with another token than "${check.name}", which may have expired: only a 403 would show that the user is refused.`
      : `It wasn't sent with all that "${check.name}" was, so it doesn't show that the user is refused: check the request's auth, headers and cookies.`;
  }
  // the API may have gone by that one, which may be out of date
  const extra = loginsIn(answer.credentials, signedOutSent(facts, requestId))
    .filter(({ kind, name }) => !checks.some(({ credentials }) => credentials.some(one => one.kind === kind && one.name === name)));
  if (extra.length) {
    return `It also had a login that "${check.name}" didn't, ${[...new Set(extra.map(({ name }) => name))].join(', ')}, which may be why.`;
  }
  const host = hostOf(answer.url);
  const signedOut = facts.answers.get(SIGNED_OUT_ROLE);
  // another host may not know the login, unless it let the user in with it
  const isKnownThere = checks.some(sent => hostOf(sent.url) === host) || [...facts.answers.get(key) || []].some(([id, row]) => {
    const nobody = signedOut?.get(id);
    return hostOf(row.url) === host && isAllowed(row) && nobody && isTurnedAway(nobody) && !nobody.removedBeside && had(row).includes('yes');
  });
  return isKnownThere ? null : `${host} isn't where "${check.name}" was sent, and nothing shows that the user's login is good there.`;
};

/** What every cell means, by row and then by column, in the facts' order */
export const judgeMatrix = (facts: MatrixFacts): MatrixCell[][] => {
  const { rows, columns, answers, stopped } = facts;
  const proofs = columns.map(column => proofOf(facts, column));
  return rows.map(row => {
    const answerOf = ({ key }: MatrixColumn) => answers.get(key)?.get(row.requestId);
    const textMeansNothing = columns.some(column => expectationFor(row, column.role) === 'allowed' && answerOf(column)?.refusalText === 'found');
    return columns.map((column, index): MatrixCell => {
      const proof = proofs[index];
      const expectation = expectationFor(row, column.role);
      const base = {
        ...(expectation ? { expectation } : {}),
        ...(expectation && !storedExpectation(row.access, column.role) ? { assumed: true } : {}),
      };
      if (row.notSent) {
        return { ...base, state: 'untested', outcome: 'none', note: row.notSent };
      }
      const answer = answerOf(column);
      if (!answer || answer.notSent) {
        return { ...base, state: 'untested', outcome: 'none', note: answer?.notSent || (proof.state === 'failed' ? proof.note : stopped || 'Not sent.') };
      }
      const exists = () => columns.some(other => other.key !== column.key && answerOf(other)?.url === answer.url && isAllowed(answerOf(other)));
      const read = readAnswer(answer, exists, textMeansNothing);
      const cell = { ...base, ...(answer.statusCode ? { statusCode: answer.statusCode } : {}) };
      const borrowed = answer.statusCode ? notItsOwn(facts, column, row.requestId, answer) : null;
      // answered though it should be refused: a missing sign-in doesn't make
      // that right, only someone else's does
      if (read.outcome === 'allowed' && expectation === 'refused' && (!borrowed || borrowed.none)) {
        return { ...cell, state: 'unexpected', outcome: 'allowed', note: `${read.note} It should have been refused.${borrowed ? ` ${borrowed.note}` : ''}` };
      }
      if (borrowed || proof.state === 'failed') {
        return { ...cell, state: 'untested', outcome: 'none', note: borrowed ? borrowed.note : proof.note };
      }
      // a refusal means something only when the user was signed in
      if (read.outcome === 'refused' && proof.state !== 'proved') {
        return { ...cell, state: 'unclear', outcome: 'unclear', note: `${read.note} ${proof.note}` };
      }
      const noLogin = read.outcome === 'refused' ? withoutLogin(facts, column, row.requestId, answer) : null;
      if (noLogin) {
        return { ...cell, state: 'unclear', outcome: 'unclear', note: `${read.note} ${noLogin}` };
      }
      if (read.outcome === 'unclear') {
        return { ...cell, state: 'unclear', outcome: 'unclear', note: read.note };
      }
      if (!expectation) {
        return { ...cell, state: 'unset', outcome: read.outcome, note: read.note };
      }
      return expectation === read.outcome
        ? { ...cell, state: 'expected', outcome: read.outcome, note: read.note }
        : { ...cell, state: 'unexpected', outcome: read.outcome, note: `${read.note} It should have been allowed.` };
    });
  });
};

export interface MatrixCounts extends Record<CellState, number> {
  // cells with an expectation, leaving out those only assumed of a request
  // that is never sent
  withExpectation: number;
  // the ones of them that the run didn't settle
  unsettled: number;
}

export const countCells = (rows: Pick<MatrixRow, 'notSent'>[], cells: MatrixCell[][]): MatrixCounts => {
  const counts: MatrixCounts = { expected: 0, unexpected: 0, unclear: 0, untested: 0, unset: 0, unsettled: 0, withExpectation: 0 };
  cells.forEach((row, index) => row.forEach(({ state, expectation, assumed }) => {
    counts[state]++;
    if (expectation && !(assumed && rows[index].notSent)) {
      counts.withExpectation++;
      if (state === 'unclear' || state === 'untested') {
        counts.unsettled++;
      }
    }
  }));
  return counts;
};

// why the matrix never sends a request, whoever the user is
export const whyNotSent = (request: Pick<Request, 'method' | 'url'>, isEventStream: boolean) => {
  if (!isSafeToRepeat(request.method)) {
    return `A ${request.method} isn't sent for itself: it could change things.`;
  }
  if (isEventStream) {
    return "An event stream never ends, so it isn't sent.";
  }
  return /^\s*(https?:\/\/)?unix:/i.test(request.url) ? "A request to a unix socket isn't tested." : undefined;
};

/** The most requests a run sends, said before it starts: each row as each user, each user's check twice, and what a signed out caller is asked besides */
export const matrixMaxRequests = (rows: MatrixRow[], users: { role: string; checkRequestId?: string }[]) => {
  const sent = rows.filter(({ notSent }) => !notSent);
  const ids = new Set(sent.map(({ requestId }) => requestId));
  const besides = new Set(users.flatMap(({ checkRequestId }) => checkRequestId && !ids.has(checkRequestId) ? [checkRequestId] : []));
  const mayBeChecked = ({ role, checkRequestId }: { role: string; checkRequestId?: string }) =>
    checkRequestId || sent.some(row => row.method.toUpperCase() === 'GET' && expectationFor(row, role) === 'allowed');
  return sent.length * (users.length + 1) + users.filter(mayBeChecked).length * 2 + besides.size;
};
