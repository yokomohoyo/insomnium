/**
 * @jest-environment node
 */
import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { gitHandler } from '../team/git-http';
import type { TeamStore, User } from '../team/store';

// a git that answers when it's told to, also after it was stopped
const mockGit: any = Object.assign(new EventEmitter(), { kill: () => {}, pid: undefined });
jest.mock('node:child_process', () => ({
  ...(jest.requireActual('node:child_process') as object),
  spawn: () => mockGit,
  spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
}));

const user = { name: 'sam', admin: false } as User;

describe('a push that is refused on its way', () => {
  let role: string;
  const store = { roleOf: () => role, user: () => user, signInMark: () => 'mark' } as unknown as TeamStore;
  let req: PassThrough;
  let answer: { statuses: number[]; ended: number };

  beforeEach(() => {
    role = 'owner';
    mockGit.removeAllListeners();
    Object.assign(mockGit, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
    req = Object.assign(new PassThrough(), { method: 'POST', headers: {}, socket: {}, complete: false });
    answer = { statuses: [], ended: 0 };
    const res = Object.assign(new EventEmitter(), {
      headersSent: false,
      destroyed: false,
      writeHead(status: number) {
        if (this.headersSent) {
          throw new Error('Cannot write headers after they are sent to the client');
        }
        this.headersSent = true;
        answer.statuses.push(status);
      },
      write: () => true,
      end: () => answer.ended++,
    });
    gitHandler(store, 'data')(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse, user, { slug: 'shop', rest: '/git-receive-pack' }, new URLSearchParams());
  });
  afterEach(() => {
    delete process.env.INSOMNIUM_TEAM_MAX_PUSH_MB;
  });

  const tick = () => new Promise(resolve => setImmediate(resolve));
  const lateAnswer = async () => {
    mockGit.stdout.emit('data', Buffer.from('Content-Type: text/plain\r\n\r\nlate'));
    mockGit.emit('close', 1);
    await tick();
  };

  it('has one answer when the role went, whatever git says after it', async () => {
    role = 'viewer';
    req.write('pack');
    await tick();
    await lateAnswer();
    expect(answer).toEqual({ statuses: [403], ended: 1 });
  });

  it('has one answer when it is too big, whatever git says after it', async () => {
    process.env.INSOMNIUM_TEAM_MAX_PUSH_MB = '0.000001';
    req.write('a pack of more than a byte');
    await tick();
    await lateAnswer();
    expect(answer).toEqual({ statuses: [413], ended: 1 });
  });

  it('gives what git says otherwise', async () => {
    req.write('pack');
    await tick();
    await lateAnswer();
    expect(answer).toEqual({ statuses: [200], ended: 1 });
  });
});
