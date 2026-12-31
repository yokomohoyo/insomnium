// The rules behind the Security tab's findings, by the id each finding has:
// what a response shows (response-audit.ts) and what the tests find
// (security-tests.ts). A collection can ignore a rule, by its id, kept with
// the collection (Workspace.securityIgnoredRules): exported and synced with it,
// so a team ignores the same rules.
import type { AuditFinding } from './response-audit';

export const SECURITY_RULES: Record<string, string> = {
  // what a response shows
  'plain-http': 'Sent over plain HTTP',
  'hsts-missing': 'No Strict-Transport-Security header',
  'weak-tls': 'An old version of TLS',
  'secret-in-url': 'A credential in the URL',
  'jwt-unsigned': 'An unsigned JSON Web Token',
  'jwt-no-expiry': "A JSON Web Token that doesn't expire",
  'nosniff-missing': 'No X-Content-Type-Options: nosniff',
  'cors-wildcard-credentials': 'CORS allows any origin, with credentials',
  'cors-null-origin': 'CORS allows the null origin',
  'version-disclosure': 'The server says what it runs',
  'cacheable-authenticated': 'An authenticated response that may be cached',
  'html-headers-missing': 'An HTML page without its security headers',
  'cookie-flags': 'A cookie without its flags',
  'error-details': 'The response shows a stack trace or a database error',
  'sensitive-fields': 'The response has fields that look sensitive',
  // what the tests find
  'no-credentials': 'It answers the same without credentials',
  'token-signature': 'It accepts a token whose signature is wrong',
  'token-unsigned': 'It accepts an unsigned token',
  'token-expired': 'It accepts an expired token',
  'token-not-yet': "It accepts a token that isn't valid yet",
  'token-audience': 'It accepts a token made for another API',
  'token-issuer': 'It accepts a token from another issuer',
  'token-algorithm': 'It accepts a token signed with its public key',
  'session-after-sign-out': 'The old login still works after signing out',
  'other-user': 'Another user gets the same answer',
  'lower-privilege': 'A user with less privilege can make this request',
  'cors-any-origin': 'CORS trusts whichever site asks, with credentials',
  'answers-plain-http': 'It also answers over plain http',
  'quote-in-parameter': 'A quote in a parameter breaks the server',
  'rate-limit': 'No sign of a rate limit',
  // what the spec shows (spec-inventory.ts)
  'not-in-spec': "A request the spec doesn't describe",
};

// what to do about each, for a report's reader (network/findings-report.ts)
export const SECURITY_ADVICE: Record<string, string> = {
  // what a response shows
  'plain-http': 'Serve the API over https only, and redirect plain http or refuse it. Change any credential that was sent unencrypted.',
  'hsts-missing': 'Send Strict-Transport-Security with a max-age of a year on every https answer.',
  'weak-tls': "Turn off TLS 1.0 and 1.1 (and SSL) in the server's or the load balancer's settings, and offer TLS 1.2 and 1.3.",
  'secret-in-url': "Take credentials in a header or in the request's body, refuse them in the URL, and change those that are in logs by now.",
  'jwt-unsigned': 'Sign every token, and have the server accept only the algorithms it signs with.',
  'jwt-no-expiry': 'Give tokens an exp claim a short time ahead, check it, and renew them with a refresh token.',
  'nosniff-missing': 'Send X-Content-Type-Options: nosniff with every answer.',
  'cors-wildcard-credentials': 'Allow only the origins that need the API, by an exact list. Allow credentials only for those.',
  'cors-null-origin': 'Take null out of the origins that are allowed.',
  'version-disclosure': "Turn off the headers that name the server's software, or take the versions out of them.",
  'cacheable-authenticated': "Send Cache-Control: no-store with answers that depend on who's asking.",
  'html-headers-missing': 'Send a Content-Security-Policy, with frame-ancestors for the sites that may show the page in a frame.',
  'cookie-flags': 'Set Secure, HttpOnly and SameSite on the cookie, unless a script in the page has to read it.',
  'error-details': 'Answer with a general error and an id to look it up by. Keep the details in the server\'s own log.',
  'sensitive-fields': 'Return only the fields the caller needs, by an explicit list, and leave secrets and hashes out of answers altogether.',
  // what the tests find
  'no-credentials': 'Require a signed-in caller for this address on the server, and answer 401 without one. If it is meant to be public, accept the finding and say so.',
  'token-signature': "Verify each token's signature with the issuer's key before reading what's in it, and answer 401 when it's wrong.",
  'token-unsigned': 'Give the token library the algorithms to accept, by name, and never none in any spelling.',
  'token-expired': "Check each token's exp claim on every request, with a minute or so for clocks that differ, and answer 401 once it has passed.",
  'token-not-yet': "Check each token's nbf claim, with a minute or so for clocks that differ, and answer 401 before it.",
  'token-audience': "Give the token library this API's own name as the audience to expect, and answer 401 to a token for another.",
  'token-issuer': 'Give the token library the issuer to expect, by its exact name, and answer 401 to a token from another.',
  'token-algorithm': "Fix the algorithm on the server to the one tokens are signed with. Don't take it from the token's header.",
  'session-after-sign-out': "End the session on the server when someone signs out. For a token that can't be ended, keep a list of those signed out until they expire, or give them a few minutes' life and end the refresh token.",
  'other-user': "Look up what's asked for together with its owner, and answer 403 or 404 when it isn't the caller's.",
  'lower-privilege': "Check the caller's role on the server for this function, and answer 403 without it.",
  'cors-any-origin': "Compare the Origin header with an exact list of your own sites. Don't send it back as it came.",
  'answers-plain-http': 'Close the plain http port, or have it only redirect to https.',
  'quote-in-parameter': "Pass values to the database as parameters, check each one's type and length first, and answer 400 to what doesn't fit.",
  'rate-limit': 'Limit how many requests one caller can make in a time, answer 429 with Retry-After beyond it, and be stricter where someone signs in.',
  // what the spec shows
  'not-in-spec': 'Describe the request in the spec, or take it out of the API if nothing should use it any more.',
};

// a rule's name, for the list of those ignored
export const securityRuleName = (id: string) => SECURITY_RULES[id] || id;

// the ids that are rules, once each: what's kept is only ever those
export const ignoredRules = (ids: unknown): string[] =>
  Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && id in SECURITY_RULES))] : [];

export const withoutIgnored = <T extends Pick<AuditFinding, 'id'>>(findings: T[], ignored: string[]) =>
  ignored.length ? findings.filter(({ id }) => !ignored.includes(id)) : findings;
