/**
 * @jest-environment node
 */
import { expect, it, jest } from '@jest/globals';

const mockHandlers = new Map<string, (...args: unknown[]) => unknown>();
const mockOpenExternal = jest.fn();
jest.mock('electron', () => ({
  ...(jest.requireActual('electron') as object),
  ipcMain: {
    on: (channel: string, handler: (...args: unknown[]) => unknown) => mockHandlers.set(channel, handler),
    once: () => {},
    handle: () => {},
  },
  shell: { openExternal: mockOpenExternal },
}));

it('opens web links in the browser, and nothing else, without throwing', () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  require('../main').registerMainHandlers();
  const open = mockHandlers.get('openInBrowser')!;
  // an error here is uncaught in the main process, which shows Electron's error box
  for (const href of ['docs/readme.md', '#usage', '', null, undefined, 'file:///etc/passwd', 'mailto:kim@example.com']) {
    open({}, href);
  }
  expect(mockOpenExternal).not.toHaveBeenCalled();
  open({}, 'https://example.com/docs');
  expect(mockOpenExternal).toHaveBeenCalledWith('https://example.com/docs');
});
