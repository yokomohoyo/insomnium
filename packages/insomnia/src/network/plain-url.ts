// Whoever checks a URL's host reads it as the WHATWG says, and libcurl, which
// sends to it, by rules of its own. A check only holds for a URL whose host
// both find the same.

/**
 * Whether the host can be read in one way only: scheme://[user@]host, in plain
 * characters. An international name has more than one ASCII form, by the version
 * of its rules: only its xn-- one is plain, unless it's converted before it's sent.
 */
export const isPlainUrl = (url: string, { international = false } = {}) => {
  const authority = url.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]+)/i)?.[1];
  if (!authority || /[\\\s\p{Cc}]/u.test(authority)) {
    return false;
  }
  const [host, user, ...more] = authority.split('@').reverse();
  return host !== '' && user !== '' && !more.length && !host.includes('%') && (international || /^[\x21-\x7e]+$/.test(host));
};

/** For a URL that's checked before it's sent: throws for one that isn't plain */
export const assertPlainUrl = (url: string) => {
  if (!isPlainUrl(url)) {
    throw new Error("Not sent: its host isn't written plainly, so it can't be checked. Write the address as https://host/path, and an international host name in its xn-- form.");
  }
};
