import { type ControlOperator, type GlobPattern, parse, type ParseEntry } from 'shell-quote';
import { URL } from 'url';

import type { Converter, ImportRequest, Parameter, PostData } from '../entities';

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

const importCommand = (parseEntries: ParseEntry[]): ImportRequest => {
  // ~~~~~~~~~~~~~~~~~~~~~ //
  // Collect all the flags //
  // ~~~~~~~~~~~~~~~~~~~~~ //
  const pairsByName: PairsByName = {};
  const singletons: ParseEntry[] = [];
  // every -d, --data… and --json, in the order given: curl joins them in it
  const dataArguments: DataArgument[] = [];
  const add = (name: string, value: Pair) => {
    pairsByName[name] = [...(pairsByName[name] || []), value];
    if (dataFlags.includes(name)) {
      dataArguments.push({ flag: name, value });
    }
  };

  // Start at 1 so we can skip the ^curl part
  for (let i = 1; i < parseEntries.length; i++) {
    const parseEntry = parseEntries[i];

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
    } else if (parseEntry && !(typeof parseEntry === 'string' && parseEntry.startsWith('-'))) {
      singletons.push(parseEntry);
    }
  }

  // ~~~~~~~~~~~~~~~~~ //
  // Build the request //
  // ~~~~~~~~~~~~~~~~~ //

  /// /////// Url & parameters //////////
  let parameters: Parameter[] = [];
  let url = '';

  try {
    const urlValue = getPairValue(
      pairsByName,
      (singletons[0] as string) || '',
      ['url'],
    );
    // curl takes a URL without a scheme as http
    const withScheme = !urlValue || /^[a-z][a-z0-9+.-]*:\/\//i.test(urlValue) ? urlValue : `http://${urlValue}`;
    // what isn't a URL yet (it has a {{ variable }}) is kept as it is
    url = urlValue;
    // (one in the host makes it no URL)
    new URL(withScheme);
    // one after it is kept as it is too, where the URL would encode its braces
    const tags: string[] = [];
    const masked = withScheme.replace(/{{[\s\S]*?}}|{%[\s\S]*?%}/g, tag => `insomniumtag${tags.push(tag) - 1}x`);
    const unmasked = (text: string) => text.replace(/insomniumtag(\d+)x/g, (match, index) => tags[index] ?? match);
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

  /// /////// Authentication //////////
  const [username, password] = getPairValue(pairsByName, '', [
    'u',
    'user',
  ]).split(/:(.*)$/);

  // -u is basic auth, as curl's default; -u user alone has no password
  const authentication = username
    ? {
      type: 'basic' as const,
      username: username.trim(),
      password: (password || '').trim(),
    }
    : {};

  /// /////// Headers //////////
  const headers = [
    ...((pairsByName.header as string[] | undefined) || []),
    ...((pairsByName.H as string[] | undefined) || []),
  ].map(header => {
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
  addHeader('User-Agent', getPairValue(pairsByName, '', ['A', 'user-agent']));
  addHeader('Referer', getPairValue(pairsByName, '', ['e', 'referer']));
  if (pairsByName.json) {
    addHeader('Content-Type', 'application/json');
    addHeader('Accept', 'application/json');
  }

  /// /////// Cookies //////////
  const cookieHeaderValue = [
    ...((pairsByName.cookie as string[] | undefined) || []),
    ...((pairsByName.b as string[] | undefined) || []),
  ]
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
  const bodyAsGET = getPairValue(pairsByName, false, ['G', 'get']);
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
  const formDataParams = [
    ...((pairsByName.form as string[] | undefined) || []),
    ...((pairsByName.F as string[] | undefined) || []),
  ].map(str => {
    const [name, value] = splitPair(str);
    const item: Parameter = {
      name,
    };

    if (value.indexOf('@') === 0) {
      // (without what follows it: ;type=image/png)
      item.fileName = value.slice(1).split(';')[0];
      item.type = 'file';
    } else {
      item.value = value;
      item.type = 'text';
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
  }

  /// /////// Method //////////
  let method = getPairValue(pairsByName, '__UNSET__', [
    'X',
    'request',
  ]).toString().toUpperCase();

  if (method === '__UNSET__') {
    method = pairsByName.I || pairsByName.head ? 'HEAD' : dataArguments.length && !bodyAsGET || body.params ? 'POST' : 'GET';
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
  names: string[],
) => {
  for (const name of names) {
    if (parisByName[name] && parisByName[name].length) {
      return parisByName[name][0] as T;
    }
  }

  return defaultValue;
};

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
      out += kept[0];
      i += kept[0].length;
      continue;
    }
    const nextCommand = rest(/\r?\n\s*(?:\$\s+)?(?=curl\s)/y);
    if (nextCommand) {
      out += ' ; ';
      i += nextCommand[0].length;
      continue;
    }
    const progressBar = rest(/\s-#(?=\s)/y);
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

export const convert: Converter = rawData => {
  requestCount = 1;

  if (!rawData.match(/^\s*curl /)) {
    return null;
  }

  // Parse the whole thing into one big tokenized list
  const parseEntries = parse(forShellQuote(rawData));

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
    .map(importCommand);

  return requests;
};
