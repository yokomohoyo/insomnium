// Check Token: whether the API looks at what's in a request's JSON Web Token
// and which algorithm it's signed with, once it's known to look at the
// signature. common/token-checks.ts says what's sent. A verdict needs three
// things first: the token is what lets the request in, a wrong signature is
// refused, and the same token signed with the pasted key is taken.
import { refusalTextOf } from '../common/access-matrix';
import type { SendScope } from '../common/render';
import { type AuditFinding, jwtPart, mostSevereFirst } from '../common/response-audit';
import {
  answered, evidenceKey, isSafeToRepeat, isStillNeeded, judgeToken, MAY_BE_CACHED, noLongerAnswered, readAnswer, type ReadingOptions, refusal, type SecurityCheck,
  type SecurityTestEvidence, type SecurityTestResult, type SentExchange, stillAnswered, type TokenPlace, tokenPlace, tokensSent, tokenWeight, whyTokenUnclear, withWrongSignature,
} from '../common/security-tests';
import { CLAIM_CHECKS, matchKey, publicKeySecrets, type TokenKey } from '../common/token-checks';
import * as models from '../models';
import { isRequest } from '../models/request';
import { cancelOn, environmentSecrets, freezeRequest, headersOf, TestSender } from './frozen-send';
import { signJws } from './jws';
import { fetchRequestData } from './network';

const AUTHENTICATION = 'API2:2023 Broken Authentication';

export interface TokenCheckOptions {
  environmentId: string;
  key: TokenKey;
  // where the token is, when the request sends more than one
  place?: TokenPlace['kind'];
  signal?: AbortSignal;
  pause?: number;
  checkUrl?: (url: string) => void;
}

// what's found and what it was found in: the evidence and the secrets stay in
// memory, as a security test run's do
export interface CheckRun extends SecurityTestResult, SecurityTestEvidence {
  knownSecrets: string[];
}

// as it is, without the token, a wrong signature, signed again, four claims,
// four forms of the public key, then without the token and as it is once more
export const TOKEN_CHECK_MOST_SENT = 14;

const TITLES = {
  signature: 'With a token whose signature is wrong',
  control: 'With the same token, signed with your key',
  algorithm: 'Signed with the public key as if it were a secret',
};

export async function runTokenChecks(requestId: string, { environmentId, key, place, signal, pause, checkUrl }: TokenCheckOptions): Promise<CheckRun> {
  const data = await fetchRequestData(requestId);
  const { request, workspace } = data;
  if (!isRequest(request) || !isSafeToRepeat(request.method)) {
    throw new Error('Only a GET or HEAD request is tested: another would change things each time it is sent');
  }
  const scope: SendScope | undefined = checkUrl && { checkUrl, signal, freshConnection: true };
  const { request: frozen, auth } = await freezeRequest(request, workspace._id, environmentId, scope);
  if (!isSafeToRepeat(frozen.method)) {
    throw new Error('Only a GET or HEAD request is tested: another would change things each time it is sent');
  }
  const tokens = tokensSent(headersOf(frozen).map(({ name, value }) => [name, value] as const), frozen.url)
    .filter(({ places }) => !place || places.some(({ kind }) => kind === place));
  if (!tokens.length) {
    throw new Error(place ? 'The request sends no JSON Web Token there. So there was nothing to test.' : 'The request sends no JSON Web Token. So there was nothing to test.');
  }
  const [{ token, places }] = tokens;
  const [head, payload] = token.split('.');
  const header = jwtPart(head);
  const claims = jwtPart(payload);
  if (!header || !claims) {
    throw new Error("The request's token can't be read. So there was nothing to test.");
  }
  const { signWith, publicKey } = matchKey(token, String(header.alg), key);

  const sender = new TestSender(data, { scope, signal, pause });
  const base = await models.environment.getOrCreateForParentId(workspace._id);
  sender.know(await environmentSecrets([base._id, environmentId]));

  const reading: ReadingOptions = { refusalText: refusalTextOf(workspace), method: frozen.method };
  const checks: SecurityCheck[] = [];
  const found = new Map<string, { finding: AuditFinding; answer: SentExchange }>();
  let baseline: SentExchange | undefined;
  const result = (): CheckRun => ({
    checks,
    findings: mostSevereFirst([...found.values()].map(({ finding }) => finding)),
    requests: sender.sends,
    evidence: new Map([...found].map(([id, { answer }]) => [evidenceKey(id), answer])),
    ...(baseline ? { baseline } : {}),
    knownSecrets: [...sender.secrets],
  });
  const add = (id: string, title: string, outcome: SecurityCheck['outcome'], note: string, shown = false) => checks.push({ id, title, outcome, note, ...(shown ? { shown } : {}) });
  const send = (to: string | null) => sender.sendWithToken(frozen, token, to, auth);

  // the checks that need the key, and what each sends
  const signed = [
    ...CLAIM_CHECKS.map(({ id, title }) => ({ id, title })),
    { id: 'token-algorithm', title: TITLES.algorithm },
  ];
  const skipRest = (note: string) => signed.filter(({ id }) => !checks.some(check => check.id === id)).forEach(({ id, title }) => add(id, title, 'skipped', note));

  const done = cancelOn(signal, frozen._id);
  try {
    baseline = await send(token);
    const own = baseline;
    if (baseline.statusCode < 200 || baseline.statusCode >= 300 || refusal(baseline, { body: '' }, reading.refusalText)) {
      add('baseline', 'The request as it is', 'unclear', `${answered(baseline)} The checks compare each answer with a successful one, so there was nothing to compare with.`);
      baseline = undefined;
      return result();
    }
    const others = tokens.length > 1 ? ' It sends another token too, which was not tested.' : '';
    add('baseline', 'The request as it is', 'passed', `${answered(baseline)} The token tested is in ${places.map(tokenPlace).join(' and ')}.${others}`);

    const without = await send(null);
    const weight = tokenWeight(without, baseline, reading);
    if (weight === 'unneeded' || weight === 'unknown') {
      const why = whyTokenUnclear(weight, without);
      add('token-signature', TITLES.signature, 'unclear', why);
      signed.forEach(({ id, title }) => add(id, title, 'unclear', why));
      return result();
    }

    // each of `variants` until one is taken; all of them refused is a pass
    const attempt = async (id: string, title: string, finding: Pick<AuditFinding, 'severity' | 'title' | 'detail'>, variants: { token: string; as?: string }[], ifRefused = '') => {
      let doubt = '';
      let refused = '';
      for (const { token: changed, as } of variants) {
        const answer = await send(changed);
        const { is, note } = judgeToken(answer, own, without, reading);
        if (is === 'accepted') {
          found.set(id, { answer, finding: { id, owasp: AUTHENTICATION, evidence: places.map(tokenPlace).join(' and '), ...finding } });
          add(id, title, 'found', as ? `${note} The key was sent as ${as}.` : note);
          return;
        }
        if (is === 'refused') {
          refused = note;
        } else {
          doubt ||= note;
        }
      }
      add(id, title, doubt ? 'unclear' : 'passed', doubt || `${refused}${ifRefused}`, !doubt);
    };

    const checkAll = async () => {
      // A server that takes any signature takes every token below too, and
      // would seem to confirm any key
      const wrong = withWrongSignature(token);
      await attempt('token-signature', TITLES.signature, {
        severity: 'high',
        title: 'It accepts a token whose signature is wrong',
        detail: "The server reads the token without checking who signed it, so anyone can write their own. Verify the signature before trusting what's in it.",
      }, wrong ? [{ token: wrong }] : []);
      if (found.has('token-signature')) {
        return skipRest('It takes a wrong signature, so a token with a changed claim would be taken whether or not the claim is checked. Put that right first.');
      }
      if (signWith) {
        const control = await send(signJws(header, claims, signWith));
        const read = readAnswer(control, own, reading);
        if (read === 'same') {
          add('token-control', TITLES.control, 'passed', `${answered(control)} So a refusal below is of what was changed.`, true);
          const date = Date.parse(control.headers.find(({ name }) => name.toLowerCase() === 'date')?.value || '') / 1000;
          const here = Date.now() / 1000;
          for (const { id, title, change, finding } of CLAIM_CHECKS) {
            const changed = change(claims, { server: Number.isFinite(date) ? date : here, here });
            if (typeof changed === 'string') {
              add(id, title, 'skipped', changed);
            } else {
              await attempt(id, title, finding, [{ token: signJws(header, changed, signWith) }]);
            }
          }
        } else {
          add('token-control', TITLES.control, 'unclear', `${answered(control)} The request's own token gets another answer, so the server may tell the two apart.`);
          CLAIM_CHECKS.forEach(({ id, title }) => add(id, title, 'skipped', "The API didn't take the same token signed with this key, so a refusal of a changed one would say nothing."));
        }
      } else {
        CLAIM_CHECKS.forEach(({ id, title }) => add(id, title, 'skipped', 'This needs the private key, to sign the changed token. A public key was given.'));
      }
      if (publicKey) {
        await attempt('token-algorithm', TITLES.algorithm, {
          severity: 'high',
          title: 'It accepts a token signed with its public key',
          detail: "The server lets the token say which algorithm it's signed with, so it takes one signed with HS256 and the public key's text as the secret. Anyone has the public key, so anyone can write a token. Accept only the algorithm you sign with.",
        }, publicKeySecrets(publicKey).map(({ name, secret }) => ({ token: signJws({ ...header, alg: 'HS256' }, claims, secret), as: `${name}, for HS256` })), ' That is for HS256 and the forms of the key that were tried: its PEM text, with and without the last line break.');
      } else {
        add('token-algorithm', TITLES.algorithm, 'skipped', "The token is signed with a shared secret, so there's no public key to mistake for one.");
      }
    };
    try {
      await checkAll();
    } catch (err) {
      skipRest(signal?.aborted ? 'Stopped before it was done.' : `It could not be sent: ${err instanceof Error ? err.message : String(err)}`);
    }

    // what was seen holds only if nothing else changed on the way
    const doubt = (checked: SecurityCheck[], why: string) => checked.forEach(check => {
      found.delete(check.id);
      check.outcome = 'unclear';
      check.note = `${check.note} ${why}`;
      delete check.shown;
    });
    const told = () => checks.filter(({ id, outcome, shown }) => id !== 'baseline' && (outcome === 'found' || shown));
    try {
      if (found.size && !isStillNeeded(await send(null), own, reading)) {
        doubt(told().filter(({ outcome }) => outcome === 'found'), MAY_BE_CACHED);
      }
      if (told().length) {
        const again = await send(token);
        if (!stillAnswered(again, own, reading, without)) {
          doubt(told(), noLongerAnswered(again));
        }
      }
    } catch {
      doubt(told(), "It was stopped, or could not be sent, before the request as it is was tried again, so this can't be told.");
    }
    return result();
  } finally {
    done();
  }
}
