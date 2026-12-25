import { useRef } from 'react';

/**
 * A list its editor builds each edit on: the latest one it saved, not the props
 * of the last render, which lag behind. The inputs save after a pause, so a
 * quick edit to a second field would otherwise write the list back without the
 * first. Props replace it only when they're news: not when they're a save of
 * this editor's landing, nor the same list loaded again before a save has.
 */
export function useLatestList<T>(given: T, save: (next: T) => void, contentOf: (list: T) => string = JSON.stringify) {
  const latest = useRef(given);
  const seen = useRef(given);
  const saved = useRef<string[]>([]);
  if (seen.current !== given) {
    const content = contentOf(given);
    const unchanged = content === contentOf(seen.current);
    const landed = saved.current.lastIndexOf(content);
    seen.current = given;
    if (landed !== -1) {
      saved.current.splice(0, landed + 1);
    } else if (!unchanged) {
      saved.current = [];
    }
    if (!saved.current.length) {
      latest.current = given;
    }
  }
  const change = (edit: (list: T) => T) => {
    latest.current = edit(latest.current);
    saved.current.push(contentOf(latest.current));
    save(latest.current);
  };
  return [latest.current, change] as const;
}
