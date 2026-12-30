import { describe, expect, it } from '@jest/globals';

import { checkTestHosts, isTestHostListed, normalizeTestHost, testHostOf } from '../test-hosts';

describe('test hosts', () => {
  it.each([
    [' API.Example.com ', 'api.example.com'],
    ['api.example.com.', 'api.example.com'],
    ['api.example.com:8443', 'api.example.com:8443'],
    ['*.Example.com', '*.example.com'],
    ['*.example.com:81', '*.example.com:81'],
    ['localhost', 'localhost'],
    ['127.0.0.1:4010', '127.0.0.1:4010'],
    ['::1', '[::1]'],
    ['[::1]:80', '[::1]:80'],
  ])('keeps %s as %s', (entry, kept) => {
    expect(normalizeTestHost(entry)).toBe(kept);
  });

  it.each(['', ' ', '*', '*.', '*.com', '*.*.com', 'a.*.com', '*example.com', '*.1.2.3.4', 'http://example.com', 'example.com/path', 'a b', 'user@example.com', 'example.com:0', 'example.com:99999', 'example.com:', '{{ host }}', null, 5])('takes no %s', entry => {
    expect(normalizeTestHost(entry)).toBeNull();
  });

  it.each([
    ['https://api.example.com/x', ['api.example.com'], true],
    ['https://API.example.com.:443/x', ['api.example.com'], true],
    // without a port, an entry is for the scheme's own
    ['http://api.example.com:80/', ['api.example.com'], true],
    ['https://api.example.com:8443/', ['api.example.com'], false],
    ['https://api.example.com:8443/', ['api.example.com:8443'], true],
    ['https://api.example.com/', ['api.example.com:443'], true],
    ['http://api.example.com/', ['api.example.com:443'], false],
    ['https://a.b.example.com/', ['*.example.com'], true],
    ['https://example.com/', ['*.example.com'], false],
    ['https://evil-example.com/', ['*.example.com', 'example.com'], false],
    ['https://example.com.evil.test/', ['example.com'], false],
    ['https://example.com@evil.test/', ['example.com'], false],
    ['http://[::1]:3000/', ['[::1]:3000'], true],
    ['http://[::ffff:127.0.0.1]/', ['127.0.0.1'], true],
    ['https://anything.test/', ['*'], false],
    ['ftp://example.com/', ['example.com'], false],
    ['unix:/var/run/x.sock', ['example.com'], false],
    ['not a url', ['example.com'], false],
    // read in more ways than one
    ['https://example.com\\@evil.test/', ['example.com', 'evil.test'], false],
    ['https://a@example.com@evil.test/', ['example.com', 'evil.test'], false],
    ['https:example.com/', ['example.com'], false],
    ['https:///example.com/', ['example.com'], false],
    ['https://example%2ecom/', ['example.com'], false],
    ['https://exam\tple.com/', ['example.com'], false],
    ['https://\u00fc.example.com/', ['*.example.com'], false],
    ['https://user:p%40ss@example.com/a\\@b', ['example.com'], true],
    ['https://example.com/', [], false],
    // these by name only
    ['http://metadata.google.internal/', ['*.google.internal'], false],
    ['http://metadata.google.internal/', ['metadata.google.internal'], true],
    ['http://169.254.169.254/', ['169.254.169.254'], true],
  ])('%s with %j listed: %s', (url, listed, covered) => {
    expect(isTestHostListed(url, listed)).toBe(covered);
  });

  it("names a URL's host as it's listed", () => {
    expect(testHostOf('https://API.example.com:443/x')).toBe('api.example.com');
    expect(testHostOf('http://[::1]:3000/')).toBe('[::1]:3000');
    expect(testHostOf('nothing')).toBeNull();
  });

  it('refuses without the rest of the URL in the message', () => {
    expect(() => checkTestHosts(['a.test'])('https://b.test/x?token=s3cret')).toThrow(/^Not sent: b\.test isn't one of the hosts this may test$/);
    expect(() => checkTestHosts(['a.test'])('unix:/s')).toThrow(/Not sent/);
    expect(() => checkTestHosts(['a.test'])('https://a.test/x')).not.toThrow();
  });
});
