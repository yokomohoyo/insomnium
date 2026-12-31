// What the quick switcher (request-switcher-modal.tsx) lists as actions. The
// component an action belongs to publishes it for as long as it's mounted, so
// the list has what can be done on the page that's open.
import { useEffect, useSyncExternalStore } from 'react';

import { fuzzyMatchAll } from '../common/misc';
import type { KeyboardShortcut } from '../common/settings';

// in the order they're listed in: the open page's own first
const GROUPS = ['page', 'collection', 'view', 'app'] as const;

export interface Action {
  id: string;
  label: string;
  // other words it's found by, for what the label doesn't say
  words?: string;
  // a Font Awesome name
  icon: string;
  group: typeof GROUPS[number];
  hotKey?: KeyboardShortcut;
  // opens a dialog, a page or a prompt: choosing an action never sends, starts,
  // changes or deletes anything by itself
  run: () => void;
}

const published = new Map<string, Action[]>();
let actions: Action[] = [];
const listeners = new Set<() => void>();
// what an owner has to look up again as the switcher opens
const refreshers = new Map<string, () => void>();

export const publishActions = (owner: string, owned: Action[]) => {
  published.set(owner, owned);
  const all = [...published.values()].flat();
  actions = GROUPS.flatMap(group => all.filter(action => action.group === group));
  listeners.forEach(listener => listener());
};

export const publishedActions = () => actions;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  refreshers.forEach(refresh => refresh());
  return () => {
    listeners.delete(listener);
  };
};

export const usePublishedActions = () => useSyncExternalStore(subscribe, publishedActions);

export function useActions(owner: string, owned: Action[], refresh?: () => void) {
  // on each render, as what they do is of that render
  useEffect(() => publishActions(owner, owned));
  useEffect(() => () => publishActions(owner, []), [owner]);
  useEffect(() => {
    if (refresh) {
      refreshers.set(owner, refresh);
      return () => {
        refreshers.delete(owner);
      };
    }
    return undefined;
  }, [owner, refresh]);
}

// in lower case, without accents: "coleccion" finds "Colección"
const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();

// The actions a search finds, best first, and whether they go above the
// requests. That's only for one named by the start of each word typed, when the
// words aren't in a request (its name, folder and URL): part of a request's
// name, then Enter, opens the request.
export function findActions(filter: string, actions: Action[], requests: string[][]): { found: Action[]; first: boolean } {
  const words = plain(filter).split(/\s+/).filter(Boolean);
  if (!words.length) {
    return { found: actions, first: false };
  }
  const ranked = actions
    .map(action => {
      const text = plain(`${action.label} ${action.words || ''}`);
      const starts = text.split(/[^\p{L}\p{N}]+/u);
      return {
        action,
        named: words.every(word => starts.some(start => start.startsWith(word))),
        // inside others too, as in Chinese or a German compound
        has: words.every(word => text.includes(word)),
        score: fuzzyMatchAll(plain(filter), [plain(action.label), plain(action.words || '')], { splitSpace: true })?.score ?? -Infinity,
      };
    })
    .sort((a, b) => Number(b.named) - Number(a.named) || (a.score === b.score ? 0 : b.score - a.score));
  // those the letters are only scattered in are for when there's nothing better
  const having = ranked.filter(({ has }) => has);
  const found = (having.length ? having : ranked.filter(({ score }) => score > -Infinity)).map(({ action }) => action);
  const inRequest = requests.some(texts => words.every(word => texts.some(text => plain(text).includes(word))));
  return { found, first: Boolean(ranked[0]?.named) && !inRequest };
}
