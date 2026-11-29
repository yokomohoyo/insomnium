import React, { type FC, useEffect, useMemo, useRef, useState } from 'react';
import { Item, Menu, Popover, Separator } from 'react-aria-components';
import { Link, useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';

import { isMac } from '../../common/constants';
import { t } from '../../common/i18n';
import {
  closedTabs,
  neighborOf,
  onlyTab,
  tabAlong,
  tabNumbered,
  withoutTab,
  withoutTabsAfter,
  withoutTabsBefore,
  withTab,
  withTabAt,
  withTabBefore,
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
import { useDocBodyKeyboardShortcuts } from './keydown-binder';
import { getMethodShortHand } from './tags/method-tag';

// the tabs closed in each workspace since the window opened, the latest last
// and each with where it was: for opening them again
const closed = new Map<string, { id: string; index: number }[]>();
const closedIn = (workspaceId: string) => closed.get(workspaceId) || closed.set(workspaceId, []).get(workspaceId)!;

// a tab's keys aren't for it while a dialog is open over it
const inDialog = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]');

// The requests open in this workspace, as tabs over the request and response:
// opening one from the sidebar adds its tab, and a tab's × (or a middle click)
// closes it. They're kept, in their order, in the WorkspaceMeta, on this computer.
//
// They're handled as Firefox's are. A tab drags along the strip to another
// place. A right click on one has a menu, worded and ordered as Firefox's: to
// move it to the start or the end, to close it, the ones to its left or right,
// the others or all of them, and to open the last one closed again.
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
    models.workspaceMeta.getOrCreateByParentId(workspaceId).then(meta => {
      if (current) {
        setLoaded({ workspaceId, ids: meta.openRequestIds || [] });
      }
    });
    return () => {
      current = false;
    };
  }, [workspaceId]);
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
        const ids = withTab(current.ids, requestId);
        return ids === current.ids ? current : { ...current, ids };
      });
    }
  }, [open, requestId]);
  useEffect(() => {
    if (loaded) {
      models.workspaceMeta.updateByParentId(loaded.workspaceId, { openRequestIds: loaded.ids });
    }
  }, [loaded]);

  // the open request's tab is in view: one opened from the sidebar, or switched
  // to, can be past the end of a strip of many
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [requestId, open]);
  // a tab dragged along the strip, and the one it'd drop before (null: after the last)
  const [dragged, setDragged] = useState<string>();
  const [dropBefore, setDropBefore] = useState<string | null>();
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

  const docs = useMemo(() => new Map(collection.map(({ doc }) => [doc._id, doc])), [collection]);
  // a request deleted since has no tab
  const tabs = (open || []).filter(id => docs.has(id) && !isRequestGroup(docs.get(id)!));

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
  const reopenable = () => closedIn(workspaceId).some(({ id }) => docs.has(id) && !tabs.includes(id));
  // the last one closed, where it was: not one deleted since, or opened again
  const reopen = () => {
    const stack = closedIn(workspaceId);
    for (let last = stack.pop(); last; last = stack.pop()) {
      const { id, index } = last;
      if (docs.has(id) && !tabs.includes(id)) {
        setLoaded(current => current && { ...current, ids: withTabAt(current.ids, id, index) });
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

  if (!tabs.length) {
    return null;
  }
  const menuActions: Record<string, (id: string) => void> = {
    moveStart: id => move(id, 'start'),
    moveEnd: id => move(id, 'end'),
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
    ...(tabs.length < 2 ? ['closeOthers'] : []),
    ...(reopenable() ? [] : ['reopen']),
  ];
  const menuSeparator = 'my-2 border-0 border-t border-solid border-[--hl-sm]';
  // where the dragged tab would go, unless that's where it is
  const dropAt = dragged && dropBefore !== undefined && withTabBefore(tabs, dragged, dropBefore ?? undefined) !== tabs
    ? dropBefore
    : undefined;
  const dropMark = 'absolute inset-y-0 w-[2px] bg-[--color-surprise] pointer-events-none';
  const menuItem = 'flex gap-2 px-[--padding-md] items-center text-[--color-font] h-[--line-height-xs] w-full text-md whitespace-nowrap bg-transparent hover:bg-[--hl-sm] focus:bg-[--hl-xs] focus:outline-none transition-colors aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent';

  return (
    <nav
      ref={strip}
      aria-label={t('Open requests')}
      className="flex items-stretch h-[--line-height-sm] overflow-x-auto overflow-y-hidden [scrollbar-width:thin] border-b border-solid border-[--hl-md] bg-[--color-bg]"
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
      onDragOver={event => {
        if (!dragged) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        // before the first tab whose middle is past the pointer, or after the last
        const over = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tab]')].find(tab => {
          const { left, width } = tab.getBoundingClientRect();
          return event.clientX < left + width / 2;
        });
        setDropBefore(over?.dataset.tab ?? null);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDropBefore(undefined);
        }
      }}
      onDrop={event => {
        if (dragged && dropBefore !== undefined) {
          event.preventDefault();
          moveBefore(dragged, dropBefore ?? undefined);
        }
        setDragged(undefined);
        setDropBefore(undefined);
      }}
    >
      {tabs.map(id => {
        const doc = docs.get(id)!;
        const name = isRequestGroup(doc) ? doc.name : doc.name || ('url' in doc ? doc.url : '') || t('Untitled request');
        const active = id === requestId;
        return (
          <div
            key={id}
            data-testid="request-tab"
            data-tab={id}
            aria-current={active ? 'page' : undefined}
            className={`group relative flex flex-shrink-0 items-center gap-1 max-w-[14rem] pl-3 pr-1 border-r border-solid border-[--hl-sm] text-[length:var(--font-size-sm)] ${active ? 'bg-[--hl-xs] text-[--color-font] shadow-[inset_0_-2px_0_var(--color-surprise)]' : 'text-[--hl]'} ${dragged === id ? 'opacity-50' : ''}`}
            draggable
            onDragStart={event => {
              event.dataTransfer.setData('application/x-insomnium-tab', id);
              event.dataTransfer.effectAllowed = 'move';
              setDragged(id);
            }}
            onDragEnd={() => {
              setDragged(undefined);
              setDropBefore(undefined);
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
            {dropAt === id && <span aria-hidden data-testid="tab-drop" className={`${dropMark} left-0`} />}
            {dropAt === null && id === tabs[tabs.length - 1] && <span aria-hidden data-testid="tab-drop" className={`${dropMark} right-0`} />}
            {/* the tab is what drags, not its link */}
            <Link to={`${debug}/request/${id}`} title={name} draggable={false} className="flex items-center gap-2 min-w-0 no-underline text-inherit">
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
