// Check Sign-Out: whether a login still works once it has signed out. The
// request goes as it is and without its login, the sign-out request once, and
// then the first again with the login it had. Both are rendered before anything
// is sent, and frozen: a render after the sign-out could sign in again. The
// cookies the answers set aren't stored, so the user's own jar still has the
// login that has ended.
import crypto from 'node:crypto';

import clone from 'clone';

import { refusalTextOf } from '../common/access-matrix';
import { isCredentialName, isLoginCookieName } from '../common/credential-names';
import { maskText } from '../common/mask-exchange';
import { getRenderedRequestAndContext, KEEP_ON_ERROR, RENDER_PURPOSE_GENERAL, type RenderedRequest, type SendScope } from '../common/render';
import { type AuditFinding, jwtPart } from '../common/response-audit';
import {
  answered, evidenceKey, isSafeToRepeat, readAnswer, type ReadingOptions, refusal, type SecurityCheck, type SentExchange, whyUnclear,
} from '../common/security-tests';
import { cookiePairs, headerSecrets, isSureLogin, jwtsIn, type Login, loginName, loginsIn } from '../common/sent-secrets';
import * as models from '../models';
import { isRequest, type Request } from '../models/request';
import { cancelOn, environmentSecrets, freezeRequest, type FrozenRequest, headersOf, TestSender, withoutLogins } from './frozen-send';
import { fetchRequestData, transformUrl } from './network';
import { sleep } from './runner';
import { addSetCookiesToToughCookieJar } from './set-cookie-util';
import { requestsSentFor } from './test-send';
import type { CheckRun } from './token-checks';

export const SIGN_OUT_WAIT_MOST = 300;
// this many logins of one request are tried each alone
const MOST_ALONE = 3;
// as it is twice, without its login, each login alone, the sign-out, the old
// login three times, then either that once more after the wait, or each alone
// twice and one of them twice after the wait, then without a login once more
export const SIGN_OUT_CHECK_MOST_SENT = 2 + 1 + MOST_ALONE + 1 + 3 + 2 * MOST_ALONE + 2 + 1;
// the old login is tried this often at first, this far apart: one of several
// servers may not know of the sign-out yet
const TRIES = 3;
const BETWEEN_TRIES = 1000;
// a login that would have ended by itself about then says nothing
const EXPIRY_MARGIN = 60_000;
// (a timer may go off a little early)
const CLOCK = 50;

/** What the sign-out request is, for the user to say yes to. */
export interface SignOutSend {
  method: string;
  // without its user name and password, and with what's secret in it hidden
  url: string;
  // its size in characters, when it has one
  body?: { size: number; mimeType: string };
  // hashes of the whole URL and the body, for telling whether what goes is what was shown
  is: { url: string; body: string };
}

const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

const bodyOf = ({ body }: RenderedRequest) => {
  const fields = (body?.params || []).filter(({ disabled }) => !disabled).map(({ name, value, fileName }) => [name, value || '', fileName || '']);
  return body?.text || fields.length || body?.fileName ? { mimeType: body.mimeType || '', text: body.text || '', fields, file: body.fileName || '' } : null;
};

const describeSend = (rendered: RenderedRequest, secrets: string[]): SignOutSend => {
  const { finalUrl } = transformUrl(rendered.url, rendered.parameters, rendered.segmentParams, rendered.authentication, rendered.settingEncodeUrl);
  const method = rendered.method.toUpperCase();
  const body = bodyOf(rendered);
  const known = [...secrets, ...headersOf(rendered).flatMap(({ name, value }) => headerSecrets(name, value || ''))];
  // (by its text, as one that can't be parsed is shown too)
  const [, before, query] = /^([^?#]*)(?:\?([^#]*))?/s.exec(finalUrl.replace(/^([a-z][a-z\d+.-]*:\/\/)?[^/?#]*@/i, '$1')) || ['', '', undefined];
  const shown = (text: string) => {
    const masked = maskText(text, known);
    return masked === text ? text : '…';
  };
  const [, origin = '', path = ''] = /^([a-z][a-z\d+.-]*:\/\/[^/]*)?(.*)$/is.exec(before) || [];
  const values = query?.split('&').map(pair => {
    const at = pair.indexOf('=');
    const [[name = '', value = ''] = []] = [...new URLSearchParams(pair)];
    return at < 0 ? shown(pair) : `${shown(pair.slice(0, at))}=${isCredentialName(name) || jwtsIn(value).length || shown(value) !== value ? '…' : pair.slice(at + 1)}`;
  }).join('&');
  return {
    method,
    url: `${origin}${path.split('/').map(shown).join('/')}${values ? `?${values}` : ''}`,
    ...(body ? { body: { size: body.text.length + body.fields.reduce((size, [name, value]) => size + name.length + value.length, 0), mimeType: body.mimeType } } : {}),
    is: { url: hash(finalUrl), body: hash(JSON.stringify(body)) },
  };
};

const secretsFor = async (workspaceId: string, environmentId: string) =>
  environmentSecrets([(await models.environment.getOrCreateForParentId(workspaceId))._id, environmentId]);

/** Where the request would go with this environment. Nothing is sent to find out and no script runs. */
export const describeSignOut = async (requestId: string, environmentId: string): Promise<SignOutSend> => {
  const { request, workspace } = await fetchRequestData(requestId);
  if (!isRequest(request)) {
    throw new Error('Only an HTTP request can sign out here');
  }
  const { request: rendered } = await getRenderedRequestAndContext({ request: clone(request), environmentId, purpose: RENDER_PURPOSE_GENERAL, errorMode: KEEP_ON_ERROR });
  return describeSend(rendered, await secretsFor(workspace._id, environmentId));
};

export const changesIn = (one: SignOutSend, other: SignOutSend) => [
  ...(one.method !== other.method ? ['method'] : []),
  ...(one.is.url !== other.is.url ? ['URL'] : []),
  ...(one.is.body !== other.is.body ? ['body'] : []),
];

// What a yes to a changed request is a yes to: that very one, once. Rendered
// again, one with the time in it would be another each time.
const prepared = new WeakMap<SignOutSend, { requestId: string; environmentId: string; frozen: FrozenRequest }>();

/** It isn't what the user said yes to: a script or a change of the request made it another. Nothing was sent. */
export class SignOutChanged extends Error {
  constructor(readonly send: SignOutSend, readonly changes: string[]) {
    super(`The sign-out request is ${send.method} ${send.url}, which isn't what was asked about (another ${changes.join(', ')}). Nothing was tested.`);
  }
}

// an app's own key is the login only when there's no other
const loginsOf = (answer: SentExchange) => {
  const { logins, appKeys } = loginsIn(answer);
  return logins.length ? logins : appKeys;
};

// an answer that says it's done, with an error in it
const saysItFailed = (body: string) => {
  let said: unknown;
  try {
    said = JSON.parse(body);
  } catch {
    return /\b(error|failed|failure|invalid|denied|unauthori[sz]ed|not (signed|logged) in)\b/i.test(body.replace(/<(script|style)\b.*?<\/\1\s*>|<[^>]*>/gis, ' ').slice(0, 2000));
  }
  const at = (Array.isArray(said) ? said[0] : said) as Record<string, unknown> | null | undefined;
  if (!at || typeof at !== 'object') {
    return false;
  }
  const isSet = (value: unknown) => Boolean(value) && value !== 'none' && (typeof value !== 'object' || Object.keys(value as object).length > 0);
  return isSet(at.error) || isSet(at.errors) || [at.success, at.ok, at.succeeded].some(value => value === false || value === 'false')
    || /^(error|fail(ed|ure)?)$/i.test(String(at.status ?? at.result ?? '')) || [at.status, at.statusCode, at.code].some(code => Number(code) >= 400 && Number(code) < 600);
};

const everythingSent = ({ url, sentHeaders = [] }: SentExchange, body = '') => {
  const text = [url, ...sentHeaders.map(({ value }) => value), body].join('\n');
  try {
    return `${text}\n${decodeURIComponent(url)}`;
  } catch {
    return text;
  }
};

// Whether the sign-out was of this login: it had all of it, as nothing says
// which of several cookies the session is
const carries = (logins: Login[], sent: string) =>
  logins.every(({ kind, name, value }) => sent.includes(kind === 'cookie' && name ? `${name}=${value}` : value));

interface Change { name: string; from: string; to: string }

// the cookies of its login that an answer gave another value
const rotatedBy = async (answer: SentExchange, frozen: RenderedRequest): Promise<Change[]> => {
  const setCookieStrings = answer.headers.filter(({ name }) => /^set-cookie$/i.test(name)).map(({ value }) => value);
  if (!setCookieStrings.length) {
    return [];
  }
  const { cookies } = await addSetCookiesToToughCookieJar({ setCookieStrings, currentUrl: answer.url, cookieJar: { cookies: [] } });
  const set = new Map(cookies.map(({ key, value }) => [key, value]));
  return loginsOf(answer).filter(({ kind }) => kind === 'cookie').flatMap(({ name, value }) => {
    // (one it takes away expires at once, and isn't in the jar)
    const to = set.get(name) ?? (setCookieStrings.some(text => text.split('=')[0].trim() === name) ? '' : undefined);
    return to === undefined || to === value || frozen.settingSendCookies === false ? [] : [{ name, from: value, to }];
  });
};

const withCookies = (frozen: RenderedRequest, changes: Change[]): RenderedRequest => {
  const changed: RenderedRequest = clone(frozen);
  const swap = (name: string, value: string) => changes.find(change => change.name === name && change.from === value)?.to ?? value;
  changed.cookieJar.cookies = changed.cookieJar.cookies.map(cookie => ({ ...cookie, value: swap(cookie.key, String(cookie.value)) }));
  changed.cookies = changed.cookies.map(cookie => ({ ...cookie, value: swap(cookie.name, cookie.value) }));
  changed.headers = changed.headers.map(header => /^cookie$/i.test(header.name)
    ? { ...header, value: cookiePairs(header.value).map(({ name, value }) => name ? `${name}=${swap(name, value)}` : value).join('; ') } : header);
  return changed;
};

// when the login ends by itself, if it says so
const expiryOf = (logins: Login[], frozen: RenderedRequest) => {
  const times = [
    ...logins.flatMap(({ value }) => jwtsIn(value)).map(token => jwtPart(token.split('.')[1])?.exp).filter((exp): exp is number => typeof exp === 'number')
      .map(exp => exp > 1e11 ? exp : exp * 1000),
    ...frozen.cookieJar.cookies.filter(({ key, value }) => logins.some(({ kind, name, value: sent }) => kind === 'cookie' && name === key && sent === String(value)))
      .map(({ expires }) => expires ? new Date(expires as unknown as string).getTime() : NaN).filter(Number.isFinite),
  ];
  return times.length ? Math.min(...times) : Infinity;
};

export interface SignOutCheckOptions {
  signOutRequestId: string;
  // what the user said yes to
  confirmed: SignOutSend;
  environmentId: string;
  // how long after the sign-out the login may still work; 0: not at all
  waitSeconds?: number;
  signal?: AbortSignal;
  pause?: number;
  checkUrl?: (url: string) => void;
  // milliseconds from one try of the old login to the next (replaced in tests)
  betweenTries?: number;
}

const TITLES = {
  baseline: 'The request as it is',
  without: 'Without its login',
  signOut: 'The sign-out request',
  after: 'With the old login, after signing out',
};

export async function runSignOutCheck(requestId: string, { signOutRequestId, confirmed, environmentId, waitSeconds = 0, signal, pause = 0, checkUrl, betweenTries = BETWEEN_TRIES }: SignOutCheckOptions): Promise<CheckRun> {
  const data = await fetchRequestData(requestId);
  const { request, workspace } = data;
  if (!isRequest(request) || !isSafeToRepeat(request.method)) {
    throw new Error('Only a GET or HEAD request is tested: another would change things each time it is sent');
  }
  if (signOutRequestId === requestId) {
    throw new Error('Choose the request that signs out: this is the one that is tried before and after it');
  }
  const signOut = await models.request.getById(signOutRequestId);
  if (!signOut || !isRequest(signOut)) {
    throw new Error('The sign-out request was deleted');
  }
  const scope: SendScope | undefined = checkUrl && { checkUrl, signal, freshConnection: true };
  const wait = Math.min(SIGN_OUT_WAIT_MOST, Math.max(0, waitSeconds)) * 1000;
  // before anything is rendered: what a tag sends goes then, and unasked
  for (const one of [requestId, signOutRequestId]) {
    const { ids, isUntold } = await requestsSentFor(one, environmentId);
    if (isUntold) {
      throw new Error(`The ${one === requestId ? 'request that is tested' : 'sign-out request'}, or something it uses (its folder, script, cookies or environment, or a request one of its tags sends), has a response tag that may send a request, and which one isn't written in it. That could be the sign-out request, so nothing was sent. Choose the tag's request by name, or set its trigger to Never.`);
    }
    for (const sent of ids) {
      const isIt = sent === signOutRequestId
        || await describeSignOut(sent, environmentId).then(each => !changesIn(each, confirmed).length, () => false);
      if (isIt) {
        throw new Error(`A tag or a script of the ${one === requestId ? 'request that is tested' : 'sign-out request'}, or of its folder or environment, would send the sign-out request by itself, so nothing was sent. Take it out to run this check.`);
      }
    }
  }
  const freeze = (one: Request) => freezeRequest(one, workspace._id, environmentId, scope);
  const agreed = prepared.get(confirmed);
  prepared.delete(confirmed);
  const first = await freeze(request);
  const last = agreed?.requestId === signOutRequestId && agreed.environmentId === environmentId ? agreed.frozen : await freeze(signOut);
  if (!isSafeToRepeat(first.request.method)) {
    throw new Error('Only a GET or HEAD request is tested: another would change things each time it is sent');
  }
  const secrets = await secretsFor(workspace._id, environmentId);
  const goes = describeSend(last.request, secrets);
  const changes = changesIn(goes, confirmed);
  if (changes.length) {
    prepared.set(goes, { requestId: signOutRequestId, environmentId, frozen: last });
    throw new SignOutChanged(goes, changes);
  }
  // before the other request goes, not after
  const { request: out } = last;
  checkUrl?.(transformUrl(out.url, out.parameters, out.segmentParams, out.authentication, out.settingEncodeUrl).finalUrl);

  const sender = new TestSender(data, { scope, signal, pause });
  sender.know(secrets);

  const reading: ReadingOptions = { refusalText: refusalTextOf(workspace), method: first.request.method };
  const checks: SecurityCheck[] = [];
  let baseline: SentExchange | undefined;
  let found: { finding: AuditFinding; answer: SentExchange } | undefined;
  const add = (id: string, title: string, outcome: SecurityCheck['outcome'], note: string, shown = false) => {
    checks.push({ id, title, outcome, note, ...(shown ? { shown } : {}) });
    return result();
  };
  const result = (): CheckRun => ({
    checks,
    findings: found ? [found.finding] : [],
    requests: sender.sends,
    evidence: new Map(found ? [[evidenceKey(found.finding.id), found.answer]] : []),
    ...(baseline ? { baseline } : {}),
    knownSecrets: [...sender.secrets],
  });
  const verdict = (outcome: SecurityCheck['outcome'], note: string, shown = false) => add('session-after-sign-out', TITLES.after, outcome, note, shown);
  const NOT_SIGNED_OUT = 'So the sign-out request was not sent.';
  const isAnswered = (answer: SentExchange) => answer.statusCode >= 200 && answer.statusCode < 300 && !refusal(answer, { body: '' }, reading.refusalText);

  const cancels = [cancelOn(signal, first.request._id), cancelOn(signal, last.request._id)];
  let sentBefore = Infinity;
  try {
    // twice: a server that gives another cookie with each answer may already
    // refuse the first one, sign-out or not
    let frozen = first.request;
    const opening = await sender.send(frozen, first.auth);
    if (!isAnswered(opening)) {
      return add('baseline', TITLES.baseline, 'unclear', `${answered(opening)} It has to be answered first, to see whether it still is after signing out. ${NOT_SIGNED_OUT}`);
    }
    const rotated = await rotatedBy(opening, frozen);
    frozen = withCookies(frozen, rotated);
    baseline = await sender.send(frozen, first.auth);
    const own = baseline;
    if (!isAnswered(baseline)) {
      add('baseline', TITLES.baseline, 'unclear', `${answered(baseline)} That was the second time: the first was answered. The server may take each login once. ${NOT_SIGNED_OUT}`);
      baseline = undefined;
      return result();
    }
    if ((await rotatedBy(baseline, frozen)).length) {
      return add('baseline', TITLES.baseline, 'unclear', `${answered(baseline)} Each answer gives a login cookie another value, so whether an old one is refused for its age or for the sign-out can't be told. ${NOT_SIGNED_OUT}`);
    }
    const logins = loginsOf(baseline);
    if (!logins.length) {
      return add('baseline', TITLES.baseline, 'unclear', `${answered(baseline)} The request sends no login. ${NOT_SIGNED_OUT}`);
    }
    add('baseline', TITLES.baseline, 'passed', `${answered(baseline)}${rotated.length ? ` The first answer gave ${rotated.map(({ name }) => name).join(', ')} another value, which is the one tried from then on.` : ''}`);

    // (an app's key beside it stays, or a refusal could be for want of that)
    const sendBare = () => sender.sendWithoutLogins(frozen, logins, first.auth);
    const without = await sendBare();
    if (readAnswer(without, baseline, reading) !== 'refused') {
      return add('without-login', TITLES.without, 'unclear', `${answered(without)} It has to be refused without a login, with a 401 or a 403 or the text that means refused, or the old login being refused would show nothing. ${NOT_SIGNED_OUT}`);
    }
    add('without-login', TITLES.without, 'passed', answered(without));

    // Of several, the sign-out may end one and leave another that lets the
    // caller in by itself, and together they'd be refused for the first
    const sure = logins.filter(isSureLogin);
    const several = sure.length > 1 ? sure : !sure.length && logins.length > 1 ? logins : [];
    const sendAlone = async (login: Login) => {
      const alone = withoutLogins(frozen, several.filter(each => each !== login));
      const answer = await sender.send(alone, first.auth);
      const went = carries([login], everythingSent(answer));
      return { alone, answer, reading: went ? readAnswer(answer, own, reading) : 'other' as const };
    };
    // (one that anybody is given says nothing, unless the caller was let in: it
    // can be signed in by then)
    const setBy = ({ headers }: SentExchange) => new Set(headers.filter(({ name, value }) => /^set-cookie$/i.test(name) && /^[^=;]+=[^;]/.test(value)).map(({ value }) => value.split('=')[0].trim()));
    const givenToAll = setBy(without);
    const alone: Login[] = [];
    if (several.length <= MOST_ALONE) {
      for (const login of several) {
        const { answer, alone: sent, reading: read } = await sendAlone(login);
        const went = new Set(loginsIn(answer).logins.map(each => each.kind === 'cookie' ? each.name : ''));
        const isLogin = (name: string) => isLoginCookieName(name) || several.some(each => each.kind === 'cookie' && each.name === name);
        const given = [
          ...(await rotatedBy(answer, sent)).map(({ name }) => name),
          ...[...setBy(answer)].filter(name => !went.has(name) && (read === 'same' || !givenToAll.has(name)) && isLogin(name)),
        ];
        if (given.length) {
          return verdict('unclear', `The request sends several logins. Of them, ${loginName(login)} was tried alone, and the answer set another login: the ${given.join(', ')} cookie. The one that was tried may be used up by that, and signing out wouldn't show whether the new one ends. ${NOT_SIGNED_OUT} The login this app has saved may not work any more: sign in again.`);
        }
        if (read === 'same') {
          alone.push(login);
        }
      }
    }
    const untold = several.filter(login => !alone.includes(login));

    if (signal?.aborted) {
      return verdict('skipped', `Stopped. ${NOT_SIGNED_OUT}`);
    }
    // once, whatever comes of it
    const signingOut = withCookies(last.request, rotated);
    sentBefore = sender.sends;
    const out = await sender.send(signingOut, last.auth);
    const since = Date.now();
    if (out.statusCode < 200 || out.statusCode >= 400 || refusal(out, { body: '' }, reading.refusalText)) {
      return add('sign-out', TITLES.signOut, 'unclear', `${answered(out)} ${out.statusCode ? "It doesn't seem to have signed out" : 'It may have signed out all the same'}, so the old login was not tried. It was not sent again.`);
    }
    const signedOut = everythingSent(out, typeof signingOut.body?.text === 'string' ? signingOut.body.text : signingOut.body?.params?.map(({ value }) => value).join('\n'));
    const isOwn = carries(logins, signedOut);
    const saysNo = out.statusCode < 300 && saysItFailed(out.body);
    add('sign-out', TITLES.signOut, 'passed', `${answered(out)}${isOwn ? '' : ' It went without the login that is tried, so it may not have ended that one.'}${out.statusCode >= 300 ? ' It sends the caller on, which a sign-out that failed can do as well.' : ''}${saysNo ? ' But its answer speaks of an error, so it may have failed.' : ''}`);

    const expiry = expiryOf(logins, frozen);
    const tries: { at: number; is: 'accepted' | 'refused' | 'unclear'; answer: SentExchange; why: string }[] = [];
    const tryOld = async () => {
      const at = Date.now() - since;
      const answer = await sender.send(frozen, { ...first.auth, noPause: true });
      const read = readAnswer(answer, own, reading);
      const went = everythingSent(answer);
      const isComplete = logins.every(({ value }) => went.includes(value));
      const is = !isComplete ? 'unclear'
        : read === 'same' ? 'accepted'
          // (a refusal of another kind may be of something else)
          : read === 'refused' && answer.statusCode === without.statusCode ? 'refused' : 'unclear';
      tries.push({
        at, is, answer,
        why: is !== 'unclear' ? answered(answer)
          : !isComplete ? `${answered(answer)} But the login didn't go as before: a cookie of it may have expired.`
            : read === 'refused' ? `${answered(answer)} Without a login it answered ${without.statusCode}, so this may be about something else.` : whyUnclear(answer, read),
      });
    };
    const until = async (time: number) => {
      await sleep(since + time - Date.now(), signal);
      if (signal?.aborted) {
        throw new Error('Stopped');
      }
    };
    for (let each = 0; each < TRIES; each++) {
      await until(each * Math.max(betweenTries, pause));
      await tryOld();
    }
    // (none of it when it's refused at once)
    if (tries.some(({ is }) => is === 'accepted') && wait > tries[tries.length - 1].at) {
      await until(wait);
      await tryOld();
    }

    const seconds = (time: number) => `${Math.round(time / 1000)} s`;
    const seen = tries.map(({ at, answer }) => `${seconds(at)}: ${answer.statusCode || 'nothing'}`).join(', ');
    const accepted = tries.filter(({ is }) => is === 'accepted');
    const late = accepted.filter(({ at }) => at >= wait - CLOCK);
    const doubtful = tries.find(({ is }) => is === 'unclear');
    const endsByItself = expiry < Date.now() + EXPIRY_MARGIN;
    const ENDS = `After the sign-out the old login was answered so: ${seen}.`;
    const byItself = "But the login would have ended by itself about then, so this can't be told. Try with a new one.";

    // each that let the caller in alone before, again
    const names = (some: Login[]) => [...new Set(some.map(loginName))].join(', ');
    let left: { login: Login; answer: SentExchange }[] = [];
    let doubted: { login: Login; why: string } | undefined;
    const tryAlone = async (some: Login[]) => {
      left = [];
      for (const login of some) {
        // (twice in a row, for each of two servers that take turns)
        let { answer, reading: read } = await sendAlone(login);
        if (read === 'refused' && answer.statusCode === without.statusCode) {
          ({ answer, reading: read } = await sendAlone(login));
        }
        if (read === 'same') {
          left.push({ login, answer });
        } else if (read !== 'refused' || answer.statusCode !== without.statusCode) {
          doubted = { login, why: whyUnclear(answer, read) };
        }
      }
    };
    if (!accepted.length && !doubtful && alone.length) {
      await tryAlone(alone);
      if (left.length && wait > Date.now() - since) {
        await until(wait);
        await tryAlone([left[0].login]);
      }
    }
    if (!accepted.length && !left.length) {
      return doubtful ? verdict('unclear', `${ENDS} ${doubtful.why}`)
        : endsByItself ? verdict('unclear', `${ENDS} ${byItself}`)
          : doubted ? verdict('unclear', `${ENDS} But of its logins, ${loginName(doubted.login)} was tried alone. ${doubted.why}`)
            : untold.length ? verdict('passed', `${ENDS} The same as without a login. The request sends several logins${alone.length ? `, and ${names(alone)} was refused alone too` : ''}. Whether each has ended isn't shown for ${names(untold)}: ${several.length > MOST_ALONE ? `only up to ${MOST_ALONE} are tried alone` : "alone it didn't let the request in before the sign-out either"}.`)
              : verdict('passed', `${ENDS} The same as without a login.${alone.length ? ` Each of its logins alone was refused too: ${names(alone)}.` : ''}`, true);
    }
    const again = await sendBare();
    if (readAnswer(again, own, reading) !== 'refused') {
      return verdict('unclear', `${ENDS} But then it was answered without a login too, or not at all: a cache may have answered, so this can't be told.`);
    }
    const tried = left.length ? [left[0].login] : logins;
    const stays = left.length ? ` But ${loginName(left[0].login)} alone still let the request in.` : '';
    if ((late.length || left.length) && (!carries(tried, signedOut) || out.statusCode >= 300 || saysNo)) {
      return verdict('unclear', `${ENDS}${stays} But the sign-out may not have worked${left.length ? ' for it' : ''}: ${!carries(tried, signedOut) ? `it went without the login that was tried${left.length ? ` (${loginName(left[0].login)})` : ''}` : saysNo ? 'its answer speaks of an error' : 'it was answered with a redirect, as one that failed can be'}.`);
    }
    if (left.length) {
      const [{ login, answer }] = left;
      found = {
        answer,
        finding: {
          id: 'session-after-sign-out',
          severity: 'medium',
          owasp: 'API2:2023 Broken Authentication',
          title: 'One of the logins still works after signing out',
          detail: `The request sends several logins. Together they were refused after the sign-out, but ${loginName(login)} alone still let it in. Signing out has to end each of them on the server.`,
          evidence: loginName(login),
        },
      };
      return verdict('found', `${ENDS}${stays}`);
    }
    if (!late.length && (doubtful || endsByItself)) {
      return verdict('unclear', `${ENDS} ${doubtful ? doubtful.why : byItself}`);
    }
    const answer = (late[late.length - 1] || accepted[accepted.length - 1]).answer;
    const lastSeen = seconds(accepted[accepted.length - 1].at);
    const note = `${ENDS} Trying it may itself have kept it alive, where a login is renewed by being used.`;
    found = {
      answer,
      finding: late.length ? {
        id: 'session-after-sign-out',
        severity: 'medium',
        owasp: 'API2:2023 Broken Authentication',
        title: 'The old login still works after signing out',
        detail: `The sign-out was answered, and ${lastSeen} later the login it was of still let the request in. Signing out has to end the session on the server, not only clear it in the client; a token that can't be ended needs a short life, or a list of those that were signed out.`,
        evidence: names(logins),
      } : {
        id: 'session-after-sign-out',
        severity: 'info',
        owasp: 'API2:2023 Broken Authentication',
        title: 'The old login works for a while after signing out',
        detail: `It was still let in ${lastSeen} after the sign-out and refused by ${seconds(tries[tries.length - 1].at)}, within the ${seconds(wait)} you allow.`,
        evidence: names(logins),
      },
    };
    return verdict('found', note);
  } catch (err) {
    const isSignedOut = sender.sends > sentBefore;
    const why = signal?.aborted ? 'Stopped.' : `It could not be sent: ${err instanceof Error ? err.message : String(err)}`;
    return verdict(signal?.aborted && !isSignedOut ? 'skipped' : 'unclear', isSignedOut ? `${why} The sign-out request was sent, so that login may have ended.` : `${why} ${NOT_SIGNED_OUT}`);
  } finally {
    cancels.forEach(cancel => cancel());
  }
}
