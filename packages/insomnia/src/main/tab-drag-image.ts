import { env, platform } from 'node:process';

import { BaseWindow, type BrowserWindow, ImageView, type NativeImage, nativeImage, screen } from 'electron';

import type { Bounds } from '../common/open-tabs';

// What a tab pulled off its strip shows by the pointer, as Firefox's does: a
// small picture of its page (here the request and its response), until it's
// dropped. It's a window of its own, so that it's there beyond the app's: one
// that takes neither the focus nor the pointer, and has no page to load.
const WIDTH = 160;
const HEIGHT = 90;
// from the pointer, right and down
const OFFSET = 16;

interface Point {
  x: number;
  y: number;
}

let shown: BaseWindow | undefined;
let at: Point = { x: 0, y: 0 };
// the latest one asked for: a picture that's ready after its tab has gone back isn't shown
let asked = 0;

// Wayland has a window neither say where it is nor go where it's put
export const placesWindows = () => platform !== 'linux' || !(env.XDG_SESSION_TYPE === 'wayland' || env.WAYLAND_DISPLAY);

// The picture with a grey line around it, so that it shows over a page of its
// own colours, light or dark; for a screen that has so many pixels to a point
function withEdge(picture: NativeImage, scaleFactor: number) {
  const { width, height } = picture.getSize();
  const pixels = picture.toBitmap();
  if (pixels.length !== width * height * 4) {
    return nativeImage.createFromBuffer(picture.toPNG(), { scaleFactor });
  }
  // each pixel is its three colours and how solid it is
  const grey = (x: number, y: number) => pixels.writeUInt32LE(0xff808080, (y * width + x) * 4);
  for (let line = 0; line < Math.max(1, Math.round(scaleFactor)); line++) {
    for (let x = 0; x < width; x++) {
      grey(x, line);
      grey(x, height - 1 - line);
    }
    for (let y = 0; y < height; y++) {
      grey(line, y);
      grey(width - 1 - line, y);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height, scaleFactor });
}

export function hideTabDragImage() {
  asked++;
  if (shown && !shown.isDestroyed()) {
    shown.destroy();
  }
  shown = undefined;
}

export function moveTabDragImage(pointer: Point) {
  at = pointer;
  if (shown && !shown.isDestroyed()) {
    shown.setPosition(Math.round(at.x + OFFSET), Math.round(at.y + OFFSET));
  }
}

// of that part of the window's page (in its pixels): the top left of it, of the picture's shape
export async function showTabDragImage(source: BrowserWindow, area: Bounds, pointer: Point) {
  hideTabDragImage();
  at = pointer;
  if (!placesWindows() || area.width < 1 || area.height < 1) {
    return;
  }
  const mine = asked;
  try {
    const zoom = source.webContents.getZoomFactor();
    const width = Math.min(area.width, area.height * WIDTH / HEIGHT);
    const page = await source.webContents.capturePage({
      x: Math.round(area.x * zoom),
      y: Math.round(area.y * zoom),
      width: Math.round(width * zoom),
      height: Math.round(width * HEIGHT / WIDTH * zoom),
    });
    if (mine !== asked || source.isDestroyed() || page.isEmpty()) {
      return;
    }
    // as sharp as the screen it's on
    const scaleFactor = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).scaleFactor;
    const picture = page.resize({ width: Math.round(WIDTH * scaleFactor), height: Math.round(HEIGHT * scaleFactor), quality: 'good' });
    const view = new ImageView();
    view.setImage(withEdge(picture, scaleFactor));
    shown = new BaseWindow({
      x: Math.round(at.x + OFFSET),
      y: Math.round(at.y + OFFSET),
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      thickFrame: false,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      opacity: 0.8,
    });
    shown.setContentView(view);
    shown.setIgnoreMouseEvents(true);
    shown.showInactive();
    // not left on the screen, should the window it's of go first
    source.once('closed', hideTabDragImage);
    shown.once('closed', () => source.isDestroyed() || source.removeListener('closed', hideTabDragImage));
  } catch (error) {
    console.warn('[tabs] No picture for the tab off its strip', error);
    hideTabDragImage();
  }
}
