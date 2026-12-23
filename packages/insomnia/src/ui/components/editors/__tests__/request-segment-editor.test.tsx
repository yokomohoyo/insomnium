import { expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';

import type { RequestSegment } from '../../../../models/request';
import { RequestSegmentEditor } from '../request-segment-editor';

const mockRequest: { url: string; segmentParams: RequestSegment[] } = { url: '', segmentParams: [] };
let mockEditor: { pairs: RequestSegment[]; onChange: (pairs: RequestSegment[]) => void };
jest.mock('react-router-dom', () => ({
  useParams: () => ({ requestId: 'req_1' }),
  useRouteLoaderData: () => ({ activeRequest: { ...mockRequest } }),
}));
jest.mock('../../../hooks/use-request', () => ({
  useRequestSetter: () => (_id: string, patch: object) => {
    Object.assign(mockRequest, patch);
  },
}));
jest.mock('../../key-value-editor/key-value-editor', () => ({
  KeyValueEditor: (props: typeof mockEditor) => {
    mockEditor = props;
    return null;
  },
}));

const values = () => Object.fromEntries(mockRequest.segmentParams.map(({ name, value }) => [name, value]));

it("keeps each segment's value with its name as the URL changes", () => {
  mockRequest.url = 'https://shop.example.com/users/:user/orders/:order';
  const view = render(<RequestSegmentEditor bulk={false} />);
  const change = (url: string) => {
    mockRequest.url = url;
    view.rerender(<RequestSegmentEditor bulk={false} />);
  };
  mockEditor.onChange(mockEditor.pairs.map((pair, index) => ({ ...pair, value: ['ann', '42'][index] })));

  change('https://shop.example.com/teams/:team/users/:user/orders/:order');
  expect(values()).toEqual({ team: '', user: 'ann', order: '42' });
  change('https://shop.example.com/orders/:order');
  expect(values()).toEqual({ order: '42' });
  change('https://shop.example.com/orders/:orderId');
  expect(values()).toEqual({ orderId: '42' });
});
