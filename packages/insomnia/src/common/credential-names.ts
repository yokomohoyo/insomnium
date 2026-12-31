// Which header, parameter or cookie carries a credential, told by its name:
// one test for all of them, so that what's taken out of a request, what's
// compared and what's masked are the same things.

// (a version at the end, as in Api-Key-V2 or Signature-256, says nothing)
const wordsOf = (name: string) => {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
  return words.length > 1 && /^v?\d+$/.test(words[words.length - 1]) ? words.slice(0, -1) : words;
};

const SECRET_WORD = /^(authorization|jwt|session|sid|sso|pass|passwd|passcode|passphrase|pwd|otp|totp|credentials?|signature|sig|hmac|assertion|bearer)$|(token|secret|password|sessionid|sessid)$/;
// where the next page starts or what to stop, and not who asks for it
const PLAIN_TOKEN = /(^|[^a-z])(next|prev|previous|page|paging|pagination|continuation|continue|cursor|sync|start|resume|skip|after|before|cancel|cancell?ation)token$/;
// what an auth is, rather than one
const ABOUT_AUTH = /^(type|method|scheme|mode|level|provider|time|url|uri)$/;
// (an Idempotency-Key, a sort_key and an issueKey are none)
const APP_KEY = /(^|[^a-z])(\w*api|app|application|subscription|functions?|client|consumer|license|developer|service|partner|product|host|shared)key$/;
const OTHER_KEY = /(^|[^a-z])(access|secret|private|auth|signing|encryption|account|storage|master|admin|user)key$/;

// its last two words as one: a name in small letters doesn't say where they part
const endOf = (words: string[]) => [...words.slice(0, -2), words.slice(-2).join('')].join(' ');
const isIn = (words: string[], ...names: RegExp[]) => names.some(name => name.test(endOf(words)) || name.test(words[words.length - 1] || ''));

export const isCredentialName = (name: string) => {
  const words = wordsOf(name);
  const last = words[words.length - 1] || '';
  if (isIn(words, PLAIN_TOKEN)) {
    return false;
  }
  return /^(cookie|key)$/.test(words.join(' ')) || SECRET_WORD.test(last) || (last === 'id' && /^sess(ion)?$/.test(words[words.length - 2] || ''))
    || isIn(words, APP_KEY, OTHER_KEY) || (words.includes('auth') && !ABOUT_AUTH.test(last));
};

/** One that says which app asks, not who: it's often in every copy of the app. */
export const isAppKeyName = (name: string) => {
  const words = wordsOf(name);
  return words.join(' ') === 'key' || isIn(words, APP_KEY);
};

/**
 * One of a credential that's as often what is asked for, and not who asks:
 * `?key=`, `?user_key=`, `X-Auth-Tenant`.
 */
export const isVagueCredentialName = (name: string) => {
  const words = wordsOf(name);
  const last = words[words.length - 1] || '';
  return /^(user ?)?key$/.test(words.join(' ')) || (words.includes('auth') && last !== 'auth' && !SECRET_WORD.test(last) && !isIn(words, APP_KEY, OTHER_KEY));
};

// it only says that the request is meant
export const isCsrfName = (name: string) => /csrf|xsrf/i.test(name);

/** A cookie that by its name is a session's or a login's. */
export const isLoginCookieName = (name: string) => !isCsrfName(name) && (isCredentialName(name) || /sess|sid$|login|remember|auth|identity|ticket/i.test(name));
