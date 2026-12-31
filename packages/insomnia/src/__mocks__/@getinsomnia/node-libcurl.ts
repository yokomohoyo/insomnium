// Note: we cannot import these from `node-libcurl` like normal because they come from the native library and it's not possible to load it while testing because it was built to run with Electron.
// That applies to these Enum type imports, but also applies to the members of the class below.
import { CurlAuth } from '@getinsomnia/node-libcurl/dist/enum/CurlAuth';
import { CurlCode } from '@getinsomnia/node-libcurl/dist/enum/CurlCode';
import { CurlFeature } from '@getinsomnia/node-libcurl/dist/enum/CurlFeature';
import { CurlHttpVersion } from '@getinsomnia/node-libcurl/dist/enum/CurlHttpVersion';
import { CurlInfoDebug } from '@getinsomnia/node-libcurl/dist/enum/CurlInfoDebug';
import { CurlNetrc } from '@getinsomnia/node-libcurl/dist/enum/CurlNetrc';
import { CurlPreReqFunc } from '@getinsomnia/node-libcurl/dist/enum/CurlPreReqFunc';
import { EventEmitter } from 'events';
import fs from 'fs';

class Curl extends EventEmitter {
  _options: Record<string, any> = {};
  _meta: Record<string, any> = {};
  _features: Record<string, boolean> = {};
  // the address a host name connects to, for PREREQFUNCTION (a test sets
  // these); global, as a dynamic import gets its own copy of this module
  static get addresses(): Record<string, string> {
    // @ts-expect-error -- test-only global
    return (globalThis.mockCurlAddresses ??= {});
  }
  static set addresses(addresses: Record<string, string>) {
    // @ts-expect-error -- test-only global
    globalThis.mockCurlAddresses = addresses;
  }

  static info = {
    COOKIELIST: 'COOKIELIST',
    EFFECTIVE_URL: 'EFFECTIVE_URL',
    SIZE_DOWNLOAD: 'SIZE_DOWNLOAD',
    TOTAL_TIME: 'TOTAL_TIME',
    NAMELOOKUP_TIME: 'NAMELOOKUP_TIME',
    CONNECT_TIME: 'CONNECT_TIME',
    APPCONNECT_TIME: 'APPCONNECT_TIME',
    STARTTRANSFER_TIME: 'STARTTRANSFER_TIME',
  };

  static option = {
    ACCEPT_ENCODING: 'ACCEPT_ENCODING',
    CAINFO: 'CAINFO',
    CAINFO_BLOB: 'CAINFO_BLOB',
    COOKIEFILE: 'COOKIEFILE',
    COOKIELIST: 'COOKIELIST',
    CUSTOMREQUEST: 'CUSTOMREQUEST',
    DEBUGFUNCTION: 'DEBUGFUNCTION',
    FOLLOWLOCATION: 'FOLLOWLOCATION',
    FORBID_REUSE: 'FORBID_REUSE',
    FRESH_CONNECT: 'FRESH_CONNECT',
    HTTPAUTH: 'HTTPAUTH',
    HTTPGET: 'HTTPGET',
    HTTPHEADER: 'HTTPHEADER',
    HTTPPOST: 'HTTPPOST',
    HTTP_VERSION: 'HTTP_VERSION',
    INFILESIZE_LARGE: 'INFILESIZE_LARGE',
    KEYPASSWD: 'KEYPASSWD',
    MAXREDIRS: 'MAXREDIRS',
    NETRC: 'NETRC',
    NOBODY: 'NOBODY',
    NOPROGRESS: 'NOPROGRESS',
    NOPROXY: 'NOPROXY',
    PASSWORD: 'PASSWORD',
    POST: 'POST',
    POSTFIELDS: 'POSTFIELDS',
    PROXY: 'PROXY',
    PROXYAUTH: 'PROXYAUTH',
    READDATA: 'READDATA',
    READFUNCTION: 'READFUNCTION',
    SSLCERT: 'SSLCERT',
    SSLCERTTYPE: 'SSLCERTTYPE',
    SSLKEY: 'SSLKEY',
    SSL_VERIFYHOST: 'SSL_VERIFYHOST',
    SSL_VERIFYPEER: 'SSL_VERIFYPEER',
    TIMEOUT_MS: 'TIMEOUT_MS',
    UNIX_SOCKET_PATH: 'UNIX_SOCKET_PATH',
    PROTOCOLS_STR: 'PROTOCOLS_STR',
    REDIR_PROTOCOLS_STR: 'REDIR_PROTOCOLS_STR',
    UPLOAD: 'UPLOAD',
    URL: 'URL',
    USERAGENT: 'USERAGENT',
    USERNAME: 'USERNAME',
    VERBOSE: 'VERBOSE',
    WRITEFUNCTION: 'WRITEFUNCTION',
    XFERINFOFUNCTION: 'XFERINFOFUNCTION',
  };

  static getVersion() {
    return 'libcurl/7.54.0 LibreSSL/2.0.20 zlib/1.2.11 nghttp2/1.24.0';
  }

  enable(name: string) {
    this._features[name] = true;
  }

  setLegacyTls(enabled: boolean) {
    if (enabled) {
      this._options.LEGACY_TLS = true;
    }
    return this;
  }

  setOpt(name: string, value: any) {
    if (!name) {
      throw new Error(`Invalid option ${name} ${value}`);
    }

    if (name === Curl.option.CAINFO_BLOB) {
      // Just ignore this because it's platform-specific
      return;
    }

    if (name === Curl.option.READFUNCTION) {
      let body = '';

      // Only limiting this to prevent infinite loops
      for (let i = 0; i < 1000; i++) {
        const buffer = Buffer.alloc(23);
        const bytes = value(buffer);

        if (bytes === 0) {
          break;
        }

        body += buffer.slice(0, bytes);
      }

      this._meta[`${name}_VALUE`] = body;
    }

    if (name === Curl.option.COOKIELIST) {
      // This can be set multiple times
      this._options[name] = this._options[name] || [];

      this._options[name].push(value);
    } else if (name === Curl.option.READDATA) {
      const { size } = fs.fstatSync(value);
      const buffer = Buffer.alloc(size);
      fs.readSync(value, buffer, 0, size, 0);
      this._options[name] = buffer.toString();
    } else {
      this._options[name] = value;
    }
  }

  getInfo(name: string) {
    switch (name) {
      case Curl.info.COOKIELIST:
        return [`#HttpOnly_.insomnia.rest\tTRUE\t/url/path\tTRUE\t${Date.now() / 1000}\tfoo\tbar`];

      case Curl.info.EFFECTIVE_URL:
        // (where it ended up, when it says so: see perform)
        return decodeURIComponent(/[?&]reached=([^&]*)/.exec(String(this._options[Curl.option.URL]))?.[1] || '') || this._options[Curl.option.URL];

      case Curl.info.TOTAL_TIME:
        return 700;

      case Curl.info.NAMELOOKUP_TIME:
        return 0.01;

      case Curl.info.CONNECT_TIME:
        return 0.03;

      case Curl.info.APPCONNECT_TIME:
        return 0;

      case Curl.info.STARTTRANSFER_TIME:
        return 0.5;

      case Curl.info.SIZE_DOWNLOAD:
        return 800;

      default:
        throw new Error(`Invalid info ${name}`);
    }
  }

  perform() {
    process.nextTick(() => {
      const prereq = this._options.PREREQFUNCTION;
      if (prereq) {
        const host = new URL(String(this._options[Curl.option.URL])).hostname.replace(/^\[(.*)\]$/, '$1');
        if (prereq(Curl.addresses[host] || host, '127.0.0.1', 80, 50000) === 'Abort') {
          this.emit('error', new Error('Operation was aborted by an application callback'), 'CURLE_ABORTED_BY_CALLBACK');
          return;
        }
      }
      const data = Buffer.from(
        JSON.stringify({
          options: this._options,
          meta: this._meta,
          features: this._features,
        }),
      );
      this.emit('data', data);

      this._options.WRITEFUNCTION(data);

      // a URL with /status/<code> in it answers with that status, and with
      // ?location=<url>, sends there; ?set-cookie=<cookie> sets one,
      // ?before=<headers> comes before it, and ?reached=<url> is where it's from
      const status = /\/status\/(\d{3})\b/.exec(String(this._options[Curl.option.URL]))?.[1];
      let location: string | null = null;
      let cookies: string[] = [];
      let before = '';
      try {
        const { searchParams } = new URL(String(this._options[Curl.option.URL]));
        location = searchParams.get('location');
        cookies = searchParams.getAll('set-cookie');
        before = searchParams.get('before') || '';
      } catch {
        // no URL, or not one
      }
      process.nextTick(() => {
        this.emit(
          'end',
          'NOT_USED',
          'NOT_USED',
          before + [
            status ? `HTTP/1.1 ${status} Status ${status}` : 'HTTP/1.1 200 OK',
            `Content-Length: ${data.length}`,
            'Content-Type: application/json',
            ...(location ? [`Location: ${location}`] : []),
            ...cookies.map(cookie => `Set-Cookie: ${cookie}`),
            '',
          ].join('\n'),
        );
      });
    });
  }

  close() {}
}

/**
 * This is just to make it easier to test
 * node-libcurl Enum exports (CurlAuth, CurlCode, etc) are TypeScript enums, which are converted to an object with format:
 * ```ts
 * const myEnum = {
 *   EnumKey: 0,
 *   0: EnumKey,
 * }
 * ```
 * We only want the named members (non-number ones)
 */
const getTsEnumOnlyWithNamedMembers = (enumObj: Record<string, unknown>) => {
  let obj = {};

  for (const member in enumObj) {
    if (typeof enumObj[member] === 'number') {
      obj = { ...obj, [member]: member };
    }
  }

  return obj;
};

// WARNING: changing this to `export default` will break the mock and be incredibly hard to debug. Ask me how I know.
module.exports = {
  Curl,
  CurlAuth: getTsEnumOnlyWithNamedMembers(CurlAuth),
  CurlCode: getTsEnumOnlyWithNamedMembers(CurlCode),
  CurlInfoDebug: getTsEnumOnlyWithNamedMembers(CurlInfoDebug),
  CurlFeature: getTsEnumOnlyWithNamedMembers(CurlFeature),
  CurlNetrc: getTsEnumOnlyWithNamedMembers(CurlNetrc),
  CurlHttpVersion: getTsEnumOnlyWithNamedMembers(CurlHttpVersion),
  CurlPreReqFunc: getTsEnumOnlyWithNamedMembers(CurlPreReqFunc),
};
