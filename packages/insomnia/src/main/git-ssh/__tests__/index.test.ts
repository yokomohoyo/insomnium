import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';

const mockAskInApp = jest.fn<(options: Electron.MessageBoxOptions, signal: AbortSignal) => Promise<boolean>>();
jest.mock('../../mcp/ask-in-app', () => ({ askInApp: (options: Electron.MessageBoxOptions, signal: AbortSignal) => mockAskInApp(options, signal) }));

const { askToTrust } = require('..') as typeof import('..');

const page = Object.assign(new EventEmitter(), { isDestroyed: () => false });
const window = { webContents: page, isDestroyed: () => false } as unknown as Electron.BrowserWindow;
const host = (name: string) => ({ host: name, keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc', otherTypesKnown: false });

describe('askToTrust', () => {
  beforeEach(() => {
    mockAskInApp.mockReset();
    jest.spyOn(electron.BrowserWindow, 'getFocusedWindow').mockReturnValue(window);
  });

  it("asks in the app's own dialog, saying what is remembered and where, with Cancel as the default", async () => {
    mockAskInApp.mockResolvedValue(true);

    expect(await askToTrust(window, host('one.example.com'), '/data/ssh/known_hosts')).toBe(true);

    const [options] = mockAskInApp.mock.calls[0];
    expect(options).toMatchObject({ message: 'Trust one.example.com?', buttons: ['Trust and Connect', 'Cancel'], defaultId: 1, cancelId: 1 });
    expect(options.detail).toContain('SHA256:abc');
    expect(options.detail).toContain("remembers this key and won't ask about it again");
    expect(options.detail).toContain('/data/ssh/known_hosts');
    // nothing left listening
    expect(page.eventNames()).toEqual([]);
  });

  it("doesn't ask again about a key that was turned down", async () => {
    mockAskInApp.mockResolvedValue(false);

    expect(await askToTrust(window, host('two.example.com'), 'list')).toBe(false);
    expect(await askToTrust(window, host('two.example.com'), 'list')).toBe(false);

    expect(mockAskInApp).toHaveBeenCalledTimes(1);
  });

  it("isn't a yes, or turned down for good, when the page goes away", async () => {
    mockAskInApp.mockImplementationOnce((_options, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(false))));
    const answer = askToTrust(window, host('three.example.com'), 'list');
    page.emit('did-navigate');
    expect(await answer).toBe(false);

    mockAskInApp.mockResolvedValue(true);
    expect(await askToTrust(window, host('three.example.com'), 'list')).toBe(true);
  });
});
