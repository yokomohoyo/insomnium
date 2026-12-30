import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Process = Pick<NodeJS.Process, 'env' | 'on' | 'listenerCount' | 'exit'>;

// Response bodies and timelines are written to the data folder, credentials
// and all. Unless INSOMNIA_DATA_PATH names one, a command gets a folder of its
// own that only its user can read, and that goes when the command ends.
export function ownDataFolder(proc: Process = process) {
  if (proc.env.INSOMNIA_DATA_PATH) {
    return;
  }
  let folder: string;
  try {
    // (made with mode 0700)
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-server-data-'));
  } catch {
    // a read-only file system: a command that writes nothing still works
    return;
  }
  proc.env.INSOMNIA_DATA_PATH = folder;
  proc.on('exit', () => {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch (err) {
      console.warn(`[server] could not remove ${folder}: ${(err as Error).message}`);
    }
  });
  // a signal ends a process without 'exit', unless the command handles it (a
  // server that closes first, a load test that reports)
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    proc.on(signal, () => {
      if (proc.listenerCount(signal) === 1) {
        proc.exit(code);
      }
    });
  }
}
