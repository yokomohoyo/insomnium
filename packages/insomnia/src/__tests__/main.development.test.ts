import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'events';

import { appPageUrl } from '../main/ipc/app-senders';

const mockWindows: { webContents: unknown }[] = [];
const createMockWindow = () => {
  const window = {
    isMinimized: () => false,
    restore: jest.fn(),
    focus: jest.fn(),
    webContents: Object.assign(new EventEmitter(), { send: jest.fn(), getType: () => 'window' }),
  };
  mockWindows.push(window);
  return window;
};
// What windowUtils.getOrCreateWindow() returns; replaced to open a new window
let mockWindow = createMockWindow();

const mockStartupSteps: string[] = [];
let mockGotLock = true;

jest.mock('electron', () => {
  const { EventEmitter } = jest.requireActual('events') as typeof import('events');
  const app = Object.assign(new EventEmitter(), {
    setPath: () => {},
    getPath: () => '/tmp',
    setAsDefaultProtocolClient: () => true,
    requestSingleInstanceLock: () => mockGotLock,
    getLocale: () => 'en-US',
    quit: () => mockStartupSteps.push('quit'),
  });
  const ipcMain = Object.assign(new EventEmitter(), { handle: () => {} });
  const session = {
    defaultSession: {
      setSpellCheckerDictionaryDownloadURL: () => {},
      webRequest: { onBeforeSendHeaders: () => {} },
    },
  };
  const BrowserWindow = {
    fromWebContents: (contents: unknown) => mockWindows.find(window => window.webContents === contents) || null,
  };
  const electron = { app, ipcMain, session, BrowserWindow, nativeTheme: {} };
  return { __esModule: true, default: electron, ...electron };
});
jest.mock('electron-context-menu', () => () => {});
jest.mock('electron-devtools-installer', () => ({}));
jest.mock('../common/log', () => ({ __esModule: true, default: { info: () => {} }, initializeLogging: () => {} }));
jest.mock('../common/database', () => ({
  database: { init: async () => mockStartupSteps.push('database.init'), onChange: () => {} },
}));
jest.mock('../main/backup', () => ({ backupDataIfVersionChanged: async () => mockStartupSteps.push('backup') }));
jest.mock('../main/snapshots', () => ({ restorePendingSnapshot: async () => mockStartupSteps.push('restore'), scheduleSnapshots: () => {} }));
jest.mock('../main/ipc/electron', () => ({ registerElectronHandlers: () => {} }));
const mockCloseCallsOf = jest.fn();
const mockCloseWebSocketConnectionsOf = jest.fn();
const mockCloseCurlConnectionsOf = jest.fn();
jest.mock('../main/ipc/grpc', () => ({ closeCallsOf: (id: number) => mockCloseCallsOf(id), registergRPCHandlers: () => {} }));
jest.mock('../main/ipc/main', () => ({ registerMainHandlers: () => {} }));
jest.mock('../main/network/curl', () => ({ closeCurlConnectionsOf: (id: number) => mockCloseCurlConnectionsOf(id), registerCurlHandlers: () => {} }));
jest.mock('../main/network/websocket', () => ({ closeWebSocketConnectionsOf: (id: number) => mockCloseWebSocketConnectionsOf(id), registerWebSocketHandlers: () => {} }));
jest.mock('../main/network/mcp-client', () => ({ registerMcpClientHandlers: () => {} }));
jest.mock('../main/git-ssh', () => ({ registerGitSshHandlers: () => {} }));
jest.mock('../main/plugin-sandbox', () => ({ registerPluginSandboxHandlers: () => {} }));
jest.mock('../main/folder-sync', () => ({ registerFolderSyncHandlers: () => {}, restoreFolderSyncs: async () => {} }));
jest.mock('../network/o-auth-2/redact', () => ({ redactStoredTokenResponses: async () => {} }));
jest.mock('../main/web-hardening', () => ({ hardenWebContents: () => {}, lockDownSession: () => {} }));
jest.mock('../main/mcp/server', () => ({ getRunningMcpServer: () => null }));
jest.mock('../main/window-utils', () => ({ init: () => {}, getOrCreateWindow: () => mockWindow, createMenu: () => {} }));
jest.mock('../models/index', () => ({
  types: () => [],
  stats: { get: async () => ({}) },
  settings: { type: 'Settings', getOrCreate: async () => ({ mcpEnabled: false }) },
}));

const startApp = () => {
  require('../main.development');
  return jest.requireMock('electron') as { app: EventEmitter; ipcMain: EventEmitter };
};

// an IPC event from the app's page in the current window (main/ipc/app-senders.ts)
const fromApp = (window = mockWindow) => ({ sender: window.webContents, senderFrame: { url: appPageUrl(), parent: null } });

const waitForLaunch = async (ipcMain: EventEmitter) => {
  while (!ipcMain.listenerCount('halfSecondAfterAppStart')) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

// Each test loads the main process afresh, and the first load compiles it: on
// a busy machine (the whole suite on Windows) that alone can pass 5 seconds
jest.setTimeout(30_000);

describe('main.development deep links', () => {
  const { argv } = process;
  beforeEach(() => {
    mockWindow = createMockWindow();
    process.argv = [argv[0]];
    delete process.env.PLAYWRIGHT;
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    process.argv = argv;
    delete process.env.PLAYWRIGHT;
  });

  it('delivers a link that launched the app on macOS once the renderer is ready', async () => {
    const { app, ipcMain } = startApp();
    const event = { preventDefault: jest.fn() };
    const url = 'insomnia://app/import?uri=https%3A%2F%2Fexample.com%2Fspec.yaml';

    // 'open-url' fires before 'ready' on a cold start
    app.emit('open-url', event, url);
    expect(event.preventDefault).toHaveBeenCalled();

    app.emit('ready');
    await waitForLaunch(ipcMain);
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();
    expect(mockWindow.focus).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
    // The window is brought to the front as the held link opens
    expect(mockWindow.focus).toHaveBeenCalled();
  });

  it('delivers links straight away once the renderer is ready', async () => {
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());

    app.emit('open-url', { preventDefault: () => {} }, 'insomnia://app/alert?title=hi');
    expect(mockWindow.focus).toHaveBeenCalled();
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', 'insomnia://app/alert?title=hi');
  });

  it('delivers only the link from a command line that launched the app', async () => {
    const url = 'insomnia://app/alert?title=ColdStart';
    // The AppImage and snap launchers put --no-sandbox before the URL
    process.argv = ['/opt/Insomnium/insomnium', '--no-sandbox', url];
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it('holds a link from a second instance until the renderer is ready', async () => {
    const url = 'insomnia://app/alert?title=Second';
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);

    app.emit('second-instance', {}, ['/opt/Insomnium/insomnium', '--no-sandbox', url]);
    expect(mockWindow.focus).toHaveBeenCalled();
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it('holds a link that opens a new window until that window is listening', async () => {
    const url = 'insomnia://app/alert?title=NoWindow';
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());

    // On macOS the app keeps running with all windows closed, so the link gets a new window
    const firstWindow = mockWindow;
    mockWindow = createMockWindow();
    app.emit('open-url', { preventDefault: () => {} }, url);
    expect(mockWindow.focus).toHaveBeenCalled();
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
    expect(firstWindow.webContents.send).not.toHaveBeenCalled();
  });

  it('holds a link from a second instance that opens a new window', async () => {
    const url = 'insomnia://app/alert?title=SecondNoWindow';
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());

    mockWindow = createMockWindow();
    app.emit('second-instance', {}, ['/opt/Insomnium/insomnium', url]);
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it('holds a link from a second instance that arrives while the data is still loading', async () => {
    const url = 'insomnia://app/alert?title=Early';
    const { app, ipcMain } = startApp();
    app.emit('ready');
    // The backup and the database are not done yet
    app.emit('second-instance', {}, ['/opt/Insomnium/insomnium', url]);
    await waitForLaunch(ipcMain);
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it('holds links while a window reloads', async () => {
    const url = 'insomnia://app/alert?title=Reload';
    const { app, ipcMain } = startApp();
    app.emit('web-contents-created', {}, mockWindow.webContents);
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());

    mockWindow.webContents.emit('did-navigate');
    app.emit('open-url', { preventDefault: () => {} }, url);
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it('delivers command line links only once when more windows become ready', async () => {
    const url = 'insomnia://app/alert?title=Once';
    process.argv = ['/opt/Insomnium/insomnium', url];
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);

    const secondWindow = createMockWindow();
    ipcMain.emit('halfSecondAfterAppStart', fromApp(secondWindow));
    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(secondWindow.webContents.send).not.toHaveBeenCalled();
  });

  it('keeps a held link with the new window it opened, not another window that becomes ready', async () => {
    const url = 'insomnia://app/alert?title=Crossover';
    const { app, ipcMain } = startApp();
    const firstWindow = mockWindow;
    app.emit('web-contents-created', {}, firstWindow.webContents);
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp(firstWindow));

    mockWindow = createMockWindow();
    app.emit('open-url', { preventDefault: () => {} }, url);
    // The first window reloads and signals before the new one has loaded
    firstWindow.webContents.emit('did-navigate');
    ipcMain.emit('halfSecondAfterAppStart', fromApp(firstWindow));
    expect(firstWindow.webContents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).toHaveBeenCalledTimes(1);
    expect(mockWindow.webContents.send).toHaveBeenCalledWith('shell:open', url);
  });

  it("ends a closed window's connections, once the window is gone", async () => {
    const { app } = startApp();
    const { webContents } = createMockWindow();
    Object.assign(webContents, { id: 7 });
    app.emit('web-contents-created', {}, webContents);
    webContents.emit('destroyed');
    expect(mockCloseCallsOf).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(mockCloseCallsOf.mock.calls).toEqual([[7]]);
    expect(mockCloseWebSocketConnectionsOf.mock.calls).toEqual([[7]]);
    expect(mockCloseCurlConnectionsOf.mock.calls).toEqual([[7]]);
  });

  it('drops a held link when its window is closed before it loads', async () => {
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());

    const closedWindow = createMockWindow();
    mockWindow = closedWindow;
    app.emit('web-contents-created', {}, closedWindow.webContents);
    app.emit('open-url', { preventDefault: () => {} }, 'insomnia://app/alert?title=Stale');
    closedWindow.webContents.emit('destroyed');

    // A window opened later, for example from the dock, does not get the old link
    mockWindow = createMockWindow();
    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();
    app.emit('open-url', { preventDefault: () => {} }, 'insomnia://app/alert?title=Fresh');
    expect(mockWindow.webContents.send.mock.calls).toEqual([['shell:open', 'insomnia://app/alert?title=Fresh']]);
    expect(closedWindow.webContents.send).not.toHaveBeenCalled();
  });

  it('holds links after the renderer crashes or a reload ends on an error page', async () => {
    const { app, ipcMain } = startApp();
    const contents = mockWindow.webContents;
    app.emit('web-contents-created', {}, contents);
    app.emit('ready');
    await waitForLaunch(ipcMain);
    const openUrl = (title: string) => app.emit('open-url', { preventDefault: () => {} }, `insomnia://app/alert?title=${title}`);

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    contents.emit('render-process-gone', {}, { reason: 'crashed' });
    openUrl('Crash');
    expect(contents.send).not.toHaveBeenCalled();

    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://localhost:3334/', true);
    openUrl('ErrorPage');
    expect(contents.send.mock.calls).toEqual([['shell:open', 'insomnia://app/alert?title=Crash']]);

    // A cancelled load or a failing subframe leaves the page listening
    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'http://localhost:3334/', true);
    contents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://example.com/', false);
    openUrl('StillListening');
    expect(contents.send.mock.calls).toEqual([
      ['shell:open', 'insomnia://app/alert?title=Crash'],
      ['shell:open', 'insomnia://app/alert?title=ErrorPage'],
      ['shell:open', 'insomnia://app/alert?title=StillListening'],
    ]);
  });

  it('ignores command line links under playwright', async () => {
    process.env.PLAYWRIGHT = 'true';
    process.argv = ['/opt/Insomnium/insomnium', 'insomnia://app/alert?title=Playwright'];
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    ipcMain.emit('halfSecondAfterAppStart', fromApp());
    expect(mockWindow.webContents.send).not.toHaveBeenCalled();
  });

  it('does not listen for links under playwright', () => {
    process.env.PLAYWRIGHT = 'true';
    const { app } = startApp();
    expect(app.listenerCount('open-url')).toBe(0);
  });
});

describe('main.development startup', () => {
  beforeEach(() => {
    mockStartupSteps.length = 0;
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    mockGotLock = true;
  });

  it('restores a snapshot a restore asked for, then backs up the data, before the database opens it', async () => {
    const { app, ipcMain } = startApp();
    app.emit('ready');
    await waitForLaunch(ipcMain);
    expect(mockStartupSteps).toEqual(['restore', 'backup', 'database.init']);
  });

  it('quits a second instance before it backs up or opens the data', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGotLock = false;
    const { app } = startApp();
    app.emit('ready');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(mockStartupSteps).toEqual(['quit']);
  });
});
