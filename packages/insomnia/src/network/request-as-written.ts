// Whether a request is still the one a finding was kept for: a query that asks
// for something else is another test, though it goes to the same address.
//
// What's stored is a keyed digest, with the key outside the database: a request
// has secrets written in it, and a plain hash of a short one can be guessed.
import crypto from 'node:crypto';

import { isCredentialName, isCsrfName, isLoginCookieName, isVagueCredentialName } from '../common/credential-names';
import { database as db } from '../common/database';
import type { SentExchange as Exchange } from '../common/mask-exchange';
import type { ProbeExchange } from '../common/security-tests';
import * as models from '../models';

const KEY = 'insomnia.findingsKey';

const digestKey = () => {
  const kept = window.localStorage.getItem(KEY);
  if (kept) {
    return kept;
  }
  const made = crypto.randomBytes(32).toString('hex');
  window.localStorage.setItem(KEY, made);
  return made;
};

// what changes nothing that's sent. Any other field counts, a new one too
const NOT_SENT = new Set([
  '_id', 'type', 'created', 'modified', 'parentId', 'name', 'description', 'metaSortKey', 'isPrivate', 'environmentPropertyOrder',
  'settingStoreCookies', 'assertions', 'afterResponseScript', 'specRequestId', 'securityRestricted', 'access',
]);

const isEmpty = (value: unknown) => value === undefined || value === null || value === '' || (typeof value === 'object' && !Object.keys(value).length);

// (by name, as a document read back can have its fields in another order)
const inOrder = (value: unknown): unknown => Array.isArray(value) ? value.map(inOrder)
  : value && typeof value === 'object' ? Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([name, item]) => [name, inOrder(item)])
    : value;

const digestOf = (value: unknown) => crypto.createHmac('sha256', digestKey()).update(JSON.stringify(inOrder(value))).digest('hex');

const sentFields = (doc: object) => Object.fromEntries(Object.entries(doc).filter(([name, value]) => !NOT_SENT.has(name) && !isEmpty(value)));

/**
 * A digest of the request and what its folders give it, as they're written and
 * not as they're sent, so a new token in an environment isn't an edit. A name or
 * a place in the sidebar isn't either. Empty when it can't be told: the request
 * is gone, or was changed after `since`.
 */
export async function requestAsWritten(requestId: string, since = Infinity): Promise<string> {
  const request = await models.request.getById(requestId);
  const docs = request ? await db.withAncestors<models.BaseModel>(request, [models.requestGroup.type]) : [];
  if (!request || docs.some(({ modified }) => modified > since)) {
    return '';
  }
  const folders = docs.filter(({ type }) => type === models.requestGroup.type).map(sentFields).filter(folder => !isEmpty(folder));
  return digestOf([sentFields(request), ...folders]);
}

// (with what the tests know of its credentials)
type SentExchange = Exchange & Pick<ProbeExchange, 'authHeaders' | 'sentInUrl'>;

// the app's own, the body's, a signature's time, or compared by itself
const NOT_COMPARED = /^(user-agent|content-length|cookie|date|x-amz-date)$/i;

// An exchange doesn't have the body that went, so it's only known when it goes
// as it's written: no tag, no file and no script to change it
const isBodyKnown = async (requestId: string, { sentHeaders = [] }: SentExchange) => {
  const request = await models.request.getById(requestId);
  const { mimeType: _mimeType, ...body } = request?.body || {};
  const written = JSON.stringify(body);
  const hasBody = Object.values(body).some(value => !isEmpty(value))
    || sentHeaders.some(({ name, value }) => /^transfer-encoding$/i.test(name) || (/^content-length$/i.test(name) && value !== '0'));
  return !hasBody || Boolean(request && !request.preRequestScript && !/\{\{|\{%|"fileName":"[^"]/.test(written));
};

/**
 * A digest of what the request asked for as it went, with what its environment
 * and its tags gave it: method, address, query, headers and cookies. Credentials
 * are left out, so a new token is no change. Empty when it can't be told.
 */
export async function requestAsSent(requestId: string, sent: SentExchange | undefined, secrets: readonly string[]): Promise<string> {
  const [, origin, path, query = ''] = /^([a-z][a-z\d+.-]*:\/\/[^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(sent?.url || '') || [];
  if (!sent || !origin || !await isBodyKnown(requestId, sent)) {
    return '';
  }
  // (the longest first, as one can be in another)
  const known = [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length);
  const decoded = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  // a short one is only taken out whole: it can be a part of anything
  const bare = (text: string) => known.reduce((left, secret) => left === secret ? '\0' : secret.length >= 8 ? left.split(secret).join('\0') : left, text);
  // the ones its auth added, whatever they're called, and those that are by name
  const authParameters = new Set((sent.sentInUrl || '').split('\n').map(line => line.split('=')[0]));
  const isCredential = (name: string) => !isVagueCredentialName(name) && (isCredentialName(name) || authParameters.has(name));
  const sentHeaders = sent.sentHeaders || [...sent.sent || []].map(([name, value]) => ({ name, value }));
  const inNameOrder = ([a]: string[], [b]: string[]) => a < b ? -1 : a > b ? 1 : 0;
  return digestOf([
    sent.method.toUpperCase(),
    origin.replace(/\/\/[^/]*@/, '//').toLowerCase(),
    path.split('/').map(segment => bare(decoded(segment))),
    query.split('&').map(parameter => {
      const [name, ...value] = parameter.split('=');
      const said = decoded(name.replace(/\+/g, ' '));
      const valueSaid = decoded(value.join('=').replace(/\+/g, ' '));
      // (a vague one's value is a known secret, for its name)
      return isCredential(said) ? [said] : [bare(said), isVagueCredentialName(said) ? valueSaid : bare(valueSaid)];
    }),
    sentHeaders
      .filter(({ name }) => !NOT_COMPARED.test(name))
      .map(({ name, value }) => [name.toLowerCase(), sent.authHeaders?.includes(name.toLowerCase()) ? '' : isVagueCredentialName(name) ? value : isCredentialName(name) ? '' : bare(value)])
      .sort(inNameOrder),
    // a tenant's or a role's, say: a login and what only proves the page are others each time
    sentHeaders.filter(({ name }) => /^cookie$/i.test(name))
      .flatMap(({ value }) => value.split(';'))
      .map(cookie => [cookie.split('=')[0].trim(), cookie.includes('=') ? cookie.slice(cookie.indexOf('=') + 1).trim() : ''])
      .filter(([name, value]) => name && value && !isLoginCookieName(name) && !isCsrfName(name))
      .sort(inNameOrder),
  ]);
}
