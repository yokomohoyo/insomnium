import crypto from 'crypto';
import querystring from 'querystring';
import { v4 as uuidv4 } from 'uuid';

import { escapeRegex, withoutSecrets } from '../../common/misc';
import type { SendScope } from '../../common/render';
import { testUserIdentity } from '../../common/test-users';
import * as models from '../../models';
import type { OAuth2Token } from '../../models/o-auth-2-token';
import type { AuthTypeOAuth2, OAuth2ResponseType, Request, RequestHeader, RequestParameter  } from '../../models/request';
import type { Response } from '../../models/response';
import { guard } from '../../utils/guard';
import { setDefaultProtocol } from '../../utils/url/protocol';
import { getBasicAuthHeader } from '../basic-auth/get-header';
import { fetchRequestData, responseTransform, sendCurlAndWriteTimeline, tryToInterpolateRequest, tryToTransformRequestWithPlugins } from '../network';
import { CLIENT_ASSERTION_TYPE, clientAssertion, grantAssertion } from './client-assertion';
import {
  type AuthKeys,
  GRANT_TYPE_AUTHORIZATION_CODE,
  GRANT_TYPE_DEVICE_CODE,
  GRANT_TYPE_JWT_BEARER,
  GRANT_TYPE_TOKEN_EXCHANGE,
  PKCE_CHALLENGE_S256,
  TOKEN_TYPE_ACCESS_TOKEN,
} from './constants';
import { pollForToken, readDeviceAuthorization } from './device-code';
import { redactTokenResponse } from './redact';
import { findToken, saveToken as storeToken, tokenSource } from './token-source';

const LOCALSTORAGE_KEY_SESSION_ID = 'insomnia::current-oauth-session-id';

export function initNewOAuthSession() {
  // the value of this variable needs to start with 'persist:'
  // otherwise sessions won't be persisted over application-restarts
  const authWindowSessionId = `persist:oauth2_${uuidv4()}`;
  window.localStorage.setItem(LOCALSTORAGE_KEY_SESSION_ID, authWindowSessionId);
  return authWindowSessionId;
}

// (a test user's own, so that the page doesn't sign in whoever was last there)
function getOAuthSession({ testUser }: TokenContext): string {
  const token = window.localStorage.getItem(LOCALSTORAGE_KEY_SESSION_ID);
  const session = token || initNewOAuthSession();
  return testUser ? `${session}_${testUser}` : session;
}

interface TokenContext {
  // the test user's environment the token is for, if it's one's
  environmentId?: string;
  // who that was when the token was asked for (testUserIdentity): a sign-in
  // that ends after the role changed isn't the next user's
  testUser?: string;
  scope?: SendScope;
}

const saveToken = (requestId: string, authentication: AuthTypeOAuth2, { testUser }: TokenContext, patch: Partial<OAuth2Token>) =>
  storeToken(requestId, authentication, patch, testUser);

// NOTE
// 1. return valid access token from insomnia db
// 2. send refresh token in order to save and return valid access token
// 3. run a given grant type and save and return valid access token
export const getOAuth2Token = async (
  requestId: string,
  authentication: AuthTypeOAuth2,
  forceRefresh = false,
  asked: Omit<TokenContext, 'testUser'> = {},
): Promise<OAuth2Token | null> => {
  const context: TokenContext = asked.environmentId ? { ...asked, testUser: await testUserIdentity(asked.environmentId) } : asked;
  // (one held to some hosts is by itself: refused, it isn't for ordinary sends)
  if (context.scope) {
    return await getExistingAccessTokenAndRefreshIfExpired(requestId, authentication, forceRefresh, context)
      ?? await getNewOAuth2Token(requestId, authentication, context);
  }
  // One at a time for each token, shared by the sends that wait for it: a
  // refresh token often works once, and each new grant is another sign-in
  const key = `${requestId} ${tokenSource(authentication, context.testUser).source}`;
  const under = fetching.get(key);
  if (under && (under.forced || !forceRefresh)) {
    return under.token;
  }
  const token = (async () => {
    // (one that only looked for a valid token isn't the new one asked for)
    await under?.token.catch(() => undefined);
    return await getExistingAccessTokenAndRefreshIfExpired(requestId, authentication, forceRefresh, context)
      ?? await getNewOAuth2Token(requestId, authentication, context);
  })();
  const fetch = { token, forced: forceRefresh };
  fetching.set(key, fetch);
  try {
    return await token;
  } finally {
    if (fetching.get(key) === fetch) {
      fetching.delete(key);
    }
  }
};
const fetching = new Map<string, { token: Promise<OAuth2Token | null>; forced: boolean }>();

const OTHER_STATE = "The sign-in came back with a different state than it was sent with, so it wasn't used";
const NO_STATE = "The sign-in came back without the state it was sent with, so it wasn't used. The provider has to send the state back.";
const wrongState = (state?: string) => new Error(state ? OTHER_STATE : NO_STATE);

// (the description and address are optional)
const signInError = ({ error, error_description, error_uri }: Record<string, string>) =>
  new Error([`OAuth 2.0 Error ${error}`, error_description, error_uri].filter(Boolean).join('\n\n'));

// an ID token's nonce is the one its sign-in was sent with. One that's encrypted
// (five parts, not three) can't be read here, and has only the state to go by.
const hasNonceOf = (idToken: string, nonce: string) => {
  const parts = idToken.split('.');
  if (parts.length === 5) {
    return true;
  }
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64').toString()).nonce === nonce;
  } catch {
    return false;
  }
};

const getNewOAuth2Token = async (requestId: string, authentication: AuthTypeOAuth2, context: TokenContext): Promise<OAuth2Token | null> => {
  const validGrantType = ['implicit', 'authorization_code', 'password', 'client_credentials', GRANT_TYPE_DEVICE_CODE, GRANT_TYPE_JWT_BEARER, GRANT_TYPE_TOKEN_EXCHANGE].includes(authentication.grantType);
  guard(validGrantType, `Invalid grant type ${authentication.grantType}`);
  if (authentication.grantType === 'implicit') {
    guard(authentication.authorizationUrl, 'Missing authorization URL');
    const responseTypeOrFallback = authentication.responseType || 'token';
    const hasNonce = responseTypeOrFallback === 'id_token token' || responseTypeOrFallback === 'id_token';
    const implicitUrl = new URL(authentication.authorizationUrl);
    const nonce = hasNonce ? encodePKCE(crypto.randomBytes(16)) : '';
    [
      { name: 'response_type', value: responseTypeOrFallback },
      { name: 'client_id', value: authentication.clientId },
      ...insertAuthKeyIf('redirect_uri', authentication.redirectUrl),
      ...insertAuthKeyIf('scope', authentication.scope),
      ...insertAuthKeyIf('audience', authentication.audience),
    ].forEach(p => p.value && implicitUrl.searchParams.append(p.name, p.value));
    // what the answer must bring back, so another page can't hand the sign-in a token
    const expectedState = authentication.state || encodePKCE(crypto.randomBytes(16));
    implicitUrl.searchParams.set('state', expectedState);
    if (nonce) {
      implicitUrl.searchParams.set('nonce', nonce);
    }
    const answersAt = authentication.redirectUrl ? `^${escapeRegex(authentication.redirectUrl)}.*` : '';
    const redirectedTo = await window.main.authorizeUserInWindow({
      url: implicitUrl.toString(),
      urlSuccessRegex: new RegExp(`${answersAt}[?&#](access_token|id_token)=`, 'i'),
      urlFailureRegex: new RegExp(`${answersAt}[?&#]error=`, 'i'),
      sessionId: getOAuthSession(context),
    });
    console.log('[oauth2] Detected redirect ' + withoutSecrets(redirectedTo));

    const responseUrl = new URL(redirectedTo);
    const hash = responseUrl.hash.slice(1);
    const data = Object.fromEntries(responseUrl.searchParams.has('error') ? responseUrl.searchParams : new URLSearchParams(hash));
    if (data.state !== expectedState) {
      throw data.error ? signInError(data) : wrongState(data.state);
    }
    if (data.error) {
      return saveToken(requestId, authentication, context, transformNewAccessTokenToOauthModel(data));
    }
    guard(hash, 'No hash found in response URL from OAuth2 provider');
    if (nonce && data.id_token && !hasNonceOf(data.id_token, nonce)) {
      throw new Error("The sign-in came back with an ID token that wasn't made for it, so it wasn't used");
    }
    return saveToken(requestId, authentication, context, transformNewAccessTokenToOauthModel({
      ...data,
      access_token: data.access_token || data.id_token,
    }));
  }
  guard(authentication.accessTokenUrl, 'Missing access token URL');
  if (authentication.grantType === GRANT_TYPE_DEVICE_CODE) {
    return getTokenWithDeviceCode(requestId, authentication, context);
  }
  let params: RequestHeader[] = [];
  if (authentication.grantType === 'authorization_code') {
    guard(authentication.authorizationUrl, 'Invalid authorization URL');

    const codeVerifier = authentication.usePkce ? encodePKCE(crypto.randomBytes(32)) : '';
    // the form shows SHA-256 until another method is picked
    const pkceMethod = authentication.pkceMethod || PKCE_CHALLENGE_S256;
    const usePkceAnd256 = authentication.usePkce && pkceMethod === PKCE_CHALLENGE_S256;
    const codeChallenge = usePkceAnd256 ? encodePKCE(crypto.createHash('sha256').update(codeVerifier).digest()) : codeVerifier;
    const authCodeUrl = new URL(authentication.authorizationUrl);
    const responseType: OAuth2ResponseType = 'code';
    [
      { name: 'response_type', value: responseType },
      { name: 'client_id', value: authentication.clientId },
      ...insertAuthKeyIf('redirect_uri', authentication.redirectUrl),
      ...insertAuthKeyIf('scope', authentication.scope),
      ...insertAuthKeyIf('state', authentication.state),
      ...insertAuthKeyIf('audience', authentication.audience),
      ...insertAuthKeyIf('resource', authentication.resource),
      ...(codeChallenge ? [
        { name: 'code_challenge', value: codeChallenge },
        { name: 'code_challenge_method', value: pkceMethod },
      ] : []),
    ].forEach(p => p.value && authCodeUrl.searchParams.append(p.name, p.value));
    let redirectedTo: string;
    let redirectUri = authentication.redirectUrl;
    // the state the redirect must bring back, so another page can't hand the
    // sign-in a code (in the window, or at the system browser's loopback server)
    const expectedState = authentication.state || encodePKCE(crypto.randomBytes(16));
    authCodeUrl.searchParams.set('state', expectedState);
    if (authentication.useSystemBrowser) {
      guard(authentication.redirectUrl, 'To sign in with the system browser, set a loopback redirect URL, such as http://127.0.0.1:8484/callback');
      authCodeUrl.searchParams.delete('redirect_uri');
      ({ redirectedTo, redirectUri } = await window.main.authorizeInSystemBrowser({
        url: authCodeUrl.toString(),
        redirectUrl: authentication.redirectUrl,
      }));
    } else {
      redirectedTo = await window.main.authorizeUserInWindow({
        url: authCodeUrl.toString(),
        urlSuccessRegex: authentication.redirectUrl ?
          new RegExp(`${escapeRegex(authentication.redirectUrl)}.*([?&]code=)`, 'i') : /([?&]code=)/i,
        urlFailureRegex: authentication.redirectUrl ?
          new RegExp(`${escapeRegex(authentication.redirectUrl)}.*([?&]error=)`, 'i') : /([?&]error=)/i,
        sessionId: getOAuthSession(context),
      });
    }
    console.log('[oauth2] Detected redirect ' + withoutSecrets(redirectedTo));
    const redirectParams = Object.fromEntries(new URL(redirectedTo).searchParams);
    if (redirectParams.error) {
      throw signInError(redirectParams);
    }
    if (redirectParams.state !== expectedState) {
      throw wrongState(redirectParams.state);
    }
    params = [
      { name: 'grant_type', value: GRANT_TYPE_AUTHORIZATION_CODE },
      { name: 'code', value: redirectParams.code },
      ...insertAuthKeyIf('redirect_uri', redirectUri),
      ...insertAuthKeyIf('state', authentication.state),
      ...insertAuthKeyIf('audience', authentication.audience),
      ...insertAuthKeyIf('resource', authentication.resource),
      ...insertAuthKeyIf('code_verifier', codeVerifier),
    ];
  } else if (authentication.grantType === 'password') {
    params = [
      { name: 'grant_type', value: 'password' },
      ...insertAuthKeyIf('username', authentication.username),
      ...insertAuthKeyIf('password', authentication.password),
      ...insertAuthKeyIf('scope', authentication.scope),
      ...insertAuthKeyIf('audience', authentication.audience),
    ];
  } else if (authentication.grantType === 'client_credentials') {
    params = [
      { name: 'grant_type', value: 'client_credentials' },
      ...insertAuthKeyIf('scope', authentication.scope),
      ...insertAuthKeyIf('audience', authentication.audience),
      ...insertAuthKeyIf('resource', authentication.resource),
    ];
  } else if (authentication.grantType === GRANT_TYPE_JWT_BEARER) {
    params = [
      { name: 'grant_type', value: GRANT_TYPE_JWT_BEARER },
      { name: 'assertion', value: jwtBearerAssertion(authentication) },
      ...insertAuthKeyIf('scope', authentication.scope),
    ];
  } else if (authentication.grantType === GRANT_TYPE_TOKEN_EXCHANGE) {
    guard(authentication.subjectToken, 'A token exchange needs the subject token, the token to trade');
    params = [
      { name: 'grant_type', value: GRANT_TYPE_TOKEN_EXCHANGE },
      { name: 'subject_token', value: authentication.subjectToken },
      { name: 'subject_token_type', value: authentication.subjectTokenType || TOKEN_TYPE_ACCESS_TOKEN },
      ...(authentication.actorToken ? [
        { name: 'actor_token', value: authentication.actorToken },
        { name: 'actor_token_type', value: authentication.actorTokenType || TOKEN_TYPE_ACCESS_TOKEN },
      ] : []),
      ...(authentication.requestedTokenType ? [{ name: 'requested_token_type', value: authentication.requestedTokenType }] : []),
      ...insertAuthKeyIf('audience', authentication.audience),
      ...insertAuthKeyIf('resource', authentication.resource),
      ...insertAuthKeyIf('scope', authentication.scope),
    ];
  }
  const authenticated = clientAuthenticationFor(authentication)(authentication, params, originHeaders(authentication));
  const { response, body } = await sendAccessTokenRequest(requestId, context, authentication, authenticated.params, authenticated.headers);
  return saveToken(requestId, authentication, context, transformNewAccessTokenToOauthModel(
    oauthResponseToAccessToken(authentication.accessTokenUrl, response, body)
  ));
};

// The JWT bearer grant's assertion: as given, or signed here with the private key
const jwtBearerAssertion = (authentication: AuthTypeOAuth2) => {
  if (authentication.assertion) {
    return authentication.assertion;
  }
  guard(authentication.privateKey, 'The JWT bearer grant needs an assertion, or a private key to sign one with');
  const issuer = authentication.assertionIssuer || authentication.clientId;
  guard(issuer, 'The assertion needs an issuer: set the issuer, or the client ID');
  guard(authentication.accessTokenUrl, 'Missing access token URL');
  return grantAssertion({
    issuer,
    subject: authentication.assertionSubject || undefined,
    audience: authentication.audience || authentication.accessTokenUrl,
    scope: authentication.scope || undefined,
    privateKey: authentication.privateKey,
    algorithm: authentication.privateKeyAlgorithm || undefined,
    keyId: authentication.privateKeyId || undefined,
  });
};

// The device code grant: a code from the device authorization endpoint, shown
// to the user (device-code.ts), then the token endpoint asked until they've
// entered it. Polls that only say "not yet" aren't kept as responses.
async function getTokenWithDeviceCode(requestId: string, authentication: AuthTypeOAuth2, context: TokenContext) {
  guard(authentication.deviceAuthorizationUrl, 'Missing device authorization URL');
  guard(authentication.accessTokenUrl, 'Missing access token URL');
  const accessTokenUrl = authentication.accessTokenUrl;
  const headers = originHeaders(authentication);
  const asked = optionalClientAuthentication(authentication, [
    ...insertAuthKeyIf('scope', authentication.scope),
    ...insertAuthKeyIf('audience', authentication.audience),
  ], headers);
  const first = await sendAccessTokenRequest(requestId, context, { ...authentication, accessTokenUrl: authentication.deviceAuthorizationUrl }, asked.params, asked.headers);
  const firstBody = first.body ? tryToParse(first.body.toString()) : null;
  if (first.response.statusCode < 200 || first.response.statusCode >= 300) {
    const reason = firstBody?.error ? ` ${firstBody.error}` : '';
    throw new Error('Failed to get a device code url=' + authentication.deviceAuthorizationUrl + ' status=' + first.response.statusCode + reason);
  }
  const authorization = readDeviceAuthorization(firstBody);
  let last = first;
  await pollForToken(authorization, async () => {
    const polled = optionalClientAuthentication(authentication, [
      { name: 'grant_type', value: GRANT_TYPE_DEVICE_CODE },
      { name: 'device_code', value: authorization.deviceCode },
    ], headers);
    const sent = await sendAccessTokenRequest(requestId, context, authentication, polled.params, polled.headers);
    const body = sent.body ? tryToParse(sent.body.toString()) : null;
    if (body?.error === 'authorization_pending' || body?.error === 'slow_down') {
      await models.response.remove(sent.response);
    }
    last = sent;
    return { status: sent.response.statusCode, body };
  });
  return saveToken(requestId, authentication, context, transformNewAccessTokenToOauthModel(
    oauthResponseToAccessToken(accessTokenUrl, last.response, last.body)
  ));
}

// 1. get token from db and return if valid
// 2. if expired, and no refresh token return null
// 3. run refresh token query and return new token or null if it fails

async function getExistingAccessTokenAndRefreshIfExpired(
  requestId: string,
  authentication: AuthTypeOAuth2,
  forceRefresh: boolean,
  context: TokenContext,
): Promise<OAuth2Token | null> {
  // (only one from these settings' endpoint, client, user and scope)
  const token = await findToken(requestId, authentication, context.testUser);
  if (!token) {
    return null;
  }
  // one without an access token is a failed fetch's, or a refresh token typed in
  const isValid = !!token.accessToken && Date.now() <= (token.expiresAt || Infinity);
  if (isValid && !forceRefresh) {
    return token.source ? token : models.oAuth2Token.update(token, tokenSource(authentication, context.testUser));
  }
  // a refresh token goes only to the token endpoint, for the client, it came
  // from: one that doesn't say (from before that was kept) isn't sent
  const { accessTokenUrl, clientId } = tokenSource(authentication);
  if (!token.refreshToken || token.accessTokenUrl !== accessTokenUrl || token.clientId !== clientId) {
    return null;
  }
  // The refresh token was refused: another window or an MCP client may have used
  // it first, and has the new token. If not, null, for a new grant.
  const givenMeanwhile = async () => {
    const now = await findToken(requestId, authentication, context.testUser);
    return now?.accessToken && now.refreshToken !== token.refreshToken && Date.now() <= (now.expiresAt || Infinity) ? now : null;
  };

  const params = [
    { name: 'grant_type', value: 'refresh_token' },
    { name: 'refresh_token', value: token.refreshToken },
    ...insertAuthKeyIf('scope', authentication.scope),
  ];
  // the client says who it is as it did for the grant, and from the same origin
  const authenticated = clientAuthenticationFor(authentication)(authentication, params, originHeaders(authentication));
  const { response, body: bodyBuffer } = await sendAccessTokenRequest(requestId, context, authentication, authenticated.params, authenticated.headers);

  const statusCode = response.statusCode || 0;

  if (statusCode === 401) {
    // If the refresh token was rejected due an unauthorized request, we will
    // authenticate again, for brand new refresh and access tokens.
    return await givenMeanwhile();
  }
  const isSuccessful = statusCode >= 200 && statusCode < 300;
  const hasBodyAndIsError = bodyBuffer && statusCode === 400;
  if (!isSuccessful) {
    if (hasBodyAndIsError) {
      const body = tryToParse(bodyBuffer.toString());
      // If the refresh token was rejected due an oauth2 invalid_grant error, we will
      // authenticate again, for brand new refresh and access tokens.
      if (body?.error === 'invalid_grant') {
        console.log(`[oauth2] Refresh token rejected due to invalid_grant error: ${body.error_description}`);
        return await givenMeanwhile();
      }
    }

    throw new Error(`[oauth2] Failed to refresh token url=${authentication.accessTokenUrl} status=${statusCode}`);
  }
  guard(bodyBuffer, `[oauth2] No body returned from ${authentication.accessTokenUrl}`);
  const data = tryToParse(bodyBuffer.toString());
  if (!data) {
    return null;
  }
  return saveToken(requestId, authentication, context, transformNewAccessTokenToOauthModel({
    ...data,
    refresh_token: data.refresh_token || token.refreshToken,
  }));
}

// the body as it came (the response's file has the tokens replaced, redact.ts)
const oauthResponseToAccessToken = (accessTokenUrl: string, response: Response, bodyBuffer = models.response.getBodyBuffer(response)) => {
  if (!bodyBuffer) {
    return {
      xResponseId: response._id,
      xError: `No body returned from ${accessTokenUrl}`,
    };
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    return {
      xResponseId: response._id,
      xError: `Failed to fetch token url=${accessTokenUrl} status=${response.statusCode}`,
    };
  }
  const body = bodyBuffer.toString('utf8');
  const data = tryToParse(body);
  return {
    ...data,
    xResponseId: response._id,
  };
};

const transformNewAccessTokenToOauthModel = (accessToken: Partial<Record<AuthKeys, string | null>>): Partial<OAuth2Token> => {
  const expiry = accessToken.expires_in ? +accessToken.expires_in : 0;
  return {
    // Calculate expiry date
    expiresAt: accessToken.expires_in ? Date.now() + expiry * 1000 : null,
    refreshToken: accessToken.refresh_token || undefined,
    accessToken: accessToken.access_token || undefined,
    identityToken: accessToken.id_token || undefined,
    error: accessToken.error || undefined,
    errorDescription: accessToken.error_description || undefined,
    errorUri: accessToken.error_uri || undefined,
    // Special Case for response timeline viewing
    xResponseId: accessToken.xResponseId || null,
    // Special Case for empty body or http error code custom messages
    xError: accessToken.xError || null,
  };
};

const sendAccessTokenRequest = async (requestId: string, { environmentId, scope }: TokenContext, authentication: AuthTypeOAuth2, params: RequestParameter[], headers: RequestHeader[]) => {
  guard(authentication.accessTokenUrl, 'Missing access token URL');
  console.log(`[network] Sending with settings req=${requestId}`);
  // @TODO unpack oauth into regular timeline and remove oauth timeine dialog
  const { request,
    workspace,
    environment,
    settings,
    clientCertificates,
    caCert,
    activeEnvironmentId } = await fetchRequestData(requestId);
  // a test user's goes with its own environment and cookies, whichever is active

  const newRequest: Request = await models.initModel(models.request.type, {
    headers: [
      { name: 'Content-Type', value: 'application/x-www-form-urlencoded' },
      { name: 'Accept', value: 'application/x-www-form-urlencoded, application/json' },
      ...headers,
    ],
    url: setDefaultProtocol(authentication.accessTokenUrl),
    method: 'POST',
    // it carries the client's secret: not on to wherever a redirect says
    settingFollowRedirects: 'off',
    body: {
      mimeType: 'application/x-www-form-urlencoded',
      params,
    },
  }, {
    _id: request._id + '.other',
    // the workspace's, not the request's: its folders' headers and auth are
    // for the API, not the token endpoint
    parentId: workspace._id,
  });

  // as built, from values already rendered: rendered again, the token
  // server's own values (a refresh token, a code) would be templates
  const renderResult = await tryToInterpolateRequest(newRequest, environmentId || environment._id, undefined, undefined, undefined, true, scope);
  const renderedRequest = await tryToTransformRequestWithPlugins(renderResult);

  const response = await sendCurlAndWriteTimeline(
    renderResult.request,
    clientCertificates,
    caCert,
    { ...settings, validateSSL: settings.validateAuthSSL },
    scope?.signal,
    scope,
  );
  const responsePatch = await responseTransform(response, environmentId || activeEnvironmentId, renderedRequest, renderResult.context);

  const created = await models.response.create(responsePatch);
  // the tokens read, before its files are kept without them
  const body = models.response.getBodyBuffer(created);
  await redactTokenResponse(created);
  return { response: created, body };
};
const encodePKCE = (buffer: Buffer) => {
  return buffer.toString('base64')
    // The characters + / = are reserved for PKCE as per the RFC,
    // so we replace them with unreserved characters
    // Docs: https://tools.ietf.org/html/rfc7636#section-4.2
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
};
const tryToParse = (body: string): Record<string, any> | null => {
  try {
    return JSON.parse(body);
  } catch (err) { }

  try {
    // NOTE: parse does not return a JS Object, so
    //   we cannot use hasOwnProperty on it
    return querystring.parse(body);
  } catch (err) { }
  return null;
};

const insertAuthKeyIf = (name: AuthKeys, value?: string) => value ? [{ name, value }] : [];

// For grants where the client may be public: its credentials when it has
// some, or else just its ID, if any
const optionalClientAuthentication = (authentication: AuthTypeOAuth2, params: RequestParameter[], headers: RequestHeader[]) =>
  authentication.usePrivateKeyJwt || authentication.clientSecret
    ? withClientAuthentication(authentication, params, headers)
    : { params: [...params, ...insertAuthKeyIf('client_id', authentication.clientId)], headers };

const originHeaders = ({ origin }: AuthTypeOAuth2): RequestHeader[] => origin ? [{ name: 'Origin', value: origin }] : [];

// The newer grants send the client's credentials only when it has some
const clientAuthenticationFor = ({ grantType }: AuthTypeOAuth2): typeof withClientAuthentication => {
  switch (grantType) {
    case GRANT_TYPE_DEVICE_CODE:
    case GRANT_TYPE_TOKEN_EXCHANGE:
      return optionalClientAuthentication;
    case GRANT_TYPE_JWT_BEARER:
      // the private key signs the grant's assertion here, not the client's
      return (auth, params, headers) => optionalClientAuthentication({ ...auth, usePrivateKeyJwt: false }, params, headers);
    default:
      return withClientAuthentication;
  }
};

// how a token request says which client it's from: a signed JWT
// (private_key_jwt), the id and secret in the body, or a Basic header
export const withClientAuthentication = (authentication: AuthTypeOAuth2, params: RequestParameter[], headers: RequestHeader[]) => {
  if (authentication.usePrivateKeyJwt) {
    guard(authentication.clientId, 'A client assertion needs the client ID');
    guard(authentication.privateKey, 'A client assertion needs the private key to sign it with');
    guard(authentication.accessTokenUrl, 'Missing access token URL');
    return {
      params: [
        ...params,
        { name: 'client_id', value: authentication.clientId },
        { name: 'client_assertion_type', value: CLIENT_ASSERTION_TYPE },
        {
          name: 'client_assertion', value: clientAssertion({
            clientId: authentication.clientId,
            audience: authentication.accessTokenUrl,
            privateKey: authentication.privateKey,
            algorithm: authentication.privateKeyAlgorithm || undefined,
            keyId: authentication.privateKeyId || undefined,
          }),
        },
      ],
      headers,
    };
  }
  if (authentication.credentialsInBody) {
    return {
      params: [
        ...params,
        ...insertAuthKeyIf('client_id', authentication.clientId),
        ...insertAuthKeyIf('client_secret', authentication.clientSecret),
      ],
      headers,
    };
  }
  return { params, headers: [...headers, getBasicAuthHeader(authentication.clientId, authentication.clientSecret)] };
};
