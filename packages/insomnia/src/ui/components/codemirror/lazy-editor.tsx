import React, { type ComponentType, forwardRef, type ForwardRefExoticComponent, type PropsWithoutRef, type ReactNode, type RefAttributes, Suspense, useState } from 'react';

// CodeMirror, its modes, linters and the GraphQL and XPath tooling behind them
// are about a third of the script a window runs before it shows anything, and
// the first screens (the project list) never show an editor. The editors load
// in a chunk of their own, fetched once the window is idle, so the first
// editor a person opens is normally already there.

const idle = (fn: () => void) => typeof requestIdleCallback === 'function'
  ? requestIdleCallback(fn, { timeout: 3000 })
  : setTimeout(fn, 1000);

type Editor<Handle, Props> = ForwardRefExoticComponent<PropsWithoutRef<Props> & RefAttributes<Handle>>;

export function lazyEditor<Handle, Props extends object>(
  displayName: string,
  load: () => Promise<Editor<Handle, Props>>,
  fallback: (props: PropsWithoutRef<Props>) => ReactNode,
) {
  let loaded: Editor<Handle, Props> | null = null;
  const loadOnce = () => load().then(component => {
    loaded = component;
    return component;
  });
  const Lazy = React.lazy(() => loadOnce().then(component => ({ default: component })));

  // a failed preload is left for the first editor to retry and report
  idle(() => loaded || loadOnce().catch(() => {}));

  const LazyEditor = forwardRef<Handle, Props>((props, ref) => {
    // Picked once per editor, so one that rendered before the chunk arrived
    // isn't remounted (losing its undo history) when it does.
    const [picked] = useState(() => loaded || Lazy);
    // TypeScript can't check a ref against a forwardRef component of generic props
    const Component = picked as unknown as ComponentType<PropsWithoutRef<Props> & RefAttributes<Handle>>;
    // Props as forwardRef passes them, which have no ref in them
    const editorProps = props as PropsWithoutRef<Props>;
    return (
      <Suspense fallback={fallback(editorProps)}>
        <Component {...editorProps} ref={ref} />
      </Suspense>
    );
  });

  LazyEditor.displayName = displayName;
  return LazyEditor;
}
