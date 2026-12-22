import { describe, expect, it } from '@jest/globals';

import { parseDataFile } from '../../network/run-files';
import { findInJson } from '../json-path';

describe('findInJson()', () => {
  const text = '{"id":9007199254740993,"items":[{"id":12345678901234567890,"a/b":1}],"name":"9007199254740993"}';

  it.each([
    ['$.id', '[9007199254740993]'],
    ['$.items', '[[{"id":12345678901234567890,"a/b":1}]]'],
    ['$..id', '[9007199254740993,12345678901234567890]'],
    ["$.items[0]['a/b']", '[1]'],
    ['$.name', '["9007199254740993"]'],
    ['$', `[${text}]`],
    ['$.nothing', '[]'],
  ])('finds %s with its digits', (path, expected) => {
    expect(JSON.stringify(findInJson(path, text))).toBe(expected);
  });

  it('gives plain values for the rest', () => {
    expect(findInJson('$.a', '{"a":{"b":1.5}}')).toEqual([{ b: 1.5 }]);
  });
});

describe('parseDataFile()', () => {
  it('reads JSON and CSV that start with a byte order mark', () => {
    expect(parseDataFile('a.json', '\ufeff[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseDataFile('a.csv', '\ufeffa,b\n1,2')).toEqual([{ a: '1', b: '2' }]);
  });
});
