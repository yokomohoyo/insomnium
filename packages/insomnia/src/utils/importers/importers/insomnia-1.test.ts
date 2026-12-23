import { expect, it } from '@jest/globals';

import { convert } from './insomnia-1';

const bodyOf = (body: string) => {
  const [, request] = convert(JSON.stringify({
    __export_format: 1,
    items: [{ name: 'Shop', requests: [{ name: 'Pay', url: 'https://shop.example.com', method: 'POST', body, __insomnia: { format: 'form' } }] }],
  })) as { body: { params: object[] } }[];
  return request.body.params;
};

it('reads a form body as it was sent', () => {
  expect(bodyOf('token=YWJj==&q=a+b%26c')).toEqual([{ name: 'token', value: 'YWJj==' }, { name: 'q', value: 'a b&c' }]);
  expect(bodyOf('discount=100%')).toEqual([{ name: 'discount', value: '100%' }]);
  expect(bodyOf('')).toEqual([]);
});
