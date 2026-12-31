import { describe, expect, it } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';

import { groupLeftOut, LeftOutList } from '../import-left-out';

describe('groupLeftOut', () => {
  it('puts the same kind and reason together, in the order they came', () => {
    expect(groupLeftOut([
      { what: 'Mock server', name: 'Shop' },
      { what: 'Script', name: 'Login', why: 'It uses Bruno\'s API' },
      { what: 'Mock server', name: 'Bank' },
      { what: 'Script', name: 'Pay', why: 'It is turned off' },
    ])).toEqual([
      { what: 'Mock server', why: undefined, count: 2, names: ['Shop', 'Bank'], more: 0 },
      { what: 'Script', why: 'It uses Bruno\'s API', count: 1, names: ['Login'], more: 0 },
      { what: 'Script', why: 'It is turned off', count: 1, names: ['Pay'], more: 0 },
    ]);
  });

  it('keeps a few names, and counts the rest with those that have none', () => {
    const [group] = groupLeftOut([
      { what: 'Request' },
      ...Array.from({ length: 7 }, (_, index) => ({ what: 'Request', name: `r${index}` })),
    ]);
    expect(group).toMatchObject({ count: 8, names: ['r0', 'r1', 'r2', 'r3', 'r4'], more: 3 });
    // and with no names at all there's no "more" to say
    expect(groupLeftOut([{ what: 'Request' }, { what: 'Request', name: ' ' }])).toMatchObject([{ count: 2, names: [], more: 0 }]);
  });
});

describe('<LeftOutList />', () => {
  it('shows nothing when nothing is left out', () => {
    expect(render(<LeftOutList items={[]} restIsImported />).container.innerHTML).toBe('');
  });

  it("shows a file's names as text", () => {
    const name = '<img src=x> {count}';
    const view = render(<LeftOutList items={Array.from({ length: 6 }, () => ({ what: 'Script', name }))} restIsImported />);
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.getByRole('listitem').textContent).toBe(`Script (6)${Array(5).fill(name).join(', ')} and 1 more`);
    expect(view.container.textContent).toContain('Everything else in the file is imported.');
  });
});
