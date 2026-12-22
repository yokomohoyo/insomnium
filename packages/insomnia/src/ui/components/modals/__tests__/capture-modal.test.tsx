import { describe, expect, it } from '@jest/globals';

import { parseRequestBody } from '../../../../main/network/request-body';
import { capturedBody } from '../capture-modal';

describe('a captured body, saved as a request', () => {
  it('sends a form as it was', () => {
    const body = capturedBody('user=kim&note=a+b%26c', 'application/x-www-form-urlencoded');
    expect(parseRequestBody({ body, method: 'POST' })).toBe('user=kim&note=a+b%26c');
  });

  it('keeps anything else as text', () => {
    expect(capturedBody('{"a":1}', 'application/json')).toEqual({ mimeType: 'application/json', text: '{"a":1}' });
    expect(capturedBody('')).toEqual({});
  });
});
