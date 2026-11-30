import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { isOnADisplay } from '../window-bounds';
import * as windowUtils from '../window-utils';

// two screens side by side, as the system has them without their task bars: a small one, and a large one to its right
const small = { x: 0, y: 0, width: 1920, height: 1040 };
const large = { x: 1920, y: 0, width: 3840, height: 2120 };
// as the system gives them: all of each, and what its task bar leaves of it
const mockDisplays: { bounds: typeof small; workArea: typeof small }[] = [];
const mockKept: Record<string, unknown> = {};

jest.mock('electron', () => {
  const { EventEmitter } = jest.requireActual('events') as typeof import('events');
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} });
    options: Record<string, unknown>;
    maximized = false;
    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
    }
    loadURL() {}
    maximize() {
      this.maximized = true;
    }
  }
  const electron = {
    app: { getPath: () => '/tmp', getName: () => 'Insomnium' },
    BrowserWindow,
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
    screen: { getAllDisplays: () => mockDisplays },
    shell: {},
    dialog: {},
    clipboard: {},
  };
  return { __esModule: true, default: electron, ...electron };
});
jest.mock('../../common/log', () => ({}));
jest.mock('../local-storage', () => class {
  getItem(key: string, defaultValue: unknown) {
    return key in mockKept ? mockKept[key] : defaultValue;
  }
});

describe('isOnADisplay()', () => {
  it('has a window on either of two screens', () => {
    // on each screen it's not on the other: it was this that put every window in the middle of the first
    expect(isOnADisplay({ x: 200, y: 100, width: 1280, height: 720 }, [small, large])).toBe(true);
    expect(isOnADisplay({ x: 2500, y: 600, width: 1280, height: 720 }, [small, large])).toBe(true);
    expect(isOnADisplay({ x: 2500, y: 600, width: 1280, height: 720 }, [large, small])).toBe(true);
    expect(isOnADisplay({ x: 200, y: 100, width: 1280, height: 720 }, [small])).toBe(true);
  });

  it('has one across two screens, or a little past the sides of one', () => {
    expect(isOnADisplay({ x: 1500, y: 100, width: 1280, height: 720 }, [small, large])).toBe(true);
    // as large as its screen, with its border past each side
    expect(isOnADisplay({ x: 1912, y: -8, width: 3856, height: 2136 }, [small, large])).toBe(true);
    // on the left half of its screen
    expect(isOnADisplay({ x: -7, y: 0, width: 974, height: 1047 }, [small, large])).toBe(true);
    // larger than its screen
    expect(isOnADisplay({ x: 100, y: 50, width: 2400, height: 1400 }, [small])).toBe(true);
  });

  it('has one on a screen that starts left of the first, or over it', () => {
    const left = { x: -1280, y: -200, width: 1280, height: 984 };
    expect(isOnADisplay({ x: -1000, y: -100, width: 800, height: 600 }, [small, left])).toBe(true);
    expect(isOnADisplay({ x: -1000, y: -100, width: 800, height: 600 }, [small])).toBe(false);
  });

  it("doesn't have one on a screen that's gone", () => {
    expect(isOnADisplay({ x: 2500, y: 600, width: 1280, height: 720 }, [small])).toBe(false);
    expect(isOnADisplay({ x: 200, y: 100, width: 1280, height: 720 }, [])).toBe(false);
    expect(isOnADisplay({ x: 200, y: 1500, width: 1280, height: 720 }, [small, large])).toBe(false);
  });

  it("doesn't have one with too little of its top edge on a screen to take hold of", () => {
    // a strip of it at the side
    expect(isOnADisplay({ x: -1200, y: 100, width: 1280, height: 720 }, [small])).toBe(false);
    expect(isOnADisplay({ x: -1180, y: 100, width: 1280, height: 720 }, [small])).toBe(true);
    expect(isOnADisplay({ x: 5700, y: 100, width: 1280, height: 720 }, [small, large])).toBe(false);
    // its top edge over the screen, or under what shows of it
    expect(isOnADisplay({ x: 200, y: -100, width: 1280, height: 720 }, [small])).toBe(false);
    expect(isOnADisplay({ x: 200, y: 1010, width: 1280, height: 720 }, [small])).toBe(false);
    expect(isOnADisplay({ x: 200, y: 1000, width: 1280, height: 720 }, [small])).toBe(true);
    // one narrower than that is all there is to hold
    expect(isOnADisplay({ x: 10, y: 10, width: 60, height: 60 }, [small])).toBe(true);
  });

  it("doesn't have one that was never anywhere", () => {
    expect(isOnADisplay({}, [small, large])).toBe(false);
    expect(isOnADisplay({ width: 1280, height: 720 }, [small, large])).toBe(false);
  });
});

describe('createWindow()', () => {
  const made = (window: unknown) => window as { options: { x?: number; y?: number; width: number; height: number }; maximized: boolean };
  beforeEach(() => {
    mockDisplays.splice(0, mockDisplays.length, { bounds: { ...small, height: 1080 }, workArea: small }, { bounds: { ...large, height: 2160 }, workArea: large });
    for (const key of Object.keys(mockKept)) {
      delete mockKept[key];
    }
    windowUtils.init();
  });

  it('opens where the window was, on the second of two screens', () => {
    mockKept.bounds = { x: 2500, y: 600, width: 1600, height: 900 };
    expect(made(windowUtils.createWindow()).options).toMatchObject({ x: 2500, y: 600, width: 1600, height: 900 });
  });

  it('opens on the screen the window filled, and fills it', () => {
    mockKept.bounds = { x: 1912, y: -8, width: 3856, height: 2136 };
    mockKept.maximize = true;
    const window = made(windowUtils.createWindow());
    expect(window.options).toMatchObject({ x: 1912, y: -8 });
    expect(window.maximized).toBe(true);
  });

  it("leaves the place to the system when the window's screen is gone, at the size it had", () => {
    mockKept.bounds = { x: 2500, y: 600, width: 1600, height: 900 };
    mockDisplays.splice(1);
    const { options } = made(windowUtils.createWindow());
    expect(options).toMatchObject({ width: 1600, height: 900 });
    expect(options.x).toBeUndefined();
    expect(options.y).toBeUndefined();
  });

  it('leaves the place to the system the first time', () => {
    const { options } = made(windowUtils.createWindow());
    expect(options).toMatchObject({ width: 1280, height: 720 });
    expect(options.x).toBeUndefined();
    expect(options.y).toBeUndefined();
  });
});
