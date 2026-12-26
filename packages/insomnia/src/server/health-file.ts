import fs from 'fs';

// Where the server listens, for the image's HEALTHCHECK: the port and host can
// be given as arguments, which it can't see. (Only when INSOMNIUM_HEALTH_FILE
// says where to write it, as the image does.)
export function writeHealthFile({ host, port, tls }: { host: string; port: number; tls?: unknown }) {
  const file = process.env.INSOMNIUM_HEALTH_FILE;
  if (!file) {
    return;
  }
  // every address: this container's own loopback is one
  const at = host === '0.0.0.0' || host === '::' || !host ? '127.0.0.1' : host;
  try {
    fs.writeFileSync(file, `${tls ? 'https' : 'http'}://${at.includes(':') ? `[${at}]` : at}:${port}/health`);
  } catch (err) {
    // a read-only file system: the check uses the environment's port, as before
    console.warn(`[server] could not write ${file}: ${(err as Error).message}`);
  }
}
