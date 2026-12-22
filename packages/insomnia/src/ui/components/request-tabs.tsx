import React, { type FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Item, Menu, Popover, Separator } from 'react-aria-components';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';

import { isMac } from '../../common/constants';
import { t } from '../../common/i18n';
import {
  closedTabs,
  dragOffset,
  dragPlace,
  dragShift,
  dragSlots,
  dropPlace,
  MAX_OPEN_TABS,
  neighborOf,
  offStrip,
  onlyTab,
  tabAlong,
  type TabBox,
  tabNumbered,
  type TabOver,
  type TornOffTab,
  withoutTab,
  withoutTabsAfter,
  withoutTabsBefore,
  withTab,
  withTabAt,
  withTabBefore,
  withTabDropped,
  withTabMoved,
} from '../../common/open-tabs';
import { isGrpcRequest } from '../../models/grpc-request';
import * as models from '../../models/index';
import { isMcpRequest } from '../../models/mcp-request';
import { isRequest } from '../../models/request';
import { isRequestGroup } from '../../models/request-group';
import { isWebSocketRequest } from '../../models/websocket-request';
import { usingKeyboard } from '../keyboard-modality';
import { debugPath } from '../routes/paths';
import type { WorkspaceLoaderData } from '../routes/workspace';
import { keepOwnTabs, ownTabs } from '../window-tabs';
import { useDocBodyKeyboardShortcuts } from './keydown-binder';
import { getMethodShortHand } from './tags/method-tag';

// the tabs closed in each workspace since the window opened, the latest last
// and each with where it was: for opening them again
const closed = new Map<string, { id: string; index: number }[]>();
const closedIn = (workspaceId: string) => closed.get(workspaceId) || closed.set(workspaceId, []).get(workspaceId)!;

// A tab on its way along the strip: from the press on it, and once the pointer
// has gone far enough to be a drag, with the tabs' boxes as they were then, how
// far it is from its own and the place it'd drop at. For a drop off the strip,
// which makes it a window: where the pointer was in the window at the press, how
// far along the strip the tab was, and whether the pointer is off it now.
interface TabDrag {
  id: string;
  pointerId: number;
  element: HTMLElement;
  x: number;
  y: number;
  pointerX: number;
  scroll: number;
  grab: { x: number; y: number };
  along: number;
  off?: boolean;
  ids: string[];
  boxes?: TabBox[];
  index: number;
  place: number;
  offset: number;
  dropping?: boolean;
  timer?: number;
  frame?: number;
  scrolled?: number;
}
// a press is a drag from this far, as Windows has it
const DRAG_FROM = 4;
// with the pointer this near an end of a strip of many, it scrolls, this far a second
const SCROLL_WITHIN = 24;
const SCROLL_BY = 700;
// the tabs slide as Firefox's do
const slide = 'transition-transform duration-200 ease-[cubic-bezier(.07,.95,0,1)] motion-reduce:transition-none';

// a tab's keys aren't for it while a dialog is open over it
const inDialog = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]');

// The requests open in this workspace, as tabs over the request and response:
// opening one from the sidebar adds its tab, and a tab's × (or a middle click)
// closes it. They're kept, in their order, in the WorkspaceMeta, on this computer.
//
// They're handled as Firefox's are. A press on a tab shows it, and it drags
// along the strip to another place: it follows the pointer between the ends of
// the strip, over the others, which slide aside to leave the place it'd drop at,
// and on the drop it slides into that. Escape puts it back. Dragged off the
// strip, it has a picture of its page by the pointer, and dropped there it's a
// window of its own, where it was dropped: this one shows its neighbour, and
// a window's only tab takes the window along. That window's tabs are its own
// (window-tabs.ts). Dropped on the strip of another window that has the same
// collection open, it's that window's tab instead, at the place a line shows
// while it's over the strip; a window it leaves without a tab closes. A right
// click on one has a menu, worded and ordered as
// Firefox's: to move it to the start, the end or a new window, to close it,
// the ones to its left or right, the others or all of them, and to open the
// last one closed again.
//
// The keys are a browser's too (Preferences → Keyboard has them): close this
// tab, open the last one closed again, the next tab and the one before, move
// this one left or right, and ⌘1 to ⌘8 (Ctrl elsewhere) for a tab by its
// number, with 9 for the last. With the focus on a tab, Ctrl+Shift+Home and
// End move it to the start and the end.
export const RequestTabs: FC = () => {
  const { organizationId, projectId, workspaceId, requestId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
    requestId?: string;
  };
  const { collection } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const navigate = useNavigate();
  // here, from the database, rather than the loader's: that doesn't run again as
  // requests change, nor between debug, spec and test, so its list is old by the
  // time this mounts again. Kept with its workspace, so it's saved to that one
  const [loaded, setLoaded] = useState<{ workspaceId: string; ids: string[] }>();
  const open = loaded?.workspaceId === workspaceId ? loaded.ids : undefined;

  useEffect(() => {
    let current = true;
    // a window torn off another has its own, not the workspace's
    const own = ownTabs(workspaceId);
    if (own) {
      setLoaded({ workspaceId, ids: own });
    } else {
      models.workspaceMeta.getOrCreateByParentId(workspaceId).then(meta => {
        if (current) {
          setLoaded({ workspaceId, ids: meta.openRequestIds || [] });
        }
      });
    }
    return () => {
      current = false;
    };
  }, [workspaceId]);
  const docs = useMemo(() => new Map(collection.map(({ doc }) => [doc._id, doc])), [collection]);
  // a request deleted since has no tab
  const gone = useCallback((id: string) => !docs.has(id) || isRequestGroup(docs.get(id)!), [docs]);
  // a request gets its tab as it opens (or once the list has loaded), not again
  // as the list changes: one just closed is still open until the navigation lands
  const added = useRef<string>();
  useEffect(() => {
    if (!requestId) {
      added.current = undefined;
    } else if (open && added.current !== requestId) {
      added.current = requestId;
      setLoaded(current => {
        if (!current) {
          return current;
        }
        const ids = withTab(current.ids, requestId, MAX_OPEN_TABS, gone);
        return ids === current.ids ? current : { ...current, ids };
      });
    }
  }, [open, requestId, gone]);
  useEffect(() => {
    if (loaded && !keepOwnTabs(loaded.workspaceId, loaded.ids)) {
      models.workspaceMeta.updateByParentId(loaded.workspaceId, { openRequestIds: loaded.ids });
    }
  }, [loaded]);

  // the open request's tab is in view: one opened from the sidebar, or switched
  // to, can be past the end of a strip of many
  const strip = useRef<HTMLElement>(null);
  // a tab dragged along the strip. The pointer moves it without a render: one is
  // for the others, as the place it'd drop at changes, and for the drop
  const drag = useRef<TabDrag>();
  const [moving, setMoving] = useState<{ id: string; index: number; place: number; width: number; dropping: boolean }>();
  // the tab a press has shown, and whether it went on to drag: neither's click is one on its link
  const pressed = useRef<string>();
  const dragged = useRef(false);
  // the pointer that's down on a tab, and its listeners on the window until it's up
  const pointer = useRef<number>();
  const dragListeners = useRef<() => void>();
  useEffect(() => {
    // not from under a drag: that tab is at the pointer
    if (!drag.current?.boxes) {
      strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [requestId, open]);
  // the tab whose link has the focus again, once a move from its keys has put it elsewhere
  const refocus = useRef<string>();
  useEffect(() => {
    if (refocus.current) {
      strip.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(refocus.current)}"] a`)?.focus();
      refocus.current = undefined;
    }
  });

  // a tab's menu, where it was asked for: a right click, or the keyboard's menu
  // key, from which the first item has the focus
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; keys: boolean }>();
  const menuAnchor = useRef<HTMLSpanElement>(null);
  // with the menu open, a right click lands on the layer under it: on another
  // tab it's that one's menu, and elsewhere it closes this one
  useEffect(() => {
    if (!menu) {
      return;
    }
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const under = document.elementsFromPoint(event.clientX, event.clientY);
      if (under.some(element => element.getAttribute('role') === 'menu')) {
        return;
      }
      const id = under.find(element => element.hasAttribute('data-tab'))?.getAttribute('data-tab');
      setMenu(id ? { id, x: event.clientX, y: event.clientY, keys: false } : undefined);
    };
    window.addEventListener('contextmenu', onContextMenu, true);
    return () => window.removeEventListener('contextmenu', onContextMenu, true);
  }, [menu]);

  const tabs = (open || []).filter(id => !gone(id));

  const debug = debugPath({ organizationId, projectId, workspaceId });
  const show = (id: string) => navigate(`${debug}/request/${id}`);
  // the tabs that stay open: when the open request's isn't one of them, the
  // next one given shows, or no request
  const closeTabs = async (remaining: (ids: string[]) => string[], next?: string) => {
    closedIn(workspaceId).push(...closedTabs(open || [], remaining(open || [])));
    setLoaded(current => current && { ...current, ids: remaining(current.ids) });
    if (!requestId || !tabs.includes(requestId) || remaining(tabs).includes(requestId)) {
      return;
    }
    if (next) {
      show(next);
      return;
    }
    // no request then, rather than the one just closed again
    await models.workspaceMeta.updateByParentId(workspaceId, { activeRequestId: null });
    navigate(debug);
  };
  const close = (id: string) => closeTabs(ids => withoutTab(ids, id), neighborOf(tabs, id));
  // among the tabs shown: to before another of them, or to the end
  const moveBefore = (id: string, before?: string) => setLoaded(current => {
    const ids = current && withTabBefore(current.ids, id, before);
    return !current || ids === current.ids ? current : { ...current, ids: ids! };
  });
  const move = (id: string, to: Parameters<typeof withTabMoved>[2]) => {
    const moved = withTabMoved(tabs, id, to);
    if (moved !== tabs) {
      moveBefore(id, moved[moved.indexOf(id) + 1]);
    }
  };
  // to a window of its own, which has it alone: this one shows its neighbour. It
  // isn't closed, so it's not one to open again
  const tearOff = (id: string, drop?: TornOffTab['drop']) => {
    window.main.tabs.tearOff({ path: `${debug}/request/${id}`, drop });
    setLoaded(current => current && { ...current, ids: withoutTab(current.ids, id) });
    const next = neighborOf(tabs, id);
    if (id === requestId && next) {
      show(next);
    }
  };
  const reopenable = () => closedIn(workspaceId).some(({ id }) => docs.has(id) && !tabs.includes(id));
  // the last one closed, where it was: not one deleted since, or opened again
  const reopen = () => {
    const stack = closedIn(workspaceId);
    for (let last = stack.pop(); last; last = stack.pop()) {
      const { id, index } = last;
      if (docs.has(id) && !tabs.includes(id)) {
        setLoaded(current => current && { ...current, ids: withTabAt(current.ids, id, index, MAX_OPEN_TABS, gone) });
        show(id);
        return;
      }
    }
  };
  // the keys are the tabs' alone: taken on their way down to what has the focus
  // (the sidebar's list would go a page along as well), and kept from it
  const handled = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const showFromKeys = (id: string | undefined, event: KeyboardEvent) => {
    if (!id || inDialog()) {
      return;
    }
    handled(event);
    if (id !== requestId) {
      show(id);
    }
  };

  // the open request's tab, as Firefox moves the selected one
  const moveFromKeys = (to: 'left' | 'right', event: KeyboardEvent) => {
    if (requestId && tabs.includes(requestId) && !inDialog()) {
      handled(event);
      move(requestId, to);
    }
  };
  useDocBodyKeyboardShortcuts({
    tab_close: event => {
      if (requestId && tabs.includes(requestId) && !inDialog()) {
        // handled, so that macOS's Window menu, whose Close has these keys too,
        // doesn't close the window as well: with no tab to close, it does
        handled(event);
        close(requestId);
      }
    },
    tab_reopenClosed: event => {
      if (!inDialog()) {
        handled(event);
        reopen();
      }
    },
    tab_next: event => showFromKeys(tabAlong(tabs, requestId, 1), event),
    tab_previous: event => showFromKeys(tabAlong(tabs, requestId, -1), event),
    tab_moveLeft: event => moveFromKeys('left', event),
    tab_moveRight: event => moveFromKeys('right', event),
  }, { capture: true });
  // a tab by its number isn't in the preferences, as nine more of them. The
  // digits are the keys of the top row whatever the layout has on them, or the
  // number pad's while it types digits; AltGr (Ctrl and Alt) isn't Ctrl
  const numbered = useRef<(event: KeyboardEvent) => void>();
  numbered.current = event => {
    const number = /^Digit([1-9])$/.exec(event.code)?.[1]
      || (/^Numpad[1-9]$/.test(event.code) && /^[1-9]$/.test(event.key) ? event.key : undefined);
    const modifier = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (number && modifier && !event.altKey && !event.shiftKey) {
      showFromKeys(tabNumbered(tabs, Number(number)), event);
    }
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => numbered.current?.(event);
    document.body.addEventListener('keydown', onKeyDown, true);
    return () => document.body.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // the drag is over: the list has the tab at its place, in the same frame as
  // the tabs are let go of. Not at once from an effect, where React can't
  const endDrag = (how: 'drop' | 'abort' = 'drop') => {
    const from = drag.current;
    if (!from) {
      return;
    }
    drag.current = undefined;
    window.clearTimeout(from.timer);
    window.cancelAnimationFrame(from.frame ?? 0);
    if (!from.boxes) {
      return;
    }
    from.element.style.transform = '';
    if (how === 'abort') {
      setMoving(undefined);
      return;
    }
    flushSync(() => {
      moveBefore(from.id, from.ids.filter(id => id !== from.id)[from.place]);
      setMoving(undefined);
    });
  };
  // the tab is where the pointer has it, and the others leave its place
  const followPointer = (from: TabDrag) => {
    if (!from.boxes || !strip.current) {
      return;
    }
    from.offset = dragOffset(from.boxes, from.index, from.pointerX - from.x + strip.current.scrollLeft - from.scroll);
    from.element.style.transform = `translateX(${from.offset}px)`;
    const place = dragPlace(from.boxes, from.index, from.offset);
    if (place !== from.place) {
      from.place = place;
      setMoving(current => current && { ...current, place });
    }
  };
  const scrollAtEnds = (now: number) => {
    const from = drag.current;
    if (!from?.boxes || from.dropping || !strip.current) {
      return;
    }
    const { left, right } = strip.current.getBoundingClientRect();
    // not for a tab that's off the strip: it stays where it was along it
    const towards = from.off ? 0 : from.pointerX < left + SCROLL_WITHIN ? -1 : from.pointerX > right - SCROLL_WITHIN ? 1 : 0;
    const before = strip.current.scrollLeft;
    // for the time since the last frame, whatever the screen's rate: not for longer than a slow one
    strip.current.scrollLeft += towards * SCROLL_BY * Math.min(now - (from.scrolled ?? now), 50) / 1000;
    from.scrolled = now;
    if (strip.current.scrollLeft !== before) {
      followPointer(from);
    }
    from.frame = window.requestAnimationFrame(scrollAtEnds);
  };
  // the tab slides to a place, the one it'd drop at or back to its own, and the drag ends there
  const settleAt = (from: TabDrag, place: number) => {
    if (!from.boxes) {
      return;
    }
    window.cancelAnimationFrame(from.frame ?? 0);
    const to = dragSlots(from.boxes, from.index)[place] - from.boxes[from.index].left;
    const there = Math.abs(to - from.offset) < 0.5 || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    from.place = place;
    from.offset = to;
    from.dropping = true;
    if (there) {
      endDrag();
      return;
    }
    // it slides from now, as the others do: there by the next frame, whatever let it go
    flushSync(() => setMoving(current => current && { ...current, place, dropping: true }));
    from.element.style.transform = `translateX(${to}px)`;
    // should the slide not end
    from.timer = window.setTimeout(endDrag, 400);
  };
  // the window's events from a press on a tab until it's let go of, with what this render knows
  const onDragEvent = useRef<(event: Event) => void>();
  onDragEvent.current = event => {
    const from = drag.current;
    if (event instanceof PointerEvent && event.pointerId !== pointer.current) {
      return;
    }
    if (event.type === 'pointermove') {
      if (!from || from.dropping || !strip.current) {
        return;
      }
      from.pointerX = (event as PointerEvent).clientX;
      if (!from.boxes) {
        if (Math.hypot(from.pointerX - from.x, (event as PointerEvent).clientY - from.y) < DRAG_FROM) {
          return;
        }
        // a drag from here: over the tabs as they are now
        const elements = [...strip.current.querySelectorAll<HTMLElement>('[data-tab]')];
        const { left } = strip.current.getBoundingClientRect();
        const scroll = strip.current.scrollLeft;
        from.ids = elements.map(element => element.dataset.tab!);
        from.boxes = elements.map(element => {
          const box = element.getBoundingClientRect();
          return { left: box.left - left + scroll, width: box.width };
        });
        from.index = from.place = from.ids.indexOf(from.id);
        // the pointer is this tab's, also over the others and off the strip
        try {
          from.element.setPointerCapture(from.pointerId);
        } catch {
          // one that isn't down any more: its events still reach the window
        }
        dragged.current = true;
        setMoving({ id: from.id, index: from.index, place: from.place, width: from.boxes[from.index].width, dropping: false });
        from.frame = window.requestAnimationFrame(scrollAtEnds);
      }
      // off the strip, it'd be a window: it stays where it was along the strip,
      // and a picture of what's under the tabs goes with the pointer
      const { screenX, screenY, clientY } = event as PointerEvent;
      const box = strip.current.getBoundingClientRect();
      const at = { x: screenX, y: screenY };
      if (offStrip({ screenX, screenY, clientY }, window, box)) {
        const area = { x: box.left, y: box.bottom, width: window.innerWidth - box.left, height: window.innerHeight - box.bottom };
        window.main.tabs.dragImage(from.off ? { at } : { area, at, path: `${debug}/request/${from.id}` });
        from.off = true;
        return;
      }
      if (from.off) {
        from.off = false;
        window.main.tabs.dragImage(null);
      }
      followPointer(from);
      return;
    }
    const escape = event instanceof KeyboardEvent && event.key === 'Escape';
    const letGo = event instanceof PointerEvent || (event.type === 'blur' && event.target === window);
    if (letGo) {
      // the press is over, once the click that follows it has been its own
      window.setTimeout(() => {
        pressed.current = undefined;
        dragged.current = false;
      });
      dragListeners.current?.();
    }
    if (!from || from.dropping || !(letGo || escape)) {
      return;
    }
    if (!from.boxes) {
      // no drag: a click, unless it's Escape, which isn't the tab's yet
      if (letGo) {
        drag.current = undefined;
      }
      return;
    }
    // dropped where it is. Escape, or the window left with the tab in hand, puts it back
    if (escape) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (!from.off) {
      settleAt(from, event.type === 'pointerup' ? from.place : from.index);
      return;
    }
    window.main.tabs.dragImage(null);
    from.off = false;
    if (event.type !== 'pointerup') {
      settleAt(from, from.index);
      return;
    }
    // dropped off the strip: a window of its own, there
    const { screenX, screenY } = event as PointerEvent;
    const drop = { at: { x: screenX, y: screenY }, grab: from.grab, along: from.along };
    if (from.ids.length < 2) {
      // its window's only tab: the window goes there with it, or closes if another window takes the tab
      window.main.tabs.tearOff({ path: `${debug}/request/${from.id}`, only: true, drop });
      settleAt(from, from.index);
      return;
    }
    endDrag('abort');
    tearOff(from.id, drop);
  };
  // tabs that change under a drag (one closed, or moved with its keys) end it as they are
  useEffect(() => {
    if (drag.current?.boxes && drag.current.ids.join() !== tabs.join()) {
      endDrag('abort');
    }
  });
  useEffect(() => () => {
    window.clearTimeout(drag.current?.timer);
    window.cancelAnimationFrame(drag.current?.frame ?? 0);
    if (drag.current?.off) {
      window.main.tabs.dragImage(null);
    }
    dragListeners.current?.();
  }, []);

  // A tab from another window over this one, and then dropped on it: the main
  // process says where (the pointer is that window's). Over the strip, with
  // its request one of this collection's, a line shows the place it'd have,
  // and dropped there it's this window's tab, which shows
  const [dropLine, setDropLine] = useState<number>();
  const onTabOver = useRef<(over: TabOver | null) => void>();
  onTabOver.current = over => {
    const id = over?.path.startsWith(`${debug}/request/`) ? over.path.slice(`${debug}/request/`.length) : undefined;
    const elements = [...strip.current?.querySelectorAll<HTMLElement>('[data-tab]') || []];
    // in the page's own pixels, from its top left
    const x = over ? over.x / over.zoom : 0;
    const y = over ? window.innerHeight + over.y / over.zoom : 0;
    const box = strip.current?.getBoundingClientRect();
    const onStrip = !!box && x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    if (!over || !id || !open || !docs.has(id) || !elements.length || !onStrip) {
      setDropLine(undefined);
      if (over?.drop) {
        window.main.tabs.dropped(over.drop, false);
      }
      return;
    }
    const place = dropPlace(elements.map(element => {
      const { left, width } = element.getBoundingClientRect();
      return { left, width };
    }), x);
    if (!over.drop) {
      const last = elements[elements.length - 1];
      setDropLine(place < elements.length ? elements[place].offsetLeft : last.offsetLeft + last.offsetWidth);
      return;
    }
    const before = elements[place]?.dataset.tab;
    setDropLine(undefined);
    setLoaded(current => current && { ...current, ids: withTabDropped(current.ids, id, before, MAX_OPEN_TABS, gone) });
    if (id !== requestId) {
      show(id);
    }
    window.main.tabs.dropped(over.drop, true);
  };
  useEffect(() => window.main.on('tabs.over', (_event, over: TabOver | null) => onTabOver.current?.(over)), []);

  if (!tabs.length) {
    return null;
  }
  const menuActions: Record<string, (id: string) => void> = {
    moveStart: id => move(id, 'start'),
    moveEnd: id => move(id, 'end'),
    moveWindow: id => tearOff(id),
    close,
    closeLeft: id => closeTabs(ids => withoutTabsBefore(ids, id), id),
    closeRight: id => closeTabs(ids => withoutTabsAfter(ids, id), id),
    closeOthers: id => closeTabs(ids => onlyTab(ids, id), id),
    closeAll: () => closeTabs(() => []),
    reopen,
  };
  const menuAt = menu ? tabs.indexOf(menu.id) : -1;
  const menuDisabled = [
    ...(menuAt === 0 ? ['moveStart', 'closeLeft'] : []),
    ...(menuAt === tabs.length - 1 ? ['moveEnd', 'closeRight'] : []),
    // a window's only tab has its window already
    ...(tabs.length < 2 ? ['moveWindow', 'closeOthers'] : []),
    ...(reopenable() ? [] : ['reopen']),
  ];
  const menuSeparator = 'my-2 border-0 border-t border-solid border-[--hl-sm]';
  const menuItem = 'flex gap-2 px-[--padding-md] items-center text-[--color-font] h-[--line-height-xs] w-full text-md whitespace-nowrap bg-transparent hover:bg-[--hl-sm] focus:bg-[--hl-xs] focus:outline-none transition-colors aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent';

  return (
    <nav
      ref={strip}
      aria-label={t('Open requests')}
      className="relative flex items-stretch h-[--line-height-sm] overflow-x-auto overflow-y-hidden [scrollbar-width:thin] border-b border-solid border-[--hl-md] bg-[--color-bg]"
      onKeyDown={event => {
        // Firefox's keys for the tab that has the focus: elsewhere they select the text to an end
        const id = (event.target as HTMLElement).closest('[data-tab]')?.getAttribute('data-tab');
        const end = event.key === 'Home' ? 'start' : event.key === 'End' ? 'end' : undefined;
        if (id && end && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey) {
          event.preventDefault();
          refocus.current = id;
          move(id, end);
        }
      }}
      onClickCapture={event => {
        if (dragged.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {tabs.map((id, at) => {
        const doc = docs.get(id)!;
        const name = isRequestGroup(doc) ? doc.name : doc.name || ('url' in doc ? doc.url : '') || t('Untitled request');
        const active = id === requestId;
        // the one in hand is over the others, which are aside for it
        const lifted = moving?.id === id;
        const aside = moving && !lifted ? dragShift(at, moving.index, moving.place, moving.width) : 0;
        const look = lifted
          ? 'z-10 text-[--color-font] [background:linear-gradient(var(--hl-xs),var(--hl-xs)),var(--color-bg)] shadow-[inset_0_-2px_0_var(--color-surprise),0_0_4px_rgba(0,0,0,0.4)]'
          : active ? 'bg-[--hl-xs] text-[--color-font] shadow-[inset_0_-2px_0_var(--color-surprise)]' : 'text-[--hl]';
        return (
          <div
            key={id}
            data-testid="request-tab"
            data-tab={id}
            aria-current={active ? 'page' : undefined}
            data-moving={lifted || undefined}
            className={`group relative flex flex-shrink-0 items-center gap-1 max-w-[14rem] pl-3 pr-1 border-r border-solid border-[--hl-sm] text-[length:var(--font-size-sm)] select-none ${look} ${moving && (!lifted || moving.dropping) ? slide : ''}`}
            style={lifted || aside ? { transform: `translateX(${lifted ? drag.current?.offset ?? 0 : aside}px)` } : undefined}
            onPointerDown={event => {
              // the main button alone on the tab, not its close button, nor a finger's, which scrolls the strip
              const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
              if (!plain || event.pointerType === 'touch' || (event.target as Element).closest('button')) {
                return;
              }
              dragListeners.current?.();
              endDrag();
              pointer.current = event.pointerId;
              drag.current = {
                id,
                pointerId: event.pointerId,
                element: event.currentTarget,
                x: event.clientX,
                y: event.clientY,
                pointerX: event.clientX,
                scroll: strip.current?.scrollLeft ?? 0,
                // in the window, as the screen measures it; and from the strip's start, as the page does
                grab: { x: event.screenX - window.screenX, y: event.screenY - window.screenY },
                along: event.currentTarget.getBoundingClientRect().left - (strip.current?.getBoundingClientRect().left ?? 0),
                ids: [],
                index: -1,
                place: -1,
                offset: 0,
              };
              const types = ['pointermove', 'pointerup', 'pointercancel', 'keydown', 'blur'];
              const listener = (event: Event) => onDragEvent.current?.(event);
              types.forEach(type => window.addEventListener(type, listener, true));
              dragListeners.current = () => types.forEach(type => window.removeEventListener(type, listener, true));
              if (!active) {
                pressed.current = id;
                show(id);
              }
            }}
            onTransitionEnd={event => {
              if (lifted && event.target === event.currentTarget && event.propertyName === 'transform' && drag.current?.dropping) {
                endDrag();
              }
            }}
            onMouseDown={event => {
              if (event.button === 1) {
                event.preventDefault();
                close(id);
              }
            }}
            onContextMenu={event => {
              event.preventDefault();
              setMenu({ id, x: event.clientX, y: event.clientY, keys: usingKeyboard() });
            }}
          >
            {/* the tab is what drags, not its link, and one a press has shown isn't shown again by the click */}
            <Link
              to={`${debug}/request/${id}`}
              title={name}
              draggable={false}
              className="flex items-center gap-2 min-w-0 no-underline text-inherit"
              onClick={event => pressed.current === id && event.preventDefault()}
            >
              {isRequest(doc) && <span className={`text-[0.65rem] http-method-${doc.method}`}>{getMethodShortHand(doc)}</span>}
              {isWebSocketRequest(doc) && <span className="text-[0.65rem] info">WS</span>}
              {isMcpRequest(doc) && <span className="text-[0.65rem] success">MCP</span>}
              {isGrpcRequest(doc) && <span className="text-[0.65rem] method-grpc">gRPC</span>}
              <span className="truncate">{name}</span>
            </Link>
            <button
              aria-label={t('Close {name}', { name })}
              className={`flex items-center justify-center w-5 h-5 rounded-sm hover:bg-[--hl-sm] ${active ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
              onClick={() => close(id)}
            >
              <i className="fa fa-xmark" />
            </button>
          </div>
        );
      })}
      {dropLine !== undefined && (
        <span
          data-testid="tab-drop"
          aria-hidden
          className="absolute top-0 bottom-0 z-20 w-0.5 -ml-px bg-[--color-surprise] pointer-events-none"
          style={{ left: dropLine }}
        />
      )}
      <span ref={menuAnchor} aria-hidden className="fixed w-0 h-0" style={{ left: menu?.x, top: menu?.y }} />
      <Popover
        // anew for another place: an open one stays where it opened
        key={menu && `${menu.x} ${menu.y}`}
        triggerRef={menuAnchor}
        isOpen={!!menu && tabs.includes(menu.id)}
        onOpenChange={isOpen => !isOpen && setMenu(undefined)}
        placement="bottom start"
        offset={0}
        className="min-w-max"
      >
        <Menu
          aria-label={t('Tab Actions')}
          autoFocus={menu?.keys ? 'first' : true}
          onAction={key => menu && menuActions[String(key)]?.(menu.id)}
          onClose={() => setMenu(undefined)}
          disabledKeys={menuDisabled}
          className="border select-none text-sm min-w-max border-solid border-[--hl-sm] shadow-lg bg-[--color-bg] py-2 rounded-md overflow-y-auto max-h-[inherit] focus:outline-none"
        >
          <Item id="moveStart" className={menuItem}>{t('Move to Start')}</Item>
          <Item id="moveEnd" className={menuItem}>{t('Move to End')}</Item>
          <Item id="moveWindow" className={menuItem}>{t('Move to New Window')}</Item>
          <Separator className={menuSeparator} />
          <Item id="close" className={menuItem}>{t('Close Tab')}</Item>
          <Item id="closeLeft" className={menuItem}>{t('Close Tabs to Left')}</Item>
          <Item id="closeRight" className={menuItem}>{t('Close Tabs to Right')}</Item>
          <Item id="closeOthers" className={menuItem}>{t('Close Other Tabs')}</Item>
          <Item id="closeAll" className={menuItem}>{t('Close All Tabs')}</Item>
          <Separator className={menuSeparator} />
          <Item id="reopen" className={menuItem}>{t('Reopen Closed Tab')}</Item>
        </Menu>
      </Popover>
    </nav>
  );
};
