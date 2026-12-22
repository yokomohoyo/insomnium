import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';

import { ResponseCSVViewer } from '../response-csv-viewer';

describe('<ResponseCSVViewer />', () => {
  const cells = (container: HTMLElement) => [...container.querySelectorAll('tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));

  it('shows every cell, the same ones in a row too, and the next response as it is', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container, rerender } = render(<ResponseCSVViewer body={Buffer.from('\ufeffa,b,c\n0,0,1\n,,x')} />);
      expect(cells(container)).toEqual([['a', 'b', 'c'], ['0', '0', '1'], ['', '', 'x']]);
      rerender(<ResponseCSVViewer body={Buffer.from('a,b,c\n1,0,2')} />);
      expect(cells(container)).toEqual([['a', 'b', 'c'], ['1', '0', '2']]);
      expect(container.querySelector('td')?.textContent).toHaveLength(1);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
