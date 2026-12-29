import type { ClientRequest } from 'http';
import type WebSocket from 'ws';

import { isMetadataHost } from '../../network/metadata-hosts';

// What a WebSocket handshake does on each redirect. ws drops the Authorization
// and Cookie headers itself on a change of host (or from wss to ws) only while
// nothing listens for 'redirect', so this listener does it too, and the other
// headers auth added (an API key's, say: authHeaders); and, for an MCP client,
// it refuses a redirect to a cloud metadata address. A client certificate can't be
// taken back like a header (ws uses the same TLS options again), so with one a
// redirect to another host is refused.
export const onWebSocketRedirect = (ws: Pick<WebSocket, 'on'>, originalUrl: string, { refuseMetadata, authHeaders = [], hasCertificate = false }: { refuseMetadata: boolean; authHeaders?: string[]; hasCertificate?: boolean }) => {
  const original = new URL(originalUrl);
  ws.on('redirect', (url: string, request: ClientRequest) => {
    const next = new URL(url);
    if (refuseMetadata && isMetadataHost(next.hostname)) {
      request.destroy(new Error(`Refusing to connect to ${next.hostname}: cloud metadata addresses are blocked`));
      return;
    }
    const sameHost = next.host === original.host;
    if (hasCertificate && !sameHost) {
      request.destroy(new Error(`Not following the redirect to ${next.host}: the client certificate is for ${original.host}`));
      return;
    }
    if (!sameHost || (original.protocol === 'wss:' && next.protocol !== 'wss:')) {
      for (const name of ['authorization', 'cookie', ...authHeaders]) {
        request.removeHeader(name);
      }
    }
    if (!sameHost && request.getHeader('host') !== undefined && request.getHeader('host') !== next.host) {
      request.setHeader('host', next.host);
    }
  });
};
