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
      cookies: (cookies as CookieModel[]).map(cookie => {
        const plain = cookie instanceof Cookie ? cookie.toJSON() : cookie;
        if (!plain) {
          return plain;
        }
        return {
          ...plain,
          ...(typeof plain.domain === 'string' ? { domain: canonicalCookieDomain(plain.domain) } : {}),
          // (as the cookie editor stored a session cookie's once)
          ...(plain.expires === null ? { expires: 'Infinity' } : {}),
        };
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
