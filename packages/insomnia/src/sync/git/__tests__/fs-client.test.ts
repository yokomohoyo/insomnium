import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, jest } from '@jest/globals';

import { fsClient } from '../fs-client';

describe('fsClient', () => {
  it('never shows a file half written: a read while it is rewritten finds the old or the new one', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-client-'));
    const { promises: client } = fsClient(base);
    // big, as the index gets, so a plain write is caught midway
    const ours = 'a'.repeat(4 * 1024 * 1024);
    const theirs = 'b'.repeat(4 * 1024 * 1024);
    await client.writeFile('index', ours);

    const torn: number[] = [];
    for (let i = 0; i < 20; i++) {
      await Promise.all([
        client.writeFile('index', i % 2 ? ours : theirs),
        client.readFile('index', 'utf8').then(content => {
          if (content !== ours && content !== theirs) {
            torn.push((content as string).length);
          }
        }),
      ]);
    }

    expect(torn).toEqual([]);
    // nothing left over, and nothing beside the store
    expect(await client.readdir('.')).toEqual(['index']);
    expect(fs.readdirSync(path.join(base, '.insomnium-writes'))).toEqual([]);
    expect(fs.existsSync(`${base}.tmp`)).toBe(false);
  });

  it('writes a file only its owner can read, keeping an executable one executable', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-client-'));
    const { promises: client } = fsClient(base);
    await client.writeFile('config', 'x');
    await client.writeFile('run.sh', 'x', { mode: 0o755 });

    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(base, 'config')).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(base, 'run.sh')).mode & 0o777).toBe(0o700);
    }
  });

  // Windows refuses a rename over a file that's open
  it('waits for a file that is being read, rather than write over it in place', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-client-'));
    const { promises: client } = fsClient(base);
    await client.writeFile('index', 'old');
    const reader = await fs.promises.open(path.join(base, 'index'), 'r');
    const inPlace = jest.spyOn(fs.promises, 'writeFile');
    try {
      const writing = client.writeFile('index', 'new');
      await new Promise(resolve => setTimeout(resolve, 60));
      expect((await reader.readFile()).toString()).toBe('old');
      await reader.close();
      await writing;
      expect(await client.readFile('index', 'utf8')).toBe('new');
      expect(inPlace.mock.calls.map(([file]) => file)).not.toContain(path.join(base, 'index'));
    } finally {
      inPlace.mockRestore();
    }
  });
});
