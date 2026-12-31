import { expect, it } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';

import { parseApiSpec } from '../../../../common/api-specs';
import { AsyncApiPreview } from '../asyncapi-preview';

it('shows a payload that holds itself, cut where it does', () => {
  const { contents } = parseApiSpec(`
asyncapi: 2.6.0
info: { title: Pets, version: '1' }
channels:
  pets:
    publish:
      message:
        name: pet
        payload: &pet
          type: object
          properties: { parent: *pet, kind: &kind { type: string }, other: *kind }
`);
  const payload = render(<AsyncApiPreview contents={contents!} />).container.querySelector('pre')!.textContent!;
  expect(JSON.parse(payload)).toEqual({ type: 'object', properties: { parent: '…', kind: { type: 'string' }, other: { type: 'string' } } });
});
