// import order matters here: the side-effect import has to run after the modules above it
/* eslint-disable simple-import-sort/imports */

import electron, { app, ipcMain, nativeTheme, session, BrowserWindow } from 'electron';
import contextMenu from 'electron-context-menu';
import path from 'path';

import { userDataFolder } from '../config/config.json';
import { getAppVersion, isDevelopment, isMac } from './common/constants';
import { database } from './common/database';
import { currentLanguage, setLanguage } from './common/i18n';
import log, { initializeLogging } from './common/log';
import { backupDataIfVersionChanged } from './main/backup';
import { announceCredentialStorage, safeStorageKeyWrapper } from './main/credential-keys';
import { deepLinks, linksFromArgv } from './main/deep-link-buffer';
// asks before a Google ID token goes to another audience's host, and refuses MCP clients
import './main/gcp-audience';
import { onlyAppSenders } from './main/ipc/app-senders';
import { registerElectronHandlers } from './main/ipc/electron';
import { registerConnectionCleanup } from './main/close-connections';
import { closeCallsOf, registergRPCHandlers } from './main/ipc/grpc';
import { registerMainHandlers } from './main/ipc/main';
import { closeCurlConnectionsOf, registerCurlHandlers } from './main/network/curl';
import { registerFolderSyncHandlers } from './main/folder-sync';
import { registerPluginSandboxHandlers } from './main/plugin-sandbox';
import { registerGitSshHandlers } from './main/git-ssh';
import { mcpServerAction } from './main/mcp/server-state';
import { registerMcpClientHandlers } from './main/network/mcp-client';
import { closeWebSocketConnectionsOf, registerWebSocketHandlers } from './main/network/websocket';
import { restorePendingSnapshot, scheduleSnapshots } from './main/snapshots';
import { hardenWebContents, lockDownSession } from './main/web-hardening';
import * as windowUtils from './main/window-utils';
import * as models from './models/index';
import { nativeThemeSourceFor } from './plugins/native-theme';
import builtInThemes from './plugins/themes';

initializeLogging();
log.info(`Running version ${getAppVersion()}`);

// Override the Electron userData path
// This makes Chromium use this folder for eg localStorage
const envDataPath = process.env.INSOMNIA_DATA_PATH;
if (envDataPath) {
  app.setPath('userData', envDataPath);
} else {
  // Explicitly set userData folder from config because it's sketchy to rely on electron-builder to use productName, which could be changed by accident.
  const defaultPath = app.getPath('userData');
  const newPath = path.join(defaultPath, '../', isDevelopment() ? 'insomnium-dev-dez4' : userDataFolder);
  app.setPath('userData', newPath);
}

// So if (window) checks don't throw
global.window = global.window || undefined;

hardenWebContents();
// before any handler is registered
onlyAppSenders(ipcMain);

// setup right click menu
app.on('web-contents-created', (_, contents) => {
  if (contents.getType() === 'webview') {
    contextMenu({ window: contents });
  } else {
    contextMenu();
  }
});

// Links wait in deepLinks until the window they are for sends 'halfSecondAfterAppStart'.
// A reload replaces the page and its 'shell:open' listener, and a crash or an error page
// leaves none, so links wait until the window signals again.
app.on('web-contents-created', (_, contents) => {
  contents.on('did-navigate', () => deepLinks.unready(contents));
  contents.on('render-process-gone', () => deepLinks.unready(contents));
  contents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
    // -3 is ERR_ABORTED, a cancelled load that leaves the current page in place
    if (isMainFrame && errorCode !== -3) {
      deepLinks.unready(contents);
    }
  });
  const { id } = contents;
  contents.once('destroyed', () => {
    deepLinks.discard(contents);
    // a closed window's connections go with it: its page isn't there to end them.
    // (next, as a call ending tells its window, which throws until this is over)
    setTimeout(() => {
      closeWebSocketConnectionsOf(id);
      closeCurlConnectionsOf(id);
      closeCallsOf(id);
    }, 0);
  });
});
// Set once _launchApp has opened the first window; links before then wait for that window
let launched = false;
// Disable deep linking in playwright e2e tests in order to run multiple tests in parallel
if (!process.env.PLAYWRIGHT) {
  // macOS emits this before 'ready' when a link launches the app, so it must be registered now
  app.on('open-url', (event, url) => {
    event.preventDefault();
    console.log('[main] Open Deep Link URL', url);
    if (!launched) {
      deepLinks.push(url, null);
      return;
    }
    // Opens a window if all were closed (macOS); the link waits until it is listening
    const window = windowUtils.getOrCreateWindow();
    if (window.isMinimized()) {
      window.restore();
    }
    window.focus();
    deepLinks.push(url, window.webContents);
  });
}

// When the app is first launched
app.on('ready', async () => {
  lockDownSession(session.defaultSession);
  // Disable deep linking in playwright e2e tests in order to run multiple tests in parallel
  if (!process.env.PLAYWRIGHT) {
    // Deep linking logic - https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app
    // A second instance quits here, before it backs up or opens the data the first instance is using
    if (!app.requestSingleInstanceLock()) {
      console.error('[app] Failed to get instance lock');
      app.quit();
      return;
    }
    // Called when second instance launched with args (Windows/Linux)
    app.on('second-instance', (_1, args) => {
      console.log('Second instance listener received:', args.join('||'));
      const links = linksFromArgv(args, fullDefaultProtocol);
      links.forEach(url => console.log('[main] Open Deep Link URL sent from second instance', url));
      // Until the first window exists the links wait for it, like the ones that launched the app
      if (!launched) {
        links.forEach(url => deepLinks.push(url, null));
        return;
      }
      const window = windowUtils.getOrCreateWindow();
      if (window.isMinimized()) {
        window.restore();
      }
      window.focus();
      // Held like the macOS links if the renderer is not listening yet
      links.forEach(url => deepLinks.push(url, window.webContents));
    });
  }

  registerElectronHandlers();
  registerMainHandlers();
  registergRPCHandlers();
  registerWebSocketHandlers();
  registerMcpClientHandlers();
  registerFolderSyncHandlers();
  registerPluginSandboxHandlers();
  registerGitSshHandlers();
  registerCurlHandlers();
  registerConnectionCleanup();

  /**
 * There's no option that prevents Electron from fetching spellcheck dictionaries from Chromium's CDN and passing a non-resolving URL is the only known way to prevent it from fetching.
 * see: https://github.com/electron/electron/issues/22995
 * On macOS the OS spellchecker is used and therefore we do not download any dictionary files.
 * This API is a no-op on macOS.
 */
  const disableSpellcheckerDownload = () => {
    electron.session.defaultSession.setSpellCheckerDictionaryDownloadURL(
      'https://00.00/'
    );
  };
  disableSpellcheckerDownload();

  // Checked against process.env.NODE_ENV, which the build replaces, so a
  // production bundle leaves the installer (a dev dependency) out entirely
  if (process.env.NODE_ENV === 'development' && isDevelopment()) {
    try {
      const { default: installExtension, REACT_DEVELOPER_TOOLS } = await import('electron-devtools-installer');
      const extensions = [REACT_DEVELOPER_TOOLS];
      const extensionsPlural = extensions.length > 0 ? 's' : '';
      const names = await Promise.all(extensions.map(extension => installExtension(extension)));
      console.log(`[electron-extensions] Added DevTools Extension${extensionsPlural}: ${names.join(', ')}`);
    } catch (err) {
      console.log('[electron-extensions] An error occurred: ', err);
    }
  }

  // Init some important things first
  // a restore asked for last launch swaps the database before anything opens it
  await restorePendingSnapshot();
  await backupDataIfVersionChanged();
  await database.init(models.types(), { credentialKeys: safeStorageKeyWrapper, onCredentialStorageChange: announceCredentialStorage });
  await _createModelInstances();
  scheduleSnapshots();

  windowUtils.init();
  await _launchApp();
  await _initMcpServer();
  _followLanguage();
  // collections kept in step with folders, as when the app last closed
  const { restoreFolderSyncs } = await import('./main/folder-sync');
  restoreFolderSyncs();
  // token responses kept from before they were redacted
  const { redactStoredTokenResponses } = await import('./network/o-auth-2/redact');
  redactStoredTokenResponses().catch(err => console.warn('[oauth2] Could not redact the token responses kept', err));

  // NOTE: could also try to initialize workspace here (?)

});

// Set as default protocol
const defaultProtocol = `insomnia${isDevelopment() ? 'dev' : ''}`;
const fullDefaultProtocol = `${defaultProtocol}://`;
const defaultProtocolSuccessful = app.setAsDefaultProtocolClient(defaultProtocol);
if (defaultProtocolSuccessful) {
  console.log(`[electron client protocol] successfully set default protocol '${fullDefaultProtocol}'`);
} else {
  console.error(`[electron client protocol] FAILED to set default protocol '${fullDefaultProtocol}'`);
  const isDefaultAlready = app.isDefaultProtocolClient(defaultProtocol);
  if (isDefaultAlready) {
    console.log(`[electron client protocol] the current executable is the default protocol for '${fullDefaultProtocol}'`);
  } else {
    console.log(`[electron client protocol] the current executable is not the default protocol for '${fullDefaultProtocol}'`);
  }

  // Note: `getApplicationInfoForProtocol` is not available on Linux, so we use `getApplicationNameForProtocol` instead
  const applicationName = app.getApplicationNameForProtocol(fullDefaultProtocol);
  if (applicationName) {
    console.log(`[electron client protocol] the default application set for '${fullDefaultProtocol}' is '${applicationName}'`);
  } else {
    console.error(`[electron client protocol] the default application set for '${fullDefaultProtocol}' was not found`);
  }
}

// Quit when all windows are closed (except on Mac).
app.on('window-all-closed', () => {
  if (!isMac()) {
    app.quit();
  }
});
// Mac-only, when the user clicks the doc icon
app.on('activate', (_error, hasVisibleWindows) => {
  // Create a new window when clicking the doc icon if there isn't one open
  if (!hasVisibleWindows) {
    try {
      console.log('[main] creating new window for MacOS activate event');
      windowUtils.createWindow();
    } catch (error) {
      // This might happen if 'ready' hasn't fired yet. So we're just going
      // to silence these errors.
      console.log('[main] App not ready to "activate" yet');
    }
  }
});

const _launchApp = async () => {
  // Handle URLs sent via command line args
  ipcMain.handle('getMcpStatus', async () => {
    const { getRunningMcpServer } = await import('./main/mcp/server');
    const r = getRunningMcpServer();
    return r ? { running: true, port: r.port } : { running: false, port: null };
  });
  // Sent by every window's renderer once it listens for 'shell:open', and again after a reload
  ipcMain.on('halfSecondAfterAppStart', event => {
    // Held links open now, maybe long after the window came up, so bring it to the front
    if (deepLinks.ready(event.sender)) {
      const readyWindow = BrowserWindow.fromWebContents(event.sender);
      if (readyWindow?.isMinimized()) {
        readyWindow.restore();
      }
      readyWindow?.focus();
    }
  });
  // Disable deep linking in playwright e2e tests in order to run multiple tests in parallel
  if (!process.env.PLAYWRIGHT) {
    // Links that launched the app go to the first window that is listening
    console.log('[main] Handling command line arguments', process.argv);
    linksFromArgv(process.argv.slice(1), fullDefaultProtocol).forEach(url => deepLinks.push(url, null));
  }
  windowUtils.getOrCreateWindow();
  launched = true;

  // Don't send origin header from Insomnium because we're not technically using CORS
  session.defaultSession.webRequest.onBeforeSendHeaders((details, fn) => {
    delete details.requestHeaders.Origin;
    fn({
      cancel: false,
      requestHeaders: details.requestHeaders,
    });
  });
};

/*
  Only one instance should exist of these models
  On rare occasions, race conditions during initialization result in multiple being created
  To avoid that, create them explicitly prior to any initialization steps
 */
async function _createModelInstances() {
  await models.stats.get();
  const settings = await models.settings.getOrCreate();
  setLanguage(settings.language, systemLanguage());
  // the window's frame and menu bar match the theme from the start (a plugin's
  // theme, once the window has loaded it)
  nativeTheme.themeSource = nativeThemeSourceFor(builtInThemes.find(({ name }) => name === settings.theme), settings.autoDetectColorScheme);
}

// the menus in the language Preferences sets (the window reloads in it itself)
// the OS's language, or INSOMNIUM_LANGUAGE's (the E2E tests start in English)
const systemLanguage = () => process.env.INSOMNIUM_LANGUAGE || app.getLocale();

function _followLanguage() {
  database.onChange(async (changes: any[]) => {
    if (!changes.some(([, doc]: any) => doc?.type === models.settings.type)) {
      return;
    }
    const before = currentLanguage();
    const { language } = await models.settings.getOrCreate();
    if (setLanguage(language, systemLanguage()) !== before) {
      windowUtils.createMenu();
      // every window, not only the one it was chosen in
      for (const window of windowUtils.appWindows()) {
        window.webContents.reload();
      }
    }
  });
}

// Start/stop MCP server based on Settings.mcpEnabled. Subscribes to settings
// changes so toggling or port changes in the UI take effect without restart.
async function _initMcpServer() {
  // the server and its tools, loaded once it's turned on rather than as the app starts
  let server: typeof import('./main/mcp/server') | undefined;
  // Serialize apply() invocations - nedb fires multiple settings change events
  // when the user touches several fields, and overlapping start/stop calls
  // race on the listen port.
  let inFlight: Promise<void> = Promise.resolve();
  const apply = () => {
    inFlight = inFlight.then(async () => {
      const s = await models.settings.getOrCreate();
      if (!s.mcpEnabled && !server) {
        return; // never started
      }
      server ??= await import('./main/mcp/server');
      const { startMcpServer, stopMcpServer, getRunningMcpServer } = server;
      const action = mcpServerAction(s, getRunningMcpServer());
      if (action === 'none') {
        return;
      }
      if (action !== 'start') {
        await stopMcpServer();
      }
      if (action === 'stop') {
        return;
      }
      try {
        await startMcpServer();
      } catch (err) {
        console.error('[mcp] failed to start:', err);
      }
    }).catch(err => console.error('[mcp] apply failed:', err));
    return inFlight;
  };
  database.onChange(async (changes: any[]) => {
    if (changes.some(([, doc]: any) => doc?.type === models.settings.type)) {
      apply();
    }
  });
  await apply();
}
