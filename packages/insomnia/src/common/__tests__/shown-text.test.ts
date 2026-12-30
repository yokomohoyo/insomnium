import { describe, expect, it } from '@jest/globals';

import { codeText, someOf } from '../shown-text';

describe('codeText()', () => {
  it('keeps the lines and tabs, and shows what is not seen', () => {
    expect(codeText('a();\r\n\tb();\u202e // \u200bc')).toBe('a();\n\tb();\\u{202e} // \\u{200b}c');
  });
});

describe('someOf()', () => {
  it('names the first few, and counts the rest', () => {
    expect(someOf(['a', 'b\nc'])).toBe('a, b c');
    expect(someOf(['a', 'b', 'c'], 2)).toBe('a, b and 1 more');
  });
});
