// Rows made again from text (a URL's :names, headers edited in bulk), matched
// with the rows they were before, to keep what the text doesn't show.

// For each new row, the index of the row it was, or -1 for a new one: the
// rows that are the same at the start and the end, and between those, by
// place when none was added or removed (one was edited), else by name
export function pairRows<T extends { name: string }>(previous: T[], next: T[], same: (a: T, b: T) => boolean): number[] {
  const shorter = Math.min(previous.length, next.length);
  let start = 0;
  while (start < shorter && same(previous[start], next[start])) {
    start++;
  }
  let end = 0;
  while (end < shorter - start && same(previous[previous.length - 1 - end], next[next.length - 1 - end])) {
    end++;
  }
  const inPlace = previous.length === next.length;
  const used = new Set<number>();
  return next.map((row, index) => {
    if (index < start) {
      return index;
    }
    if (index >= next.length - end) {
      return index - next.length + previous.length;
    }
    if (inPlace) {
      return index;
    }
    const found = previous.findIndex((before, at) => at >= start && at < previous.length - end && !used.has(at) && before.name === row.name);
    used.add(found);
    return found;
  });
}

interface BulkRow {
  name: string;
  value: string;
  disabled?: boolean;
  multiline?: boolean | string;
}

// Each row is a line of the text, so a multi-line value's line breaks are
// written \n there, and its backslashes \\
const isMultiline = ({ value, multiline }: BulkRow) => !!multiline || /[\r\n]/.test(value);
const onOneLine = (value: string) => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
const fromOneLine = (text: string) => text.replace(/\\([\\nr])/g, (_match, char) => ({ n: '\n', r: '\r' } as Record<string, string>)[char] || '\\');

// not the disabled rows, nor the blank ones
const isShown = ({ name, value, disabled }: BulkRow) => !disabled && !!(name || value);

const textLine = (row: BulkRow) => `${row.name || ''}: ${isMultiline(row) ? onOneLine(row.value || '') : row.value || ''}`;
const parseLine = (line: string) => {
  const [name, value] = line.split(/:(.*)$/);
  return { name: (name || '').trim(), value: (value || '').trim() };
};

export const bulkText = (rows: BulkRow[]) => rows.filter(isShown).map(row => `${textLine(row)}\n`).join('');

// The rows the text says, with what it doesn't show kept: the disabled rows,
// after the row they were after, and each row's description and such
export function rowsFromBulkText<T extends BulkRow>(text: string, previous: T[]): T[] {
  const shown = previous.filter(isShown);
  const lines = text.split(/\n+/).map(parseLine).filter(({ name, value }) => name || value);
  const asLines = shown.map(row => parseLine(textLine(row)));
  const matches = pairRows(asLines, lines, (a, b) => a.name === b.name && a.value === b.value);

  const rows = lines.map(({ name, value }, index) => {
    const before = shown[matches[index]];
    if (!before) {
      return { name, value } as T;
    }
    const wasLine = asLines[matches[index]];
    return {
      ...before,
      name: name === wasLine.name ? before.name : name,
      value: value === wasLine.value ? before.value : isMultiline(before) ? fromOneLine(value) : value,
    };
  });

  // the disabled ones go in from the last, each after the nearest row before it that's still there
  const kept = previous.map((row, index) => ({ row, index })).filter(({ row }) => row.disabled).reverse();
  for (const { row, index } of kept) {
    let at = 0;
    for (let shownBefore = previous.slice(0, index).filter(isShown).length - 1; shownBefore >= 0; shownBefore--) {
      const now = matches.indexOf(shownBefore);
      if (now !== -1) {
        at = now + 1;
        break;
      }
    }
    // (rows put in before now are all further on, or right here, after this one)
    rows.splice(at, 0, row);
  }
  return rows;
}
