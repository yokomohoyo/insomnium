import { type ControlOperator, type GlobPattern, parse, type ParseEntry } from 'shell-quote';
import { URL } from 'url';
import { v4 as uuidv4 } from 'uuid';

import type { Authentication, Converter, ImportRequest, Parameter, PostData } from '../entities';
import { type LeaveOut, reporter } from '../left-out';
import { withTagsAsText } from '../utils';

export const id = 'curl';
export const name = 'cURL';
export const description = 'cURL command line tool';

let requestCount = 1;

// curl's options that take a value, so that the value isn't taken for the URL.
// The rest are flags. (https://curl.se/docs/manpage.html)
const SHORT_WITH_VALUE = new Set('AbCdDeEFHKmoPQrtTuUwxXyYz');
const LONG_WITH_VALUE = new Set([
  'abstract-unix-socket', 'alt-svc', 'aws-sigv4', 'cacert', 'capath', 'cert', 'cert-type', 'ciphers', 'config', 'connect-timeout', 'connect-to',
  'continue-at', 'cookie', 'cookie-jar', 'create-file-mode', 'crlfile', 'curves', 'data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode',
  'delegation', 'dns-interface', 'dns-ipv4-addr', 'dns-ipv6-addr', 'dns-servers', 'doh-url', 'dump-header', 'ech', 'egd-file', 'engine', 'etag-compare',
  'etag-save', 'expect100-timeout', 'form', 'form-string', 'ftp-account', 'ftp-alternative-to-user', 'ftp-method', 'ftp-port', 'ftp-ssl-ccc-mode',
  'happy-eyeballs-timeout-ms', 'haproxy-clientip', 'header', 'hostpubmd5', 'hostpubsha256', 'hsts', 'interface', 'ip-tos', 'ipfs-gateway', 'json',
  'keepalive-cnt', 'keepalive-time', 'key', 'key-type', 'krb', 'libcurl', 'limit-rate', 'local-port', 'login-options', 'mail-auth', 'mail-from',
  'mail-rcpt', 'max-filesize', 'max-redirs', 'max-time', 'netrc-file', 'noproxy', 'oauth2-bearer', 'output', 'output-dir', 'parallel-max', 'pass',
  'pinnedpubkey', 'preproxy', 'proto', 'proto-default', 'proto-redir', 'proxy', 'proxy-cacert', 'proxy-capath', 'proxy-cert', 'proxy-cert-type',
  'proxy-ciphers', 'proxy-crlfile', 'proxy-header', 'proxy-key', 'proxy-key-type', 'proxy-pass', 'proxy-pinnedpubkey', 'proxy-service-name',
  'proxy-tls13-ciphers', 'proxy-tlsauthtype', 'proxy-tlspassword', 'proxy-tlsuser', 'proxy-user', 'proxy1.0', 'pubkey', 'quote', 'random-file',
  'range', 'rate', 'referer', 'request', 'request-target', 'resolve', 'retry', 'retry-delay', 'retry-max-time', 'sasl-authzid', 'service-name',
  'socks4', 'socks4a', 'socks5', 'socks5-gssapi-service', 'socks5-hostname', 'speed-limit', 'speed-time', 'stderr', 'telnet-option', 'tftp-blksize',
  'time-cond', 'tls-max', 'tls13-ciphers', 'tlsauthtype', 'tlspassword', 'tlsuser', 'trace', 'trace-ascii', 'trace-config', 'unix-socket',
  'upload-file', 'url', 'url-query', 'user', 'user-agent', 'variable', 'vlan-priority', 'write-out',
]);

const FORM_URLENCODED = 'application/x-www-form-urlencoded';

type Pair = string | boolean;

interface PairsByName {
  [name: string]: Pair[];
}

// the options for one request, or for one to each of several URLs
interface Options {
  // the last of an option that has one value is the one that counts
  pairsByName: PairsByName;
  urls: string[];
  // every -d, --data… and --json, in the order given: curl joins them in it
  dataArguments: DataArgument[];
  // -F and --form-string too
  formArguments: DataArgument[];
  // --basic, --digest…: which of them -u is for
  authFlags: string[];
}

const noOptions = (): Options => ({ pairsByName: {}, urls: [], dataArguments: [], formArguments: [], authFlags: [] });

// An option is kept by its long name, for those that are read by it
const LONG_NAMES: Record<string, string> = { A: 'user-agent', e: 'referer', F: 'form', G: 'get', I: 'head', T: 'upload-file', u: 'user', x: 'proxy', X: 'request' };

const AUTH_FLAGS = ['basic', 'digest', 'ntlm', 'ntlm-wb', 'negotiate', 'anyauth', 'aws-sigv4', 'oauth2-bearer'];

// Options a request may not work without, which the import leaves out, and what
// to do instead. Those that only change what curl prints or how it waits aren't.
const LEFT_OUT_OPTIONS: Record<string, string> = {
  insecure: 'Turn off certificate checks on the request, or in Preferences',
  cert: "Add it to the collection's certificates",
  key: "Add it to the collection's certificates",
  cacert: "Add it to the collection's certificates",
  capath: "Add it to the collection's certificates",
  proxy: 'Set it in Preferences',
  'proxy-user': 'Set it in Preferences',
  socks4: 'Set it in Preferences',
  socks4a: 'Set it in Preferences',
  socks5: 'Set it in Preferences',
  'socks5-hostname': 'Set it in Preferences',
  netrc: 'Choose Netrc as the request\'s auth',
  'netrc-file': 'Choose Netrc as the request\'s auth',
  config: 'The options in the file are left out',
  range: 'Add it as a Range header',
  resolve: 'Put the address in the URL, and the name in a Host header',
  'connect-to': 'Put the address in the URL, and the name in a Host header',
  'unix-socket': "Insomnium doesn't connect to one",
  'abstract-unix-socket': "Insomnium doesn't connect to one",
};
const LEFT_OUT_SHORT: Record<string, string> = { k: 'insecure', E: 'cert', U: 'proxy-user', n: 'netrc', K: 'config', r: 'range' };

const leaveOutOf = ({ pairsByName, authFlags }: Options, leaveOut: LeaveOut) => {
  const given = Object.keys(pairsByName).map(name => Object.prototype.hasOwnProperty.call(LEFT_OUT_SHORT, name) ? LEFT_OUT_SHORT[name] : name);
  for (const name of new Set(given)) {
    // (an empty one is no proxy, whatever the environment says)
    if (name === 'proxy' && pairsByName.proxy[pairsByName.proxy.length - 1] === '') {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(LEFT_OUT_OPTIONS, name) && !given.includes(`no-${name}`)) {
      leaveOut('cURL option', `--${name}`, LEFT_OUT_OPTIONS[name]);
    }
  }
  const flag = authFlags[authFlags.length - 1];
  const hasUser = /^[^:]/.test(String(getPairValue(pairsByName, '', 'user')));
  // (--negotiate has a user of its own, with -u :)
  if (flag === 'negotiate' || flag === 'ntlm-wb' || flag === 'anyauth' && hasUser) {
    leaveOut('Auth', `--${flag}`, hasUser ? 'Insomnium has no such auth: the user name and password come in as Basic, turned off' : "Insomnium has no such auth, so it's sent without it");
  }
  if ([...stringsOf(pairsByName.cookie), ...stringsOf(pairsByName.b)].some(value => value && !value.includes('='))) {
    leaveOut('Cookie file', undefined, "Insomnium doesn't read it: add its cookies to the collection's");
  }
};

// What a second URL looks like, and not a stray word (Windows' ^ at the end of
// a line, the rest of a value without its quotes)
const SECOND_URL = /^([a-z][a-z0-9+.-]*:\/\/|{{|(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$))/i;

const importCommand = (parseEntries: ParseEntry[], leaveOut: LeaveOut): ImportRequest[] => {
  // ~~~~~~~~~~~~~~~~~~~~~ //
  // Collect all the flags //
  // ~~~~~~~~~~~~~~~~~~~~~ //
  const all = [noOptions()];
  const add = (given: string, value: Pair) => {
    const { pairsByName, urls, dataArguments, formArguments, authFlags } = all[all.length - 1];
    const name = LONG_NAMES[given] || given;
    pairsByName[name] = [...(pairsByName[name] || []), value];
    if (dataFlags.includes(name)) {
      dataArguments.push({ flag: name, value });
    } else if (name === 'form' || name === 'form-string') {
      formArguments.push({ flag: name, value });
    } else if (AUTH_FLAGS.includes(name)) {
      authFlags.push(name);
    } else if (name.startsWith('no-') && authFlags.includes(name.slice(3))) {
      all[all.length - 1].authFlags = authFlags.filter(flag => flag !== name.slice(3));
    } else if (name === 'url' && typeof value === 'string') {
      urls.push(value);
    }
  };

  // Start at 1 so we can skip the ^curl part
  for (let i = 1; i < parseEntries.length; i++) {
    const parseEntry = parseEntries[i];

    // what follows is another request, with none of these options
    if (parseEntry === '--next' || parseEntry === '-:') {
      all.push(noOptions());
      continue;
    }

    if (typeof parseEntry === 'string' && parseEntry.match(/^-{1,2}[\w-]+/)) {
      const next = (): Pair => {
        const nextEntry = parseEntries[i + 1];
        if (typeof nextEntry !== 'string') {
          return true;
        }
        i++; // Skip next one
        return nextEntry;
      };
      const long = parseEntry.match(/^--([\w.-]{2,})(?:=(.*))?$/s);
      if (long) {
        const [, name, value] = long;
        add(name, value ?? (LONG_WITH_VALUE.has(name) ? next() : true));
        continue;
      }
      // short ones can share a dash, the last with its value: -sSL, -XPOST, -sXPOST
      const letters = parseEntry.replace(/^-{1,2}/, '');
      for (let at = 0; at < letters.length; at++) {
        if (SHORT_WITH_VALUE.has(letters[at])) {
          add(letters[at], letters.slice(at + 1) || next());
          break;
        }
        add(letters[at], true);
      }
    } else if (typeof parseEntry === 'string' && parseEntry && !parseEntry.startsWith('-')) {
      const { urls } = all[all.length - 1];
      if (!urls.length || SECOND_URL.test(parseEntry)) {
        // (a stray word was taken for the first)
        if (urls.length === 1 && !/\w/.test(urls[0])) {
          urls.pop();
        }
        urls.push(parseEntry);
      }
    }
  }

  return all
    .filter(({ urls }, index) => index === 0 || urls.length)
    .flatMap(options => {
      leaveOutOf(options, leaveOut);
      return (options.urls.length ? options.urls : ['']).map((url, index) => importRequest(options, url, index));
    });
};

const importRequest = ({ pairsByName, dataArguments, formArguments, authFlags }: Options, urlValue: string, index: number): ImportRequest => {

  // ~~~~~~~~~~~~~~~~~ //
  // Build the request //
  // ~~~~~~~~~~~~~~~~~ //

  /// /////// Url & parameters //////////
  let parameters: Parameter[] = [];
  let url = '';

  try {
    // curl takes a URL without a scheme as http
    const withScheme = !urlValue || /^[a-z][a-z0-9+.-]*:\/\//i.test(urlValue) ? urlValue : `http://${urlValue}`;
    // what isn't a URL yet (it has a {{ variable }}) is kept as it is
    url = urlValue;
    // (one in the host makes it no URL)
    new URL(withScheme);
    // one after it is kept as it is too, where the URL would encode its braces
    // (by a name that the command can't have, in letters that a URL keeps)
    const tags: string[] = [];
    const mark = `tag${uuidv4().replace(/-/g, '').slice(0, 12)}n`;
    const masked = withScheme.replace(/{{[\s\S]*?}}|{%[\s\S]*?%}/g, tag => `${mark}${tags.push(tag) - 1}x`);
    const unmasked = (text: string) => text.replace(new RegExp(`${mark}(\\d+)x`, 'g'), (_match, index) => tags[index]);
    const { searchParams, href, search, pathname } = new URL(masked);
    parameters = Array.from(searchParams.entries()).map(([name, value]) => ({
      name: unmasked(name),
      value: unmasked(value),
      disabled: false,
    }));

    url = unmasked(href.replace(search, ''));
    if (pathname === '/') {
      url = url.replace(/\/$/, '');
    }
  } catch (error) {}

  // each is one name and value, but for one that starts with a +, which is as it's sent
  parameters.push(...stringsOf(pairsByName['url-query'])
    .flatMap(value => toFormParameters(value.startsWith('+') ? { flag: 'data-raw', value: value.slice(1) } : { flag: 'data-urlencode', value }))
    .map(({ name, value }) => ({ name, value: value ?? '', disabled: false })));

  // (each goes with a URL, in the order given)
  const upload = pairsByName['upload-file']?.[index];
  // (one from curl's own input has no file)
  const uploadFile = typeof upload === 'string' && !['-', '.', ''].includes(upload) ? upload : undefined;

  /// /////// Authentication //////////
  const authentication = importAuthentication(pairsByName, authFlags[authFlags.length - 1]);

  /// /////// Headers //////////
  const headers = [...stringsOf(pairsByName.header), ...stringsOf(pairsByName.H)].map(header => {
    const [name, value] = header.split(/:(.*)$/);
    // remove final colon from header name if present
    if (!value) {
      return {
        name: name.trim().replace(/;$/, ''),
        value: '',
      };
    }
    return {
      name: name.trim(),
      value: value.trim(),
    };
  });

  // options that are a header by another name, unless it's given itself
  const addHeader = (name: string, value: Pair) => {
    if (typeof value === 'string' && value && !headers.some(header => header.name.toLowerCase() === name.toLowerCase())) {
      headers.push({ name, value });
    }
  };
  addHeader('User-Agent', getPairValue(pairsByName, '', 'user-agent'));
  addHeader('Referer', getPairValue(pairsByName, '', 'referer'));
  if (pairsByName.json) {
    addHeader('Content-Type', 'application/json');
    addHeader('Accept', 'application/json');
  }

  /// /////// Cookies //////////
  const cookieHeaderValue = [...stringsOf(pairsByName.cookie), ...stringsOf(pairsByName.b)]
    // (one without an = is a file of cookies)
    .filter(str => str.includes('='))
    .map(str => {
      const name = str.split('=', 1)[0];
      const value = str.replace(`${name}=`, '');
      return `${name}=${value}`;
    })
    .join('; ');

  // Convert cookie value to header
  const existingCookieHeader = headers.find(
    header => header.name.toLowerCase() === 'cookie',
  );

  if (cookieHeaderValue && existingCookieHeader) {
    // Has existing cookie header, so let's update it
    existingCookieHeader.value += `; ${cookieHeaderValue}`;
  } else if (cookieHeaderValue) {
    // No existing cookie header, so let's make a new one
    headers.push({
      name: 'Cookie',
      value: cookieHeaderValue,
    });
  }

  /// /////// Body (Text or Blob) //////////
  const bodyAsGET = !!pairsByName.get;
  // curl sends -d as a form unless told otherwise: said so when it reads as one
  if (dataArguments.length && !bodyAsGET && dataArguments.every(({ value }) => typeof value === 'string' && /^[\w.~%+[\]-]+=[^&\s]*(&[\w.~%+[\]-]+=[^&\s]*)*$/.test(value))) {
    addHeader('Content-Type', FORM_URLENCODED);
  }
  const contentTypeHeader = headers.find(
    header => header.name.toLowerCase() === 'content-type',
  );
  const mimeType = contentTypeHeader
    ? contentTypeHeader.value.split(';')[0]
    : null;

  /// /////// Body (Multipart Form Data) //////////
  const formDataParams = formArguments.map(argument => {
    const [name, value] = splitPair(String(argument.value));
    const item: Parameter = {
      name,
    };

    if (argument.flag === 'form-string') {
      // (as it is: no file, and no type)
      item.value = value;
      item.type = 'text';
    } else if (value.indexOf('@') === 0) {
      // (without what follows it: ;type=image/png)
      item.fileName = value.slice(1).split(';')[0];
      item.type = 'file';
    } else {
      const [, text, about] = value.match(/^([\s\S]*?)(;\s*(?:type|filename|headers|encoder)=[\s\S]*)?$/) || [];
      const contentType = about?.match(/;\s*type=([^;]+)/)?.[1].trim();
      item.value = text;
      item.type = 'text';
      if (contentType) {
        // (where the app has a field's own type)
        item.multiline = contentType;
      }
    }

    return item;
  });

  /// /////// Body //////////
  const body: PostData = mimeType ? { mimeType } : {};

  if (dataArguments.length && bodyAsGET) {
    parameters.push(...dataArguments.flatMap(toFormParameters).map(({ name, value }) => ({ name, value })));
  } else if (dataArguments.length && mimeType === FORM_URLENCODED) {
    body.params = dataArguments.flatMap(toFormParameters);
  } else if (dataArguments.length === 1 && fileOf(dataArguments[0])) {
    (body as { fileName?: string }).fileName = fileOf(dataArguments[0])?.fileName;
    body.mimeType = mimeType || 'application/octet-stream';
  } else if (dataArguments.length) {
    // as it was given: only a form is made of names and values
    body.text = dataArguments.map(toText).join(pairsByName.json ? '' : '&');
    body.mimeType = mimeType || '';
  } else if (formDataParams.length) {
    body.params = formDataParams;
    body.mimeType = mimeType || 'multipart/form-data';
  } else if (uploadFile) {
    (body as { fileName?: string }).fileName = uploadFile;
    body.mimeType = mimeType || 'application/octet-stream';
    // curl adds the file's name to a URL that ends with a folder
    if (!parameters.length && (url.endsWith('/') || /^[a-z][a-z0-9+.-]*:\/\/[^/]*$/i.test(url))) {
      url = `${url.replace(/\/$/, '')}/${encodeURIComponent(uploadFile.split(/[\\/]/).pop() || '')}`;
    }
  }

  /// /////// Method //////////
  let method = getPairValue(pairsByName, '__UNSET__', 'request').toString().toUpperCase();

  if (method === '__UNSET__') {
    method = pairsByName.head ? 'HEAD' : upload !== undefined ? 'PUT' : dataArguments.length && !bodyAsGET || body.params ? 'POST' : 'GET';
  }

  const count = requestCount++;
  return {
    _id: `__REQ_${count}__`,
    _type: 'request',
    parentId: '__WORKSPACE_ID__',
    name: url || `cURL Import ${count}`,
    parameters,
    url,
    method,
    headers,
    authentication,
    body,
  };
};

/**
 * What -u is for, by the last flag that says so: basic auth, unless there's one
 */
const importAuthentication = (pairsByName: PairsByName, flag = 'basic'): Authentication => {
  if (flag === 'oauth2-bearer') {
    return { type: 'bearer', token: getPairValue(pairsByName, '', 'oauth2-bearer') };
  }
  const [user, rest] = String(getPairValue(pairsByName, '', 'user')).split(/:(.*)$/s);
  if (!user) {
    return {};
  }
  const username = user.trim();
  // (-u user alone has no password)
  const password = (rest || '').trim();
  switch (flag) {
    case 'basic':
    case 'digest':
    case 'ntlm':
      return { type: flag, username, password };
    case 'aws-sigv4': {
      // provider1[:provider2[:region[:service]]]; the host says those left out
      const [, , region = '', service = ''] = String(getPairValue(pairsByName, '', 'aws-sigv4')).split(':');
      return { type: 'iam', accessKeyId: username, secretAccessKey: password, sessionToken: '', region, service };
    }
    default:
      // There's no such auth here, and curl may never have sent the password
      // itself: it's kept, but off
      return { type: 'basic', username, password, disabled: true };
  }
};

/**
 * cURL supported -d, and --date[suffix] flags.
 */
const dataFlags = [
  /**
   * https://curl.se/docs/manpage.html#--json
   */
  'json',

  /**
   * https://curl.se/docs/manpage.html#-d
   */
  'd',
  'data',

  /**
   * https://curl.se/docs/manpage.html#--data-raw
   */
  'data-raw',

  /**
   * https://curl.se/docs/manpage.html#--data-urlencode
   */
  'data-urlencode',

  /**
   * https://curl.se/docs/manpage.html#--data-binary
   */
  'data-binary',

  /**
   * https://curl.se/docs/manpage.html#--data-ascii
   */
  'data-ascii',
];

interface DataArgument {
  flag: string;
  value: Pair;
}

// a name and its value, which can have an = of its own (base64's padding)
const splitPair = (text: string): [string, string] => {
  const at = text.indexOf('=');
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
};

// as a server reads a form: + is a space. What isn't encoded right stays as it is
const decodeForm = (text: string) => {
  const spaced = text.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
};

/**
 * The file an argument names: @file, or name@file for --data-urlencode. An @
 * anywhere else (an email address) is part of the data, and --data-raw has none.
 */
const fileOf = ({ flag, value }: DataArgument): { name: string; fileName: string } | null => {
  if (typeof value !== 'string' || flag === 'data-raw') {
    return null;
  }
  const match = value.match(flag === 'data-urlencode' ? /^([^=@]*)@(.+)$/s : /^()@(.+)$/s);
  return match ? { name: match[1], fileName: match[2] } : null;
};

const toFormParameters = (argument: DataArgument): Parameter[] => {
  const file = fileOf(argument);
  if (file) {
    return [{ ...file, type: 'file' }];
  }
  const text = String(argument.value);
  // --data-urlencode takes one name and value, and the value isn't encoded yet
  if (argument.flag === 'data-urlencode') {
    const [name, value] = text.includes('=') ? splitPair(text) : ['', text];
    return [{ name: decodeForm(name), value }];
  }
  return text.split('&').filter(Boolean).map(pair => {
    const [name, value] = pair.includes('=') ? splitPair(pair) : ['', pair];
    return { name: decodeForm(name), value: decodeForm(value) };
  });
};

const toText = (argument: DataArgument): string => {
  const text = String(argument.value);
  if (argument.flag !== 'data-urlencode' || fileOf(argument)) {
    return text;
  }
  const [name, value] = text.includes('=') ? splitPair(text) : ['', text];
  return `${name ? `${name}=` : ''}${encodeURIComponent(value)}`;
};

const getPairValue = <T extends string | boolean>(
  parisByName: PairsByName,
  defaultValue: T,
  name: string,
) => {
  const values = parisByName[name];
  return values ? values[values.length - 1] as T : defaultValue;
};

const stringsOf = (values: Pair[] = []) => values.filter((value): value is string => typeof value === 'string');

const ANSI_C_ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  "'": "'",
  '"': '"',
  '?': '?',
};

// Decode the body of an ANSI-C quoted string ($'...'), minus its delimiters.
const decodeAnsiCString = (body: string): string => {
  let out = '';

  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\' || i === body.length - 1) {
      out += body[i];
      continue;
    }

    const next = body[++i];
    const simple = ANSI_C_ESCAPES[next];

    if (simple !== undefined) {
      out += simple;
      continue;
    }

    // \xHH, \uHHHH and \nnn octal
    const hex = next === 'x' || next === 'u';
    const width = next === 'x' ? 2 : 4;
    const digits = hex
      ? body.slice(i + 1).match(/^[0-9a-fA-F]+/)?.[0].slice(0, width)
      : body.slice(i).match(/^[0-7]{1,3}/)?.[0];

    if (!digits) {
      out += '\\' + next;
      continue;
    }

    out += String.fromCharCode(parseInt(digits, hex ? 16 : 8));
    i += hex ? digits.length : digits.length - 1;
  }

  return out;
};

// The text for shell-quote, read the way a shell does, a quoted string at a time:
// - $'...' becomes an ordinary single-quoted string: shell-quote mis-tokenizes
//   one with escaped quotes, swallowing the tokens that follow it
// - a new line that starts another curl command separates it from the one before
// - -# (a progress bar) goes: shell-quote takes it for a comment
const forShellQuote = (rawData: string): string => {
  let out = '';
  for (let i = 0; i < rawData.length;) {
    const rest = (pattern: RegExp) => {
      pattern.lastIndex = i;
      return pattern.exec(rawData);
    };
    const ansiC = rest(/\$'((?:[^'\\]|\\[\s\S])*)'/y);
    if (ansiC) {
      out += "'" + decodeAnsiCString(ansiC[1]).split("'").join("'\\''") + "'";
      i += ansiC[0].length;
      continue;
    }
    // a whole quoted string, or an escaped character, as it is
    const kept = rest(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"|\\(?:\r\n|[\s\S])/y);
    if (kept) {
      out += kept[0].startsWith('"') ? kept[0].replace(/\\[\s\S]|\$\{(?![^{}"\\]+\})/g, part => part === '${' ? '\\${' : part) : kept[0];
      i += kept[0].length;
      continue;
    }
    // one that names no variable is text, which shell-quote takes for a mistake
    if (rest(/\$\{(?![^\s{}'"\\$|&;()<>]+\})/y)) {
      out += '\\${';
      i += 2;
      continue;
    }
    // (all the blank lines at once, whatever follows them)
    const newLines = rest(/\r?\n\s*/y);
    if (newLines) {
      i += newLines[0].length;
      const nextCommand = rest(/(?:\$\s+)?(?=curl\s)/y);
      out += nextCommand ? ' ; ' : newLines[0];
      i += nextCommand?.[0].length ?? 0;
      continue;
    }
    const progressBar = rest(/(?<=\s)-#(?=\s)/y);
    if (progressBar) {
      i += progressBar[0].length;
      continue;
    }
    out += rawData[i++];
  }
  return out;
};

// between one command and the next
const SEPARATORS = new Set([';', '&&', '||', '|', '|&']);

export const convert: Converter = (rawData, report) => {
  requestCount = 1;
  const leaveOut = reporter(report);

  if (!rawData.match(/^\s*curl /)) {
    return null;
  }

  // Parse the whole thing into one big tokenized list
  const shellVariables = new Set<string>();
  const parseEntries = parse(forShellQuote(rawData), name => {
    if (name) {
      // (its name alone: ${NAME:-value} has a value too)
      shellVariables.add(/^\w+/.exec(name)?.[0] ?? name[0]);
      return '';
    }
    // (a $ on its own)
    return undefined;
  });
  shellVariables.forEach(name => leaveOut('Shell variable', name, "The command doesn't say its value, so it's left empty: fill it in"));

  // ~~~~~~~~~~~~~~~~~~~~~~ //
  // Aggregate the commands //
  // ~~~~~~~~~~~~~~~~~~~~~~ //
  const commands: ParseEntry[][] = [];

  let currentCommand: ParseEntry[] = [];

  for (const parseEntry of parseEntries) {
    if (typeof parseEntry === 'string') {
      currentCommand.push(parseEntry);
      continue;
    }

    if ((parseEntry as { comment: string }).comment) {
      continue;
    }

    const { op } = parseEntry as ControlOperator | GlobPattern;

    if (SEPARATORS.has(op)) {
      commands.push(currentCommand);
      currentCommand = [];
      continue;
    }

    if (op === 'glob') {
      currentCommand.push((parseEntry as GlobPattern).pattern);
      continue;
    }

    // Not sure what else this could be, so just keep going
  }

  // Push the last unfinished command
  commands.push(currentCommand);

  const requests: ImportRequest[] = commands
    .filter(command => command[0] === 'curl')
    .flatMap(command => importCommand(command, leaveOut));

  return withTagsAsText(requests);
};
