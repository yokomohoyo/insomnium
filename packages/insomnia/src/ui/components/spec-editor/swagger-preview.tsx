import React, { type FC, useEffect, useMemo } from 'react';
import { SwaggerUIBundle } from 'swagger-ui-dist';

import { parseApiSpec } from '../../../common/api-specs';
import { t } from '../../../common/i18n';
import { withoutOtherFiles } from './spec-in-other-files';

// Swagger UI's own requests (another file, an OpenID configuration) have no
// method. Those the user sends, with Try it out or Authorize, do.
const onlyWhatIsSent = (request: { method?: string; url: string }) => {
  if (!request.method) {
    throw new Error(`The preview doesn't load ${request.url}`);
  }
  return request;
};

// a video or audio in a description would load as it's shown: as text, it doesn't
const withoutMedia = (markdown: unknown) =>
  typeof markdown === 'string' ? markdown.replace(/<(?=\/?(?:video|audio|source|track)\b)/gi, '&lt;') : markdown;

const noMediaPlugin = () => ({
  wrapComponents: {
    // made with Swagger UI's React, which isn't the app's
    Markdown: (Original: unknown, { React: SwaggerReact }: { React: typeof React }) => (props: { source?: unknown }) =>
      SwaggerReact.createElement(Original as FC<{ source?: unknown }>, { ...props, source: withoutMedia(props.source) }),
  },
});

// (each is an element of the page, and a document can have thousands)
const MOST_LISTED = 200;

// An OpenAPI or Swagger document in Swagger UI, which loads nothing by itself
export const SwaggerPreview: FC<{ text: string }> = ({ text }) => {
  const { spec, elsewhere } = useMemo(() => {
    try {
      return withoutOtherFiles(parseApiSpec(text).contents || {});
    } catch {
      return { spec: {}, elsewhere: [] };
    }
  }, [text]);
  useEffect(() => {
    SwaggerUIBundle({
      spec,
      dom_id: '#swagger-ui',
      validatorUrl: null,
      requestInterceptor: onlyWhatIsSent as any,
      plugins: [noMediaPlugin],
    });
  }, [spec]);
  return (
    <div className="flex flex-col h-full">
      {elsewhere.length > 0 && (
        <details className="pad-sm selectable txt-sm border-b border-solid border-[--hl-md]" data-testid="spec-parts-elsewhere">
          <summary className="pointer">
            {t('{count, plural, one {# part of this document is} other {# parts of this document are}} in other files, which the preview does not load', { count: elsewhere.length })}
          </summary>
          <ul className="max-h-40 overflow-y-auto">
            {elsewhere.slice(0, MOST_LISTED).map(({ at, ref }) => (
              <li key={at} className="monospace break-all">{at}: {ref}</li>
            ))}
            {elsewhere.length > MOST_LISTED && <li>…</li>}
          </ul>
        </details>
      )}
      <div
        id="swagger-ui"
        className="flex-1 min-h-0"
        style={{
          overflowY: 'auto',
          background: '#FFF',
        }}
      />
    </div>
  );
};
