/**
 * @jest-environment node
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { ownDataFolder } from '../data-folder';

const fakeProcess = (env: Record<string, string> = {}) =>
  Object.assign(new EventEmitter(), { env, exit: jest.fn() }) as unknown as NodeJS.Process & EventEmitter;

describe('ownDataFolder()', () => {
  const made: string[] = [];
  const start = (env?: Record<string, string>) => {
    const proc = fakeProcess(env);
    ownDataFolder(proc);
    const folder = proc.env.INSOMNIA_DATA_PATH!;
    made.push(folder);
    return { proc, folder };
  };
  afterEach(() => made.splice(0).forEach(folder => fs.rmSync(folder, { recursive: true, force: true })));

  it('makes a folder for the command, which goes when it exits', () => {
    const { proc, folder } = start();
    expect(path.dirname(folder)).toBe(os.tmpdir());
    if (process.platform !== 'win32') {
      expect(fs.statSync(folder).mode & 0o777).toBe(0o700);
    }
    fs.mkdirSync(path.join(folder, 'responses'));
    fs.writeFileSync(path.join(folder, 'responses', 'one.timeline'), 'Authorization: Bearer x');
    proc.emit('exit', 1);
    expect(fs.existsSync(folder)).toBe(false);
    // another command's isn't touched
    expect(start().folder).not.toBe(folder);
  });

  it('leaves a folder that was named alone', () => {
    const named = fs.mkdtempSync(path.join(os.tmpdir(), 'named-'));
    const { proc, folder } = start({ INSOMNIA_DATA_PATH: named });
    expect(folder).toBe(named);
    proc.emit('exit', 0);
    proc.emit('SIGTERM');
    expect(fs.existsSync(named)).toBe(true);
    expect(proc.exit).not.toHaveBeenCalled();
  });

  it('exits on a signal, unless the command handles it', () => {
    const { proc } = start();
    proc.emit('SIGINT');
    expect(proc.exit).toHaveBeenLastCalledWith(130);
    proc.emit('SIGTERM');
    expect(proc.exit).toHaveBeenLastCalledWith(143);

    const { proc: serving } = start();
    const stop = jest.fn();
    serving.once('SIGTERM', stop);
    serving.emit('SIGTERM');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(serving.exit).not.toHaveBeenCalled();
    // it was handled once: a second one ends it
    serving.emit('SIGTERM');
    expect(serving.exit).toHaveBeenCalledWith(143);
  });
});
