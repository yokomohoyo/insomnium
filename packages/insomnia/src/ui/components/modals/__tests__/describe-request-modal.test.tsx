import { expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { DescribeRequestModal } from '../describe-request-modal';

it("makes no request once it's cancelled", async () => {
  let reply: (text: string) => void = () => {};
  (window as any).main = { ai: { chat: () => new Promise<string>(resolve => (reply = resolve)) } };
  const onCreate = jest.fn();
  const view = render(<DescribeRequestModal onCreate={onCreate} endpoint="http://localhost" model="m" variables={[]} />);
  fireEvent.change(view.getByRole('textbox'), { target: { value: 'list orders' } });
  fireEvent.click(view.getByRole('button', { name: 'Create' }));
  fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
  await act(async () => reply('{"method":"GET","url":"http://localhost/orders","name":"Orders"}'));
  expect(onCreate).not.toHaveBeenCalled();
});
