import { describe, expect, it, jest } from '@jest/globals';

import * as windowUtils from '../window-utils';

jest.mock('electron', () => {
  const { EventEmitter } = jest.requireActual('events') as typeof import('events');
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {}, getZoomFactor: () => 1.5 });
    options: Record<string, unknown>;
    url = '';
    bounds = { x: 100, y: 50, width: 800, height: 600 };
    maximized = false;
    focused = false;
    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
    }
    loadURL(url: string) {
      this.url = url;
    }
    maximize() {
      this.maximized = true;
    }
    getBounds() {
      return this.bounds;
    }
    getNormalBounds() {
      return { x: 300, y: 200, width: 640, height: 480 };
    }
    setBounds(bounds: this['bounds']) {
      this.bounds = bounds;
    }
    isMaximized() {
      return this.maximized;
    }
    isFullScreen() {
      return false;
    }
    isDestroyed() {
      return false;
    }
    focus() {
      this.focused = true;
    }
  }
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const electron = {
    app: { getPath: () => '/tmp', getName: () => 'Insomnium' },
    BrowserWindow,
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
    screen: { getAllDisplays: () => [], getDisplayNearestPoint: () => ({ workArea }), getDisplayMatching: () => ({ workArea }) },
    shell: {},
    dialog: {},
    clipboard: {},
  };
  return { __esModule: true, default: electron, ...electron };
});
jest.mock('../../common/log', () => ({}));
jest.mock('../local-storage', () => class {
  getItem(_key: string, defaultValue: unknown) {
    return defaultValue;
  }
});

describe('getOrCreateWindow()', () => {
  it('returns a window that is still open after an older one closes', () => {
    windowUtils.init();
    const older = windowUtils.createWindow();
    const newer = windowUtils.createWindow();

    older.emit('closed');
    expect(windowUtils.getOrCreateWindow()).toBe(newer);

    newer.emit('closed');
    const reopened = windowUtils.getOrCreateWindow();
    expect(reopened).not.toBe(older);
    expect(reopened).not.toBe(newer);
  });
});

describe('tearOffTab()', () => {
  const path = '/organization/org_1/project/proj_1/workspace/wrk_1/debug/request/req_1';
  // the mock's window, with what the test reads of it
  const made = (window: unknown) => window as { options: { x: number; y: number; width: number; height: number }; url: string; bounds: object; maximized: boolean; focused: boolean };

  it('opens a window at the request, where the tab was dropped', () => {
    windowUtils.init();
    const source = windowUtils.createWindow();
    expect(made(source).url).not.toContain('tornOff');

    // grabbed 308 across the window and 113 down, on a tab 80 of the page's pixels along the strip, zoomed by half as much again
    const torn = windowUtils.tearOffTab(source, { path, drop: { at: { x: 1000, y: 400 }, grab: { x: 308, y: 113 }, along: 80 } });
    expect(new URL(made(torn).url).searchParams.get('tornOff')).toBe(path);
    expect(made(torn).options).toMatchObject({ x: 812, y: 287, width: 800, height: 600 });
    expect(made(torn).maximized).toBe(false);
    expect(windowUtils.appWindows()).toContain(torn);
    expect(made(source).bounds).toEqual({ x: 100, y: 50, width: 800, height: 600 });
  });

  it('opens it beside the window, from the menu: as large as that one is when it does not fill its screen', () => {
    const source = windowUtils.createWindow();
    expect(made(windowUtils.tearOffTab(source, { path })).options).toMatchObject({ x: 130, y: 80, width: 800, height: 600 });

    made(source).maximized = true;
    expect(made(windowUtils.tearOffTab(source, { path })).options).toMatchObject({ x: 130, y: 80, width: 640, height: 480 });
  });

  it('moves the window with its only tab, unless it fills its screen', () => {
    const source = windowUtils.createWindow();
    const before = windowUtils.appWindows().length;
    const drop = { at: { x: 1000, y: 400 }, grab: { x: 308, y: 113 }, along: 0 };

    expect(windowUtils.tearOffTab(source, { path: null, drop })).toBeNull();
    expect(made(source).bounds).toEqual({ x: 692, y: 287, width: 800, height: 600 });
    expect(made(source).focused).toBe(true);

    made(source).maximized = true;
    windowUtils.tearOffTab(source, { path: null, drop: { ...drop, at: { x: 20, y: 20 } } });
    expect(made(source).bounds).toEqual({ x: 692, y: 287, width: 800, height: 600 });
    expect(windowUtils.appWindows()).toHaveLength(before);
  });
});
