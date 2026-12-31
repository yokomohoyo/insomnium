import { describe, expect, it } from '@jest/globals';

import { isAppKeyName, isCredentialName, isLoginCookieName } from '../credential-names';

describe('what a name says of its value', () => {
  it.each([
    'Authorization', 'Proxy-Authorization', 'Cookie', 'X-Api-Key', 'apikey', 'api_key', 'key', 'X-Auth-Token', 'X-Shop-Secret', 'X-Session', 'sid', 'sso',
    'Ocp-Apim-Subscription-Key', 'subscription-key', 'subscriptionKey', 'X-Functions-Key', 'X-Access-Key', 'X-Client-Key', 'access_token', 'accessToken', 'id_token',
    'jwt', 'client_secret', 'password', 'sessionId', 'session_id', 'X-Amz-Signature', 'X-CSRF-Token', 'auth',
    'x-rapidapi-key', 'accesskey', 'AuthKey', 'authkey', 'X-AuthKey', 'secretkey', 'userkey', 'user_key', 'Api-Key-V2', 'PHPSESSID', 'JSESSIONID', 'pass', 'otp', 'X-OTP',
    'client_assertion', 'X-Hub-Signature-256', 'X-Shopify-Access-Token', 'PRIVATE-TOKEN', 'X-Goog-Api-Key', 'DD-APPLICATION-KEY', 'hapikey', 'X-Amz-Security-Token', 'connect.sid',
  ])('%s carries a credential', name => {
    expect(isCredentialName(name)).toBe(true);
  });

  it.each([
    'Accept', 'Content-Type', 'page', 'sort', 'sort_key', 'Idempotency-Key', 'issueKey', 'keyword', 'keys', 'monkey', 'next_token', 'pageToken', 'nextPageToken', 'author',
    'skipToken', '$skiptoken', 'X-Skip-Token', 'cancelToken', 'cancellation_token', 'pagination_token', 'paginationToken', 'after_token', 'cursorToken', 'resumeToken', 'continuationToken',
    'token_type', 'max_tokens', 'signature_version', 'partition_key', 'cache-key', 'Sec-WebSocket-Key', 'compass', 'bypass', 'passenger', 'X-Session-Locale', 'authority', 'v2', '2',
    'X-Request-Id', 'sessions', 'auth_type', 'design',
  ])("%s doesn't", name => {
    expect(isCredentialName(name)).toBe(false);
  });

  it("tells an app's key from a user's login", () => {
    expect(['X-Api-Key', 'key', 'Ocp-Apim-Subscription-Key', 'X-Functions-Key', 'subscription-key', 'x-rapidapi-key', 'hapikey'].filter(name => !isAppKeyName(name))).toEqual([]);
    expect(['Authorization', 'X-Access-Key', 'accesskey', 'authkey', 'userkey', 'access_token', 'sid', 'Cookie'].filter(isAppKeyName)).toEqual([]);
  });

  it("knows a session's cookie by its name", () => {
    expect(['sid', 'PHPSESSID', 'JSESSIONID', 'connect.sid', 'remember_me', '.AspNetCore.Identity.Application'].filter(name => !isLoginCookieName(name))).toEqual([]);
    expect(['theme', 'lang', '_ga', 'csrftoken', 'XSRF-TOKEN'].filter(isLoginCookieName)).toEqual([]);
  });
});
