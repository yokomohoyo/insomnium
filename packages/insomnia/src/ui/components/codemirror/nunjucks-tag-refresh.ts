// What updates the shown value of each open editor's tags. Apart from the
// CodeMirror extension that adds to it, so a pane doesn't load CodeMirror.
export const tagRefreshers = new Set<() => void>();

/** After an environment's save, whose values the tags show: their editors stay, with what's being typed */
export const refreshNunjucksTags = () => tagRefreshers.forEach(refresh => refresh());
