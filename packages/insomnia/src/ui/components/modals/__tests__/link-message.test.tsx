import { describe, expect, it } from '@jest/globals';
import { render } from '@testing-library/react';
import React from 'react';

import { LinkMessage } from '../link-message';

describe('<LinkMessage />', () => {
  it("shows a link's words in a box of their own, after saying whose they are", () => {
    const { container, getByTestId } = render(<LinkMessage title="Update needed" message="Sign in again" />);

    expect(getByTestId('link-message').textContent).toBe('Update neededSign in again');
    expect(container.querySelector('p')?.textContent).toBe("A link opened Insomnium to show this. It isn't from Insomnium:");
  });
});
