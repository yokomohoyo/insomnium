import classnames from 'classnames';
import React, { type FC, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { markdownToHTML } from '../../common/markdown-to-html';
import type { HandleRender } from '../../common/render';

interface Props {
  markdown: string;
  handleRender?: HandleRender;
  className?: string;
  heading?: string;
}

export const MarkdownPreview: FC<Props> = ({ markdown, className, heading }) => {
  const divRef = useRef<HTMLDivElement>(null);
  const [compiled, setCompiled] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let shouldUpdate = true;
    const fn = async () => {
      try {
        const compiled = markdownToHTML(markdown);
        if (shouldUpdate) {
          setCompiled(compiled);
          setError('');
        }
      } catch (err) {
        if (shouldUpdate) {
          setCompiled('');
          setError(err.message);
        }
      }
    };
    fn();
    return () => {
      shouldUpdate = false;
    };
  }, [markdown]);
  useLayoutEffect(() => {
    if (!divRef.current) {
      return;
    }
    // highlight.js is loaded only for the notes that have code in them,
    // not with the window's first script
    const blocks = [...divRef.current.querySelectorAll('pre > code')].filter((block): block is HTMLElement => block instanceof HTMLElement);
    if (blocks.length) {
      import('highlight.js/lib/common').then(({ default: highlight }) => {
        // a block replaced by a newer render is no longer in the page
        blocks.filter(block => block.isConnected).forEach(block => highlight.highlightElement(block));
      });
    }
    for (const a of divRef.current.querySelectorAll('a')) {
      a.title = `Open ${a.getAttribute('href')} in browser`;
      a.removeEventListener('click', _handleClickLink);
      a.addEventListener('click', _handleClickLink);
    }
  }, [compiled]);
  const _handleClickLink = (event: MouseEvent) => {
    event.preventDefault();
    // the link, not what was clicked in it (bold text, an image)
    const href = event.currentTarget instanceof HTMLAnchorElement && event.currentTarget.getAttribute('href');
    if (href) {
      window.main.openInBrowser(href);
    }
  };

  return (
    <div ref={divRef} className={classnames('markdown-preview', className)}>
      {error ? <p className="notice error no-margin">Failed to render: {error}</p> : null}
      <div className="selectable">
        {heading ? <h1 className="markdown-preview__content-title">{heading}</h1> : null}
        <div className="markdown-preview__content" dangerouslySetInnerHTML={{ __html: compiled }} />
      </div>
    </div>
  );
};
