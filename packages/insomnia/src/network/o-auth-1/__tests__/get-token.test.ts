import crypto from 'node:crypto';

import { describe, expect, it } from '@jest/globals';

import getToken from '../get-token';

// the signed request Twitter's OAuth 1.0a docs work through, a form's field and a query together
const example = {
  consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
  consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
  tokenKey: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
  tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
  nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
  timestamp: '1318622958',
  signatureMethod: 'HMAC-SHA1',
  version: '1.0',
};
const FORM = 'application/x-www-form-urlencoded';
const field = (header: string, name: string) => decodeURIComponent(new RegExp(`${name}="([^"]*)"`).exec(header)?.[1] ?? 'none');
const headerFor = async (patch: object, body: object | null, url = 'https://api.example.com/items', method = 'POST') =>
  (await getToken(url, method, { ...example, ...patch } as any, body as any)).Authorization;

describe('OAuth 1 signatures', () => {
  it("signs a form's fields with the query, as in Twitter's worked example", async () => {
    const header = await headerFor({}, {
      mimeType: FORM,
      params: [{ name: 'status', value: 'Hello Ladies + Gentlemen, a signed OAuth request!' }, { name: 'off', value: 'x', disabled: true }],
    }, 'https://api.twitter.com/1/statuses/update.json?include_entities=true');
    expect(field(header, 'oauth_signature')).toBe('tnnArxj06cWHq44gCs1OSKk/jLY=');
    expect(header).not.toContain('status=');
  });

  it('signs every value of a repeated name, from the form and the query', async () => {
    const header = await headerFor({}, { mimeType: FORM, params: [{ name: 'a', value: '3' }, { name: 'a', value: '1' }] }, 'https://api.example.com/items?a=2&q=x%3Dy');
    const enc = encodeURIComponent;
    const params = `a=1&a=2&a=3&oauth_consumer_key=${example.consumerKey}&oauth_nonce=${example.nonce}&oauth_signature_method=HMAC-SHA1&oauth_timestamp=${example.timestamp}&oauth_token=${example.tokenKey}&oauth_version=1.0&q=x%3Dy`;
    const expected = crypto.createHmac('sha1', `${example.consumerSecret}&${example.tokenSecret}`).update(`POST&${enc('https://api.example.com/items')}&${enc(params)}`).digest('base64');
    expect(field(header, 'oauth_signature')).toBe(expected);
  });

  it("hashes a body that isn't a form, and keeps the nonce, timestamp, callback and verifier given", async () => {
    const text = '{"a":1}';
    const patch = { includeBodyHash: true, callback: 'https://app.example.com/cb', verifier: 'v1' };
    const header = await headerFor(patch, { mimeType: 'application/json', text });
    expect(field(header, 'oauth_body_hash')).toBe(crypto.createHash('sha1').update(text).digest('base64'));
    expect(field(header, 'oauth_nonce')).toBe(example.nonce);
    expect(field(header, 'oauth_timestamp')).toBe(example.timestamp);
    expect(field(header, 'oauth_callback')).toBe(patch.callback);
    expect(field(header, 'oauth_verifier')).toBe('v1');
    expect(field(await headerFor({ ...patch, signatureMethod: 'HMAC-SHA256' }, { mimeType: 'application/json', text }), 'oauth_body_hash')).toBe(crypto.createHash('sha256').update(text).digest('base64'));
    expect(await headerFor(patch, { mimeType: FORM, params: [{ name: 'a', value: '1' }] })).not.toContain('oauth_body_hash');
  });

  it('gives the secrets themselves as a PLAINTEXT signature', async () => {
    const header = await headerFor({ signatureMethod: 'PLAINTEXT', consumerSecret: 'c', tokenSecret: 't' }, null);
    expect(field(header, 'oauth_signature')).toBe('c&t');
  });
});
