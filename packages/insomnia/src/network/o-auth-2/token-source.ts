import crypto from 'crypto';

import * as models from '../../models';
import type { OAuth2Token } from '../../models/o-auth-2-token';
import type { AuthTypeOAuth2 } from '../../models/request';

// What makes a token another one: who gave it, to whom, for what. A request's
// settings hold variables, so its token for one environment isn't the one for
// another. (Secrets that prove who asks aren't in it: a corrected password
// gives the same token.)
const SOURCE_FIELDS = [
  'grantType', 'authorizationUrl', 'accessTokenUrl', 'deviceAuthorizationUrl', 'clientId', 'username', 'scope', 'audience', 'resource',
  'responseType', 'assertion', 'assertionIssuer', 'assertionSubject', 'subjectToken', 'actorToken', 'requestedTokenType',
] as const;

/**
 * Where a token for these (rendered) settings comes from, as a token keeps it.
 * A test user's (testUserIdentity) is that user's alone, even where another
 * signs in with the same settings.
 */
export const tokenSource = (authentication: Partial<AuthTypeOAuth2>, testUser?: string) => ({
  accessTokenUrl: authentication.accessTokenUrl || '',
  clientId: authentication.clientId || '',
  source: crypto.createHash('sha256').update(JSON.stringify([...SOURCE_FIELDS.map(field => authentication[field] || ''), ...(testUser ? [testUser] : [])])).digest('hex'),
});

/** The request's token from there, or null */
export async function findToken(requestId: string, authentication: Partial<AuthTypeOAuth2>, testUser?: string): Promise<OAuth2Token | null> {
  const { accessTokenUrl, clientId, source } = tokenSource(authentication, testUser);
  const tokens = await models.oAuth2Token.findByParentId(requestId);
  // One from before tokens kept all of this is taken for the first settings it
  // fits, and is theirs from then on (typed in by hand, it names none). Not for a
  // test user: whose it is isn't known.
  return tokens.find(token => token.source === source)
    ?? tokens.find(token => !testUser && !token.source && (token.accessTokenUrl || token.clientId
      ? token.accessTokenUrl === accessTokenUrl && token.clientId === clientId
      : true))
    ?? null;
}

const KEPT = 20;
/** Keeps a token as the request's one from there */
export async function saveToken(requestId: string, authentication: Partial<AuthTypeOAuth2>, patch: Partial<OAuth2Token>, testUser?: string): Promise<OAuth2Token> {
  const from = tokenSource(authentication, testUser);
  const token = await findToken(requestId, authentication, testUser) ?? await models.oAuth2Token.getOrCreateBySource(requestId, from);
  const saved = await models.oAuth2Token.update(token, { ...patch, ...from });
  // settings that change with every send (a script's scope) would leave one each
  for (const old of (await models.oAuth2Token.findByParentId(requestId)).slice(KEPT)) {
    await models.oAuth2Token.remove(old);
  }
  return saved;
}
