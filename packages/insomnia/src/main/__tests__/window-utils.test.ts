import { describe, expect, it, jest } from '@jest/globals';

import { bugReportUrl, feedbackUrl } from '../../common/feedback';
import * as windowUtils from '../window-utils';

// the menu last made, and the answer to a dialog
const mockMenu: { template: MenuItem[] } = { template: [] };
const mockOpened: string[] = [];
const mockDialog = { response: 0 };
interface MenuItem {
  label?: string;
  click?: () => void;
  submenu?: MenuItem[];
}

jest.mock('electron', () => {
  const { EventEmitter } = jest.requireActual('events') as typeof import('events');
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: () => {},
      getZoomFactor: () => 1.5,
      zoom: 1,
      setZoomFactor(factor: number) {
        this.zoom = factor;
      },
      did: [] as string[],
      isCrashed: () => false,
      reload() {
        this.did.push('reload');
      },
      forcefullyCrashRenderer() {
        this.did.push('crash');
      },
    });
    static getFocusedWindow() {
      return mockFocused.window;
    }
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
    isVisible() {
      return true;
    }
    isMinimized() {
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
    Menu: { buildFromTemplate: (template: MenuItem[]) => (mockMenu.template = template), setApplicationMenu: () => {} },
    screen: { getAllDisplays: () => [], getDisplayNearestPoint: () => ({ workArea }), getDisplayMatching: () => ({ workArea }) },
    shell: { openExternal: (url: string) => mockOpened.push(url) },
    dialog: { showMessageBox: async () => mockDialog },
    clipboard: {},
  };
  return { __esModule: true, default: electron, ...electron };
});
jest.mock('../../common/log', () => ({}));
const mockFocused: { window: unknown } = { window: null };
const mockStored: Record<string, unknown> = {};
jest.mock('../local-storage', () => class {
  getItem(key: string, defaultValue: unknown) {
    return mockStored[key] ?? defaultValue;
  }
  setItem(key: string, value: unknown) {
    mockStored[key] = value;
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

describe('the Help menu', () => {
  it('opens the forms for feedback and for a bug', () => {
    windowUtils.init();
    windowUtils.createWindow();
    const help = mockMenu.template.flatMap(menu => menu.submenu ?? []);
    for (const name of ['Send Feedback…', 'Report a Bug…']) {
      help.find(item => item.label?.replaceAll('&', '') === name)?.click?.();
    }
    expect(mockOpened).toEqual([feedbackUrl(), bugReportUrl()]);
  });
});

describe('the zoom menu', () => {
  const pick = (name: string, items = mockMenu.template): boolean => items.some(item => {
    if (item.label?.replaceAll('&', '') === name && item.click) {
      item.click();
      return true;
    }
    return pick(name, item.submenu ?? []);
  });

  it('zooms by the percentages it says, and in and out by the same step', () => {
    windowUtils.init();
    const window = windowUtils.createWindow() as unknown as { webContents: { zoom: number } };
    mockFocused.window = window;
    const zoomAfter = (name: string) => {
      expect(pick(name)).toBe(true);
      return window.webContents.zoom;
    };
    expect(zoomAfter('Zoom Out')).toBeCloseTo(1 / 1.2);
    expect(zoomAfter('Zoom In')).toBeCloseTo(1);
    expect(zoomAfter('50%')).toBe(0.5);
    expect(zoomAfter('500%')).toBe(5);
    expect(zoomAfter('Zoom In')).toBe(5);
    expect(zoomAfter('Actual Size')).toBe(1);
    mockFocused.window = null;
  });
});

describe('an unresponsive window', () => {
  const hang = async (response: number) => {
    mockDialog.response = response;
    const window = windowUtils.createWindow() as any;
    window.emit('unresponsive');
    await new Promise(resolve => setTimeout(resolve, 0));
    return window.webContents;
  };

  it('loads again, once its process is gone, when asked to reload', async () => {
    const contents = await hang(1);
    expect(contents.did).toEqual(['crash']);
    contents.emit('render-process-gone');
    expect(contents.did).toEqual(['crash', 'reload']);
  });

  it('is left alone when not', async () => {
    expect((await hang(0)).did).toEqual([]);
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

    expect(windowUtils.tearOffTab(source, { path, only: true, drop })).toBeNull();
    expect(made(source).bounds).toEqual({ x: 692, y: 287, width: 800, height: 600 });
    expect(made(source).focused).toBe(true);

    made(source).maximized = true;
    windowUtils.tearOffTab(source, { path, only: true, drop: { ...drop, at: { x: 20, y: 20 } } });
    expect(made(source).bounds).toEqual({ x: 692, y: 287, width: 800, height: 600 });
    expect(windowUtils.appWindows()).toHaveLength(before);
  });
});

describe('windowAt()', () => {
  it('finds the window under a place on the screen, for a tab dragged out of another', () => {
    for (const open of windowUtils.appWindows()) {
      open.emit('closed');
    }
    const [from, left, right] = [windowUtils.createWindow(), windowUtils.createWindow(), windowUtils.createWindow()];
    Object.assign(from, { bounds: { x: 0, y: 0, width: 400, height: 300 } });
    Object.assign(left, { bounds: { x: 300, y: 0, width: 400, height: 300 } });
    Object.assign(right, { bounds: { x: 600, y: 0, width: 400, height: 300 } });

    expect(windowUtils.windowAt({ x: 450, y: 100 }, from)).toBe(left);
    expect(windowUtils.windowAt({ x: 800, y: 100 }, from)).toBe(right);
    expect(windowUtils.windowAt({ x: 800, y: 400 }, from)).toBeUndefined();
    // the window it's from has the focus: it's over another where they overlap
    expect(windowUtils.windowAt({ x: 350, y: 100 }, from)).toBeUndefined();
    // of two, the one that had the focus last is over the other
    expect(windowUtils.windowAt({ x: 650, y: 100 }, from)).toBe(right);
    left.emit('focus');
    expect(windowUtils.windowAt({ x: 650, y: 100 }, from)).toBe(left);
    // not one that's out of sight
    Object.assign(left, { isMinimized: () => true });
    expect(windowUtils.windowAt({ x: 650, y: 100 }, from)).toBe(right);
    expect(windowUtils.windowAt({ x: 450, y: 100 }, from)).toBeUndefined();
  });
});
