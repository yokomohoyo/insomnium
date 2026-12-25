import { describe, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react';

import { useLatestList } from '../use-latest-list';

describe('useLatestList()', () => {
  it('builds an edit on the last one, whose save has not landed', () => {
    const save = jest.fn();
    const { result, rerender } = renderHook(({ list }) => useLatestList<string[]>(list, save), { initialProps: { list: ['a'] } });
    const [, change] = result.current;
    change(list => [...list, 'b']);
    change(list => [...list, 'c']);
    expect(save).toHaveBeenLastCalledWith(['a', 'b', 'c']);

    // the first save lands: the second edit stays
    rerender({ list: ['a', 'b'] });
    expect(result.current[0]).toEqual(['a', 'b', 'c']);
  });

  it('takes a list from elsewhere', () => {
    const { result, rerender } = renderHook(({ list }) => useLatestList<string[]>(list, () => {}), { initialProps: { list: ['a'] } });
    rerender({ list: ['outside'] });
    expect(result.current[0]).toEqual(['outside']);
  });
});
