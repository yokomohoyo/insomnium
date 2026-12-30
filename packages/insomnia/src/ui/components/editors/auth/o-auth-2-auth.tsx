import React, { type ChangeEvent, type FC, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouteLoaderData } from 'react-router-dom';

import { type ChangeBufferEvent, database } from '../../../../common/database';
import { toKebabCase } from '../../../../common/misc';
import { createQueue } from '../../../../common/one-at-a-time';
import { testUserIdentity } from '../../../../common/test-users';
import accessTokenUrls from '../../../../datasets/access-token-urls';
import authorizationUrls from '../../../../datasets/authorization-urls';
import * as models from '../../../../models';
import { isOAuth2Token, type OAuth2Token } from '../../../../models/o-auth-2-token';
import type { AuthTypeOAuth2, OAuth2ResponseType } from '../../../../models/request';
import { CLIENT_ASSERTION_ALGORITHMS } from '../../../../network/o-auth-2/client-assertion';
import {
  GRANT_TYPE_AUTHORIZATION_CODE,
  GRANT_TYPE_CLIENT_CREDENTIALS,
  GRANT_TYPE_DEVICE_CODE,
  GRANT_TYPE_IMPLICIT,
  GRANT_TYPE_JWT_BEARER,
  GRANT_TYPE_PASSWORD,
  GRANT_TYPE_TOKEN_EXCHANGE,
  PKCE_CHALLENGE_PLAIN,
  PKCE_CHALLENGE_S256,
  TOKEN_TYPES,
} from '../../../../network/o-auth-2/constants';
import { getOAuth2Token, initNewOAuthSession } from '../../../../network/o-auth-2/get-token';
import { findToken, saveToken } from '../../../../network/o-auth-2/token-source';
import { useNunjucks } from '../../../context/nunjucks/use-nunjucks';
import { trackSave } from '../../../pending-edits';
import type { RequestLoaderData } from '../../../routes/request';
import type { WorkspaceLoaderData } from '../../../routes/workspace';
import { Link } from '../../base/link';
import { showModal } from '../../modals';
import { ResponseDebugModal } from '../../modals/response-debug-modal';
import { Button } from '../../themed-button';
import { TimeFromNow } from '../../time-from-now';
import { useAuthStrategy } from './auth-strategy-context';
import { AuthAccordion } from './components/auth-accordion';
import { AuthInputRow } from './components/auth-input-row';
import { AuthPrivateKeyRow } from './components/auth-private-key-row';
import { AuthSelectRow } from './components/auth-select-row';
import { AuthTableBody } from './components/auth-table-body';
import { AuthToggleRow } from './components/auth-toggle-row';
const getAuthorizationUrls = () => authorizationUrls;
const getAccessTokenUrls = () => accessTokenUrls;

const grantTypeOptions = [
  {
    name: 'Authorization Code',
    value: GRANT_TYPE_AUTHORIZATION_CODE,
  },
  {
    name: 'Implicit',
    value: GRANT_TYPE_IMPLICIT,
  },
  {
    name: 'Resource Owner Password Credentials',
    value: GRANT_TYPE_PASSWORD,
  },
  {
    name: 'Client Credentials',
    value: GRANT_TYPE_CLIENT_CREDENTIALS,
  },
  {
    name: 'Device Code',
    value: GRANT_TYPE_DEVICE_CODE,
  },
  {
    name: 'JWT Bearer',
    value: GRANT_TYPE_JWT_BEARER,
  },
  {
    name: 'Token Exchange',
    value: GRANT_TYPE_TOKEN_EXCHANGE,
  },
];

// urn:ietf:params:oauth:token-type:access_token is shown as access_token
const tokenTypeOptions = TOKEN_TYPES.map(value => ({ name: value.split(':').pop() || value, value }));
const requestedTokenTypeOptions = [{ name: "Any (the provider's choice)", value: '' }, ...tokenTypeOptions];

const privateKeyAlgorithmOptions = CLIENT_ASSERTION_ALGORITHMS.map(algorithm => ({ name: algorithm, value: algorithm }));

const pkceMethodOptions = [
  {
    name: 'SHA-256',
    value: PKCE_CHALLENGE_S256,
  },
  {
    name: 'Plain',
    value: PKCE_CHALLENGE_PLAIN,
  },
];

const responseTypeOptions: { name: string; value: OAuth2ResponseType }[] = [
  {
    name: 'Access Token',
    value: 'token',
  },
  {
    name: 'ID Token',
    value: 'id_token',
  },
  {
    name: 'ID and Access Token',
    value: 'id_token token',
  },
];

const credentialsInBodyOptions = [
  {
    name: 'As Basic Auth Header (default)',
    value: 'false',
  },
  {
    name: 'In Request Body',
    value: 'true',
  },
];

const getFields = (authentication: any) => {
  const clientId = <AuthInputRow label='Client ID' property='clientId' key='clientId' />;
  const clientSecret = <AuthInputRow label='Client Secret' property='clientSecret' key='clientSecret' mask />;
  const usePkce = <AuthToggleRow label='Use PKCE' property='usePkce' key='usePkce' onTitle='Disable PKCE' offTitle='Enable PKCE' />;
  const pkceMethod = <AuthSelectRow
    label='Code Challenge Method'
    property='pkceMethod'
    key='pkceMethod'
    disabled={!authentication.usePkce}
    options={pkceMethodOptions}
  />;
  const authorizationUrl = <AuthInputRow label='Authorization URL' property='authorizationUrl' key='authorizationUrl' getAutocompleteConstants={getAuthorizationUrls} />;
  const accessTokenUrl = <AuthInputRow label='Access Token URL' property='accessTokenUrl' key='accessTokenUrl' getAutocompleteConstants={getAccessTokenUrls} />;
  const redirectUri = <AuthInputRow label='Redirect URL' property='redirectUrl' key='redirectUrl' help='Where the provider sends you back to after the sign-in, as it is registered with the provider. Insomnium reads the answer from that address: if the provider goes to another one, the sign-in window stays open.' />;
  const state = <AuthInputRow label='State' property='state' key='state' help='Sent with the sign-in, and the provider has to send the same back. Leave it empty for a new random one each time.' />;
  const scope = <AuthInputRow label='Scope' property='scope' key='scope' />;
  const username = <AuthInputRow label='Username' property='username' key='username' />;
  const password = <AuthInputRow label='Password' property='password' key='password' mask />;
  const tokenPrefix = <AuthInputRow label='Header Prefix' property='tokenPrefix' key='tokenPrefix' help='Change Authorization header prefix from "Bearer" to something else. Use "NO_PREFIX" to send raw token without prefix.' />;
  const responseType = <AuthSelectRow
    label='Response Type'
    property='responseType'
    key='responseType'
    options={responseTypeOptions}
    help='Indicates the type of credentials returned in the response'
  />;
  const audience = <AuthInputRow label='Audience' property='audience' key='audience' help='Indicate what resource server to access' />;
  const resource = <AuthInputRow label='Resource' property='resource' key='resource' help='Indicate what resource to access' />;
  const origin = <AuthInputRow label='Origin' property='origin' key='origin' help='Specify Origin header when CORS is required for oauth endpoints' />;
  const credentialsInBody = <AuthSelectRow
    label='Credentials'
    property='credentialsInBody'
    key='credentialsInBody'
    options={credentialsInBodyOptions}
    disabled={Boolean(authentication.usePrivateKeyJwt)}
    help='Whether or not to send credentials as Basic Auth, or as plain text in the request body'
  />;
  const useSystemBrowser = <AuthToggleRow
    label='Use the System Browser'
    property='useSystemBrowser'
    key='useSystemBrowser'
    onTitle='Sign in in a window of the app instead'
    offTitle='Sign in with the system browser'
    help='Sign in with your browser, for providers that block embedded windows, and for SSO and passkeys. The redirect URL has to be a loopback address the provider allows, such as http://127.0.0.1:8484/callback; without a port, any free one is used.'
  />;
  const usePrivateKeyJwt = <AuthToggleRow
    label='Client Assertion (private_key_jwt)'
    property='usePrivateKeyJwt'
    key='usePrivateKeyJwt'
    onTitle='Use the client secret instead'
    offTitle='Sign a JWT with a private key instead of sending the secret'
    help="Authenticate the client with a JWT signed with its private key, whose public key the provider has, instead of the client secret."
  />;
  // the device code grant
  const deviceAuthorizationUrl = <AuthInputRow label='Device Authorization URL' property='deviceAuthorizationUrl' key='deviceAuthorizationUrl' help='Where the code to enter on another device comes from, such as https://oauth2.googleapis.com/device/code' />;
  // the JWT bearer grant
  const assertion = <AuthInputRow label='Assertion' property='assertion' key='assertion' mask help='A signed JWT to send as it is. Leave it empty to sign one here with the private key below.' />;
  const assertionKeyFields = [
    <AuthPrivateKeyRow label='Private Key' property='privateKey' key='privateKey' help='The PEM private key to sign the assertion with, such as a service account key' />,
    <AuthSelectRow label='Signing Algorithm' property='privateKeyAlgorithm' key='privateKeyAlgorithm' options={privateKeyAlgorithmOptions} />,
    <AuthInputRow label='Key ID' property='privateKeyId' key='privateKeyId' help="The key's kid, if the provider needs one to find it" />,
    <AuthInputRow label='Issuer' property='assertionIssuer' key='assertionIssuer' help="Who signs the assertion, such as a service account's email; the client ID when left empty" />,
    <AuthInputRow label='Subject' property='assertionSubject' key='assertionSubject' help='Who the token is for, such as a user to act as; the issuer when left empty' />,
  ];
  const assertionAudience = <AuthInputRow label='Audience' property='audience' key='audience' help="The assertion's aud claim; the access token URL when left empty" />;
  // the token exchange grant
  const subjectToken = <AuthInputRow label='Subject Token' property='subjectToken' key='subjectToken' mask help='The token to trade, such as {% response %} of another sign-in' />;
  const subjectTokenType = <AuthSelectRow label='Subject Token Type' property='subjectTokenType' key='subjectTokenType' options={tokenTypeOptions} />;
  const actorToken = <AuthInputRow label='Actor Token' property='actorToken' key='actorToken' mask help="A token for who acts on the subject's behalf, if anyone" />;
  const actorTokenType = <AuthSelectRow label='Actor Token Type' property='actorTokenType' key='actorTokenType' options={tokenTypeOptions} disabled={!authentication.actorToken} />;
  const requestedTokenType = <AuthSelectRow label='Requested Token Type' property='requestedTokenType' key='requestedTokenType' options={requestedTokenTypeOptions} />;

  const privateKeyFields = authentication.usePrivateKeyJwt ? [
    <AuthPrivateKeyRow label='Private Key' property='privateKey' key='privateKey' help='The PEM private key to sign the client assertion with' />,
    <AuthSelectRow label='Signing Algorithm' property='privateKeyAlgorithm' key='privateKeyAlgorithm' options={privateKeyAlgorithmOptions} />,
    <AuthInputRow label='Key ID' property='privateKeyId' key='privateKeyId' help="The key's kid, if the provider needs one to find it" />,
  ] : [];

  return {
    clientId,
    clientSecret,
    usePkce,
    pkceMethod,
    authorizationUrl,
    accessTokenUrl,
    redirectUri,
    state,
    scope,
    username,
    password,
    tokenPrefix,
    responseType,
    audience,
    resource,
    origin,
    credentialsInBody,
    useSystemBrowser,
    usePrivateKeyJwt,
    privateKeyFields,
    deviceAuthorizationUrl,
    assertion,
    assertionKeyFields,
    assertionAudience,
    subjectToken,
    subjectTokenType,
    actorToken,
    actorTokenType,
    requestedTokenType,
  };
};

const getFieldsForGrantType = (authentication: any) => {
  const {
    clientId,
    clientSecret,
    usePkce,
    pkceMethod,
    authorizationUrl,
    accessTokenUrl,
    redirectUri,
    state,
    scope,
    username,
    password,
    tokenPrefix,
    responseType,
    audience,
    resource,
    origin,
    credentialsInBody,
    useSystemBrowser,
    usePrivateKeyJwt,
    privateKeyFields,
    deviceAuthorizationUrl,
    assertion,
    assertionKeyFields,
    assertionAudience,
    subjectToken,
    subjectTokenType,
    actorToken,
    actorTokenType,
    requestedTokenType,
  } = getFields(authentication);

  const { grantType } = authentication;

  let basic: ReactNode[] = [];
  let advanced: ReactNode[] = [];

  if (grantType === GRANT_TYPE_AUTHORIZATION_CODE) {
    basic = [
      authorizationUrl,
      accessTokenUrl,
      clientId,
      clientSecret,
      usePkce,
      pkceMethod,
      redirectUri,
      useSystemBrowser,
    ];

    advanced = [
      scope,
      state,
      credentialsInBody,
      usePrivateKeyJwt,
      ...privateKeyFields,
      tokenPrefix,
      audience,
      resource,
      origin,
    ];
  } else if (grantType === GRANT_TYPE_CLIENT_CREDENTIALS) {
    basic = [
      accessTokenUrl,
      clientId,
      clientSecret,
    ];

    advanced = [
      scope,
      credentialsInBody,
      usePrivateKeyJwt,
      ...privateKeyFields,
      tokenPrefix,
      audience,
      resource,
    ];
  } else if (grantType === GRANT_TYPE_PASSWORD) {
    basic = [
      username,
      password,
      accessTokenUrl,
      clientId,
      clientSecret,
    ];

    advanced = [
      scope,
      credentialsInBody,
      usePrivateKeyJwt,
      ...privateKeyFields,
      tokenPrefix,
      audience,
    ];
  } else if (grantType === GRANT_TYPE_DEVICE_CODE) {
    basic = [
      deviceAuthorizationUrl,
      accessTokenUrl,
      clientId,
      scope,
    ];

    advanced = [
      clientSecret,
      credentialsInBody,
      usePrivateKeyJwt,
      ...privateKeyFields,
      tokenPrefix,
      audience,
      origin,
    ];
  } else if (grantType === GRANT_TYPE_JWT_BEARER) {
    basic = [
      accessTokenUrl,
      assertion,
      ...assertionKeyFields,
      scope,
    ];

    advanced = [
      assertionAudience,
      clientId,
      clientSecret,
      credentialsInBody,
      tokenPrefix,
    ];
  } else if (grantType === GRANT_TYPE_TOKEN_EXCHANGE) {
    basic = [
      accessTokenUrl,
      subjectToken,
      subjectTokenType,
      clientId,
      clientSecret,
    ];

    advanced = [
      actorToken,
      actorTokenType,
      requestedTokenType,
      audience,
      resource,
      scope,
      credentialsInBody,
      usePrivateKeyJwt,
      ...privateKeyFields,
      tokenPrefix,
    ];
  } else if (grantType === GRANT_TYPE_IMPLICIT) {
    basic = [
      authorizationUrl,
      clientId,
      redirectUri,
    ];

    advanced = [
      responseType,
      scope,
      state,
      tokenPrefix,
      audience,
    ];
  }

  return {
    basic,
    advanced,
  };
};

export const OAuth2Auth: FC = () => {
  const { strategy } = useAuthStrategy();

  const { basic, advanced } = getFieldsForGrantType(strategy);

  return (
    <>
      <AuthTableBody>
        <AuthToggleRow label="Enabled" property="disabled" invert />
        <AuthSelectRow
          label='Grant Type'
          property='grantType'
          options={grantTypeOptions}
        />
        {basic}
        <AuthAccordion accordionKey='OAuth2AdvancedOptions' label='Advanced Options'>
          {advanced}
          {
            <tr>
              <td />
              <td className="wide">
                <div className="pad-top text-right">
                  <button className="btn btn--clicky" onClick={initNewOAuthSession}>
                    Clear OAuth 2 session
                  </button>
                </div>
              </td>
            </tr>
          }
        </AuthAccordion>
      </AuthTableBody>
      <div className='pad'>
        <OAuth2Tokens />
      </div>
    </>
  );
};
/**
  Finds epoch's digit count and converts it to make it exactly 13 digits.
  Which is the epoch millisecond representation. (trims last 2 digits)
*/
function convertEpochToMilliseconds(epoch: number) {
  const expDigitCount = epoch.toString().length;
  return parseInt(String(epoch * 10 ** (13 - expDigitCount)), 10);
}
const renderIdentityTokenExpiry = (token?: Pick<OAuth2Token, 'identityToken'>) => {
  if (!token || !token.identityToken) {
    return;
  }

  const base64Url = token.identityToken.split('.')[1];
  let decodedString = '';

  try {
    decodedString = Buffer.from(base64Url || '', 'base64url').toString();
  } catch (error) {
    return;
  }

  try {
    const { exp } = JSON.parse(decodedString);
    if (!exp) {
      return '(never expires)';
    }
    const convertedExp = convertEpochToMilliseconds(exp);
    return (
      <span>
        &#x28;expires <TimeFromNow timestamp={convertedExp} />
        &#x29;
      </span>
    );
  } catch (error) {
    console.error(error);
    return '';
  }
};

const renderAccessTokenExpiry = (token?: Pick<OAuth2Token, 'accessToken' | 'expiresAt'>) => {
  if (!token || !token.accessToken) {
    return null;
  }

  if (!token.expiresAt) {
    return '(never expires)';
  }

  return (
    <span>
      &#x28;expires <TimeFromNow timestamp={token.expiresAt} />
      &#x29;
    </span>
  );
};

// the environment whose tokens these are, when it's a test user's: it has its own
const useTestEnvironmentId = () => {
  const { activeEnvironment, activeCookieJar } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  return activeCookieJar && activeCookieJar.parentId === activeEnvironment?._id ? activeEnvironment._id : undefined;
};

const savesInTurn = createQueue();

const OAuth2TokenInput: FC<{ token: OAuth2Token | null; label: string; property: keyof Pick<OAuth2Token, 'accessToken' | 'refreshToken' | 'identityToken'> ; onSaved: () => void }> = ({ token, label, property, onSaved }) => {
  const { activeRequest } = useRouteLoaderData('request/:requestId') as RequestLoaderData;
  const { strategy: authentication } = useAuthStrategy();
  const { handleRender } = useNunjucks();
  const testEnvironmentId = useTestEnvironmentId();
  // what's being typed, until it's saved
  const [typed, setTyped] = useState<string>();
  const edits = useRef(0);

  const onChange = ({ currentTarget: { value } }: ChangeEvent<HTMLInputElement>) => {
    setTyped(value);
    const edit = ++edits.current;
    // in the order typed; for the token endpoint, client and so on set here
    trackSave(savesInTurn(activeRequest._id, async () => {
      const rendered = await handleRender(authentication).catch(() => authentication) as AuthTypeOAuth2;
      await saveToken(activeRequest._id, rendered, { [property]: value }, testEnvironmentId && await testUserIdentity(testEnvironmentId));
      onSaved();
    }).finally(() => {
      if (edits.current === edit) {
        setTyped(undefined);
      }
    }));
  };

  const expiryLabel = useMemo(() => {
    if (property === 'identityToken') {
      return token && renderIdentityTokenExpiry(token);
    } else if (property === 'accessToken') {
      return token && renderAccessTokenExpiry(token);
    } else {
      return null;
    }
  }, [property, token]);

  const id = toKebabCase(label);

  return (
    <div className='form-control form-control--outlined'>
      <label htmlFor={id}>
        <small>{label}{expiryLabel ? <em> {expiryLabel}</em> : null}</small>
        <input
          value={typed ?? token?.[property] ?? ''}
          placeholder='n/a'
          onChange={onChange}
        />
      </label>
    </div>
  );
};

const OAuth2Error: FC<{ token: OAuth2Token | null }> = ({ token }) => {
  const debug = () => {
    if (!token || !token.xResponseId) {
      return;
    }

    showModal(ResponseDebugModal, {
      responseId: token.xResponseId,
      showBody: true,
    });
  };

  const debugButton = token?.xResponseId ? (
    <Button
      onClick={debug}
      className="margin-top-sm"
      title="View response timeline"
    >
      <i className="fa fa-bug space-right" /> Response Timeline
    </Button>
  ) : null;

  const errorUriButton = token?.errorUri ? (
    <Link href={token.errorUri} title={token.errorUri} className="space-left icon">
      <i className="fa fa-question-circle" />
    </Link>
  ) : null;

  const error = token ? token.error || token.xError : null;

  if (token && error) {
    const { errorDescription } = token;
    return (
      <div className="notice error margin-bottom">
        <h2 className="no-margin-top txt-lg force-wrap">{error}</h2>
        <p>
          {errorDescription || 'no description provided'}
          {errorUriButton}
        </p>
        {debugButton}
      </div>
    );
  }
  return debugButton;
};

const OAuth2Tokens: FC = () => {
  const { activeRequest: { _id: requestId } } = useRouteLoaderData('request/:requestId') as RequestLoaderData;
  const { strategy: authentication } = useAuthStrategy();
  const [token, setToken] = useState<OAuth2Token | null>(null);
  const { handleRender } = useNunjucks();
  const { activeEnvironment } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const testEnvironmentId = useTestEnvironmentId();
  // the one these settings and this environment use
  const latest = useRef(0);
  const load = useCallback(async () => {
    const asked = ++latest.current;
    const rendered = await handleRender(authentication).catch(() => null) as AuthTypeOAuth2 | null;
    // (null: it's no longer one)
    const testUser = testEnvironmentId && await testUserIdentity(testEnvironmentId).catch(() => null);
    const token = rendered && testUser !== null ? await findToken(requestId, rendered, testUser) : null;
    if (asked === latest.current) {
      setToken(token);
    }
    // (handleRender reads the environment as it is when it's called)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, authentication, activeEnvironment?._id, activeEnvironment?.modified, testEnvironmentId]);
  useEffect(() => {
    load();
    // a send, another window or an MCP client gets one too
    const listener = (changes: ChangeBufferEvent[]) => {
      if (changes.some(([, doc]) => isOAuth2Token(doc) && doc.parentId === requestId)) {
        load();
      }
    };
    database.onChange(listener);
    return () => database.offChange(listener);
  }, [load, requestId]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  return (
    <div className='notice subtle text-left'>
      {error && (
        <p className="selectable notice warning margin-bottom whitespace-pre-wrap" style={{ overflowWrap: 'anywhere' }} role="alert">
          {error}
        </p>
      )}
      <OAuth2Error token={token} />
      <OAuth2TokenInput token={token} label='Refresh Token' property='refreshToken' onSaved={load} />
      <OAuth2TokenInput token={token} label='Identity Token' property='identityToken' onSaved={load} />
      <OAuth2TokenInput token={token} label='Access Token' property='accessToken' onSaved={load} />
      <div className='pad-top text-right'>
        {token ? (
          <button
            className="btn btn--clicky"
            disabled={!token}
            onClick={() => {
              if (token) {
                setToken(null);
                models.oAuth2Token.remove(token);
              }
            }}
          >
            Clear
          </button>
        ) : null}
        &nbsp;&nbsp;
        <button
          className="btn btn--clicky"
          onClick={async () => {
            setError('');
            setLoading(true);

            try {
              const renderedAuthentication = await handleRender(authentication) as AuthTypeOAuth2;
              const t = await getOAuth2Token(requestId, renderedAuthentication, true, { environmentId: testEnvironmentId });
              setToken(t);
              setLoading(false);
            } catch (err) {
              // Clear existing tokens if there's an error
              if (token) {
                setToken(null);
                models.oAuth2Token.remove(token);
              }
              setError(err.message);
              setLoading(false);
            }
          }}
          disabled={loading}
        >
          {loading
            ? token
              ? 'Refreshing...'
              : 'Fetching...'
            : token
              ? 'Refresh Token'
              : 'Fetch Tokens'}
        </button>
      </div>
    </div>
  );
};
