import { Cookie, CookieJar, type CookieJSON } from 'tough-cookie';

import type { Cookie as CookieModel } from '../models/cookie-jar';

/**
 * Get a list of cookie objects from a request.jar()
 */
export const cookiesFromJar = (cookieJar: CookieJar): Promise<CookieJSON[]> => {
  return new Promise(resolve => {
    cookieJar.store.getAllCookies((err, cookies) => {
      if (err) {
        console.warn('Failed to get cookies form jar', err);
        resolve([]);
      } else {
        // NOTE: Perform toJSON so we have a plain JS object instead of Cookie instance
        resolve(cookies.map(cookie => cookie.toJSON()));
      }
    });
  });
};

/**
 * A cookie's domain as a jar looks it up: with no dot before it, in lower case.
 * One with a template tag in it is left as it is.
 */
export const canonicalCookieDomain = (domain: string) => /{[{%#]/.test(domain) ? domain : domain.trim().replace(/^\./, '').toLowerCase();

const textOf = (value: unknown) => (typeof value === 'number' ? String(value) : typeof value === 'string' ? value : undefined);

// A date a jar can read, or Infinity for none
const dateOf = (value: unknown) => {
  if (value === 'Infinity' || value === Infinity) {
    return 'Infinity';
  }
  const date = typeof value === 'string' || typeof value === 'number' || value instanceof Date ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
};

/**
 * What a cookie has, each of the type it is there, from a stored cookie or a
 * file's, which can have anything. Null for one that isn't a cookie: a jar takes
 * all of them or none.
 */
export const readCookie = (cookie: unknown) => {
  const given = cookie && typeof cookie === 'object' ? cookie as Record<string, unknown> : {};
  const key = textOf(given.key);
  const texts = { value: textOf(given.value), domain: textOf(given.domain), path: textOf(given.path) };
  const isMissing = (value: unknown) => value === undefined || value === null;
  if (key === undefined || Object.entries(texts).some(([name, text]) => text === undefined && !isMissing(given[name]))) {
    return null;
  }
  const expires = given.expires === null ? 'Infinity' : dateOf(given.expires);
  const [creation, lastAccessed] = [given.creation, given.lastAccessed].map(date => (date === 'Infinity' ? undefined : dateOf(date)));
  const { maxAge } = given;
  return {
    key,
    ...Object.fromEntries(Object.entries(texts).filter(([, text]) => text !== undefined)) as Partial<typeof texts>,
    ...(expires ? { expires } : {}),
    ...(creation ? { creation } : {}),
    ...(lastAccessed ? { lastAccessed } : {}),
    ...(Number.isFinite(maxAge) || maxAge === 'Infinity' || maxAge === '-Infinity' ? { maxAge: maxAge as number | string } : {}),
    ...Object.fromEntries(['secure', 'httpOnly', 'hostOnly', 'pathIsDefault'].filter(flag => !isMissing(given[flag])).map(flag => [flag, !!given[flag]])),
    ...(['strict', 'lax', 'none'].includes(String(textOf(given.sameSite)).toLowerCase()) ? { sameSite: given.sameSite as string } : {}),
    ...(Array.isArray(given.extensions) ? { extensions: given.extensions.filter((text): text is string => typeof text === 'string') } : {}),
    ...(typeof given.id === 'string' ? { id: given.id } : {}),
  };
};

/**
 * Get a request.jar() from a list of cookie objects
 */
export const jarFromCookies = (cookies: Cookie[] | CookieModel[]) => {
  let jar: CookieJar;

  try {
    // For some reason, fromJSON modifies `cookies`.
    // Create a copy first just to be sure.
    // (a domain typed in the cookie editor can be ".Example.com")
    const copy = JSON.stringify({
      cookies: (cookies as CookieModel[]).flatMap(cookie => {
        // (one that can't be read is skipped, and the rest still sent)
        const plain = readCookie(cookie);
        return plain ? [{ ...plain, ...(plain.domain === undefined ? {} : { domain: canonicalCookieDomain(plain.domain) }) }] : [];
      }),
    });
    jar = CookieJar.fromJSON(copy);
  } catch (error) {
    console.log('[cookies] Failed to initialize cookie jar', error);
    jar = new CookieJar() as CookieJar;
  }

  jar.looseMode = true;

  return jar;
};

export const cookieToString = (cookie: Parameters<typeof Cookie.fromJSON>[0] | Cookie) => {
  // Cookie can either be a plain JS object or Cookie instance
  if (!(cookie instanceof Cookie)) {
    cookie = Cookie.fromJSON(cookie) as Cookie;

    if (cookie === null) {
      throw new Error(`Unable to read cookie: ${cookie}`);
    }
  }
  let str = cookie.toString();

  // tough-cookie toString() doesn't put domain on all the time.
  // This hack adds when tough-cookie won't
  if ((cookie as Cookie).domain && (cookie as Cookie).hostOnly) {
    str += `; Domain=${(cookie as Cookie).domain}`;
  }

  return str;
};
