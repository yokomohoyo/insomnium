import { expect, it } from '@jest/globals';
import { act, render } from '@testing-library/react';
import React, { createRef } from 'react';

import { RequestRenderErrorModal } from '../request-render-error-modal';

it("says what's wrong in a message, which isn't a field of the request", () => {
  const ref = createRef<any>();
  const view = render(<RequestRenderErrorModal ref={ref} />);
  const error = (path: string) => ({ message: 'missing is undefined', path, location: { line: 2, column: 1 } });
  act(() => ref.current.show({ request: { _id: 'ws-req_1', url: 'a\nb' }, error: error('') }));
  expect(view.getByRole('dialog').textContent).toContain('Failed to render the message or arguments prior to sending');
  act(() => ref.current.show({ request: { _id: 'ws-req_1', url: 'a\nb' }, error: error('url') }));
  expect(view.getByRole('dialog').textContent).toContain('line 2 of Request.url');
});
