// What's sent to see whether an API checks a JSON Web Token's claims, and not
// only its signature: the request's own token with one claim changed, signed
// with the key the user pastes for the run. network/token-checks.ts sends them.
import crypto from 'node:crypto';

import { JWS_KEY_ALGORITHMS, JWS_SECRET_ALGORITHMS } from '../network/jws';
import type { AuditFinding } from './response-audit';

// A key as it was pasted. In memory for one run: never stored, logged or put
// in an error or a result
export type TokenKey =
  | { kind: 'private' | 'public'; key: crypto.KeyObject }
  // (what's written may be the secret itself or its base64)
  | { kind: 'secret'; forms: Buffer[] };

// (said in our own words: a library's error may quote what it was given)
const UNREADABLE = "This key can't be read. Paste a private key, a public key or a certificate as PEM or JWK, or the secret as it is. A private key with a passphrase has to be pasted without it.";

const isBase64 = (text: string) => text.length > 1 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(text);

const quietly = <T>(make: () => T): T => {
  try {
    return make();
  } catch {
    throw new Error(UNREADABLE);
  }
};

export const readTokenKey = (text: string): TokenKey => {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Paste the key first.');
  }
  if (/-----BEGIN /.test(trimmed)) {
    // (as it's written in a JSON file or an environment variable)
    const pem = trimmed.replace(/\\r?\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\r/g, '');
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem)
      ? { kind: 'private', key: quietly(() => crypto.createPrivateKey(pem)) }
      : { kind: 'public', key: quietly(() => crypto.createPublicKey(pem)) };
  }
  if (trimmed.startsWith('{')) {
    let jwk: crypto.JsonWebKey | null = null;
    try {
      jwk = JSON.parse(trimmed);
    } catch {
      // a secret may start with a brace
    }
    if (jwk?.kty === 'oct' && typeof jwk.k === 'string') {
      return { kind: 'secret', forms: [Buffer.from(jwk.k, 'base64url')] };
    }
    if (jwk?.kty) {
      const key = jwk;
      return typeof jwk.d === 'string'
        ? { kind: 'private', key: quietly(() => crypto.createPrivateKey({ key, format: 'jwk' })) }
        : { kind: 'public', key: quietly(() => crypto.createPublicKey({ key, format: 'jwk' })) };
    }
  }
  return { kind: 'secret', forms: [Buffer.from(text), Buffer.from(trimmed), ...(isBase64(trimmed) ? [Buffer.from(trimmed, 'base64')] : [])] };
};

const CURVES: Record<string, string> = { ES256: 'prime256v1', ES384: 'secp384r1', ES512: 'secp521r1' };

const fitsAlgorithm = (key: crypto.KeyObject, algorithm: string) => algorithm.startsWith('ES')
  ? key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === CURVES[algorithm]
  : key.asymmetricKeyType === 'rsa' || (algorithm.startsWith('PS') && key.asymmetricKeyType === 'rsa-pss');

const verifies = (token: string, algorithm: string, key: crypto.KeyObject | Buffer) => {
  const [head, payload, signature] = token.split('.');
  const input = Buffer.from(`${head}.${payload}`);
  const signed = Buffer.from(signature, 'base64url');
  const hash = `sha${algorithm.slice(2)}`;
  try {
    if (Buffer.isBuffer(key)) {
      const expected = crypto.createHmac(hash, key).update(input).digest();
      return expected.length === signed.length && crypto.timingSafeEqual(expected, signed);
    }
    return crypto.verify(hash, input, algorithm.startsWith('ES') ? { key, dsaEncoding: 'ieee-p1363' }
      : algorithm.startsWith('PS') ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING } : key, signed);
  } catch {
    return false;
  }
};

export interface MatchedKey {
  // to sign the changed tokens with; a public key can't
  signWith?: crypto.KeyObject | Buffer;
  // what the server verifies with, for one that isn't a shared secret
  publicKey?: crypto.KeyObject;
}

/** The key as this token's, or an error: one that didn't sign it would have every token refused, and that would pass for care. */
export const matchKey = (token: string, algorithm: string, key: TokenKey): MatchedKey => {
  const wrong = new Error("This isn't the key that signed the request's token.");
  if (JWS_SECRET_ALGORITHMS.includes(algorithm)) {
    if (key.kind !== 'secret') {
      throw new Error(`The request's token is signed with ${algorithm}, which takes a shared secret rather than a key pair. Paste the secret.`);
    }
    const signWith = key.forms.find(form => verifies(token, algorithm, form));
    if (!signWith) {
      throw wrong;
    }
    return { signWith };
  }
  if (!JWS_KEY_ALGORITHMS.includes(algorithm)) {
    throw new Error("The request's token is signed in a way this check doesn't know. It knows HS, RS, PS and ES, with 256, 384 or 512.");
  }
  if (key.kind === 'secret') {
    throw new Error(`The request's token is signed with ${algorithm}, which takes a key pair rather than a secret. Paste the private key, or the public one.`);
  }
  const publicKey = key.kind === 'private' ? crypto.createPublicKey(key.key) : key.key;
  if (!fitsAlgorithm(publicKey, algorithm) || !verifies(token, algorithm, publicKey)) {
    throw wrong;
  }
  return { publicKey, ...(key.kind === 'private' ? { signWith: key.key } : {}) };
};

type Claims = Record<string, unknown>;

export interface ClaimCheck {
  id: string;
  title: string;
  // the token's claims with one changed, or why there's nothing to change
  change: (claims: Claims, now: { server: number; here: number }) => Claims | string;
  finding: Pick<AuditFinding, 'severity' | 'title' | 'detail'>;
}

// further off than any server allows for clocks that differ (a few minutes)
const LEEWAY_SECONDS = 60 * 60;
// an audience and an issuer that nobody's API has
const NOBODY = 'https://insomnium-security-test.example';

// (some write their times in milliseconds)
const inUnitOf = (seconds: number, like: unknown) => typeof like === 'number' && like > 1e11 ? Math.floor(seconds * 1000) : Math.floor(seconds);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export const CLAIM_CHECKS: ClaimCheck[] = [
  {
    id: 'token-expired',
    title: 'With an expired token',
    // (only its expiry: a server may refuse a token by its age instead, and
    // that would hide that the expiry isn't looked at)
    change: (claims, { server, here }) => claims.exp === undefined ? "The token has no expiry (exp), so there's none to check."
      : isTime(claims.exp) ? { ...claims, exp: inUnitOf(Math.min(server, here) - LEEWAY_SECONDS, claims.exp) } : "The token's expiry (exp) isn't a number.",
    finding: {
      severity: 'high',
      title: 'It accepts an expired token',
      detail: "A token that expired an hour ago is still taken, so one that leaks works for good. Check the exp claim on every request, with a few minutes' leeway at most.",
    },
  },
  {
    id: 'token-not-yet',
    title: "With a token that isn't valid yet",
    change: (claims, { server, here }) => claims.nbf === undefined || isTime(claims.nbf)
      ? { ...claims, nbf: inUnitOf(Math.max(server, here) + LEEWAY_SECONDS, claims.nbf ?? claims.exp ?? claims.iat) } : "The token's start (nbf) isn't a number.",
    finding: {
      severity: 'low',
      title: "It accepts a token that isn't valid yet",
      detail: 'A token whose nbf claim is an hour from now is taken already. Check nbf where it is given, as the token standard asks.',
    },
  },
  {
    id: 'token-audience',
    title: 'With a token for another audience',
    change: claims => claims.aud === undefined ? "The token doesn't say who it's for (aud), so there's nothing to check."
      : { ...claims, aud: Array.isArray(claims.aud) ? [NOBODY] : NOBODY },
    finding: {
      severity: 'medium',
      title: 'It accepts a token made for another API',
      detail: "The token's aud claim names another API, and it is taken all the same. Whoever gets a token for one service that the same issuer serves can use it here. Accept only tokens whose aud is this API.",
    },
  },
  {
    id: 'token-issuer',
    title: 'With a token from another issuer',
    change: claims => claims.iss === undefined ? "The token doesn't say who made it (iss), so there's nothing to check."
      : typeof claims.iss === 'string' ? { ...claims, iss: NOBODY } : "The token's issuer (iss) isn't a text.",
    finding: {
      severity: 'medium',
      title: 'It accepts a token from another issuer',
      detail: "The token's iss claim names an issuer that isn't yours, and it is taken all the same. Where a key is shared by several issuers, one's tokens work as another's. Accept only the issuers you trust, each with its own keys.",
    },
  },
];

/** The public key as text in each form that a server may hold it, as an HMAC secret it wasn't meant to be. */
export const publicKeySecrets = (publicKey: crypto.KeyObject): { name: string; secret: Buffer }[] =>
  (['spki', ...(publicKey.asymmetricKeyType === 'rsa' ? ['pkcs1'] : [])] as ('spki' | 'pkcs1')[]).flatMap(type => {
    const pem = String(publicKey.export({ type, format: 'pem' } as crypto.KeyExportOptions<'pem'>));
    const name = type === 'spki' ? 'PUBLIC KEY' : 'RSA PUBLIC KEY';
    return [{ name, secret: Buffer.from(pem) }, { name: `${name} without its last line break`, secret: Buffer.from(pem.trimEnd()) }];
  });
