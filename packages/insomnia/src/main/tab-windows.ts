import { BrowserWindow, ipcMain } from 'electron';

import type { Bounds, TabOver, TornOffTab } from '../common/open-tabs';
import { hideTabDragImage, moveTabDragImage, placesWindows, showTabDragImage } from './tab-drag-image';
import { tearOffTab, windowAt } from './window-utils';

// A request's tab on its way out of its window (ui/components/request-tabs.tsx),
// as Firefox's goes. Off its strip, it has a picture by the pointer, and
// another of the app's windows under the pointer is told where it is, to show
// the place it'd have among its own tabs. Dropped on that window's strip, it's
// that window's tab; dropped anywhere else, it's a window of its own. Only the
// page it's dragged from has the pointer, so it's from here that the other
// window hears of it.
interface Point {
  x: number;
  y: number;
}

// what a page says is taken as it is: a place on the screen is two numbers, and a tab is a request's path in the app
const point = (value: any): Point | undefined =>
  Number.isFinite(value?.x) && Number.isFinite(value?.y) ? { x: Number(value.x), y: Number(value.y) } : undefined;
const isPath = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/organization/') && value.length < 2000;

// the tab that's off its strip, and the window it's over
let dragged: { source: BrowserWindow; path: string } | undefined;
let over: BrowserWindow | undefined;
// the drops a window has yet to answer, by their names
const asked = new Map<string, { target: BrowserWindow; answer: (taken: boolean) => void }>();
let drops = 0;
// how long a window has to say whether it takes a tab dropped on it: one with no strip showing doesn't say
const DROP_WAIT = 300;

// Where the pointer is for a window's page: from its left, and from its bottom,
// which is where the page ends whatever the window has over it (a menu bar)
const overPage = (window: BrowserWindow, at: Point, path: string): TabOver => {
  const content = window.getContentBounds();
  return { path, x: at.x - content.x, y: at.y - content.y - content.height, zoom: window.webContents.getZoomFactor() };
};

function leave() {
  if (over && !over.isDestroyed()) {
    over.webContents.send('tabs.over', null);
  }
  over = undefined;
}

function hover(at: Point) {
  const target = dragged && !dragged.source.isDestroyed() && placesWindows() ? windowAt(at, dragged.source) : undefined;
  if (over !== target) {
    leave();
  }
  if (target && dragged) {
    over = target;
    target.webContents.send('tabs.over', overPage(target, at, dragged.path));
  }
}

function endDrag() {
  hideTabDragImage();
  leave();
  dragged = undefined;
}

// the window at that place, if it takes the tab as its own: its page says, when the place is on its strip
function droppedOn(source: BrowserWindow, path: string, at: Point) {
  const target = placesWindows() ? windowAt(at, source) : undefined;
  if (!target) {
    return Promise.resolve(undefined);
  }
  const drop = `${++drops}`;
  return new Promise<BrowserWindow | undefined>(resolve => {
    const answer = (taken: boolean) => {
      clearTimeout(timer);
      asked.delete(drop);
      resolve(taken && !target.isDestroyed() ? target : undefined);
    };
    const timer = setTimeout(() => answer(false), DROP_WAIT);
    asked.set(drop, { target, answer });
    target.webContents.send('tabs.over', { ...overPage(target, at, path), drop });
  });
}

export function registerTabHandlers() {
  // a picture of that area of the page, for the tab of that path, as it leaves
  // its strip; then where the pointer has gone; and nothing, once it's back
  ipcMain.on('tabs.dragImage', (event, image: { area?: Bounds; path?: string; at: Point } | null) => {
    const source = BrowserWindow.fromWebContents(event.sender);
    const at = point(image?.at);
    if (!source || !at) {
      endDrag();
      return;
    }
    const corner = point(image?.area);
    const width = Number(image?.area?.width);
    const height = Number(image?.area?.height);
    if (corner && Number.isFinite(width) && Number.isFinite(height) && isPath(image?.path)) {
      leave();
      dragged = { source, path: image.path };
      showTabDragImage(source, { ...corner, width, height }, at);
    } else if (dragged?.source === source) {
      moveTabDragImage(at);
    }
    if (dragged?.source === source) {
      hover(at);
    }
  });

  ipcMain.on('tabs.tearOff', async (event, tab: TornOffTab) => {
    const source = BrowserWindow.fromWebContents(event.sender);
    if (!source || !isPath(tab?.path)) {
      return;
    }
    endDrag();
    const at = point(tab.drop?.at);
    const grab = point(tab.drop?.grab);
    const along = Number(tab.drop?.along);
    const drop = at && grab && Number.isFinite(along) ? { at, grab, along } : undefined;
    const only = tab.only === true;
    const target = drop && await droppedOn(source, tab.path, drop.at);
    if (target) {
      // that window's tab now, which comes to the front with it: a window it has left without one goes
      target.focus();
      if (only && !source.isDestroyed()) {
        source.close();
      }
      return;
    }
    if (!source.isDestroyed()) {
      tearOffTab(source, { path: tab.path, only, drop });
    }
  });

  ipcMain.on('tabs.dropped', (event, drop: string, taken: boolean) => {
    const waiting = asked.get(drop);
    if (waiting && waiting.target === BrowserWindow.fromWebContents(event.sender)) {
      waiting.answer(taken === true);
    }
  });
}
