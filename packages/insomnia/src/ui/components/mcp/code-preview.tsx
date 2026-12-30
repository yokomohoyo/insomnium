import React, { type FC } from 'react';

// Code a question is about, to read before answering: each under its name,
// closed until it's asked for (or it's the only one), in a box that scrolls so
// the app's own words stay in view.
export const CodePreview: FC<{ code: { name: string; text: string }[] }> = ({ code }) => (
  <div className="pad-sm overflow-y-auto bg-[--hl-xs]" style={{ maxHeight: '30vh' }} tabIndex={0} role="group" aria-label="Code" data-testid="code-preview">
    {code.map(({ name, text }, index) => (
      // eslint-disable-next-line react/no-array-index-key -- two can have one name, and they never move
      <details key={index} className="group" open={code.length === 1}>
        <summary className="cursor-pointer list-none break-words">
          <i className="fa fa-caret-right space-right group-open:rotate-90" aria-hidden />
          {name}
        </summary>
        <pre className="selectable pad-sm font-mono whitespace-pre-wrap" style={{ overflowWrap: 'anywhere' }}>{text}</pre>
      </details>
    ))}
  </div>
);
