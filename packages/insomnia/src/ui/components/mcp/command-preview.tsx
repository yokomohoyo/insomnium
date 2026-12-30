import React, { type FC } from 'react';

// The command a question is about, in a box of its own: a part to a line (see
// commandLines), a wrapped one hanging under its start, and scrolling when it's
// long, so the app's own words stay in view.
export const CommandPreview: FC<{ lines: string[] }> = ({ lines }) => (
  <div className="selectable pad-sm font-mono overflow-y-auto bg-[--hl-xs]" style={{ maxHeight: '30vh' }} tabIndex={0} role="group" aria-label="Command" data-testid="command-preview">
    {lines.map((line, index) => (
      // eslint-disable-next-line react/no-array-index-key -- the same part can come twice, and the lines never move
      <div key={index} className="whitespace-pre-wrap" style={{ overflowWrap: 'anywhere', paddingLeft: '2em', textIndent: '-2em' }}>{line}</div>
    ))}
  </div>
);
