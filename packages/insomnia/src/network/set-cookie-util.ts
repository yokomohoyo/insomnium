import { canonicalCookieDomain, cookiesFromJar, jarFromCookies } from '../common/cookies';
import { createQueue } from '../common/one-at-a-time';
import * as models from '../models';
import type { Cookie, CookieJar } from '../models/cookie-jar';
import { asLiteral } from '../templating/literal';

export const addSetCookiesToToughCookieJar = async ({ setCookieStrings, currentUrl, cookieJar }: any) => {
  const rejectedCookies: string[] = [];
  const jar = jarFromCookies(cookieJar.cookies);
  for (const setCookieStr of setCookieStrings) {
    try {
      jar.setCookieSync(setCookieStr, currentUrl);
    } catch (err) {
      if (err instanceof Error) {
        rejectedCookies.push(err.message);
      }
    }
  }
  const cookies = (await cookiesFromJar(jar)) as Cookie[];
  return { cookies, rejectedCookies };
};

const inTurn = createQueue();
export const hasTemplate = (cookie: Cookie) => [cookie.key, cookie.domain, cookie.path].some(value => /{[{%#]/.test(String(value)));
export const sameCookie = (a: Cookie, b: Cookie) =>
  a.key === b.key && a.path === b.path && canonicalCookieDomain(a.domain || '') === canonicalCookieDomain(b.domain || '');

/** Changes the cookies of a jar as it's stored now: others may have changed since it was read */
export const changeCookies = (cookieJarId: string, change: (cookies: Cookie[]) => Cookie[]) => inTurn(cookieJarId, async () => {
  const jar = await models.cookieJar.getById(cookieJarId);
  if (jar) {
    await models.cookieJar.update(jar, { cookies: change(jar.cookies) });
  }
});

/**
 * Saves the cookies a response set in the jar as it's stored now. `sent` is the
 * jar its request was rendered with: that has the cookies' templates filled in,
 * and is from before whatever changed while the request was under way. The jar is
 * rendered for each send, so what the server set is kept as text, not a template.
 */
export const storeResponseCookies = (sent: CookieJar, given: SetCookies[]) => inTurn(sent._id, async () => {
  const jar = await models.cookieJar.getById(sent._id);
  // (a test user's was replaced: these are the last user's)
  if (jar && (!jar.testUserRole || jar.created === sent.created)) {
    await models.cookieJar.update(jar, { cookies: await withResponseCookies(jar.cookies, sent, given) });
  }
});

interface SetCookies {
  setCookieStrings: string[];
  currentUrl: string;
}

/** A jar's cookies with those that responses to requests sent with it set */
export const withResponseCookies = async (stored: Cookie[], sent: CookieJar, given: SetCookies[]) => {
  const responses = given.map(response => ({ ...response, setCookieStrings: response.setCookieStrings.map(text => (/\{[{%#]/.test(text) ? asLiteral(text) : text)) }));
  // a stored cookie that a new one replaces, but for a template in its name or place
  let set: Cookie[] = [];
  for (const response of responses) {
    set = (await addSetCookiesToToughCookieJar({ ...response, cookieJar: { cookies: set } })).cookies;
  }
  const replaced = new Set(stored.filter(hasTemplate).map(({ id }) => id)
    .filter(id => id && sent.cookies.some(cookie => cookie.id === id && set.some(one => sameCookie(one, cookie)))));
  let cookies = stored.filter(({ id }) => !replaced.has(id));
  for (const response of responses) {
    cookies = (await addSetCookiesToToughCookieJar({ ...response, cookieJar: { cookies } })).cookies;
  }
  return cookies;
};
