// What a kept finding may hold of a request and its answer (common/findings.ts):
// names and types, never a value that could be someone's secret. What isn't
// known to be harmless is masked, not the other way round.
//
// Known secrets are found in whatever form a server or an error gives them
// back: encoded, escaped, in another case, cut short, inside something longer.

// The credentials that went with a request. null: not known, which isn't the
// same as none, so less is kept
export type KnownSecrets = readonly string[] | null;

export interface HeaderLine {
  name: string;
  value: string;
}

// one request and its answer, as they were: in memory only
export interface SentExchange {
  method: string;
  url: string;
  // the request's headers as sent, by lower-case name
  sent?: Map<string, string>;
  // each header line that went, when that's known: a name can come twice
  sentHeaders?: HeaderLine[];
  // 0 when nothing came back
  statusCode: number;
  headers: HeaderLine[];
  body?: string;
  error?: string;
}

export interface MaskedExchange {
  method: string;
  url: string;
  sent: HeaderLine[];
  statusCode: number;
  headers: HeaderLine[];
  // JSON's field names and types; of anything else, its type and size
  body: string;
  error: string;
}

export const MASK = '•••';
// in place of a name that may be someone's data
export const MASKED_NAME = '(name)';

// as much of a text as is looked at: what's kept of one is far shorter
const MOST_TEXT = 64 * 1024;
const MOST_SECRET = 64 * 1024;

// ~~~~~~~~~~~~~~~~~~~~~ //
// A text, as it decodes //
// ~~~~~~~~~~~~~~~~~~~~~ //

// A text with its escapes undone, and where in the source each character was,
// so what's found in it is masked where it's written
interface View {
  text: string;
  from: number[];
  to: number[];
}

type Range = [from: number, to: number];

const ESCAPE = /(?:%[0-9a-f]{2})+|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|\\["'\\/bfnrt]|&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi;
const LETTER_ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const fromCodePoint = (code: number) => code <= 0x10FFFF ? String.fromCodePoint(code) : '\uFFFD';

const unescaped = (escape: string) => {
  if (escape[0] === '&') {
    const name = escape.slice(1, -1).toLowerCase();
    return ENTITIES[name] ?? fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
  }
  return /^\\[ux]/i.test(escape) && escape.length > 2 ? String.fromCharCode(parseInt(escape.slice(2), 16)) : LETTER_ESCAPES[escape[1]] ?? escape[1];
};

const decodeView = (source: string, view?: View): View | null => {
  const text = view ? view.text : source;
  let last = 0;
  let out = '';
  const from: number[] = [];
  const to: number[] = [];
  const at = (index: number) => view ? view.from[index] : index;
  const after = (index: number) => view ? view.to[index] : index + 1;
  const put = (piece: string, start: number, end: number) => {
    out += piece;
    for (let i = 0; i < piece.length; i++) {
      from.push(at(start));
      to.push(after(end - 1));
    }
  };
  for (const match of text.matchAll(ESCAPE)) {
    for (let i = last; i < match.index; i++) {
      put(text[i], i, i + 1);
    }
    if (match[0][0] === '%') {
      // (a character can be up to four of them)
      const bytes = Buffer.from(match[0].replace(/%/g, ''), 'hex');
      for (let i = 0; i < bytes.length;) {
        const size = Math.min(bytes.length - i, bytes[i] >= 0xF0 ? 4 : bytes[i] >= 0xE0 ? 3 : bytes[i] >= 0xC0 ? 2 : 1);
        put(bytes.toString('utf8', i, i + size), match.index + i * 3, match.index + (i + size) * 3);
        i += size;
      }
    } else {
      put(unescaped(match[0]), match.index, match.index + match[0].length);
    }
    last = match.index + match[0].length;
  }
  if (!last) {
    return null;
  }
  for (let i = last; i < text.length; i++) {
    put(text[i], i, i + 1);
  }
  return { text: out, from, to };
};

// the text, and as it reads decoded once, twice, …
const viewsOf = (text: string): (View | undefined)[] => {
  const views: (View | undefined)[] = [undefined];
  for (let depth = 0; depth < 4; depth++) {
    const next = decodeView(text, views[views.length - 1]);
    if (!next) {
      break;
    }
    views.push(next);
  }
  return views;
};

const inSource = (view: View | undefined, [from, to]: Range): Range => view ? [view.from[from], view.to[to - 1]] : [from, to];

// (a letter whose lower case is longer would move everything after it)
const lower = (text: string) => {
  const all = text.toLowerCase();
  return all.length === text.length ? all : text.replace(/[A-Z]/g, letter => letter.toLowerCase());
};

// ~~~~~~~~~~~~~ //
// Known secrets //
// ~~~~~~~~~~~~~ //

// a secret this long is found anywhere, a shorter one only as a whole value
const ANYWHERE = 6;
// a piece this long of a secret of SPLIT or more is as good as the secret: an
// answer can have only its start
const PIECE = 12;
const SPLIT = 16;
// one this long or longer is as good as whole without its first or last two
const CUT = 8;

// (from the start of a word only: looking on from every eyJ of a long run of
// them takes seconds)
const JWT = /(?<![\w-])eyJ[\w-]+\.[\w-]*(?:\.[\w-]*){1,3}/g;

const jsonOf = (part: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const percentDecoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

// what a secret is made of: without its scheme, a Basic one's password, each
// cookie, a token's parts and the claims that point at one person or session
const partsOf = (secret: string) => {
  const parts = new Set<string>();
  const add = (part: unknown) => {
    const text = typeof part === 'number' ? String(part) : typeof part === 'string' ? part.trim() : '';
    if (text) {
      parts.add(text);
    }
  };
  const whole = secret.slice(0, MOST_SECRET);
  add(whole);
  add(percentDecoded(whole));
  const [, scheme, credential] = /^([A-Za-z][\w-]{0,30})\s+(\S[^]*)$/.exec(whole.trim()) || [];
  add(credential);
  if (/^basic$/i.test(scheme || '')) {
    const pair = Buffer.from(credential, 'base64').toString('utf8');
    add(pair);
    add(pair.slice(pair.indexOf(':') + 1));
  }
  // cookies, or a name and its value
  if (/^[^\s=;]+=/.test(whole.trim())) {
    for (const cookie of whole.split(';')) {
      const value = cookie.slice(cookie.indexOf('=') + 1);
      add(value);
      add(percentDecoded(value));
    }
  }
  for (const [token] of whole.matchAll(JWT)) {
    add(token);
    const pieces = token.split('.');
    pieces.forEach(add);
    const claims = pieces.length === 3 ? jsonOf(pieces[1]) : null;
    [claims?.jti, claims?.sid, claims?.nonce, claims?.email].forEach(add);
  }
  return [...parts];
};

// the forms of one that decoding a text doesn't undo
const formsOf = (part: string) => {
  const bytes = Buffer.from(part, 'utf8');
  const forms = [part, part.replace(/ /g, '+'), bytes.toString('hex')];
  // in base64 it reads differently by where in the text it starts, and its
  // first and last characters are shared with its neighbours
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64')
      .slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
    forms.push(encoded, encoded.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return forms;
};

interface Compiled {
  whole: Set<string>;
  // by their length, so that thousands take no longer to look for than one
  anywhere: Map<number, Set<string>>;
  pieces: Set<string>;
}

const compile = (secrets: readonly string[]): Compiled => {
  const whole = new Set<string>();
  const anywhere = new Map<number, Set<string>>();
  const pieces = new Set<string>();
  for (const part of new Set(secrets.filter(secret => typeof secret === 'string').flatMap(partsOf))) {
    if (part.length < ANYWHERE) {
      whole.add(lower(part));
      continue;
    }
    for (const form of new Set(formsOf(part).map(lower))) {
      if (form.length >= SPLIT) {
        for (let i = 0; i + PIECE <= form.length; i++) {
          pieces.add(form.slice(i, i + PIECE));
        }
        continue;
      }
      const cuts = part.length >= CUT ? [form.slice(1), form.slice(2), form.slice(0, -1), form.slice(0, -2), form.slice(1, -1)] : [];
      for (const piece of [form, ...cuts].filter(({ length }) => length >= ANYWHERE)) {
        anywhere.set(piece.length, (anywhere.get(piece.length) || new Set()).add(piece));
      }
    }
  }
  return { whole, anywhere, pieces };
};

const compiled = new WeakMap<readonly string[], { size: number; made: Compiled }>();
const matcherOf = (secrets: readonly string[]) => {
  const had = compiled.get(secrets);
  if (had?.size === secrets.length) {
    return had.made;
  }
  const made = compile(secrets);
  compiled.set(secrets, { size: secrets.length, made });
  return made;
};

const isWhole = (text: string, { whole }: Compiled) => whole.size > 0 && whole.has(lower(text.trim().replace(/^(["'])(.*)\1$/s, '$2')));

const knownRanges = (text: string, { anywhere, pieces }: Compiled): Range[] => {
  const found: Range[] = [];
  const searched = lower(text);
  for (const [length, forms] of anywhere) {
    for (let at = 0; at + length <= searched.length; at++) {
      if (forms.has(searched.slice(at, at + length))) {
        found.push([at, at + length]);
      }
    }
  }
  if (pieces.size) {
    for (let at = 0; at + PIECE <= searched.length; at++) {
      if (pieces.has(searched.slice(at, at + PIECE))) {
        found.push([at, at + PIECE]);
      }
    }
  }
  return found;
};

// ~~~~~~~~~~~~~~~~~~~~~~~~~~~ //
// What looks like a secret //
// ~~~~~~~~~~~~~~~~~~~~~~~~~~~ //

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const wordsOf = (name: string) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').split(/[^A-Za-z\d]+/).filter(Boolean);
const SECRET_WORD = /^(pass|passwd|passphrase|pwd|passcode|secrets|tokens|jwt|apikey|auth|authorization|credentials?|session|sessionid|sid|cookies?|csrf|xsrf|otp|totp|pin|cvv|cvc|iban|ssn|signature|sig|bearer)$|(password|secret|token)$|(api|private|access|signing|encryption)key$/i;
// (a sort's key, a currency's code: a secret when the value looks like one)
const MAYBE_SECRET_WORD = /^(key|code|hash|nonce)$/i;

const looksLikeValue = (value: string) => value.length >= 8 && !/\s/.test(value) && !UUID.test(value) && ((/\d/.test(value) && /[A-Za-z]/.test(value)) || value.length >= 20);

/** Whether a field, a parameter or a header holds a secret, by its name: its last word says so (a token, not a token's type), or another does and the value looks like one */
export const holdsSecret = (name: string, value: string) => {
  const words = wordsOf(name);
  return SECRET_WORD.test(words[words.length - 1] || '')
    || SECRET_WORD.test(words.slice(-2).join(''))
    || (words.some(word => SECRET_WORD.test(word) || MAYBE_SECRET_WORD.test(word)) && looksLikeValue(value));
};

// a long run of characters no word is: a key, a token, a hash
const looksMade = (word: string) => {
  if (word.length < 20 || UUID.test(word) || new Set(word).size < 4) {
    return false;
  }
  return (/\d/.test(word) && /[A-Za-z]/.test(word)) || /[A-Za-z\d]{40,}/.test(word);
};

// a shorter one, where one is likely (a link that signs in, a reset's): letters
// and digits that change over every few characters, which a word with a number
// or a version in it doesn't
const looksRandom = (word: string) => !UUID.test(word) && !/^v?\d+(?:[a-z]+\d*)?$/i.test(word) && (word.match(/[A-Za-z\d]{8,}/g) || []).some(run => {
  const pieces = run.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) || [];
  const isMixed = /\d/.test(run) ? /[A-Za-z]/.test(run) : run.length >= 12 && /[a-z]/.test(run) && /[A-Z]/.test(run);
  return isMixed && pieces.length >= 4 && pieces.length * 2.5 > run.length;
});

// what comes before a code in a path, which can be digits alone
const CODE_WORD = /^(reset|recover|recovery|verify|verification|confirm|confirmation|activate|activation|unlock|invites?|invitations?|codes?|passcode|password|otp|totp|pin|sms|2fa|mfa|magic|tokens?|login|signin)$/i;

const isCard = (digits: string) => {
  const reversed = [...digits.replace(/\D/g, '')].reverse().map(Number);
  return reversed.reduce((sum, digit, index) => sum + (index % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0) % 10 === 0;
};

const TOKEN_START = /eyJ[\w-]{6,}(?:\.[\w-]*)*/g;
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})+/gu;

const lookRanges = (text: string, { emails = true }: { emails?: boolean } = {}): Range[] => {
  const found: Range[] = [];
  const add = (match: RegExpMatchArray) => found.push([match.index!, match.index! + match[0].length]);
  [...text.matchAll(TOKEN_START)].forEach(add);
  for (const match of text.matchAll(/[A-Za-z0-9_-]{20,}/g)) {
    if (looksMade(match[0])) {
      add(match);
    }
  }
  // base64 can have slashes, which a path has too
  for (const match of text.matchAll(/[A-Za-z0-9+/]{32,}={0,2}/g)) {
    if (/[a-z]/.test(match[0]) && /[A-Z]/.test(match[0]) && /\d/.test(match[0])) {
      add(match);
    }
  }
  for (const match of text.matchAll(/(?<!\d)\d(?:[ -]?\d){13,18}(?!\d)/g)) {
    if (isCard(match[0])) {
      add(match);
    }
  }
  if (text.includes('@')) {
    [...text.matchAll(/[^\s:/@"']{1,64}:[^\s/@"']{1,128}@/g)].forEach(add);
    if (emails) {
      [...text.matchAll(EMAIL)].forEach(add);
    }
  }
  const key = text.indexOf('-----BEGIN ');
  if (key !== -1) {
    // (a cut one has no end, and there can be more after it)
    found.push([key, text.length]);
  }
  // a header's line, and password=… (found from the = back, as looking for the
  // name first takes long on a text made of names)
  for (const match of text.matchAll(/\b(?:proxy-authorization|authorization|set-cookie|cookie|x-api-key|x-auth-token)\s{0,4}:\s{0,4}([^\r\n]+)/gi)) {
    found.push([match.index + match[0].length - match[1].length, match.index + match[0].length]);
  }
  for (const match of text.matchAll(/=("[^"]*"|'[^']*'|[^\s&;,"'<>=][^\s&;,"'<>]*)/g)) {
    const name = /[\w.$-]+$/.exec(text.slice(Math.max(0, match.index - 64), match.index))?.[0];
    if (name && holdsSecret(name, match[1])) {
      found.push([match.index + 1, match.index + match[0].length]);
    }
  }
  for (const match of text.matchAll(/\b(?:Bearer|Basic|Token)\s{1,4}([A-Za-z0-9+/._~-]{8,}=*)/gi)) {
    if (/[\d=]/.test(match[1])) {
      found.push([match.index + match[0].length - match[1].length, match.index + match[0].length]);
    }
  }
  return found;
};

// ~~~~~~~ //
// Masking //
// ~~~~~~~ //

// what's not seen, breaks a line or changes the order text is read in: it can
// split a secret in two, or show one text as another
const UNSEEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;
export const withoutUnseen = (text: string) => text.replace(/\r\n?/g, '\n').replace(UNSEEN, '');

const isWordCharacter = (char: string | undefined) => char !== undefined && /[\w~-]/.test(char);

// each range masked, with the rest of the word it's in: what's beside a piece
// of a secret is likely more of it
const maskRanges = (text: string, ranges: Range[]) => {
  if (!ranges.length) {
    return text;
  }
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let out = '';
  let last = 0;
  for (let i = 0; i < sorted.length;) {
    let [from, to] = sorted[i];
    for (i++; i < sorted.length && sorted[i][0] <= to; i++) {
      to = Math.max(to, sorted[i][1]);
    }
    // (a piece can begin or end with the space beside the secret)
    while (from < to && /\s/.test(text[from])) {
      from++;
    }
    while (to > from && /\s/.test(text[to - 1])) {
      to--;
    }
    if (from === to) {
      continue;
    }
    while (from > last && isWordCharacter(text[from]) && isWordCharacter(text[from - 1])) {
      from--;
    }
    while (to < text.length && isWordCharacter(text[to - 1]) && isWordCharacter(text[to])) {
      to++;
    }
    // (the one before may have grown over this one)
    if (to <= last) {
      continue;
    }
    from = Math.max(from, last);
    out += text.slice(last, from) + (out.endsWith(MASK) && from === last ? '' : MASK);
    last = to;
  }
  return out + text.slice(last);
};

const maskKnown = (text: string, secrets: KnownSecrets) => {
  if (!secrets?.length || !text) {
    return text;
  }
  const matcher = matcherOf(secrets);
  const views = viewsOf(text);
  if (views.some(view => isWhole(view ? view.text : text, matcher))) {
    return MASK;
  }
  return maskRanges(text, views.flatMap(view => knownRanges(view ? view.text : text, matcher).map(range => inSource(view, range))));
};

const maskLook = (text: string, options?: { emails?: boolean }) =>
  maskRanges(text, viewsOf(text).flatMap(view => lookRanges(view ? view.text : text, options).map(range => inSource(view, range))));

const NAME = /^[A-Za-z_$][\w$.\-[\]]{0,63}$/;

/** A field's, a parameter's or a cookie's name: some servers use an address or a token as one */
export const maskName = (name: string, secrets: KnownSecrets) => {
  const views = viewsOf(name);
  const decoded = views[views.length - 1]?.text ?? name;
  return NAME.test(decoded) && !UUID.test(decoded) && maskLook(maskKnown(decoded, secrets)) === decoded ? decoded : MASKED_NAME;
};

// a part of a path that's plainly a word or a number, which is all that's kept
// when what was sent isn't known
const PLAIN_SEGMENT = /^(?:v?\d{1,12}(?:\.\d{1,6})*|(?:[A-Za-z]{1,20}|\d{1,4})(?:[-_.](?:[A-Za-z]{1,20}|\d{1,4}))*)$/;
const TEMPLATE = /^\{\{[^{}]*\}\}$/;

const maskSegment = (segment: string, secrets: KnownSecrets): string => {
  const [first, ...parameters] = segment.split(';');
  const rest = parameters.map(parameter => {
    const [name, value] = [parameter.split('=')[0], parameter.includes('=')];
    return `;${maskName(name, secrets)}${value ? `=${MASK}` : ''}`;
  }).join('');
  if (!first) {
    return rest;
  }
  const views = viewsOf(first);
  const decoded = views[views.length - 1]?.text ?? first;
  const masked = first.includes(MASK)
    || /[^@]@/.test(decoded)
    || maskLook(maskKnown(first, secrets)) !== first
    || (secrets === null && !PLAIN_SEGMENT.test(decoded) && !UUID.test(decoded) && !TEMPLATE.test(decoded.trim()));
  return (masked ? MASK : first) + rest;
};

interface UrlParts {
  origin: string;
  path: string;
  query: string;
}

// By its text, so that one that can't be parsed (it starts with a variable, an
// error cut it) is masked too
const urlParts = (written: string, secrets: KnownSecrets): UrlParts => {
  const [, head, query] = /^([^?#]*)(\?[^#]*)?/.exec(written.trim()) as unknown as [string, string, string | undefined];
  const [, scheme = '', slashes, rest] = /^(https?:|[a-z][a-z\d+.-]{0,20}:(?=[\\/]{2}))?([\\/]*)([^]*)$/i.exec(head) as unknown as [string, string | undefined, string, string];
  let origin = '';
  let path = rest;
  if (scheme || slashes.length !== 1) {
    const end = rest.search(/[\\/]/);
    const authority = end === -1 ? rest : rest.slice(0, end);
    path = end === -1 ? '' : rest.slice(end + 1);
    // without its user name and password
    const host = authority.slice(authority.lastIndexOf('@') + 1).replace(/:(?!\d+$)[^\]]*$/, `:${MASK}`);
    const shown = maskKnown(host, secrets).replace(TOKEN_START, MASK);
    origin = scheme || slashes ? `${scheme.toLowerCase()}//${shown}` : shown;
    if (end !== -1) {
      path = `/${path}`;
    }
  } else {
    path = `/${path}`;
  }
  const parameters = (query || '').slice(1).split('&').filter(Boolean);
  const names = parameters.slice(0, 50).map(parameter => {
    const at = parameter.indexOf('=');
    if (at === -1) {
      // (a value with no name, or a flag)
      return /^[A-Za-z_-]{1,20}$/.test(parameter) ? maskKnown(parameter, secrets) : MASK;
    }
    return `${maskName(parameter.slice(0, at).replace(/\+/g, ' '), secrets)}=${at === parameter.length - 1 ? '' : MASK}`;
  });
  return {
    origin,
    path: path.split(/[\\/]/).map(segment => maskSegment(segment, secrets)).join('/'),
    // (its names are data as much as its path is, and say less)
    query: names.length && secrets === null ? `?${MASK}` : names.length ? `?${names.join('&')}${parameters.length > names.length ? '&…' : ''}` : '',
  };
};

/** A URL's origin and its path, for telling whether two are the same place. No query */
export const maskPlace = (url: string, secrets: KnownSecrets) => {
  const { origin, path } = urlParts(maskKnown(withoutUnseen(url.slice(0, MOST_TEXT)), secrets), secrets);
  return { origin, path: path || '/' };
};

/** A URL without its user name, password, fragment and values */
export const maskUrl = (url: string, secrets: KnownSecrets) => {
  const { origin, path, query } = urlParts(maskKnown(withoutUnseen(url.slice(0, MOST_TEXT)), secrets), secrets);
  return `${origin}${path}${query}`;
};

const URL_IN_TEXT = /\b[a-z][a-z\d+.-]{0,20}:\/\/[^\s"'<>]+/gi;

/** Any text of a record. emails: false leaves those in what the user wrote */
export const maskText = (text: string, secrets: KnownSecrets, options?: { emails?: boolean }) => {
  const known = maskKnown(withoutUnseen(text.slice(0, MOST_TEXT)), secrets);
  let out = '';
  let last = 0;
  for (const { 0: url, index } of known.matchAll(URL_IN_TEXT)) {
    const { origin, path, query } = urlParts(url, secrets);
    out += maskLook(known.slice(last, index), options) + origin + path + query;
    last = index + url.length;
  }
  return out + maskLook(known.slice(last), options);
};

// ~~~~~~~~~ //
// Exchanges //
// ~~~~~~~~~ //

// the headers whose values are kept, and none but these
const SENT_VALUES = /^(accept|accept-encoding|accept-language|cache-control|connection|content-length|content-type|host|user-agent)$/i;
const ANSWERED_VALUES = /^(access-control-(allow-(origin|credentials|methods|headers)|expose-headers|max-age)|age|allow|cache-control|content-encoding|content-length|content-type|date|pragma|retry-after|(x-)?ratelimit(-[a-z]+)*|(x-)?rate-limit(-[a-z]+)*|referrer-policy|server|strict-transport-security|vary|x-aspnet(mvc)?-version|x-content-type-options|x-frame-options|x-powered-by)$/i;
const COOKIE_FLAGS = /^(secure|httponly|partitioned|samesite|max-age|expires|domain|path|priority)$/i;
const MOST_HEADERS = 60;
const MOST_VALUE = 300;

const cookieShown = (cookie: string, secrets: KnownSecrets) => {
  const [pair, ...attributes] = cookie.split(';');
  const name = pair.includes('=') ? maskName(pair.slice(0, pair.indexOf('=')).trim(), secrets) : MASKED_NAME;
  const flags = attributes.flatMap(attribute => {
    const [flag, value = ''] = attribute.split('=').map(part => part.trim());
    // (a quoted value can have a ; in it, so the rest of it looks like a flag)
    return COOKIE_FLAGS.test(flag) ? [/^samesite$/i.test(flag) && /^(lax|strict|none)$/i.test(value) ? `${flag}=${value}` : flag] : [];
  });
  return [`${name}=${MASK}`, ...flags].join('; ');
};

const headerValue = (name: string, value: string, isSent: boolean, secrets: KnownSecrets) => {
  if (secrets === null) {
    return MASK;
  }
  if (!isSent && /^set-cookie$/i.test(name)) {
    return cookieShown(value, secrets);
  }
  if (!isSent && /^(content-)?location$/i.test(name)) {
    const { origin, path } = maskPlace(value, secrets);
    return `${origin}${path}`;
  }
  if (isSent && /^origin$/i.test(name)) {
    return value === 'null' ? value : maskPlace(value, secrets).origin || MASK;
  }
  if (!isSent && /^(www|proxy)-authenticate$/i.test(name)) {
    const scheme = /^\s*([A-Za-z][A-Za-z-]{0,20})(?=\s|,|$)/.exec(value)?.[1];
    return scheme ? maskText(scheme, secrets) : MASK;
  }
  return (isSent ? SENT_VALUES : ANSWERED_VALUES).test(name) ? shorten(maskText(value, secrets), MOST_VALUE) : MASK;
};

/** Text that's been masked, cut to a length: before, a cut could hide a secret from the mask and show its start */
export const shorten = (text: string, most: number) => text.length > most ? `${text.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text;

const maskHeaders = (headers: HeaderLine[], isSent: boolean, secrets: KnownSecrets) => headers.slice(0, MOST_HEADERS).map(({ name, value }) => ({
  name: maskName(name, secrets),
  value: headerValue(name, value, isSent, secrets),
}));

const MOST_DEPTH = 6;
const MOST_NAMES = 50;
const MOST_NAMES_IN_ALL = 200;

// JSON's names and types: {"email": "string", "roles": ["string", "… 2 more"]}.
// Written by hand, as a field can be called __proto__
const shapeOf = (value: unknown, secrets: KnownSecrets, left: { names: number }, depth = 0): string => {
  const pad = '  '.repeat(depth + 1);
  const lines = (open: string, items: string[], close: string) => items.length ? `${open}\n${items.map(item => pad + item).join(',\n')}\n${'  '.repeat(depth)}${close}` : `${open}${close}`;
  if (value === null || typeof value !== 'object') {
    return value === null ? '"null"' : `"${typeof value}"`;
  }
  if (depth >= MOST_DEPTH) {
    return '"…"';
  }
  if (Array.isArray(value)) {
    const more = value.length > 1 ? [`"… ${value.length - 1} more"`] : [];
    return value.length ? lines('[', [shapeOf(value[0], secrets, left, depth + 1), ...more], ']') : '[]';
  }
  const items: string[] = [];
  const names = Object.keys(value);
  let shown = 0;
  let hasMasked = false;
  for (const name of names.slice(0, MOST_NAMES)) {
    const said = maskName(name, secrets);
    // (of names that are ids or addresses, one shows what they hold)
    if (left.names <= 0 || (said === MASKED_NAME && hasMasked)) {
      continue;
    }
    hasMasked ||= said === MASKED_NAME;
    left.names--;
    shown++;
    items.push(`${JSON.stringify(said)}: ${shapeOf((value as Record<string, unknown>)[name], secrets, left, depth + 1)}`);
  }
  if (names.length > shown) {
    items.push(`"…": "${names.length - shown} more"`);
  }
  return lines('{', items, '}');
};

// more than this of an answer is never read (network/security-tests.ts)
const READ_BYTES = 256 * 1024;

const maskBody = (body: string | undefined, contentType: string, secrets: KnownSecrets) => {
  if (!body) {
    return '';
  }
  const size = Buffer.byteLength(body);
  const type = /^\s*([a-z]+\/[a-z\d.+-]{1,80})\s*(?:;|$)/i.exec(contentType)?.[1].toLowerCase() || 'no content type';
  const described = `(${secrets === null ? type : maskText(type, secrets)}, ${size >= READ_BYTES ? '256 KB or more' : `${size} bytes`})`;
  if (secrets === null) {
    return described;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return described;
  }
  // (a text that happens to be a number isn't JSON)
  return /json/.test(type) || (parsed && typeof parsed === 'object') ? shapeOf(parsed, secrets, { names: MOST_NAMES_IN_ALL }) : described;
};

const sentLines = ({ sent, sentHeaders }: SentExchange) => sentHeaders || [...sent || []].map(([name, value]) => ({ name, value }));

const segmentsOf = (url: string) => url.slice(0, MOST_TEXT).split(/[?#]/)[0].replace(/^(?:[a-z][a-z\d+.-]*:)?[\\/]{2}[^\\/]*/i, '').split(/[\\/;]/).map(percentDecoded);

/** The secrets an exchange has itself: what it was sent with, the cookies it was given, and the values of an answer's secret fields */
export const secretsIn = (exchange: SentExchange): string[] => {
  const { url, headers, body } = exchange;
  const found: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) {
      found.push(value);
    }
  };
  for (const { name, value } of sentLines(exchange)) {
    if (!SENT_VALUES.test(name) && !/^origin$/i.test(name) && (holdsSecret(name, value) || looksLikeValue(value))) {
      add(value);
    }
  }
  const [, userinfo, query = ''] = /^(?:[a-z][a-z\d+.-]*:)?(?:\/\/([^/?#]*)@)?[^?#]*(?:\?([^#]*))?/i.exec(url) || [];
  if (userinfo) {
    const colon = userinfo.indexOf(':');
    [userinfo, colon === -1 ? userinfo : userinfo.slice(colon + 1)].forEach(part => add(percentDecoded(part)));
  }
  for (const parameter of query.split('&')) {
    const at = parameter.indexOf('=');
    const value = percentDecoded(parameter.slice(at + 1).replace(/\+/g, ' '));
    if (at === -1 ? looksLikeValue(value) : holdsSecret(percentDecoded(parameter.slice(0, at)), value) || looksLikeValue(value)) {
      add(value);
    }
  }
  for (const { name, value } of headers) {
    if (/^set-cookie$/i.test(name)) {
      add(value.split(';')[0].slice(value.indexOf('=') + 1));
      // (quoted, with a ; in it)
      add(/^[^=]*="([^"]*)"/.exec(value)?.[1]);
    } else if (!ANSWERED_VALUES.test(name) && !/authenticate$/i.test(name) && holdsSecret(name, value)) {
      add(value);
    }
  }
  // where it sends the caller can have a one-time secret in its path: no name
  // says so, and it can come back in any text. What the request's own address
  // has is known already
  const own = new Set(segmentsOf(url));
  for (const { name, value } of headers) {
    if (/^(content-)?location$/i.test(name)) {
      let isAfterCodeWord = false;
      for (const segment of segmentsOf(value)) {
        if ((looksRandom(segment) || (isAfterCodeWord && /^\d[\d-]{3,}$/.test(segment))) && !own.has(segment)) {
          add(segment);
        }
        isAfterCodeWord ||= wordsOf(segment).some(word => CODE_WORD.test(word));
      }
    }
  }
  try {
    const waiting: [name: string, value: unknown][] = [['', JSON.parse(body || '')]];
    for (let seen = 0; waiting.length && seen < 20000; seen++) {
      const [name, value] = waiting.pop()!;
      if (value && typeof value === 'object') {
        // (a secret's name is for all that's under it)
        const isSecret = holdsSecret(name, '');
        Object.entries(value).forEach(([key, item]) => waiting.push([isSecret || Array.isArray(value) ? name : key, item]));
      } else if ((typeof value === 'string' || typeof value === 'number') && holdsSecret(name, String(value))) {
        add(String(value));
      }
    }
  } catch {
    // not JSON, or cut
  }
  return found;
};

/** An exchange as a finding keeps it. Without its known secrets, only its status, method, header names and where it went */
export const maskExchange = (exchange: SentExchange, secrets: KnownSecrets): MaskedExchange => {
  const { method, url, statusCode, headers, body, error } = exchange;
  const all = secrets && [...secrets, ...secretsIn(exchange)];
  const contentType = headers.find(({ name }) => /^content-type$/i.test(name))?.value || '';
  return {
    method: /^[A-Za-z]{1,20}$/.test(method) ? method.toUpperCase() : '',
    url: maskUrl(url, all),
    sent: maskHeaders(sentLines(exchange), true, all),
    statusCode: Number.isInteger(statusCode) ? statusCode : 0,
    headers: maskHeaders(headers, false, all),
    body: maskBody(body, contentType, all),
    error: error ? shorten(maskText(error, all), MOST_VALUE) : '',
  };
};
