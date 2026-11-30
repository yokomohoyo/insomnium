// Whether a window can open where it was when the app last had one: the
// screens may not be what they were then (one unplugged, or of another size),
// and a window where no screen is can't be seen or moved.
//
// It's on a screen when its top edge is, with enough of that across the
// screen to take hold of. A little past the screen's sides or over its top is
// still on it: a window that fills its screen, or is snapped to a side of it,
// has an unseen border there. The areas are the screens' without their task
// bars and menu bars. With several screens it's one of them that has it: not
// each of them, which none of its places is on.
interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

// how far over a screen's top a window on it may start, and how much of its top edge is on the screen at least
const BORDER = 16;
const HOLD = { width: 100, height: 40 };

export const isOnADisplay = ({ x, y, width, height }: Partial<Rectangle>, areas: Rectangle[]) => {
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') {
    return false;
  }
  return areas.some(area => {
    const across = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    return across >= Math.min(HOLD.width, width) && y >= area.y - BORDER && y <= area.y + area.height - HOLD.height;
  });
};
