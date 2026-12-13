import classnames from 'classnames';
import React from 'react';

import type { CodeEditorHandle, CodeEditorProps } from './code-editor-impl';
import { lazyEditor } from './lazy-editor';

export type { CodeEditorHandle, CodeEditorProps };

// The editor itself is in code-editor-impl.tsx, loaded apart from the window's
// first script (see lazy-editor.tsx). Until it arrives its place is kept.
export const CodeEditor = lazyEditor<CodeEditorHandle, CodeEditorProps>(
  'CodeEditor',
  () => import('./code-editor-impl').then(m => m.CodeEditor),
  ({ className, dynamicHeight, style }) => (
    <div
      className={classnames(className, { editor: true, 'editor--dynamic-height': dynamicHeight })}
      style={style}
      aria-busy="true"
    />
  ),
);
