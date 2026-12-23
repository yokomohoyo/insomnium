import { describe, expect, it } from '@jest/globals';

import { bulkText, pairRows, rowsFromBulkText } from '../pair-rows';

const named = (...names: string[]) => names.map(name => ({ name }));
const pair = (before: string[], after: string[]) => pairRows(named(...before), named(...after), (a, b) => a.name === b.name);

describe('pairRows()', () => {
  it('matches rows as others are added, removed, renamed or moved', () => {
    expect(pair(['user', 'order'], ['order'])).toEqual([1]);
    expect(pair(['user', 'order'], ['team', 'user', 'order'])).toEqual([-1, 0, 1]);
    expect(pair(['user', 'order'], ['userId', 'order'])).toEqual([0, 1]);
    expect(pair(['a', 'b', 'c'], ['b', 'new'])).toEqual([1, -1]);
    expect(pair(['id', 'id'], ['id'])).toEqual([0]);
    expect(pair([], ['a'])).toEqual([-1]);
  });
});

describe('editing rows in bulk', () => {
  const rows = [
    { id: '1', name: 'Off first', value: 'x', disabled: true },
    { id: '2', name: 'Accept', value: 'text/html', description: 'what comes back' },
    { id: '3', name: 'X-Debug', value: '1', disabled: true, description: 'for later' },
    { id: '4', name: 'X-Team', value: 'orders' },
  ];

  it('shows the enabled rows, and keeps the rest', () => {
    expect(bulkText(rows)).toBe('Accept: text/html\nX-Team: orders\n');
    expect(rowsFromBulkText(bulkText(rows), rows)).toEqual(rows);
    expect(rowsFromBulkText('Accept: text/plain\nX-Team: orders\nNew: a:b\n', rows)).toEqual([
      rows[0],
      { ...rows[1], value: 'text/plain' },
      rows[2],
      rows[3],
      { name: 'New', value: 'a:b' },
    ]);
    // one gone, and all
    expect(rowsFromBulkText('X-Team: orders\n', rows)).toEqual([rows[0], rows[2], rows[3]]);
    expect(rowsFromBulkText('', rows)).toEqual([rows[0], rows[2]]);
  });

  it('keeps the line breaks of a multi-line value', () => {
    const multiline = [{ name: 'q', value: 'C:\\new\nline 2', multiline: true, type: 'text' }];
    expect(bulkText(multiline)).toBe('q: C:\\\\new\\nline 2\n');
    expect(rowsFromBulkText(`${bulkText(multiline)}n: 1\n`, multiline)).toEqual([multiline[0], { name: 'n', value: '1' }]);
    expect(rowsFromBulkText('q: C:\\\\new\\nline 3\n', multiline)).toEqual([{ ...multiline[0], value: 'C:\\new\nline 3' }]);
    expect(bulkText([{ name: 'empty', multiline: true } as any])).toBe('empty: \n');
    // a backslash in any other value is only that
    expect(rowsFromBulkText('path: C:\\new\\b\n', [{ name: 'path', value: 'C:\\new' }])).toEqual([{ name: 'path', value: 'C:\\new\\b' }]);
  });
});
