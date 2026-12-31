import electron, { type BrowserWindow as ElectronBrowserWindow, type MenuItemConstructorOptions } from 'electron';
import fs from 'fs';
import * as os from 'os';
import path from 'path';

import {
  changelogUrl,
  getAppBuildDate,
  getAppVersion,
  getLicenseURL,
  getProductName,
  isDevelopment,
  isMac,
  MNEMONIC_SYM,
} from '../common/constants';
import { docsBase } from '../common/documentation';
import { bugReportUrl, feedbackUrl } from '../common/feedback';
import { menuLabel } from '../common/i18n';
import * as log from '../common/log';
import { type Bounds, TORN_OFF, tornOffBounds, type TornOffTab } from '../common/open-tabs';
import { appPageUrl } from './ipc/app-senders';
import LocalStorage from './local-storage';
import { showUpdateCheck } from './release-check';
import { isOnADisplay } from './window-bounds';

const { app, Menu, shell, dialog, BrowserWindow } = electron;

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const MINIMUM_WIDTH = 500;
const MINIMUM_HEIGHT = 400;

let newWindow: ElectronBrowserWindow | null = null;
const windows = new Set<ElectronBrowserWindow>();
let localStorage: LocalStorage | null = null;

interface SavedBounds {
  height?: number;
  width?: number;
  x?: number;
  y?: number;
}

// the app's windows (not a plugin's sandbox or a sign-in's)
export const appWindows = () => [...windows].filter(window => !window.isDestroyed());

// The app's window at a place on the screen, other than the one a tab is
// dragged from (main/tab-windows.ts). That one has the focus, so it's over the
// others where they overlap: there's none under a place within it. Of several,
// it's the one that had the focus last, which is over the rest.
export function windowAt(point: { x: number; y: number }, from: ElectronBrowserWindow) {
  const within = (window: ElectronBrowserWindow) => {
    const { x, y, width, height } = window.getBounds();
    return point.x >= x && point.x < x + width && point.y >= y && point.y < y + height;
  };
  if (within(from)) {
    return undefined;
  }
  return appWindows().reverse().find(window => window !== from && window.isVisible() && !window.isMinimized() && within(window));
}

export function init() {
  initLocalStorage();
}

// A window of the app. One a tab was torn off for (tearOffTab) opens at that
// request, with it as its only tab, and where it's told: not where the last
// window was, nor as large as the screen
export function createWindow(tornOff?: { path: string; bounds: Bounds }) {
  const { bounds, fullscreen, maximize } = tornOff ? { bounds: tornOff.bounds, fullscreen: false, maximize: false } : getBounds();
  const { x, y, width, height } = bounds;

  // const appLogo = 'static/insomnia-core-logo_16x.png';
  // where it was, if one of the screens has it there
  const isVisibleOnAnyDisplay = isOnADisplay(bounds, electron.screen.getAllDisplays().map(display => display.workArea));

  newWindow = new BrowserWindow({
    // Make sure we don't initialize the window outside the bounds
    x: tornOff || isVisibleOnAnyDisplay ? x : undefined,
    y: tornOff || isVisibleOnAnyDisplay ? y : undefined,
    // Other options
    backgroundColor: '#2C2C2C',
    fullscreen: fullscreen,
    fullscreenable: true,
    title: getProductName(),
    width: width || DEFAULT_WIDTH,
    height: height || DEFAULT_HEIGHT,
    minHeight: MINIMUM_HEIGHT,
    minWidth: MINIMUM_WIDTH,
    acceptFirstMouse: true,
    icon: '',
    // path.resolve(__dirname, appLogo),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      zoomFactor: getZoomFactor(),
      nodeIntegration: true,
      webviewTag: true,
      // TODO: enable context isolation
      contextIsolation: false,
      disableBlinkFeatures: 'Auxclick',
    },
  });

  // BrowserWindow doesn't have an option for this, so we have to do it manually :(
  if (maximize) {
    newWindow?.maximize();
  }

  newWindow?.on('resize', () => saveBounds());
  newWindow?.on('maximize', () => saveBounds());
  newWindow?.on('unmaximize', () => saveBounds());
  newWindow?.on('move', () => saveBounds());
  const unresponsiveWindow = newWindow;
  newWindow?.on('unresponsive', () => {
    showUnresponsiveModal(unresponsiveWindow);
  });

  // Open generic links (<a .../>) in default browser
  newWindow?.webContents.on('will-navigate', (event, url) => {
    // Prevents local dev full-reload events from opening browser window, see https://github.com/Kong/insomnia/pull/4925
    if (url.startsWith(appUrl)) {
      return;
    }

    console.log('[app] Navigate to ' + url);
    event.preventDefault();
    const { protocol } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') {
      // eslint-disable-next-line no-restricted-properties
      shell.openExternal(url);
    }
  });

  newWindow?.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  // Load the html of the app.
  const appUrl = appPageUrl();

  const pageUrl = new URL(appUrl);
  if (tornOff) {
    pageUrl.searchParams.set(TORN_OFF, tornOff.path);
  }

  console.log(`[main] Loading ${appUrl}`);
  newWindow?.loadURL(tornOff ? pageUrl.href : appUrl);
  // Emitted when the window is closed. It may not be the newest window, so use the one
  // this handler belongs to.
  const createdWindow = newWindow;
  createdWindow.on('closed', () => {
    windows.delete(createdWindow);
    if (newWindow === createdWindow) {
      newWindow = windows.values().next().value || null;
    }
  });

  // in the set in the order of their focus, the latest last
  createdWindow.on('focus', () => {
    if (windows.delete(createdWindow)) {
      windows.add(createdWindow);
    }
  });

  createMenu();
  windows.add(newWindow);
  return newWindow;
}

// from a window's corner to the new one's, for a tab moved to a window from its menu
const BESIDE = 30;

// A request's tab leaves its window for one of its own (ui/components/request-tabs.tsx),
// as Firefox's does. Dropped off the strip, the new window is where it was
// dropped: the size of this one, the pointer over its tab as it was over the
// tab here, and all of it on that screen. From the tab's menu, it's a little
// beside this one. A window's only tab takes the window there instead.
export function tearOffTab(source: ElectronBrowserWindow, { path, only, drop }: TornOffTab) {
  const whole = source.isFullScreen() || source.isMaximized();
  const size = whole ? source.getNormalBounds() : source.getBounds();
  let bounds: Bounds;
  if (drop) {
    // the strip's pixels are the page's, which may be zoomed: the rest are the screen's
    const grab = { x: drop.grab.x - drop.along * source.webContents.getZoomFactor(), y: drop.grab.y };
    const at = { x: Math.round(drop.at.x), y: Math.round(drop.at.y) };
    bounds = tornOffBounds(at, grab, size, electron.screen.getDisplayNearestPoint(at).workArea);
  } else {
    const from = source.getBounds();
    bounds = tornOffBounds({ x: from.x + BESIDE, y: from.y + BESIDE }, { x: 0, y: 0 }, size, electron.screen.getDisplayMatching(from).workArea);
  }
  if (only) {
    // not one that fills its screen: that stays where it is
    if (drop && !whole) {
      source.setBounds(bounds);
      source.focus();
    }
    return null;
  }
  return createWindow({ path, bounds });
}

// a menu label in the app's language; & marks its mnemonic, which macOS doesn't show
const label = (text: string, values?: Record<string, string | number>) => menuLabel(text, MNEMONIC_SYM === '&', values);

// The application menu, in the app's language: made again when that changes
export function createMenu() {
  const applicationMenu: MenuItemConstructorOptions = {
    label: label('&Application'),
    submenu: [
      {
        label: label('&Preferences'),
        click: function(_menuItem, window) {
          if (!(window instanceof BrowserWindow)) {
            return;
          }

          window.webContents.send('toggle-preferences');
        },
      },
      {
        label: label('&Changelog'),
        click: function(_menuItem, window) {
          if (!(window instanceof BrowserWindow)) {
            return;
          }
          const href = changelogUrl();
          const { protocol } = new URL(href);
          if (protocol === 'http:' || protocol === 'https:') {
            // eslint-disable-next-line no-restricted-properties
            shell.openExternal(href);
          }
        },
      },
      {
        type: 'separator',
      },
      {
        role: 'hide',
      },
      {
        // @ts-expect-error -- TSCONVERSION appears to be a genuine error
        role: 'hideothers',
      },
      {
        type: 'separator',
      },
      {
        label: label('&Quit'),
        accelerator: 'CmdOrCtrl+Q',
        click: () => app.quit(),
      },
    ],
  };

  const editMenu: MenuItemConstructorOptions = {
    label: label('&Edit'),
    submenu: [
      {
        label: label('&Undo'),
        accelerator: 'CmdOrCtrl+Z',
        role: 'undo',
      },
      {
        label: label('&Redo'),
        accelerator: 'Shift+CmdOrCtrl+Z',
        role: 'redo',
      },
      {
        type: 'separator',
      },
      {
        label: label('Cu&t'),
        accelerator: 'CmdOrCtrl+X',
        role: 'cut',
      },
      {
        label: label('&Copy'),
        accelerator: 'CmdOrCtrl+C',
        role: 'copy',
      },
      {
        label: label('&Paste'),
        accelerator: 'CmdOrCtrl+V',
        role: 'paste',
      },
      {
        label: label('Select &All'),
        accelerator: 'CmdOrCtrl+A',
        role: 'selectAll',
      },
    ],
  };

  const viewMenu: MenuItemConstructorOptions = {
    label: label('&View'),
    submenu: [
      {
        label: label('Toggle &Full Screen'),
        role: 'togglefullscreen',
      },
      {
        label: label('&Actual Size'),
        accelerator: 'CmdOrCtrl+0',
        click: setZoom(() => 1),
      },
      {
        label: label('Zoom &In'),
        accelerator: 'CmdOrCtrl+=',
        click: setZoom(zoom => zoom * 1.2),
      },
      {
        label: label('Zoom &Out'),
        accelerator: 'CmdOrCtrl+-',
        click: setZoom(zoom => zoom / 1.2),
      },
      {
        label: label('Specific Zoom Level'),
        submenu: [25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 350, 400, 500].map(item => ({
          label: `${item}%`,
          click: setZoom(() => item / 100),
        })),
      },
      {
        type: 'separator',
      },
      {
        label: label('Resize to &Small (qHD 540)'),
        click: () =>
          newWindow?.setBounds({
            width: 960,
            height: 540,
          }),
      },
      {
        label: label('Resize to Defaul&t (HD 720)'),
        click: () =>
          newWindow?.setBounds({
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
          }),
      },
      {
        label: label('Resize to &Large (FHD 1080)'),
        click: () =>
          newWindow?.setBounds({
            width: 1920,
            height: 1080,
          }),
      },
      {
        type: 'separator',
      },
      {
        label: label('Toggle Sidebar'),
        click: () => {
          const w = BrowserWindow.getFocusedWindow();

          if (!w || !w.webContents) {
            return;
          }

          w.webContents.send('toggle-sidebar');
        },
      },
      {
        label: label('Toggle &DevTools'),
        accelerator: 'Alt+CmdOrCtrl+I',
        click: () => {
          const window = BrowserWindow.getFocusedWindow();
          if (window) {
            // @ts-expect-error -- TSCONVERSION needs global module augmentation
            window.toggleDevTools();
          }
        },
      },
    ],
  };

  const windowMenu: MenuItemConstructorOptions = {
    label: label('&Window'),
    role: 'window',
    submenu: [
      {
        label: label('&New'),
        click: () => {
          createWindow();
        },
      },
      {
        label: label('&Minimize'),
        role: 'minimize',
      },
      // @ts-expect-error -- TSCONVERSION missing in official electron types
      ...(isMac() ? [
        {
          label: label('&Close'),
          role: 'close',
        },
      ]
        : []),
    ],
  };

  const helpMenu: MenuItemConstructorOptions = {
    label: label('&Help'),
    role: 'help',
    id: 'help',
    submenu: [
      {
        label: label('&Help and Support'),
        ...(isMac() ? {} : { accelerator: 'F1' }),
        click: () => {
          const { protocol } = new URL(docsBase);
          if (protocol === 'http:' || protocol === 'https:') {
            // eslint-disable-next-line no-restricted-properties
            shell.openExternal(docsBase);
          }
        },
      },
      {
        label: label('&Keyboard Shortcuts'),
        accelerator: 'CmdOrCtrl+Shift+?',
        click: (_menuItem, w) => {
          if (!(w instanceof BrowserWindow)) {
            return;
          }

          w.webContents.send('toggle-preferences-shortcuts');
        },
      },
      {
        label: label('Check for &Updates…'),
        click: (_menuItem, w) => {
          // in the window's own (themed) modal; the native dialog only with no window open
          if (w instanceof BrowserWindow) {
            w.webContents.send('check-for-updates');
            return;
          }
          showUpdateCheck().catch(err => console.warn('[release-check] Check for Updates failed', err));
        },
      },
      {
        type: 'separator',
      },
      {
        label: label('Send &Feedback…'),
        click: () => {
          // eslint-disable-next-line no-restricted-properties
          shell.openExternal(feedbackUrl());
        },
      },
      {
        label: label('Report a &Bug…'),
        click: () => {
          // eslint-disable-next-line no-restricted-properties
          shell.openExternal(bugReportUrl());
        },
      },
      {
        type: 'separator',
      },
      {
        label: label('Show App &Data Folder'),
        click: () => {
          const directory = process.env['INSOMNIA_DATA_PATH'] || electron.app.getPath('userData');
          shell.showItemInFolder(directory);
        },
      },
      {
        label: label('Show App &Logs Folder'),
        click: () => {
          const directory = log.getLogDirectory();
          shell.showItemInFolder(directory);
        },
      },
      {
        type: 'separator',
      },
      {
        label: label('Show Open Source Licenses'),
        click: () => {
          const licensePath = path.resolve(app.getAppPath(), '../opensource-licenses.txt');
          shell.openPath(licensePath);
        },
      },
      {
        label: label('Show Software License'),
        click: () => {
          // eslint-disable-next-line no-restricted-properties
          shell.openExternal(getLicenseURL());
        },
      },
    ],
  };

  const aboutMenuClickHandler = async () => {
    const rows: [string, string][] = [
      ['Build date', getAppBuildDate()],
      ['OS', `${os.type()} ${os.arch()} ${os.release()}`],
      ['Electron', process.versions.electron],
      ['Node', process.versions.node],
      ['Node ABI', process.versions.modules],
      ['V8', process.versions.v8],
      ['Architecture', process.arch],
    ];
    // shown by the app's own About dialog, in its look
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (window) {
      window.webContents.send('show-about', { productName: getProductName(), version: getAppVersion(), rows });
      return;
    }
    const detail = [`Version: ${getProductName()} ${getAppVersion()}`, ...rows.map(([label, value]) => `${label}: ${value}`)].join('\n');
    await dialog.showMessageBox({ type: 'info', title: getProductName(), message: getProductName(), detail, noLink: true });
  };

  if (isMac()) {
    // @ts-expect-error -- TSCONVERSION type splitting
    applicationMenu.submenu?.unshift(
      {
        label: label('A&bout {name}', { name: getProductName() }),
        click: aboutMenuClickHandler,
      },
      {
        type: 'separator',
      },
    );
  } else {
    // @ts-expect-error -- TSCONVERSION type splitting
    helpMenu.submenu?.push({
      type: 'separator',
    },
    {
      label: label('&About'),
      click: aboutMenuClickHandler,
    });
  }

  const developerMenu: MenuItemConstructorOptions = {
    label: label('&Developer'),
    // @ts-expect-error -- TSCONVERSION missing in official electron types
    position: 'before=help',
    submenu: [
      {
        label: label('&Reload'),
        accelerator: 'Shift+F5',
        click: () => {
          const window = BrowserWindow.getFocusedWindow();
          if (window) {
            window.reload();
          }
        },
      },
      {
        label: label('Take &Screenshot'),
        click: function() {
          // @ts-expect-error -- TSCONVERSION not accounted for in the electron types to provide a function
          newWindow?.capturePage(image => {
            const buffer = image.toPNG();
            const dir = app.getPath('desktop');
            // a name Windows takes too: no colons
            fs.writeFileSync(path.join(dir, `Screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`), buffer);
          });
        },
      },
      {
        label: label('&Clear a model'),
        click: function(_menuItem, window) {
          if (window instanceof BrowserWindow) {
            window.webContents.send('clear-model');
          }
        },
      },
      {
        label: label('Clear &all models'),
        click: function(_menuItem, window) {
          if (window instanceof BrowserWindow) {
            window.webContents.send('clear-all-models');
          }
        },
      },
      {
        label: label('R&estart'),
        click: () => {
          app.relaunch();
          app.exit();
        },
      },
      {
        label: label('Set window for &FHD Screenshot'),
        click: () => {
          newWindow?.setBounds({
            width: 1920,
            height: 1080,
          });
          setZoom(() => 4)();
        },
      },
    ],
  };
  const toolsMenu: MenuItemConstructorOptions = {
    label: label('&Tools'),
    submenu: [
      {
        label: label('&Reload Plugins'),
        click: () => {
          const w = BrowserWindow.getFocusedWindow();

          if (!w || !w.webContents) {
            return;
          }

          w.webContents.send('reload-plugins');
        },
      },
    ],
  };
  const template: MenuItemConstructorOptions[] = [];
  template.push(applicationMenu);
  template.push({
    label: label('&File'),
    submenu: [
      {
        label: label('&New Window'),
        click: () => {
          createWindow();
        },
      },
    ],
  });
  template.push(editMenu);
  template.push(viewMenu);
  template.push(windowMenu);
  template.push(toolsMenu);
  template.push(helpMenu);

  if (isDevelopment() || process.env.INSOMNIA_FORCE_DEBUG) {
    template.push(developerMenu);
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function showUnresponsiveModal(window: ElectronBrowserWindow) {
  const { response } = await dialog.showMessageBox({
    type: 'info',
    buttons: ['Cancel', 'Reload'],
    defaultId: 1,
    cancelId: 0,
    title: 'Unresponsive',
    message: 'Insomnium has become unresponsive. Do you want to reload?',
  });

  if (response === 1 && !window.isDestroyed()) {
    // a page that hangs doesn't get to a reload: its process goes first, and
    // the page loads again once it's gone
    const { webContents } = window;
    if (webContents.isCrashed()) {
      webContents.reload();
      return;
    }
    webContents.once('render-process-gone', () => webContents.reload());
    webContents.forcefullyCrashRenderer();
  }
}

function saveBounds() {
  const browserWindow = BrowserWindow.getFocusedWindow();

  if (!browserWindow || !browserWindow.webContents) {
    return;
  }
  if (!browserWindow) {
    return;
  }

  const fullscreen = browserWindow?.isFullScreen();

  // Only save the size if we're not in fullscreen
  if (!fullscreen) {
    localStorage?.setItem('bounds', browserWindow?.getBounds());
    localStorage?.setItem('maximize', browserWindow?.isMaximized());
    localStorage?.setItem('fullscreen', false);
  } else {
    localStorage?.setItem('fullscreen', true);
  }
}

function getBounds() {
  let bounds: SavedBounds = {};
  let fullscreen = false;
  let maximize = false;

  try {
    bounds = localStorage?.getItem('bounds', {});
    fullscreen = localStorage?.getItem('fullscreen', false);
    maximize = localStorage?.getItem('maximize', false);
  } catch (error) {
    // This should never happen, but if it does...!
    console.error('Failed to parse window bounds', error);
  }

  return {
    bounds,
    fullscreen,
    maximize,
  };
}

// as far as Chromium zooms
const ZOOM_MAX = 5;
const ZOOM_DEFAULT = 1;
const ZOOM_MIN = 0.25;

const getZoomFactor = () => {
  try {
    return localStorage?.getItem('zoomFactor', ZOOM_DEFAULT);
  } catch (error) {
    // This should never happen, but if it does...!
    console.error('Failed to parse zoomFactor', error);
  }

  return ZOOM_DEFAULT;
};

const setZoom = (transformer: (current: number) => number) => () => {
  const browserWindow = BrowserWindow.getFocusedWindow();

  if (!browserWindow || !browserWindow.webContents) {
    return;
  }

  const current = getZoomFactor();
  const desired = transformer(current);
  const actual = Math.min(Math.max(ZOOM_MIN, desired), ZOOM_MAX);

  // (a factor, 1 being 100%: a zoom level is a power of 1.2)
  browserWindow.webContents.setZoomFactor(actual);
  localStorage?.setItem('zoomFactor', actual);
};

function initLocalStorage() {
  const localStoragePath = path.join(process.env['INSOMNIA_DATA_PATH'] || electron.app.getPath('userData'), 'localStorage');
  localStorage = new LocalStorage(localStoragePath);
}

export function getOrCreateWindow() {
  return newWindow ?? createWindow();
}
