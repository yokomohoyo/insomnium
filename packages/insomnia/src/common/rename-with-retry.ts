import { rename } from 'node:fs/promises';

// Windows can refuse a rename for a while: a folder whose files antivirus is
// scanning, or a file that something has open. graceful-fs retries for the same reason.
export async function renameWithRetry(from: string, to: string, retryMs: number) {
  const start = Date.now();
  for (let wait = 10; ; wait = Math.min(wait + 10, 100)) {
    try {
      return await rename(from, to);
    } catch (err) {
      const busy = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(err.code);
      if (!busy || Date.now() - start >= retryMs) {
        throw err;
      }
    }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}
