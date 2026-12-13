import React from 'react';

import { lazyEditor } from './lazy-editor';
import type { OneLineEditorHandle, OneLineEditorProps } from './one-line-editor-impl';

export type { OneLineEditorHandle, OneLineEditorProps };

// The editor itself is in one-line-editor-impl.tsx, loaded apart from the
// window's first script (see lazy-editor.tsx). Until it arrives its place is kept.
export const OneLineEditor = lazyEditor<OneLineEditorHandle, OneLineEditorProps>(
  'OneLineEditor',
  () => import('./one-line-editor-impl').then(m => m.OneLineEditor),
  () => <div className="editor editor--single-line" aria-busy="true" />,
);
