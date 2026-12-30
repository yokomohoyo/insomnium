// What's secret in what a security test sent, so that it can be told wherever
// it turns up again: in an answer that echoes it, in a path, in an error. Kept
// in memory with a run (network/security-tests.ts), to mask what's kept of it.
import { isAppKeyName, isCredentialName, isCsrfName, isLoginCookieName } from './credential-names';
import { JWT, jwtPart } from './response-audit';

// a load balancer's cookie or a firewall's, which says nothing of who sends
export const BALANCER_COOKIE = /^(aws(alb|elb)|arraffinity|bigipserver|gclb$|serverid$|__cf|cf_|incap_|visid_incap_)/i;

// the claims that are the token's own or the person's (masking its role or its
// issuer would mask half of what there is to read)
const SECRET_CLAIMS = ['jti', 'sid', 'nonce', 'email'];

export const jwtsIn = (text: string): string[] => [...new Set(text.match(JWT) || [])];

const tokenParts = (token: string) => {
  const claims = jwtPart(token.split('.')[1]);
  return [token, ...token.split('.'), ...SECRET_CLAIMS.map(name => claims?.[name]).filter((value): value is string => typeof value === 'string')];
};

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const cookieValues = (header: string) => header.split(/;\s*/).map(pair => pair.slice(pair.indexOf('=') + 1).trim());

/** A credential's value as it was sent, and each part of it that's a secret by itself. */
export const secretParts = (value: string): string[] => {
  // (a scheme and what comes after it: "Bearer …", "Token …")
  const [, scheme = '', rest = value] = /^([A-Za-z][\w-]*)\s+(\S.*)$/s.exec(value.trim()) || [];
  const pair = /^basic$/i.test(scheme) ? Buffer.from(rest, 'base64').toString('utf8') : '';
  const colon = pair.indexOf(':');
  return [...new Set([
    value.trim(),
    rest,
    decoded(rest),
    ...(colon >= 0 ? [pair, pair.slice(0, colon), pair.slice(colon + 1)] : []),
    ...jwtsIn(value).flatMap(tokenParts),
  ])].filter(Boolean);
};

/** The secrets in a header that was sent: none in one that carries no credential. */
export const headerSecrets = (name: string, value: string, isAuth = false): string[] => {
  if (/^cookie$/i.test(name)) {
    return cookieValues(value).flatMap(secretParts);
  }
  return isAuth || isCredentialName(name) ? secretParts(value) : jwtsIn(value).flatMap(tokenParts);
};

/** The secrets in a URL: its user name and password, and its query's credentials. */
export const urlSecrets = (url: string, authParameters: string[] = []): string[] => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  return [
    ...[parsed.username, parsed.password].filter(Boolean).flatMap(part => [part, decoded(part)]),
    ...[...parsed.searchParams].filter(([name]) => isCredentialName(name) || authParameters.includes(name)).flatMap(([, value]) => secretParts(value)),
    ...jwtsIn(url).flatMap(tokenParts),
  ];
};

/** What a request said of who sent it, by where it was. */
export interface Login {
  kind: 'header' | 'query' | 'url' | 'cookie';
  // empty for a cookie written without one, and for a URL's user name and password
  name: string;
  // without its scheme
  value: string;
}

// a cookie is a name and a value, or, with no "=", a value alone
export const cookiePairs = (cookies: string) => cookies.split(/;\s*/).filter(Boolean).map(pair => {
  const at = pair.indexOf('=');
  return { name: at < 0 ? '' : pair.slice(0, at), value: pair.slice(at + 1) };
});

/**
 * The logins in a request as it went, and apart from them the keys that only
 * say which app sent it. A CSRF token and a load balancer's cookie are neither.
 */
export const loginsIn = ({ sentHeaders = [], authHeaders = [], url = '', sentInUrl }: {
  sentHeaders?: { name: string; value: string }[];
  authHeaders?: string[];
  url?: string;
  // the credentials in the URL, a line each: a user name and password, then name=value
  sentInUrl?: string;
}): { logins: Login[]; appKeys: Login[] } => {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    // (no URL, so nothing in it)
  }
  const user = parsed && (parsed.username || parsed.password) ? `${parsed.username}:${parsed.password}` : '';
  const query = sentInUrl === undefined
    ? [...(parsed?.searchParams || [])].filter(([name, value]) => isCredentialName(name) || jwtsIn(value).length)
    : sentInUrl.split('\n').filter(line => line && line !== user).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]);
  const all: Login[] = [
    ...sentHeaders.filter(({ name, value }) => !/^cookie$/i.test(name) && (isCredentialName(name) || authHeaders.includes(name.toLowerCase()) || jwtsIn(value).length))
      // (the URL's own, as it's sent)
      .filter(({ name }) => !user || !/^authorization$/i.test(name))
      .map(({ name, value }) => ({ kind: 'header' as const, name, value: value.replace(/^[A-Za-z][\w-]*\s+(?=\S)/, '') })),
    ...(user ? [{ kind: 'url' as const, name: '', value: user }] : []),
    ...query.map(([name, value]) => ({ kind: 'query' as const, name, value })),
    ...sentHeaders.filter(({ name }) => /^cookie$/i.test(name)).flatMap(({ value }) => cookiePairs(value)).map(pair => ({ kind: 'cookie' as const, ...pair })),
  ].filter(({ name, value }) => value && !BALANCER_COOKIE.test(name) && !isCsrfName(name));
  return { logins: all.filter(({ name }) => !isAppKeyName(name)), appKeys: all.filter(({ name }) => isAppKeyName(name)) };
};

/** Whether it's surely a login, and not one of the many cookies that are none. */
export const isSureLogin = ({ kind, name, value }: Login) => kind !== 'cookie' || isLoginCookieName(name) || jwtsIn(value).length > 0;

export const loginName = ({ kind, name }: Login) => kind === 'url' ? "the URL's user name and password"
  : kind === 'cookie' ? (name ? `the ${name} cookie` : 'a cookie without a name') : name;
