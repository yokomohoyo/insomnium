/**
 * @jest-environment node
 */
import { type ChildProcess, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { expect, it, jest } from '@jest/globals';

import { startTeamServer } from '../team/server';

const mockChildren: ChildProcess[] = [];
jest.mock('node:child_process', () => {
  const actual = jest.requireActual('node:child_process') as typeof import('node:child_process');
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      mockChildren.push(child);
      return child;
    },
  };
});
jest.setTimeout(30_000);

// (.exe: git on Windows leaves behind what it started, so it's tried there too)
const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim() || '';
const hasBackend = ['git-http-backend', 'git-http-backend.exe'].some(name => fs.existsSync(path.join(execPath, name)));

(hasBackend ? it : it.skip)('ends git when a push is dropped halfway', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-team-dropped-'));
  const { server, store } = await startTeamServer({ dataDir: dir, host: '127.0.0.1', port: 0 });
  try {
    store.addUser('kim', 'kims long password', true);
    const { port } = server.address() as AddressInfo;
    const headers = { Authorization: `Basic ${Buffer.from('kim:kims long password').toString('base64')}` };
    await fetch(`http://127.0.0.1:${port}/api/collections`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"name":"shop"}' });

    const push = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/git/shop.git/git-receive-pack', headers: { ...headers, 'Content-Type': 'application/x-git-receive-pack-request', 'Content-Length': 5000 } });
    push.on('error', () => {});
    push.write('0094');
    while (!mockChildren.length) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    // close comes once everything holding git's output has gone, what it started too
    const closed = new Promise(resolve => mockChildren[0].on('close', () => resolve('closed')));
    await new Promise(resolve => setTimeout(resolve, 300));
    push.destroy();
    let timer;
    const late = new Promise(resolve => {
      timer = setTimeout(() => resolve('still running'), 8000);
    });
    expect(await Promise.race([closed, late])).toBe('closed');
    clearTimeout(timer);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
