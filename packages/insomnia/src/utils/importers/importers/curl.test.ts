import { describe, expect, it } from '@jest/globals';
import { quote } from 'shell-quote';

import type { ImportRequest, Parameter } from '../entities';
import { convert } from './curl';

describe('curl', () => {
  describe('cURL --data flags', () => {
    it.each([
      // -d
      { flag: '-d', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      { flag: '-d', inputs: ['value'], expected: [{ name: '', value: 'value' }] },
      { flag: '-d', inputs: ['@filename'], expected: [{ name: '', fileName: 'filename', type: 'file' }] },
      {
        flag: '-d',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        flag: '-d',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1' }, { name: 'second', value: '2' }],
      },
      { flag: '-d', inputs: ['%3D'], expected: [{ name: '', value: '=' }] },
      { flag: '--d', inputs: ['%3D=%3D'], expected: [{ name: '=', value: '=' }] },

      // --data
      { flag: '--data', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      { flag: '--data', inputs: ['value'], expected: [{ name: '', value: 'value' }] },
      { flag: '--data', inputs: ['@filename'], expected: [{ name: '', fileName: 'filename' }] },
      {
        flag: '--data',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        flag: '--data',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1' }, { name: 'second', value: '2' }],
      },
      { flag: '--data', inputs: ['%3D'], expected: [{ name: '', value: '=' }] },
      { flag: '--data', inputs: ['%3D=%3D'], expected: [{ name: '=', value: '=' }] },

      // --data-ascii
      { flag: '--data-ascii', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      { flag: '--data-ascii', inputs: ['value'], expected: [{ name: '', value: 'value' }] },
      { flag: '--data-ascii', inputs: ['@filename'], expected: [{ name: '', fileName: 'filename', type: 'file' }] },
      {
        flag: '--data-ascii',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        flag: '--data-ascii',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1' }, { name: 'second', value: '2' }],
      },

      // --data-binary
      { flag: '--data-binary', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      { flag: '--data-binary', inputs: ['value'], expected: [{ name: '', value: 'value' }] },
      { flag: '--data-binary', inputs: ['@filename'], expected: [{ name: '', fileName: 'filename', type: 'file' }] },
      {
        flag: '--data-binary',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        flag: '--data-binary',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1' }, { name: 'second', value: '2' }],
      },

      // --data-raw
      { flag: '--data-raw', inputs: ['@filename'], expected: [{ name: '', value: '@filename' }] },
      { flag: '--data-raw', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      {
        flag: '--data-raw',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        flag: '--data-raw',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1' }, { name: 'second', value: '2' }],
      },

      // --data-urlencode
      { flag: '--data-urlencode', inputs: ['key=value'], expected: [{ name: 'key', value: 'value' }] },
      {
        flag: '--data-urlencode',
        inputs: ['key@filename'],
        expected: [{ name: 'key', fileName: 'filename', type: 'file' }],
      },
      {
        flag: '--data-urlencode',
        inputs: ['first=1', 'second=2', 'third'],
        expected: [{ name: 'first', value: '1' }, {
          name: 'second',
          value: '2',
        }, { name: '', value: 'third' }],
      },
      {
        // one name and value: curl encodes the &
        flag: '--data-urlencode',
        inputs: ['first=1&second=2'],
        expected: [{ name: 'first', value: '1&second=2' }],
      },
      { flag: '--data-urlencode', inputs: ['=value'], expected: [{ name: '', value: 'value' }] },

      // --data-urlencode URI encoding
      { flag: '--data-urlencode', inputs: ['a='], expected: [{ name: 'a', value: '' }] },
      { flag: '--data-urlencode', inputs: [' '], expected: [{ name: '', value: ' ' }] },
      { flag: '--data-urlencode', inputs: ['<'], expected: [{ name: '', value: '<' }] },
      { flag: '--data-urlencode', inputs: ['>'], expected: [{ name: '', value: '>' }] },
      { flag: '--data-urlencode', inputs: ['?'], expected: [{ name: '', value: '?' }] },
      { flag: '--data-urlencode', inputs: ['['], expected: [{ name: '', value: '[' }] },
      { flag: '--data-urlencode', inputs: [']'], expected: [{ name: '', value: ']' }] },
      { flag: '--data-urlencode', inputs: ['|'], expected: [{ name: '', value: '|' }] },
      { flag: '--data-urlencode', inputs: ['^'], expected: [{ name: '', value: '^' }] },
      { flag: '--data-urlencode', inputs: ['"'], expected: [{ name: '', value: '"' }] },
      { flag: '--data-urlencode', inputs: ['='], expected: [{ name: '', value: '' }] },
      { flag: '--data-urlencode', inputs: ['%3D'], expected: [{ name: '', value: '%3D' }] },
    ])('handles %p correctly', async ({
      flag,
      inputs,
      expected,
    }: { flag: string; inputs: string[]; expected: Parameter[] }) => {
      const flaggedInputs = inputs.map(input => `${flag} ${quote([input])}`).join(' ');
      const rawData = `curl -X POST https://example.com 
      -H 'Content-Type: application/x-www-form-urlencoded'
      ${flaggedInputs}
      `;

      expect(convert(rawData)).toMatchObject([{
        body: {
          params: expected,
        },
      }]);
    });
  });

  describe('-u and --user', () => {
    const authOf = (rawData: string) => (convert(rawData) as ImportRequest[]).find(({ _type }) => _type === 'request')?.authentication;

    it.each(['-u', '--user'])('%s is basic auth', flag => {
      expect(authOf(`curl https://example.com ${flag} 'kim:pass:word'`)).toEqual({ type: 'basic', username: 'kim', password: 'pass:word' });
    });

    it('takes a user with no password', () => {
      expect(authOf('curl https://example.com -u kim')).toEqual({ type: 'basic', username: 'kim', password: '' });
    });
  });

  describe("ANSI-C quoted strings ($'...')", () => {
    const headersOf = (rawData: string) => {
      const resources = convert(rawData) as ImportRequest[];
      return resources.find(({ _type }) => _type === 'request')?.headers;
    };

    it('decodes escaped quotes without swallowing later arguments', () => {
      expect(
        headersOf("curl 'https://example.com' -H $'A: {s:\\'V\\'%2Cn}' -H 'B: keep' -H 'C: two'"),
      ).toEqual([
        { name: 'A', value: "{s:'V'%2Cn}" },
        { name: 'B', value: 'keep' },
        { name: 'C', value: 'two' },
      ]);
    });

    it('decodes control-character, hex, unicode and octal escapes', () => {
      expect(
        headersOf("curl 'https://example.com' -H $'T: a\\tb' -H $'X: \\x41' -H $'U: \\u0042' -H $'O: \\101'"),
      ).toEqual([
        { name: 'T', value: 'a\tb' },
        { name: 'X', value: 'A' },
        { name: 'U', value: 'B' },
        { name: 'O', value: 'A' },
      ]);
    });

    it('leaves ordinary quoted strings untouched', () => {
      expect(headersOf("curl 'https://example.com' -H 'A: plain' -H 'B: two'")).toEqual([
        { name: 'A', value: 'plain' },
        { name: 'B', value: 'two' },
      ]);
    });
  });

  const importOne = (rawData: string) => (convert(rawData) as ImportRequest[])[0];

  describe('a body', () => {
    const JSON_TYPE = "-H 'Content-Type: application/json'";

    it.each([
      '{"email":"a@b.com"}',
      '{"q":"a=b=c&d=1","next":"https://x.example.com/?a=1&b=2"}',
      '-5',
    ])('that is not a form is kept as it was given: %s', data => {
      for (const flag of ['-d', '--data-raw', '--data-binary']) {
        expect(importOne(`curl https://example.com ${JSON_TYPE} ${flag} '${data}'`)).toMatchObject({ method: 'POST', body: { mimeType: 'application/json', text: data } });
      }
    });

    it.each([
      ['token=abc==', [{ name: 'token', value: 'abc==' }]],
      ['email=a@b.com&x=', [{ name: 'email', value: 'a@b.com' }, { name: 'x', value: '' }]],
      ['discount=100%', [{ name: 'discount', value: '100%' }]],
      ['name=Ann+Lee%2B', [{ name: 'name', value: 'Ann Lee+' }]],
    ])('that is a form, said to be or not, keeps its values: %s', (data, params) => {
      for (const header of ['', "-H 'Content-Type: application/x-www-form-urlencoded'"]) {
        const request = importOne(`curl https://example.com ${header} -d '${data}'`);
        expect(request.body).toEqual({ mimeType: 'application/x-www-form-urlencoded', params });
        expect(request.headers).toEqual([{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }]);
      }
    });

    it('comes from a file, or from --json', () => {
      expect(importOne(`curl https://example.com ${JSON_TYPE} -d @body.json`).body).toEqual({ mimeType: 'application/json', fileName: 'body.json' });
      expect(importOne('curl https://example.com --json \'{"a":1}\'')).toMatchObject({
        method: 'POST',
        body: { mimeType: 'application/json', text: '{"a":1}' },
        headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Accept', value: 'application/json' }],
      });
    });

    it('of multipart fields keeps their values, and takes one without', () => {
      expect(importOne("curl https://example.com -F 'a=b=c' -F empty -F 'pic=@me.png;type=image/png'").body).toMatchObject({
        params: [{ name: 'a', value: 'b=c' }, { name: 'empty', value: '' }, { name: 'pic', fileName: 'me.png', type: 'file' }],
      });
    });
  });

  describe('options', () => {
    it.each([
      ['curl -XPOST https://example.com', 'POST'],
      ['curl -sSXPUT https://example.com', 'PUT'],
      ['curl --request=PATCH https://example.com', 'PATCH'],
      ['curl -I https://example.com', 'HEAD'],
      ['curl -G https://example.com -d a=1', 'GET'],
    ])('%s is a %s', (command, method) => {
      expect(importOne(command)).toMatchObject({ method, url: 'https://example.com' });
    });

    it.each(['-o out.json', '-sSLo out.json', '--max-time 10', '-m10', '-w "%{http_code}"', '--retry 3 -k --compressed', '-#', '-x http://proxy:3128'])("%s doesn't take the URL's place", options => {
      expect(importOne(`curl ${options} https://example.com/a`).url).toBe('https://example.com/a');
    });

    it('-A and -e are headers', () => {
      expect(importOne("curl -A 'my agent' -e https://from.example.com https://example.com").headers)
        .toEqual([{ name: 'User-Agent', value: 'my agent' }, { name: 'Referer', value: 'https://from.example.com' }]);
    });
  });

  describe('what -u is for', () => {
    const authOf = (options: string) => importOne(`curl ${options} https://example.com`).authentication;
    const user = "-u 'kim:pa:ss'";

    it.each([
      ['--digest', 'digest'], ['--ntlm', 'ntlm'], ['--basic', 'basic'],
      // the last says, but for one that was taken back
      ['--digest --basic', 'basic'], ['--basic --ntlm', 'ntlm'], ['--digest --no-digest', 'basic'],
    ])('%s is %s auth', (flags, type) => {
      expect(authOf(`${flags} ${user}`)).toEqual({ type, username: 'kim', password: 'pa:ss' });
    });

    it('--aws-sigv4 is AWS auth, in its region and service if it says them', () => {
      const keys = { type: 'iam', accessKeyId: 'kim', secretAccessKey: 'pa:ss', sessionToken: '' };
      expect(authOf(`--aws-sigv4 aws:amz:us-east-1:s3 ${user}`)).toEqual({ ...keys, region: 'us-east-1', service: 's3' });
      expect(authOf(`${user} --aws-sigv4 aws:amz`)).toEqual({ ...keys, region: '', service: '' });
    });

    it.each(['--negotiate', '--anyauth', '--ntlm-wb', '--basic --negotiate'])('%s keeps it, but off', flags => {
      expect(authOf(`${flags} ${user}`)).toEqual({ type: 'basic', username: 'kim', password: 'pa:ss', disabled: true });
    });

    it('is the last one given, and --oauth2-bearer a token', () => {
      expect(authOf('-u a:1 --user b:2')).toMatchObject({ username: 'b', password: '2' });
      expect(authOf('--oauth2-bearer abc')).toEqual({ type: 'bearer', token: 'abc' });
      expect(authOf('--negotiate -u :')).toEqual({});
    });
  });

  it('-T sends a file, with its name on a URL that ends with a folder', () => {
    expect(importOne('curl -T "a/my file.txt" https://example.com/b/c')).toMatchObject({ method: 'PUT', url: 'https://example.com/b/c', body: { fileName: 'a/my file.txt' } });
    expect(importOne('curl --upload-file "a/my file.txt" https://example.com/b/').url).toBe('https://example.com/b/my%20file.txt');
    expect(importOne('curl -T a.txt https://example.com').url).toBe('https://example.com/a.txt');
    expect(importOne('curl -X POST -T - https://example.com/b/')).toMatchObject({ method: 'POST', url: 'https://example.com/b/', body: {} });
  });

  it('--form-string is a field as it is, and -F one without its type', () => {
    expect(importOne("curl https://example.com -F 'meta={\"a\":1};type=application/json' --form-string 'b=@c;type=d' -F 'e=f;g'")).toMatchObject({
      method: 'POST',
      body: { mimeType: 'multipart/form-data', params: [
        { name: 'meta', value: '{"a":1}', multiline: 'application/json' }, { name: 'b', value: '@c;type=d', type: 'text' }, { name: 'e', value: 'f;g' },
      ] },
    });
  });

  it('--url-query is a parameter, whatever is sent', () => {
    expect(importOne("curl 'https://example.com/a?x=1' --url-query 'q=a b&c' --url-query '+r=%20' -d y=2")).toMatchObject({
      method: 'POST', url: 'https://example.com/a',
      parameters: [{ name: 'x', value: '1' }, { name: 'q', value: 'a b&c' }, { name: 'r', value: ' ' }],
      body: { params: [{ name: 'y', value: '2' }] },
    });
  });

  it('-b is cookies, not the file they are in', () => {
    expect(importOne('curl https://example.com -b cookies.txt').headers).toEqual([]);
    expect(importOne("curl https://example.com -b cookies.txt -b 'a=1; b=2'").headers).toEqual([{ name: 'Cookie', value: 'a=1; b=2' }]);
  });

  it('--next is another request, and so is another URL', () => {
    const requests = (command: string) => (convert(command) as ImportRequest[]).map(({ _id, method, url, body }) => [_id, method, url, (body as any).params?.[0].name]);
    expect(requests('curl https://a.test --next -d b=1 https://b.test/b -: https://c.test')).toEqual([
      ['__REQ_1__', 'GET', 'https://a.test', undefined], ['__REQ_2__', 'POST', 'https://b.test/b', 'b'], ['__REQ_3__', 'GET', 'https://c.test', undefined],
    ]);
    expect(requests('curl -d a=1 https://a.test b.test/b --url https://c.test')).toEqual([
      ['__REQ_1__', 'POST', 'https://a.test', 'a'], ['__REQ_2__', 'POST', 'http://b.test/b', 'a'], ['__REQ_3__', 'POST', 'https://c.test', 'a'],
    ]);
    // not a stray word, or a value that reads like the option
    expect(requests('curl ^ https://a.test ^ -H Accept: application/json')).toHaveLength(1);
    expect(requests('curl https://a.test -A --next')).toHaveLength(1);
  });

  it('has a tag as text, and a variable live', () => {
    const request = importOne('curl "https://example.com/{{ id }}/{% now %}?q={% now %}" -H "X: {{ x }}" -H \'Content-Type: text/plain\' -d "{% file \'/a\' %}{{ y }}"');
    expect(request).toMatchObject({
      url: 'https://example.com/{{ id }}/{\u2063% now %}', parameters: [{ name: 'q', value: '{\u2063% now %}' }],
      headers: [{ name: 'X', value: '{{ x }}' }, {}], body: { text: "{\u2063% file '/a' %}{{ y }}" },
    });
  });

  it('is read at once with a long run of blank lines', () => {
    const blank = '\n'.repeat(60_000);
    const began = Date.now();
    expect(convert(`curl https://a.test${blank}-# -A x${blank}$ curl https://b.test${blank}`)).toMatchObject([{ url: 'https://a.test' }, { url: 'https://b.test' }]);
    expect(Date.now() - began).toBeLessThan(1000);
  });

  it.each([
    ['example.com/a?b=1', 'http://example.com/a'],
    ['localhost:3000/a', 'http://localhost:3000/a'],
    ['https://example.com/a/', 'https://example.com/a/'],
    ["'{{ base }}/a'", '{{ base }}/a'],
  ])('takes the URL %s', (url, expected) => {
    expect(importOne(`curl ${url}`).url).toBe(expected);
  });
});
