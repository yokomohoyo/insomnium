/**
 * @jest-environment node
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { runGit } from '../../__jest__/git-server';
import { initRepo, repoPath } from '../team/git-http';
import { startTeamServer } from '../team/server';
import type { TeamStore } from '../team/store';

jest.setTimeout(60_000);

const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim() || '';
const hasBackend = ['git-http-backend', 'git-http-backend.exe'].some(name => fs.existsSync(path.join(execPath, name)));

// Requests whose body ends after what they may do has changed
describe('a team server request that ends late', () => {
  let dir: string;
  let server: http.Server;
  let store: TeamStore;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-team-held-'));
    ({ server, store } = await startTeamServer({ dataDir: dir, host: '127.0.0.1', port: 0 }));
    store.addUser('kim', 'kims long password', true);
    store.addUser('lee', 'lees long password', true);
    store.addUser('sam', 'sams long password');
    store.addCollection('shop', 'Shop', 'kim');
    store.setRole('shop', 'sam', 'owner');
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  // sends all but the last byte, long enough for the server to have it, then
  // the last one when finished
  const hold = async (method: string, route: string, user: string, body: unknown, type = 'application/json') => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    let request!: http.ClientRequest;
    const status = new Promise<number | undefined>((resolve, reject) => {
      request = http.request({
        port: (server.address() as AddressInfo).port,
        host: '127.0.0.1',
        method,
        path: route,
        headers: {
          Authorization: `Basic ${Buffer.from(`${user}:${user}s long password`).toString('base64')}`,
          'Content-Type': type,
          'Content-Length': text.length,
        },
      }, response => {
        response.on('error', () => {}).resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
    });
    request.write(text.slice(0, -1));
    await new Promise(resolve => setTimeout(resolve, 500));
    return () => {
      request.end(text.slice(-1));
      return status;
    };
  };

  it('has the rights of when it ends', async () => {
    const makeAdmin = await hold('PUT', '/api/users/lee', 'lee', { admin: true });
    const makeUser = await hold('POST', '/api/users', 'lee', { name: 'max', admin: true });
    const makeOwner = await hold('PUT', '/api/collections/shop/members/lee', 'sam', { role: 'owner' });
    store.setAdmin('lee', false);
    store.setRole('shop', 'sam', 'viewer');

    expect(await makeAdmin()).toBe(403);
    expect(await makeUser()).toBe(403);
    expect(await makeOwner()).toBe(403);
    expect(store.user('lee')?.admin).toBe(false);
    expect(store.user('max')).toBeNull();
    expect(store.members('shop')).toEqual([{ user: 'kim', role: 'owner' }, { user: 'sam', role: 'viewer' }]);
  });

  it('is signed in when it ends', async () => {
    const makeToken = await hold('POST', '/api/tokens', 'sam', { label: 'x' });
    const changePassword = await hold('PUT', '/api/password', 'sam', { current: 'sams long password', password: 'yet another password' });
    const makeCollection = await hold('POST', '/api/collections', 'lee', { name: 'Mine' });
    store.setPassword('sam', 'reset long password');
    store.removeUser('lee');

    expect(await makeToken()).toBe(401);
    expect(await changePassword()).toBe(401);
    expect(await makeCollection()).toBe(401);
    expect(store.tokens('sam')).toEqual([]);
    expect(await store.authenticate('sam', 'reset long password')).not.toBeNull();
    expect(store.collection('mine')).toBeNull();
  });

  it('still does what it may', async () => {
    const makeToken = await hold('POST', '/api/tokens', 'sam', { label: 'x' });
    expect(await makeToken()).toBe(201);
    expect(store.tokens('sam')).toHaveLength(1);
  });

  (hasBackend ? it : it.skip)('pushes only with the role, and the password, it has when it ends', async () => {
    initRepo(dir, 'shop');
    const repo = repoPath(dir, 'shop');
    const commit = runGit(repo, 'commit-tree', '-m', 'first', runGit(repo, 'hash-object', '-w', '-t', 'tree', '--stdin'));
    const branches = ['demoted', 'reset', 'allowed'];
    branches.forEach(branch => runGit(repo, 'branch', branch, commit));
    // (deletes a branch, which needs no pack)
    const push = (branch: string) => {
      const line = `${commit} ${'0'.repeat(40)} refs/heads/${branch}\0report-status delete-refs`;
      return hold('POST', '/git/shop.git/git-receive-pack', 'sam', `${(line.length + 4).toString(16).padStart(4, '0')}${line}0000`, 'application/x-git-receive-pack-request');
    };
    const left = () => runGit(repo, 'for-each-ref', '--format=%(refname:short)').split('\n');

    // (git has answered 200 by now: what it did is what tells)
    await (await push('allowed'))();
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(left()).toEqual(['demoted', 'reset']);

    const demoted = await push('demoted');
    store.setRole('shop', 'sam', 'viewer');
    await demoted();
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(left()).toEqual(['demoted', 'reset']);

    store.setRole('shop', 'sam', 'editor');
    const reset = await push('reset');
    store.setPassword('sam', 'reset long password');
    await reset();
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(left()).toEqual(['demoted', 'reset']);
  });

  it('gives no user for a password that was changed while it was checked', async () => {
    const checked = store.userOfPassword('sam', 'sams long password');
    store.setPassword('sam', 'reset long password');
    expect(await checked).toBeNull();
  });
});
