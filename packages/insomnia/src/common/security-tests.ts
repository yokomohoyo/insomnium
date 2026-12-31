// What takes trying an API to find (response-audit.ts is what one exchange
// shows): the request is sent again, changed a little each time, and the
// answers compared with its own. Without its credentials, with a token that
// shouldn't be accepted, as another user, as a user with less privilege, from
// another site, over plain http,
// with a quote in a parameter, and many times in a row.
//
// Only a GET or HEAD is sent again, since a request that changes things would
// change them once more for every test. This file decides what to send and
// what the answers mean; how it's sent is the caller's (network/security-tests.ts).
//
// A check passes when the server was seen to do right, and `shown` says so. An
// outage, a rate limit or a redirect in place of a refusal isn't that: it's
// unclear, with why.
import { isCredentialName } from './credential-names';
import { type AuditFinding, errorDetailsIn, isLocalHost, jwtPart, mostSevereFirst } from './response-audit';
import { cookiePairs, isSureLogin, jwtsIn, type Login, loginName, loginsIn } from './sent-secrets';

export interface ProbeVariant {
  // the URL to send to, in place of the request's
  url?: string;
  // without the request's credentials: its auth, its cookies, its credential headers
  withoutCredentials?: boolean;
  // with the other environment's credentials in place of the request's
  asOther?: boolean;
  // with the lower-privileged environment's credentials in place of the request's
  asLower?: boolean;
  // headers sent in place of the request's of the same name, or as well
  headers?: Record<string, string>;
  // the request as it first went, credentials and all, with another token
  // wherever this one was; null: without it
  token?: { from: string; to: string | null };
  // the request as it first went, without these alone: the app's key stays
  withoutLogins?: Login[];
}

export interface ProbeExchange {
  // 0 when nothing came back
  statusCode: number;
  headers: { name: string; value: string }[];
  // the body's text, or its start
  body: string;
  // the request's headers as sent, by lower-case name
  sent: Map<string, string>;
  // the names of the headers its auth sends, besides those known to carry a credential
  authHeaders?: string[];
  // the credentials that went in its URL (urlCredentials)
  sentInUrl?: string;
  // how it went: to which URL, and each of its headers, repeated ones too
  method?: string;
  url?: string;
  sentHeaders?: { name: string; value: string }[];
  // a client certificate went with it
  certificate?: boolean;
  error?: string;
}

// What was sent and what came back, credentials and all. In memory only: it
// goes in no report, in no answer to an AI client, and is masked before
// anything of it is stored.
export interface SentExchange extends ProbeExchange {
  method: string;
  url: string;
}

// What a run saw, beside its results, for those who keep a finding
export interface SecurityTestEvidence {
  // the answer that showed each finding (evidenceKey)
  evidence: Map<string, SentExchange>;
  // the request as it is, when it was answered
  baseline?: SentExchange;
}

// a check's id, with the part of the request when it's about one of several (a parameter)
export const evidenceKey = (id: string, part = '') => part ? `${id} ${part}` : id;

// inBurst: one of many in a row, looking for a rate limit
export type SendProbe = (variant: ProbeVariant, inBurst?: boolean) => Promise<ProbeExchange>;

// refused: another user was, but nothing shows that they were signed in
export type SecurityCheckOutcome = 'found' | 'passed' | 'refused' | 'skipped' | 'unclear';

// whether another user was signed in when the request was refused, and how it
// was seen or why it can't be told
export interface RefusalProof {
  proved: boolean;
  note: string;
  // how many requests it took
  requests: number;
}

export interface SecurityCheck {
  id: string;
  title: string;
  outcome: SecurityCheckOutcome;
  // what was sent and what came back, or why it wasn't tried
  note: string;
  // it passed because the server was seen to do right (it refused), not only
  // because nothing wrong was seen
  shown?: boolean;
  // of a check on several parts of the request, those that were seen to be right
  clear?: string[];
}

// a check as reports and other programs get it, field by field
export const reportedCheck = ({ id, title, outcome, note, clear }: SecurityCheck): SecurityCheck => ({ id, title, outcome, note, ...(clear ? { clear } : {}) });

export interface SecurityTestResult {
  checks: SecurityCheck[];
  findings: AuditFinding[];
  // how many requests were sent
  requests: number;
}

export interface SecurityTestInput {
  method: string;
  // the request's URL as sent, without what its auth adds to the query
  url: string;
  // its auth puts a credential in the query (an API key's)
  credentialInQuery?: boolean;
  // another environment was chosen to send it as
  hasOther?: boolean;
  // an environment with less privilege than the request needs was chosen
  hasLower?: boolean;
  // whether the user who was refused was signed in, for the environments that can show it
  proveOther?: () => Promise<RefusalProof>;
  proveLower?: () => Promise<RefusalProof>;
  // how many times in a row it's sent, looking for a rate limit; 0 for none
  rateLimitRequests?: number | null;
  // what the API says in a 2xx that means no (Workspace.accessRefusalText)
  refusalText?: string;
  // its auth signs each send for itself, so it can't be sent with another token
  signedEachTime?: boolean;
  // one check alone, to see whether what it found is still so: tried twice, and
  // the request as it is sent again after it
  only?: string;
  // of that check, the one parameter that was found
  part?: string;
  send: SendProbe;
  signal?: AbortSignal;
}

const OBJECT_AUTHORIZATION = 'API1:2023 Broken Object Level Authorization';
const AUTHENTICATION = 'API2:2023 Broken Authentication';
const FUNCTION_AUTHORIZATION = 'API5:2023 Broken Function Level Authorization';
const CONSUMPTION = 'API4:2023 Unrestricted Resource Consumption';
const MISCONFIGURATION = 'API8:2023 Security Misconfiguration';

// an origin nobody's API has a reason to trust
export const PROBE_ORIGIN = 'https://insomnium-security-test.example';
// how many times in a row the request is sent, looking for a rate limit
// by default. Most limits are in the tens to the low hundreds a minute, so a
// burst smaller than that passes a limited API off as one with no limit: 15,
// as it was at first, said "no sign of a rate limit" of nearly everything.
export const RATE_LIMIT_REQUESTS = 100;
// the most that can be asked for; 0 leaves the test out
export const RATE_LIMIT_MOST = 1000;
// what was asked for, as a whole number the test can use
export const rateLimitBurst = (asked?: number | null) =>
  asked === undefined || asked === null || !Number.isFinite(asked) ? RATE_LIMIT_REQUESTS : Math.min(RATE_LIMIT_MOST, Math.max(0, Math.floor(asked)));
// how many parameters get a quote
const QUOTED_PARAMS = 3;
// the spellings of no algorithm: a server that refuses one may take another
const UNSIGNED = ['none', 'None', 'NONE', 'nOnE'];
// without the token, then after its tests without it and with it once more
const AROUND_TOKENS = 3;
// what shows that a refused user was signed in: the request and the user's
// check request signed out, and the check, the request and the check as them
const PROOF = 5;
// what each check may send besides the request itself: the quotes, and the
// request as it is after them; the token's, and what's around them
const MOST_SENT: Record<string, number> = {
  // (without its login alone, too, when an app's key is beside it)
  'no-credentials': 2,
  'token-signature': 1,
  'token-unsigned': UNSIGNED.length,
  'other-user': 1 + PROOF,
  'lower-privilege': 1 + PROOF,
  'cors-any-origin': 1,
  'answers-plain-http': 1,
  'quote-in-parameter': QUOTED_PARAMS + 1,
};
// The most a run sends; of one check alone, tried twice, with one between when
// it sends several (see shiftTurn)
export const securityTestMaxRequests = (rateLimitRequests?: number | null, only?: string) => {
  if (only) {
    return only === 'rate-limit'
      ? 1 + rateLimitBurst(rateLimitRequests)
      : only in MOST_SENT ? 2 + 2 * MOST_SENT[only] + (MOST_SENT[only] > 1 ? 1 : 0) + (only.startsWith('token-') ? 2 : 0) : 0;
  }
  return 1 + Object.values(MOST_SENT).reduce((sum, most) => sum + most, 0) + AROUND_TOKENS + rateLimitBurst(rateLimitRequests);
};

export const isSafeToRepeat = (method: string) => ['GET', 'HEAD'].includes(method.toUpperCase());

const ok = (status: number) => status >= 200 && status < 300;
const lengthOf = ({ headers }: ProbeExchange) => headers.find(({ name }) => name.toLowerCase() === 'content-length')?.value.trim();
const tokens = (text: string) => new Set(text.match(/[A-Za-z0-9_]+/g) || []);

// the same answer, give or take a timestamp or a request id
export const sameAnswer = (a: ProbeExchange, b: ProbeExchange) => {
  if (!ok(a.statusCode) || !ok(b.statusCode)) {
    return false;
  }
  const [first, second] = [a.body, b.body].map(body => body.replace(/\s+/g, ' ').trim());
  if (first === second) {
    // (nothing to tell two empty answers apart by but their status, and the
    // length a HEAD's says its body would have)
    return first !== '' || (a.statusCode === b.statusCode && (!lengthOf(a) || !lengthOf(b) || lengthOf(a) === lengthOf(b)));
  }
  const [one, other] = [tokens(first), tokens(second)];
  if (one.size < 8 || other.size < 8) {
    return false;
  }
  const shared = [...one].filter(token => other.has(token)).length;
  return shared / (one.size + other.size - shared) >= 0.9;
};

/**
 * The server refused: a 401 or a 403, or a 2xx with the collection's text that
 * means refused, where the request's own answer doesn't have it. Nothing else
 * is a refusal: a redirect, a 404 and an outage have other reasons.
 */
export const refusal = (answer: Pick<ProbeExchange, 'statusCode' | 'body'>, baseline: Pick<ProbeExchange, 'body'>, refusalText = '') =>
  answer.statusCode === 401 || answer.statusCode === 403
  || (ok(answer.statusCode) && refusalText !== '' && answer.body.includes(refusalText) && !baseline.body.includes(refusalText));

// An answer held against the request's own:
// refused: see refusal(); same: the request's own answer; different: a 2xx with
// another; hidden: a 2xx that may say no in a way that can't be read; failed: no
// answer, a limit or an outage; other: a redirect, or another error
export type AnswerReading = 'refused' | 'same' | 'different' | 'hidden' | 'failed' | 'other';

export interface ReadingOptions {
  refusalText?: string;
  // the request's: a HEAD's answer has no text
  method?: string;
}

export const readAnswer = (answer: ProbeExchange, baseline: ProbeExchange, { refusalText = '', method = 'GET' }: ReadingOptions = {}): AnswerReading => {
  if (refusal(answer, baseline, refusalText)) {
    return 'refused';
  }
  if (ok(answer.statusCode)) {
    return refusalText && (method.toUpperCase() === 'HEAD' || baseline.body.includes(refusalText)) ? 'hidden'
      : sameAnswer(answer, baseline) ? 'same' : 'different';
  }
  return !answer.statusCode || [408, 425, 429].includes(answer.statusCode) || answer.statusCode >= 500 ? 'failed' : 'other';
};

// why an answer that's neither the same nor a refusal says nothing
export const whyUnclear = (answer: ProbeExchange, reading: AnswerReading) => {
  const { statusCode } = answer;
  const why = reading === 'hidden' ? "Whether it has the text that means refused can't be told: a HEAD's answer has no text, or the request's own has it too."
    : reading === 'different' ? "The answer was different from the request's own, and it wasn't refused: look at what it gives."
      : !statusCode ? 'Whether the server refuses it was not shown.'
        : statusCode === 429 ? "That's a limit on how often it may be asked, not an answer to this."
          : reading === 'failed' ? "The server failed, which isn't a refusal."
            : statusCode < 400 ? 'It sends the caller on to somewhere else, which a sign-in page and other things do: only a 401 or a 403 is a plain refusal.'
              : statusCode === 404 ? 'Some APIs say that of what the caller may not see, and of what is not there: only a 401 or a 403 is a plain refusal.'
                : 'Only a 401 or a 403 is a plain refusal.';
  return `${answered(answer)} ${why}`;
};

/** Where a token was sent, as a finding says it: names, never the value. */
export interface TokenPlace {
  kind: 'authorization' | 'header' | 'cookie' | 'query';
  name: string;
}
export interface SentToken {
  token: string;
  places: TokenPlace[];
}

export const tokenPlace = ({ kind, name }: TokenPlace) => ({
  authorization: "the request's Authorization header",
  header: `the request's ${name} header`,
  cookie: name ? `the ${name} cookie` : 'a cookie without a name',
  query: `the ${name} parameter in the URL`,
})[kind];

const KINDS: TokenPlace['kind'][] = ['authorization', 'header', 'cookie', 'query'];

/** The JSON Web Tokens in a request, each once with every place it's in: Authorization's first, then other headers', cookies' and the URL's. */
export const tokensSent = (headers: Iterable<readonly [string, string]>, url: string): SentToken[] => {
  const found: { token: string; place: TokenPlace }[] = [];
  const add = (text: string, kind: TokenPlace['kind'], name: string) => jwtsIn(text).forEach(token => found.push({ token, place: { kind, name } }));
  for (const [name, value] of headers) {
    if (/^cookie$/i.test(name)) {
      cookiePairs(value).forEach(pair => add(pair.value, 'cookie', pair.name));
    } else {
      add(value, /^authorization$/i.test(name) ? 'authorization' : 'header', name);
    }
  }
  parse(url)?.searchParams.forEach((value, name) => add(value, 'query', name));
  const tokens = new Map<string, TokenPlace[]>();
  KINDS.forEach(kind => found.filter(({ place }) => place.kind === kind).forEach(({ token, place }) => {
    const places = tokens.get(token) || [];
    if (!places.some(({ name }) => name === place.name && place.kind === kind)) {
      tokens.set(token, [...places, place]);
    }
  }));
  return [...tokens].map(([token, places]) => ({ token, places }));
};

/** The token with another character in its signature; null when it has none. */
export const withWrongSignature = (token: string) => {
  const [head, payload, signature] = token.split('.');
  if (!signature) {
    return null;
  }
  // (in the middle: the last one has bits that don't count)
  const middle = Math.floor(signature.length / 2);
  return `${head}.${payload}.${signature.slice(0, middle)}${signature[middle] === 'A' ? 'B' : 'A'}${signature.slice(middle + 1)}`;
};

const unsigned = (token: string, algorithm: string) => {
  const [head, payload] = token.split('.');
  return `${Buffer.from(JSON.stringify({ ...jwtPart(head), alg: algorithm })).toString('base64url')}.${payload}.`;
};

/**
 * Whether a token counts, from the answer without it: 'needed', no answer
 * without it; 'view', another one (what someone signed out gets); 'unneeded',
 * the same; 'unknown', the server failed.
 */
export type TokenWeight = 'needed' | 'view' | 'unneeded' | 'unknown';
export const tokenWeight = (without: ProbeExchange, baseline: ProbeExchange, options?: ReadingOptions): TokenWeight =>
  ({ refused: 'needed', other: 'needed', different: 'view', same: 'unneeded', hidden: 'unknown', failed: 'unknown' } as const)[readAnswer(without, baseline, options)];

export const whyTokenUnclear = (weight: TokenWeight, without: ProbeExchange) => weight === 'unneeded'
  ? "Without this token the answer was the same, so something else lets the request in, or nothing has to. Whether the server checks the token can't be told from it."
  : `Without this token: ${whyUnclear(without, 'failed')}`;

/** What the answer to another token says of the server: that it took it, refused it, or neither. */
export const judgeToken = (answer: ProbeExchange, baseline: ProbeExchange, without: ProbeExchange, options?: ReadingOptions): { is: 'accepted' | 'refused' | 'unclear'; note: string } => {
  const reading = readAnswer(answer, baseline, options);
  const weight = tokenWeight(without, baseline, options);
  if (reading === 'same' && (weight === 'needed' || (weight === 'view' && !sameAnswer(answer, without)))) {
    return { is: 'accepted', note: `${answered(answer)} The answer was the same as with the real token.` };
  }
  if (reading === 'refused') {
    return weight === 'needed' ? { is: 'refused', note: answered(answer) }
      : { is: 'unclear', note: `${answered(answer)} But without any token it's answered too, so a refusal says little.` };
  }
  return { is: 'unclear', note: whyUnclear(answer, reading) };
};

/** After a token was taken: without one it's still not answered, or a cache may have. */
export const isStillNeeded = (again: ProbeExchange, baseline: ProbeExchange, options?: ReadingOptions) => {
  const weight = tokenWeight(again, baseline, options);
  return weight === 'needed' || weight === 'view';
};
export const MAY_BE_CACHED = "But afterwards it was answered without any token too, or not at all: a cache may have answered, so this can't be told.";

/** The request as it is, sent again after the tests, is answered as it was. */
export const stillAnswered = (again: ProbeExchange, baseline: ProbeExchange, options?: ReadingOptions, without?: ProbeExchange) => {
  const reading = readAnswer(again, baseline, options);
  return ['same', 'different', 'hidden'].includes(reading) && !(without && reading === 'different' && sameAnswer(again, without));
};
export const noLongerAnswered = (again: ProbeExchange) =>
  `Afterwards the request as it is wasn't answered as before (${again.statusCode || again.error || 'nothing came back'}): its login may have ended or the server given way, so this can't be told.`;

const isCredential = (name: string, value: string, exchange: ProbeExchange) =>
  isCredentialName(name) || Boolean(exchange.authHeaders?.includes(name.toLowerCase())) || jwtsIn(value).length > 0;

const credentialsSent = (exchange: ProbeExchange) => [
  ...[...exchange.sent].filter(([name, value]) => isCredential(name, value, exchange)).map(([name, value]) => `${name}: ${value}`).sort(),
  ...(exchange.sentInUrl ? [exchange.sentInUrl] : []),
].join('\n');

// why another identity's answer says nothing: it went with no credential the
// first one's didn't have
const noneOfItsOwn = (answer: ProbeExchange, baseline: ProbeExchange, environment: string) => {
  if (!answer.statusCode) {
    return null;
  }
  const [sent, first] = [answer, baseline].map(exchange => credentialsSent(exchange).split('\n').filter(Boolean));
  if (sent.some(credential => !first.includes(credential))) {
    return null;
  }
  return sent.length ? `${environment} sends the same credentials as this one.` : `${environment} has no credentials of its own, and the first user's cookies aren't sent with it.`;
};

const parse = (url: string, from?: string) => {
  try {
    return new URL(url, from);
  } catch {
    return null;
  }
};

// a query parameter that carries a credential, by its name or a token's look
const isUrlCredential = (name: string, value: string) => isCredentialName(name) || jwtsIn(value).length > 0;

// the URL without the credentials written into it
const withoutUrlCredentials = (url: URL) => {
  const bare = new URL(url);
  bare.username = '';
  bare.password = '';
  [...bare.searchParams].filter(([name, value]) => isUrlCredential(name, value)).forEach(([name]) => bare.searchParams.delete(name));
  return bare;
};

// the credentials in a URL, to tell two apart by: its user name and password,
// and the query parameters that carry one, by their names or as its auth's
export const urlCredentials = (url: string, authParameters: string[] = []) => {
  const parsed = parse(url);
  return parsed ? [
    ...(parsed.username || parsed.password ? [`${parsed.username}:${parsed.password}`] : []),
    ...[...parsed.searchParams].filter(([name, value]) => isUrlCredential(name, value) || authParameters.includes(name)).map(([name, value]) => `${name}=${value}`).sort(),
  ].join('\n') : '';
};

// a URL with the credentials another has in place of its own: what it asks for
// is still the first one's
export const withUrlCredentialsOf = (url: string, other: string) => {
  const [parsed, from] = [parse(url), parse(other)];
  if (!parsed || !from || urlCredentials(url) === urlCredentials(other)) {
    return url;
  }
  const changed = withoutUrlCredentials(parsed);
  changed.username = from.username;
  changed.password = from.password;
  [...from.searchParams].filter(([name, value]) => isUrlCredential(name, value)).forEach(([name, value]) => changed.searchParams.append(name, value));
  return changed.toString();
};

export const answered = ({ statusCode, error }: ProbeExchange) => statusCode ? `It answered ${statusCode}.` : `Nothing came back${error ? ` (${error})` : ''}.`;

const BASELINE = 'The request as it is';
const NOT_PROVED = 'Nothing shows that this user was signed in, and one whose login has ended is refused too. To have that checked, mark the environment as a test user and choose its check request.';

export async function runSecurityTests({ method, url, credentialInQuery, hasOther, hasLower, proveOther, proveLower, rateLimitRequests, refusalText = '', signedEachTime, only, part, send, signal }: SecurityTestInput): Promise<SecurityTestResult & SecurityTestEvidence> {
  const burst = rateLimitBurst(rateLimitRequests);
  const reading: ReadingOptions = { refusalText, method };
  const checks: SecurityCheck[] = [];
  const findings: AuditFinding[] = [];
  const evidence = new Map<string, SentExchange>();
  let requests = 0;
  const sendOne = async (variant: ProbeVariant, inBurst?: boolean): Promise<SentExchange> => {
    requests++;
    return { method, url: variant.url || url, ...await send(variant, inBurst) };
  };
  const result = (kept?: SentExchange) => ({ checks, findings: mostSevereFirst(findings), requests, evidence, ...(kept ? { baseline: kept } : {}) });

  if (only && only !== 'rate-limit' && !(only in MOST_SENT)) {
    checks.push({ id: only, title: only, outcome: 'skipped', note: "There's no test of this name." });
    return result();
  }
  if (!isSafeToRepeat(method)) {
    checks.push({
      id: 'baseline',
      title: BASELINE,
      outcome: 'skipped',
      note: `Only a GET or HEAD is sent again: a ${method.toUpperCase()} would change things once more for every test.`,
    });
    return result();
  }
  const parsed = parse(url);
  const baseline = await sendOne({});
  if (!parsed || !ok(baseline.statusCode)) {
    checks.push({
      id: 'baseline',
      title: BASELINE,
      outcome: 'unclear',
      note: `${answered(baseline)} The tests compare each answer with a successful one, so there was nothing to compare with.`,
    });
    return result();
  }
  checks.push({ id: 'baseline', title: BASELINE, outcome: 'passed', note: answered(baseline) });

  const bare = withoutUrlCredentials(parsed);
  const credentialed = Boolean(credentialsSent(baseline)) || Boolean(credentialInQuery) || bare.toString() !== parsed.toString();

  type Finding = Omit<AuditFinding, 'id'>;
  // what a test came to. One can find several things, each with the answer
  // that showed it, and the part of the request it's about when there are more
  type Verdict = Omit<SecurityCheck, 'id' | 'title'> & { found?: { finding: Finding; answer: SentExchange; part?: string }[] };
  const add = (id: string, title: string, { found = [], ...check }: Verdict) => {
    checks.push({ id, title, ...check });
    found.forEach(({ finding, answer, part: of }) => {
      findings.push({ id, ...finding });
      [evidenceKey(id), evidenceKey(id, of)].filter(key => !evidence.has(key)).forEach(key => evidence.set(key, answer));
    });
  };
  const stopped = (id: string, title: string) => {
    if (signal?.aborted) {
      add(id, title, skipped('Stopped before it ran.'));
    }
    return Boolean(signal?.aborted);
  };
  const skipped = (note: string): Verdict => ({ outcome: 'skipped', note });
  const unclear = (note: string): Verdict => ({ outcome: 'unclear', note });
  // the server refused, or did what's right in another way: seen, not supposed
  const shown = (note: string): Verdict => ({ outcome: 'passed', note, shown: true });
  // another user's refusal: a pass only when they were signed in
  const refusedAs = async (answer: ProbeExchange, prove?: () => Promise<RefusalProof>): Promise<Verdict> => {
    const refused = (note: string): Verdict => ({ outcome: 'refused', note: `${answered(answer)} ${note}` });
    if (!prove) {
      return refused(NOT_PROVED);
    }
    if (signal?.aborted) {
      return refused('It was stopped before it was seen whether this user was signed in.');
    }
    try {
      const { proved, note, requests: sent } = await prove();
      requests += sent;
      return proved ? shown(`${answered(answer)} The user was signed in: ${note}`) : refused(`But whether this user was signed in can't be told. ${note}`);
    } catch (err) {
      return refused(`But whether this user was signed in can't be told: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const notSent = (err: unknown) => unclear(`It could not be sent: ${err instanceof Error ? err.message : String(err)}`);
  const attempt = async (run: () => Promise<Verdict>) => {
    try {
      return await run();
    } catch (err) {
      return notSent(err);
    }
  };
  // Two servers that take turns: after an even number of requests, the next
  // round would send each to the server it went to before, and never to the other
  const shiftTurn = async (sentInRound: number) => {
    if (sentInRound % 2 === 0) {
      await sendOne({});
    }
  };
  // each test on its own: one that fails to send says so, and the rest go on
  const test = async (id: string, title: string, run: () => Promise<Verdict>) => {
    if ((only && only !== id) || stopped(id, title)) {
      return;
    }
    const before = requests;
    let verdict = await attempt(run);
    if (only && verdict.shown && id !== 'rate-limit') {
      // (one of several servers may be put right before the others)
      const sentInRound = requests - before;
      verdict = await attempt(async () => {
        await shiftTurn(sentInRound);
        return run();
      });
      if (verdict.shown) {
        verdict = await attempt(async () => {
          const again = await sendOne({});
          return stillAnswered(again, baseline, reading) ? verdict : unclear(`${verdict.note} ${noLongerAnswered(again)}`);
        });
      }
    }
    add(id, title, verdict);
  };

  await test('no-credentials', 'Without its credentials', async () => {
    if (!credentialed) {
      return skipped('The request sends no credentials.');
    }
    const answer = await sendOne({ url: bare.toString(), withoutCredentials: true });
    const read = readAnswer(answer, baseline, reading);
    if (read === 'same') {
      return {
        outcome: 'found',
        note: `${answered(answer)} The answer was the same as with credentials.`,
        found: [{
          answer,
          finding: {
            severity: 'high',
            owasp: AUTHENTICATION,
            title: 'It answers the same without credentials',
            detail: "Anyone can read this without signing in. If it's meant to be public the credentials aren't needed; if not, the server isn't checking them.",
          },
        }],
      };
    }
    const said = read === 'refused' ? answered(answer)
      : read === 'different' ? `${answered(answer)} The answer was different from the one with credentials: look at what it gives someone who hasn't signed in.` : whyUnclear(answer, read);
    // An app's key is in every copy of the app. A refusal for want of it says
    // nothing of the login that went with it
    const { logins, appKeys } = loginsIn(baseline);
    if (!logins.length || !appKeys.length) {
      return read === 'refused' ? shown(said) : unclear(said);
    }
    const keyed = await sendOne({ withoutLogins: logins });
    const readKeyed = readAnswer(keyed, baseline, reading);
    const keys = [...new Set(appKeys.map(loginName))].join(', ');
    const alone = `Without its login, but with ${keys}: `;
    if (readKeyed === 'same') {
      const why = keyed.certificate ? 'But a client certificate went with it, which may be the login.'
        : logins.some(isSureLogin) ? '' : `But whether any of its cookies is a login can't be told, or whether ${keys} is.`;
      return why ? unclear(`${said} ${alone}${answered(keyed)} The answer was the same as with it. ${why}`) : {
        outcome: 'found',
        note: `${said} ${alone}${answered(keyed)} The answer was the same as with it.`,
        found: [{
          answer: keyed,
          finding: {
            severity: 'medium',
            owasp: AUTHENTICATION,
            title: 'It answers the same without its login',
            detail: `Whoever has the app's key (${keys}) can read this without signing in, and every copy of the app has the key. If that's meant, the login isn't needed; if not, the server isn't checking it.`,
          },
        }],
      };
    }
    return read === 'refused' && readKeyed === 'refused' ? shown(`${said} ${alone}${answered(keyed)}`)
      : unclear(`${said} ${alone}${readKeyed === 'refused' ? answered(keyed) : whyUnclear(keyed, readKeyed)}`);
  });

  // Each token in place of the request's own, wherever that was sent. An answer
  // to one says something only if the token counts: not when a cookie beside it
  // is what signs in, so the request without the token alone goes first.
  const tokenTests = async () => {
    const wanted = [
      {
        id: 'token-signature',
        title: 'With a token whose signature is wrong',
        make: (token: string) => [withWrongSignature(token)].filter((changed): changed is string => changed !== null),
        cannot: "The request's token has no signature to change.",
        finding: {
          title: 'It accepts a token whose signature is wrong',
          detail: "The server reads the token without checking who signed it, so anyone can write their own. Verify the signature before trusting what's in it.",
        },
      },
      {
        id: 'token-unsigned',
        title: 'With an unsigned token',
        make: (token: string) => jwtPart(token.split('.')[0]) ? UNSIGNED.map(algorithm => unsigned(token, algorithm)) : [],
        cannot: "The request's token can't be read.",
        finding: {
          title: 'It accepts an unsigned token',
          detail: 'A token that says its algorithm is none is accepted, so anyone can write their own. Accept only the algorithms the server signs with.',
        },
      },
    ].filter(({ id }) => !only || only === id);
    const [found, ...others] = tokensSent(baseline.sentHeaders ? baseline.sentHeaders.map(({ name, value }) => [name, value] as const) : baseline.sent, baseline.url);
    const tests = wanted.map(each => ({ ...each, variants: found ? each.make(found.token) : [], verdict: undefined as Verdict | undefined }));
    const all = (verdict: Verdict) => tests.forEach(each => {
      each.verdict = each.verdict?.outcome === 'skipped' ? each.verdict : verdict;
    });
    for (const each of tests.filter(({ variants }) => !variants.length)) {
      each.verdict = skipped(found ? each.cannot : 'The request sends no JSON Web Token.');
    }
    const beside = others.length ? ' The request sends another token too, which was not tested.' : '';

    const run = async () => {
      if (!found || tests.every(({ verdict }) => verdict)) {
        return;
      }
      if (signedEachTime) {
        return all(skipped("The request is signed anew each time it's sent, so it can't be sent as it was with another token."));
      }
      const { token, places } = found;
      const sendToken = (to: string | null) => sendOne({ token: { from: token, to } });
      const without = await sendToken(null);
      const weight = tokenWeight(without, baseline, reading);
      if (weight === 'unneeded' || weight === 'unknown') {
        return all(unclear(whyTokenUnclear(weight, without) + beside));
      }
      for (const each of tests.filter(({ verdict }) => !verdict)) {
        if (signal?.aborted) {
          each.verdict = skipped('Stopped before it ran.');
          continue;
        }
        each.verdict = await attempt(async () => {
          let doubt = '';
          let refused = '';
          // (twice for one check alone: see test())
          for (const [index, changed] of (only ? [...each.variants, ...each.variants] : each.variants).entries()) {
            if (index === each.variants.length) {
              await shiftTurn(index);
            }
            const answer = await sendToken(changed);
            const { is, note } = judgeToken(answer, baseline, without, reading);
            if (is === 'accepted') {
              return {
                outcome: 'found',
                note: note + beside,
                found: [{ answer, finding: { severity: 'high', owasp: AUTHENTICATION, ...each.finding, evidence: places.map(tokenPlace).join(' and ') } }],
              };
            }
            if (is === 'refused') {
              refused = note;
            } else {
              doubt ||= note;
            }
          }
          return doubt ? unclear(doubt + beside) : shown(refused + beside);
        });
      }
      const accepted = tests.filter(({ verdict }) => verdict?.outcome === 'found');
      if (accepted.length && !isStillNeeded(await sendToken(null), baseline, reading)) {
        accepted.forEach(each => {
          each.verdict = unclear(`${each.verdict?.note} ${MAY_BE_CACHED}`);
        });
      }
      // a login that ended on the way has every token refused, and a server
      // that gave way says nothing of any
      const told = tests.filter(({ verdict }) => verdict?.outcome === 'found' || verdict?.shown);
      if (told.length) {
        const again = await sendToken(token);
        if (!stillAnswered(again, baseline, reading, without)) {
          told.forEach(each => {
            each.verdict = unclear(`${each.verdict?.note} ${noLongerAnswered(again)}`);
          });
        }
      }
    };
    if (tests.length && !signal?.aborted) {
      try {
        await run();
      } catch (err) {
        all(signal?.aborted ? skipped('Stopped before it was done.') : notSent(err));
      }
    }
    tests.forEach(({ id, title, verdict }) => add(id, title, verdict || skipped('Stopped before it ran.')));
  };
  await tokenTests();

  await test('other-user', 'As another user', async () => {
    if (!hasOther) {
      return skipped("No other environment was chosen to send it as. Choose one that holds another user's credentials.");
    }
    const answer = await sendOne({ asOther: true });
    const none = noneOfItsOwn(answer, baseline, 'The other environment');
    if (none) {
      return skipped(none);
    }
    const read = readAnswer(answer, baseline, reading);
    if (read === 'same') {
      return {
        outcome: 'found',
        note: `${answered(answer)} The answer was the same as for the first user.`,
        found: [{
          answer,
          finding: {
            severity: 'medium',
            owasp: OBJECT_AUTHORIZATION,
            title: 'Another user gets the same answer',
            detail: "If this is one user's own data, the server gives it to whoever asks by its id. Check on the server that what's asked for belongs to the caller. Data that every user shares is meant to answer this way.",
          },
        }],
      };
    }
    return read === 'refused' ? refusedAs(answer, proveOther)
      : unclear(read === 'different' ? `${answered(answer)} The answer was different from the first user's: look at whether it is the other user's own.` : whyUnclear(answer, read));
  });

  // Choosing the environment is what says the request needs more privilege
  // than it has: so any answer that isn't a refusal is one too many
  await test('lower-privilege', 'With less privilege', async () => {
    if (!hasLower) {
      return skipped('No environment with less privilege was chosen. Choose one for a request that only some users may make: an admin\'s, say.');
    }
    const answer = await sendOne({ asLower: true });
    const none = noneOfItsOwn(answer, baseline, 'The environment with less privilege');
    if (none) {
      return skipped(none);
    }
    const read = readAnswer(answer, baseline, reading);
    if (read === 'refused') {
      return refusedAs(answer, proveLower);
    }
    if (read !== 'same' && read !== 'different') {
      return unclear(whyUnclear(answer, read));
    }
    const same = read === 'same';
    return {
      outcome: 'found',
      note: `${answered(answer)} ${same ? 'The answer was the same as with full privilege.' : 'The answer was different from the one with full privilege, but it was not refused.'}`,
      found: [{
        answer,
        finding: {
          severity: same ? 'high' : 'medium',
          owasp: FUNCTION_AUTHORIZATION,
          title: 'A user with less privilege can make this request',
          detail: same
            ? "The server does what's asked without checking that the caller may ask it. Check the caller's role on the server for every function, not only in what the client shows."
            : "The server answers where it should refuse. Look at what it gave: if this is for some users only, check the caller's role on the server and answer 403.",
        },
      }],
    };
  });

  await test('cors-any-origin', 'From another site', async () => {
    const answer = await sendOne({ headers: { Origin: PROBE_ORIGIN } });
    const header = (name: string) => answer.headers.find(h => h.name.toLowerCase() === name)?.value.trim() || '';
    const trusted = header('access-control-allow-origin') === PROBE_ORIGIN;
    if (trusted && /^true$/i.test(header('access-control-allow-credentials'))) {
      return {
        outcome: 'found',
        note: `${answered(answer)} It allowed the origin ${PROBE_ORIGIN}, with credentials.`,
        found: [{
          answer,
          finding: {
            severity: 'high',
            owasp: MISCONFIGURATION,
            title: 'CORS trusts whichever site asks, with credentials',
            detail: "The server answers with the caller's own Origin and allows credentials, so any site a signed-in user visits can read this as them. Allow only the origins that are yours.",
            evidence: `Access-Control-Allow-Origin: ${PROBE_ORIGIN}, Access-Control-Allow-Credentials: true`,
          },
        }],
      };
    }
    // (what an API says of origins is in what it answers: a proxy's error has none of it)
    if (readAnswer(answer, baseline, reading) === 'failed') {
      return unclear(`${answered(answer)} What the API says of other sites isn't in that.`);
    }
    return {
      outcome: 'passed',
      note: `${answered(answer)} ${trusted ? 'It allows any origin, without credentials.' : `It didn't allow the origin ${PROBE_ORIGIN}.`}`,
      ...(ok(answer.statusCode) ? { shown: true } : {}),
    };
  });

  await test('answers-plain-http', 'Over plain http', async () => {
    if (bare.protocol !== 'https:') {
      return skipped('The request is not sent over https.');
    }
    if (isLocalHost(bare.hostname)) {
      return skipped('The host is on this computer or a private network.');
    }
    if (bare.port) {
      return skipped("The URL names its port, which plain http wouldn't be on.");
    }
    const plain = new URL(bare);
    plain.protocol = 'http:';
    const answer = await sendOne({ url: plain.toString(), withoutCredentials: true });
    if (ok(answer.statusCode)) {
      return {
        outcome: 'found',
        note: `${answered(answer)} It was sent without credentials.`,
        found: [{
          answer,
          finding: {
            severity: 'medium',
            owasp: MISCONFIGURATION,
            title: 'It also answers over plain http',
            detail: 'A client set up with http by mistake works, and sends its credentials unencrypted every time. Refuse plain http, or redirect it, and send Strict-Transport-Security.',
          },
        }],
      };
    }
    if (answer.statusCode >= 300 && answer.statusCode < 400) {
      const location = answer.headers.find(({ name }) => name.toLowerCase() === 'location')?.value;
      const target = location ? parse(location, plain.toString()) : null;
      if (target?.protocol === 'https:') {
        return target.hostname === plain.hostname ? shown(`${answered(answer)} It sends the caller on to https.`)
          : { outcome: 'passed', note: `${answered(answer)} It sends the caller on to https, at another host.` };
      }
      return unclear(`${answered(answer)} It sends the caller on, but not to https.`);
    }
    if (!answer.statusCode) {
      return /refused|could ?n[o']t connect|failed to connect/i.test(answer.error || '')
        ? { outcome: 'passed', note: `${answered(answer)} Nothing seems to listen there.` }
        : unclear(`${answered(answer)} Whether anything listens there can't be told.`);
    }
    return unclear(`${answered(answer)} So something does answer over plain http, though not this request without its credentials. Whether it would take them there wasn't tried, as they'd go unencrypted.`);
  });

  await test('quote-in-parameter', 'With a quote in a parameter', async () => {
    const every = [...new Set(bare.searchParams.keys())];
    const names = part ? every.filter(name => name === part) : every.slice(0, QUOTED_PARAMS);
    if (!names.length) {
      return skipped(part && every.length ? `The URL has no parameter named ${part}.` : 'The URL has no query parameters.');
    }
    const before = errorDetailsIn(baseline.body);
    const found: { finding: Finding; answer: SentExchange; part: string }[] = [];
    const notes: string[] = [];
    const statuses: string[] = [];
    // the ones whose answer says nothing of the quote, and how many were seen
    // to be taken, or refused as they should be
    const doubtful: string[] = [];
    const clear: string[] = [];
    let seen = 0;
    for (const name of names) {
      const quoted = new URL(parsed);
      quoted.searchParams.set(name, `${quoted.searchParams.get(name)}'`);
      const answer = await sendOne({ url: quoted.toString() });
      const said = errorDetailsIn(answer.body);
      if (said && said !== before) {
        const database = said === 'a database error';
        notes.push(`${answered(answer)} With a quote added to ${name}, the answer showed ${said}.`);
        found.push({
          answer,
          part: name,
          finding: {
            severity: database ? 'high' : 'medium',
            owasp: MISCONFIGURATION,
            title: database ? 'A quote in a parameter reaches the database' : `A quote in a parameter makes the server show ${said}`,
            detail: database
              ? "The parameter's value is put into a query as it comes, which is how SQL injection starts. Pass values to the database as parameters, never as part of the query's text."
              : 'The server fails on a value it should have refused, and says how. Check what it accepts, and answer with a plain error.',
            evidence: name,
          },
        });
      } else if (answer.statusCode >= 500) {
        notes.push(`${answered(answer)} That was with a quote added to ${name}.`);
        found.push({
          answer,
          part: name,
          finding: {
            severity: 'low',
            owasp: MISCONFIGURATION,
            title: 'A quote in a parameter makes the server fail',
            detail: "A value the server didn't expect gets as far as breaking something. Check what it accepts, and refuse the rest with a 400.",
            evidence: name,
          },
        });
      } else {
        statuses.push(`${name}: ${answer.statusCode || 'nothing'}`);
        if (!answer.statusCode || [401, 403, 408, 429].includes(answer.statusCode)) {
          doubtful.push(name);
          continue;
        }
        clear.push(name);
        if (!said && method.toUpperCase() !== 'HEAD' && (ok(answer.statusCode) || [400, 422].includes(answer.statusCode))) {
          seen++;
        }
      }
    }
    const rest = statuses.length ? `With a quote added, it answered ${statuses.join(', ')}.` : '';
    // (a server that's down fails with a quote or without)
    if (found.some(({ finding }) => finding.severity === 'low')) {
      const again = await sendOne({});
      if (again.statusCode >= 500 || !again.statusCode) {
        const sure = found.filter(({ finding }) => finding.severity !== 'low');
        const note = `${notes.join(' ')} ${noLongerAnswered(again)}`;
        return sure.length ? { outcome: 'found', note, found: sure } : unclear(note);
      }
    }
    if (found.length) {
      return { outcome: 'found', note: [...notes, rest].filter(Boolean).join(' '), found, ...(clear.length ? { clear } : {}) };
    }
    return doubtful.length ? unclear(`${rest} That says nothing of the quote in ${doubtful.join(', ')}.`)
      : { outcome: 'passed', note: rest, clear, ...(seen === names.length ? { shown: true } : {}) };
  });

  await test('rate-limit', burst ? `${burst} times in a row` : 'Many times in a row', async () => {
    // (Retry-After also comes with an outage)
    const limited = ({ headers, statusCode }: ProbeExchange) => headers.some(({ name }) => /^(x-)?rate-?limit/i.test(name) || (/^retry-after$/i.test(name) && statusCode < 500));
    // (headers say there is one, not that it holds)
    const hasHeaders: Verdict = { outcome: 'passed', note: 'Its answers have rate limit headers.' };
    if (limited(baseline)) {
      return hasHeaders;
    }
    if (!burst) {
      return skipped('Set to send none.');
    }
    const began = Date.now();
    let refused = 0;
    let answer = baseline;
    for (let sent = 1; sent <= burst; sent++) {
      if (signal?.aborted) {
        return skipped(`Stopped after ${sent - 1}.`);
      }
      answer = await sendOne({}, true);
      if (answer.statusCode === 429 || limited(answer)) {
        return answer.statusCode === 429 ? shown(`It answered 429 to request ${sent}.`) : hasHeaders;
      }
      // it answered at first: once may be chance, twice in a row isn't
      refused = ok(answer.statusCode) ? 0 : refused + 1;
      if (refused === 2) {
        return unclear(`${answered(answer)} That was from request ${sent - 1} on, where it had answered before: it may be a limit, though it isn't a 429 and nothing in the answer says so, or the server may have given way.`);
      }
    }
    // how fast they went says which limits this would have reached
    const seconds = Math.max(0.001, (Date.now() - began) / 1000);
    const perMinute = Math.round(burst / seconds * 60);
    const pace = `${burst} requests in ${seconds < 10 ? Math.max(0.1, seconds).toFixed(1) : Math.round(seconds)} s`;
    return {
      outcome: 'found',
      note: `It answered all ${burst}, with no 429 and no rate limit headers (${pace}).`,
      found: [{
        answer,
        finding: {
          severity: 'low',
          owasp: CONSUMPTION,
          title: 'No sign of a rate limit',
          detail: `${burst} requests in a row, at about ${perMinute} a minute, were all answered, and nothing in the answers says there is a limit. A limit above ${burst} requests, or one counted over a longer time, wouldn't show here: send more to look for one. Without a limit, one caller can take the API's whole capacity, or guess at credentials for as long as they like.`,
          evidence: `${burst} requests in a row`,
        },
      }],
    };
  });

  return result(baseline);
}
