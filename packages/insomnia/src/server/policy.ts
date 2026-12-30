import { coversHost } from '../common/test-hosts';
import { redactUrl } from '../main/mcp/tools/util';
import { canonicalHost, isMetadataHost } from '../network/metadata-hosts';
import { isPlainUrl } from '../network/plain-url';

/**
 * The headless server's request policy. Only http and https, only to the
 * allowed hosts: exact names or addresses, `*.example.com` for subdomains, or
 * `*` for any. Metadata hosts need listing by name even with `*`; unless one
 * is, no connection goes to a metadata address, whatever name leads there
 * (server.ts sets that guard).
 */
export const makeHostPolicy = (allowedHosts: string[]) => (url: string) => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Refusing to send to '${redactUrl(url)}': not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Refusing to send to '${redactUrl(url)}': only http and https are allowed`);
  }
  // (this sees a URL before it's encoded, too: what's sent has to be plain as it is)
  if (!isPlainUrl(url, { international: true })) {
    throw new Error(`Refusing to send to '${redactUrl(url)}': its host isn't written plainly, so it can't be checked`);
  }
  const host = canonicalHost(parsed.hostname);
  const listed = allowedHosts.some(pattern => coversHost(pattern, host));
  if (isMetadataHost(host) && !listed) {
    throw new Error(`Refusing to send to ${host}: cloud metadata hosts are blocked unless INSOMNIUM_ALLOWED_HOSTS lists them`);
  }
  if (!listed && !allowedHosts.includes('*')) {
    throw new Error(`Refusing to send to ${host}: it is not in INSOMNIUM_ALLOWED_HOSTS`);
  }
};
