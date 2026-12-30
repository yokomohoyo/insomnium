// The hosts a collection's test tools may send to (WorkspaceMeta.testHosts):
// an exact name or address, or *.example.com for its subdomains, with a port
// or else the scheme's own.
import { canonicalHost, isMetadataHost } from '../network/metadata-hosts';
import { isPlainUrl } from '../network/plain-url';

/** Whether a listed name is the host, or `*.example.com` covers it (`*` isn't either) */
export const coversHost = (pattern: string, host: string) => pattern === host || (pattern.startsWith('*.') && host.endsWith(pattern.slice(1)));

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' };

const parse = (url: string) => {
  try {
    const parsed = new URL(url);
    return DEFAULT_PORTS[parsed.protocol] && parsed.hostname ? parsed : null;
  } catch {
    return null;
  }
};

// (one to send to: its host has to be what libcurl reads it as)
const parsePlain = (url: string) => isPlainUrl(url) ? parse(url) : null;

const written = (host: string, port: string) => {
  const name = host.includes(':') ? `[${host}]` : host;
  return port ? `${name}:${port}` : name;
};

/** A URL's host as it's listed, with its port when that isn't the scheme's own; null when it has none, or none that's plain */
export const testHostOf = (url: string): string | null => {
  const parsed = parsePlain(url);
  return parsed && written(canonicalHost(parsed.hostname), parsed.port);
};

/** An entry as it's kept, or null for one that isn't a host */
export const normalizeTestHost = (entry: unknown): string | null => {
  const text = typeof entry === 'string' ? entry.trim().toLowerCase() : '';
  const wildcard = text.startsWith('*.');
  const rest = wildcard ? text.slice(2) : text;
  // an address without its brackets, as people write one
  const bare = /^[0-9a-f:.]+$/.test(rest) && (rest.match(/:/g) || []).length > 1 ? `[${rest}]` : rest;
  // (a port is digits alone: URL would drop 80 and take an empty one)
  const found = bare.match(/^(\[[0-9a-f:.]+\]|[^\s/?#@\\:*[\]{}%,]+)(?::(\d{1,5}))?$/);
  const parsed = found && parse(`http://${found[1]}/`);
  if (!found || !parsed || (found[2] && !(Number(found[2]) > 0 && Number(found[2]) < 65536))) {
    return null;
  }
  const host = canonicalHost(parsed.hostname);
  // a pattern is for names: *.1.2.3.4 and *.com cover nothing anyone means
  if (!host || (wildcard && (/^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')))) {
    return null;
  }
  return `${wildcard ? '*.' : ''}${written(host, found[2] ? String(Number(found[2])) : '')}`;
};

const split = (entry: string) => {
  const found = entry.match(/^(.*?)(?::(\d+))?$/)!;
  return entry.startsWith('[') || entry.includes('.') || !entry.includes('::')
    ? { host: found[1].replace(/^\[(.*)\]$/, '$1'), port: found[2] }
    : { host: entry, port: undefined };
};

/** Whether the hosts listed cover a URL. Metadata hosts count only when listed by name. */
export const isTestHostListed = (url: string, listed: readonly string[]): boolean => {
  const parsed = parsePlain(url);
  if (!parsed) {
    return false;
  }
  const host = canonicalHost(parsed.hostname);
  const defaultPort = DEFAULT_PORTS[parsed.protocol];
  return listed.some(entry => {
    const normalized = normalizeTestHost(entry);
    if (!normalized) {
      return false;
    }
    const pattern = split(normalized);
    return (pattern.port || defaultPort) === (parsed.port || defaultPort)
      && (isMetadataHost(host) ? pattern.host === host : coversHost(pattern.host, host));
  });
};

/** The check of a run (`checkUrl`): throws for a URL whose host isn't listed */
export const checkTestHosts = (listed: readonly string[]) => (url: string) => {
  if (!isTestHostListed(url, listed)) {
    const host = testHostOf(url);
    throw new Error(host
      ? `Not sent: ${host} isn't one of the hosts this may test`
      : "Not sent: its address isn't one this may test");
  }
};
