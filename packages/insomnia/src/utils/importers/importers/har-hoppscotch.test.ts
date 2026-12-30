import { describe, expect, it } from '@jest/globals';

import type { ImportRequest } from '../entities';
import { convert as har } from './har';
import { convert as hoppscotch } from './hoppscotch-2';

describe('a HAR file from a browser', () => {
  const importOne = (request: object) => (har(JSON.stringify({ log: { entries: [{ request }] } })) as ImportRequest[])[0];

  it('has its query, its cookies and its headers once', () => {
    expect(importOne({
      method: 'GET',
      url: 'https://example.com/a?q=a%20b&next=%2Fx',
      queryString: [{ name: 'q', value: 'a%20b' }, { name: 'next', value: '%2Fx' }],
      headers: [{ name: ':authority', value: 'example.com' }, { name: 'Content-Length', value: '12' }, { name: 'cookie', value: 'a=1; b=2' }],
      cookies: [{ name: 'a', value: '1' }, { name: 'b', value: '2' }, { name: 'c', value: '3' }],
    })).toMatchObject({
      url: 'https://example.com/a',
      parameters: [{ name: 'q', value: 'a b' }, { name: 'next', value: '/x' }],
      headers: [{ name: 'cookie', value: 'a=1; b=2; c=3' }],
    });
  });

  it('has a form given only as text as its params', () => {
    expect(importOne({ method: 'POST', url: 'https://example.com', postData: { mimeType: 'application/x-www-form-urlencoded; charset=UTF-8', text: 'user=kim&x=1' } }).body)
      .toEqual({ mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'user', value: 'kim' }, { name: 'x', value: '1' }] });
  });
});

it("has a form's values once decoded, when its params are written still encoded", () => {
  const postData = { mimeType: 'application/x-www-form-urlencoded', text: 'email=a%40b.com&pw=p%26q%2Br', params: [{ name: 'email', value: 'a%40b.com' }, { name: 'pw', value: 'p%26q%2Br' }] };
  expect(har(JSON.stringify({ log: { entries: [{ request: { method: 'POST', url: 'https://example.com', postData } }] } }))).toMatchObject([
    { body: { params: [{ name: 'email', value: 'a@b.com' }, { name: 'pw', value: 'p&q+r' }] } },
  ]);
});

describe('a Hoppscotch collection', () => {
  const importOne = (fields: object) => (hoppscotch(JSON.stringify({
    v: 2, name: 'Shop', headers: [], auth: { authType: 'none', authActive: true }, folders: [],
    requests: [{ v: 1, name: 'Upload', method: 'POST', endpoint: '<<base>>/a', headers: [], params: [], auth: { authType: 'none' }, body: { contentType: null, body: null }, ...fields }],
  })) as ImportRequest[])[1];

  it('keeps multipart fields', () => {
    expect(importOne({ body: { contentType: 'multipart/form-data', body: [{ key: 'name', value: '<<who>>', active: true, isFile: false }, { key: 'pic', value: [], active: false, isFile: true }] } }).body).toEqual({
      mimeType: 'multipart/form-data',
      params: [{ name: 'name', value: '{{ _.who }}', disabled: false }, { name: 'pic', type: 'file', fileName: '', disabled: true }],
    });
  });

  it('keeps form fields whatever their names, and variables too', () => {
    const { url, body } = importOne({ endpoint: '<<base-url>>/a', body: { contentType: 'application/x-www-form-urlencoded', body: 'grant_type: password\nclient-id: abc\nuser[name]: bob\nat: 10:30\nempty: \n#off: 1\n\n' } });
    expect(url).toBe("{{ _['base-url'] }}/a");
    expect((body as any).params).toEqual([
      { name: 'grant_type', value: 'password' }, { name: 'client-id', value: 'abc' }, { name: 'user[name]', value: 'bob' }, { name: 'at', value: '10:30' }, { name: 'empty', value: '' },
    ]);
  });

  it('reads a form with a long run of spaces at once, without those around a value', () => {
    const spaces = ' '.repeat(100_000);
    const began = Date.now();
    const { body } = importOne({ body: { contentType: 'application/x-www-form-urlencoded', body: `a${spaces}b\n "c"${spaces}: "d${spaces}e" \r\nf: ${spaces}g` } });
    expect((body as any).params).toEqual([{ name: 'c', value: `d${spaces}e` }, { name: 'f', value: 'g' }]);
    expect(Date.now() - began).toBeLessThan(1000);
  });

  it('has a tag as text, and its variables live', () => {
    const { url, headers } = importOne({ endpoint: "<<base>>/{% file '/a' %}", headers: [{ key: 'X', value: '{{ a }}{% now %}', active: true }] });
    expect(url).toMatch(/^{{ _\.base }}\/{\u2063% file/);
    expect(headers?.[0].value).toMatch(/^{{ a }}{\u2063% now/);
  });

  it("reads the variables in an API key's name and value", () => {
    expect(importOne({ auth: { authType: 'api-key', key: '<<k>>', value: '<<v>>', addTo: 'Headers' } }).authentication)
      .toEqual({ type: 'apikey', key: '{{ _.k }}', value: '{{ _.v }}', addTo: 'header' });
  });
});

it('imports the rest of a HAR file that has an entry without a request', () => {
  const entries = [{ comment: 'x' }, null, { request: { method: 'GET', url: 'https://example.com/a' } }];
  expect(har(JSON.stringify({ log: { entries } }))).toMatchObject([{ url: 'https://example.com/a' }]);
});
