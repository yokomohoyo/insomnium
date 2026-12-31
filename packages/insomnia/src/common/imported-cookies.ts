import type { Cookie, CookieJar } from '../models/cookie-jar';
import { hasTemplate } from '../network/set-cookie-util';
import { canReadTemplate } from '../templating';
import { unmarked } from '../templating/literal';
import { type LeftOut, shownName } from '../utils/importers/left-out';
import { canonicalCookieDomain, readCookie } from './cookies';

// The cookies of a jar in a file, which can hold anything

const isPlainText = (text: string) => !/[\x00-\x1f\x7f-\x9f]/.test(text);
const isTemplate = (text: string) => /\{[{%#]/.test(text);

// As a jar looks it up, however many dots are before it
const plainDomain = (domain: string) => (isTemplate(domain) ? domain : canonicalCookieDomain(domain).replace(/^[.\s]+/, ''));

const leftOutCookie = (cookie: unknown, why: string): LeftOut => {
  const name = shownName((cookie as Partial<Cookie> | null)?.key);
  return { what: 'Cookie', ...(name ? { name } : {}), why };
};

// The cookie, made of what a cookie has, or null for one that couldn't be sent
const cleanCookie = (raw: unknown): Cookie | null => {
  const read = readCookie(raw);
  if (!read) {
    return null;
  }
  const { key: givenKey, value = '', domain = '', path = '', extensions, id, ...rest } = read;
  const key = givenKey.trim();
  if (![key, value, domain, path].every(isPlainText) || (!isTemplate(key) && /[;=]/.test(key)) || (!isTemplate(value) && value.includes(';'))) {
    return null;
  }
  const kept = extensions?.filter(text => isPlainText(text) && !isTemplate(text));
  return {
    ...rest,
    key,
    value,
    domain: plainDomain(domain),
    path: path.startsWith('/') || isTemplate(path) ? path : '/',
    ...(kept?.length ? { extensions: kept } : {}),
    ...(id && /^[\w-]{1,100}$/.test(id) ? { id } : {}),
  } as Cookie;
};

const readable = async ({ key, value, domain, path }: Cookie) =>
  (await Promise.all([key, value, domain, path].filter(isTemplate).map(canReadTemplate))).every(Boolean);

/** A file's cookies that can be sent, and those left out. One that can't be read would stop every send. */
export const usableCookies = async ({ cookies }: Pick<CookieJar, 'cookies'>) => {
  const usable: Cookie[] = [];
  const leftOut: LeftOut[] = [];
  for (const raw of Array.isArray(cookies) ? cookies as unknown[] : []) {
    const cookie = cleanCookie(raw);
    if (cookie && await readable(cookie)) {
      usable.push(cookie);
    } else {
      leftOut.push(leftOutCookie(raw, 'it could not be sent as it is in the file'));
    }
  }
  return { cookies: usable, leftOut };
};

const overlap = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * The jars' cookies to add to those a collection has, whose own always stay:
 * one of a name it has for the same site is left out, and so is one with a
 * template, as what that comes to isn't known here.
 */
export const mergeCookies = (existing: Cookie[], jars: Pick<CookieJar, 'cookies'>[]) => {
  const added: Cookie[] = [];
  const leftOut: LeftOut[] = [];
  const ids = new Set(existing.map(({ id }) => id));
  const nameOf = (key: string) => unmarked(key).trim();
  // the domains each name has a cookie for; one with a template for a name can be any
  const domainsByName = new Map<string, string[]>();
  const ofAnyName: string[] = [];
  for (const { key, domain } of existing) {
    const name = nameOf(String(key ?? ''));
    const domains = isTemplate(String(key)) ? ofAnyName : domainsByName.get(name) || [];
    domains.push(plainDomain(String(domain ?? '')));
    if (domains !== ofAnyName) {
      domainsByName.set(name, domains);
    }
  }
  const addedKeys = new Set<string>();
  for (const raw of jars.flatMap(({ cookies }) => (Array.isArray(cookies) ? cookies : []))) {
    const cookie = cleanCookie(raw);
    // (without a name, its value is sent as if it were one)
    if (!cookie || !nameOf(cookie.key) || !cookie.domain) {
      leftOut.push(leftOutCookie(raw, 'it could not be sent as it is in the file'));
      continue;
    }
    if (hasTemplate(cookie) || isTemplate(cookie.value)) {
      leftOut.push(leftOutCookie(raw, 'it has a template: add it yourself in Manage Cookies'));
      continue;
    }
    const name = nameOf(cookie.key);
    if ([...(domainsByName.get(name) || []), ...ofAnyName].some(domain => isTemplate(domain) || overlap(domain, cookie.domain))) {
      leftOut.push(leftOutCookie(raw, 'the collection has a cookie of this name for that site'));
      continue;
    }
    // the first of the file's own that are the same
    const same = JSON.stringify([name, cookie.domain, cookie.path]);
    if (addedKeys.has(same)) {
      continue;
    }
    addedKeys.add(same);
    const { id, ...rest } = cookie;
    // (the model gives one without an id its own)
    added.push(id && !ids.has(id) ? cookie : rest as Cookie);
    ids.add(id);
  }
  return { added, leftOut };
};
