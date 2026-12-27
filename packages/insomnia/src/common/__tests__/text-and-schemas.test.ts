import { describe, expect, it } from '@jest/globals';

import { schemaErrors } from '../../network/schema-check';
import { mergeLines } from '../../sync/git/line-merge';
import { jsonPrettify } from '../../utils/prettify/json';
import { queryXPath } from '../../utils/xpath/query';

it('a merge of lines keeps lone carriage returns and line separators', () => {
  const base = 'a\rb\u2028c\nmiddle\nend';
  const { cleanMerge, mergedText } = mergeLines(base, base.replace('end', 'END'), base.replace('a', 'A'));
  expect([cleanMerge, mergedText]).toEqual([true, 'A\rb\u2028c\nmiddle\nEND']);
});

it('JSON with too many closing brackets is indented as far as it goes', () => {
  expect(jsonPrettify(']]')).toBe(']\n]');
  expect(() => jsonPrettify('}}}')).not.toThrow();
});

describe('a schema', () => {
  it('compares a const whole, whatever keys it has', () => {
    const schema = { const: { id: 'x', nullable: true } };
    expect(schemaErrors(schema, { id: 'x', nullable: true })).toEqual([]);
    expect(schemaErrors(schema, { id: 'y', nullable: true })).toHaveLength(1);
  });

  it('can have fields called const, enum or pattern', () => {
    const schema = { properties: { const: { type: 'string', nullable: true }, pattern: { type: 'number' } } };
    expect(schemaErrors(schema, { const: null, pattern: 1 })).toEqual([]);
    expect(schemaErrors(schema, { const: 1, pattern: 'x' })).toHaveLength(2);
  });
});

it('XPath gives values as well as nodes', () => {
  const xml = '<a><b id="1">x</b><b>y</b></a>';
  expect(queryXPath(xml, 'count(//b)')).toEqual([{ outer: '2', inner: '2' }]);
  expect(queryXPath(xml, 'string(//b[1]/@id)')[0].inner).toBe('1');
  expect(queryXPath(xml, '//b').map(({ inner }) => inner)).toEqual(['x', 'y']);
});
