/**
 * Get an OAuth1Token object and also handle storing/saving/refreshing
 * @returns {Promise.<void>}
 */
import crypto from 'crypto';
import OAuth1 from 'oauth-1.0a';

import { CONTENT_TYPE_FORM_URLENCODED } from '../../common/constants';
import type { RequestAuthenticationStrategy, RequestBody } from '../../models/request';
import type { OAuth1SignatureMethod } from './constants';
import {
  SIGNATURE_METHOD_HMAC_SHA1,
  SIGNATURE_METHOD_HMAC_SHA256,
  SIGNATURE_METHOD_PLAINTEXT,
  SIGNATURE_METHOD_RSA_SHA1,
} from './constants';

function hashFunction(signatureMethod: OAuth1SignatureMethod) {
  if (signatureMethod === SIGNATURE_METHOD_HMAC_SHA1) {
    return function(baseString: string, key: string) {
      return crypto.createHmac('sha1', key).update(baseString).digest('base64');
    };
  }

  if (signatureMethod === SIGNATURE_METHOD_HMAC_SHA256) {
    return function(baseString: string, key: string) {
      return crypto.createHmac('sha256', key).update(baseString).digest('base64');
    };
  }

  if (signatureMethod === SIGNATURE_METHOD_RSA_SHA1) {
    return function(baseString: string, privatekey: string) {
      return crypto.createSign('RSA-SHA1').update(baseString).sign(privatekey, 'base64');
    };
  }

  if (signatureMethod === SIGNATURE_METHOD_PLAINTEXT) {
    // the signature is the key itself
    return function(_baseString: string, key: string) {
      return key;
    };
  }

  throw new Error(`Invalid signature method ${signatureMethod}`);
}

// the body's hash, as the body hash extension has it: SHA-256 with HMAC-SHA256, else SHA-1
const bodyHash = (signatureMethod: OAuth1SignatureMethod, text: string) =>
  crypto.createHash(signatureMethod === SIGNATURE_METHOD_HMAC_SHA256 ? 'sha256' : 'sha1').update(text).digest('base64');

export default async function(
  url: string,
  method: string,
  authentication: RequestAuthenticationStrategy,
  body: RequestBody | null = null,
) {
  const oauth = new OAuth1({
    consumer: {
      key: authentication.consumerKey,
      secret: authentication.consumerSecret,
    },
    signature_method: authentication.signatureMethod,
    version: authentication.version,
    hash_function: hashFunction(authentication.signatureMethod),
    realm: authentication.realm || null,
  });
  // What's signed besides the oauth_ values: the URL's query and a form's
  // fields, every value of a name (RFC 5849 3.4.1.3). The query is read here, as
  // oauth-1.0a keeps only it where a form has the same name.
  const [address, ...query] = url.split('#')[0].split('?');
  const isForm = body?.mimeType === CONTENT_TYPE_FORM_URLENCODED;
  const signed: Record<string, string | string[]> = {};
  const sign = (name: string, value: string) => {
    signed[name] = Object.hasOwn(signed, name) ? [signed[name], value].flat() : value;
  };
  new URLSearchParams(query.join('?')).forEach((value, name) => sign(name, value));
  if (isForm) {
    // (as request-body.ts sends them)
    (body.params || []).filter(param => !param.disabled).forEach(({ name, value }) => sign(name, value || ''));
  }

  // oauth-1.0a signs these, and puts the oauth_ ones in the header
  const requestData: OAuth1.RequestOptions = {
    url: address,
    method: method,
    data: signed,
  };

  if (authentication.callback) {
    requestData.data.oauth_callback = authentication.callback;
  }

  if (authentication.nonce) {
    requestData.data.oauth_nonce = authentication.nonce;
  }

  if (authentication.timestamp) {
    requestData.data.oauth_timestamp = authentication.timestamp;
  }

  if (authentication.verifier) {
    requestData.data.oauth_verifier = authentication.verifier;
  }

  // a form's fields are signed instead: the extension allows it no hash
  if (authentication.includeBodyHash && !isForm && body?.text) {
    requestData.data.oauth_body_hash = bodyHash(authentication.signatureMethod, body.text);
  }

  let token: OAuth1.Token | undefined;

  if (authentication.tokenKey && authentication.tokenSecret) {
    token = {
      key: authentication.tokenKey,
      secret: authentication.tokenSecret,
    };
  } else if (authentication.tokenKey) {
    // @ts-expect-error -- TSCONVERSION likely needs a `secret: undefined` or the type is not actually correct.
    token = {
      key: authentication.tokenKey,
    };
  }

  if (authentication.signatureMethod === SIGNATURE_METHOD_RSA_SHA1) {
    token = {
      key: authentication.tokenKey,
      secret: authentication.privateKey,
    };

    // We override getSigningKey for RSA-SHA1 because we don't want ddo/oauth-1.0a to percentEncode the token
    oauth.getSigningKey = function(tokenSecret) {
      return tokenSecret || '';
    };
  }

  const data = oauth.authorize(requestData, token);
  return oauth.toHeader(data);
}
