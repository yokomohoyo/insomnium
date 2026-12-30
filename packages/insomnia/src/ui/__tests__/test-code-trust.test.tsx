import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { registerModal } from '../components/modals';
import { AskModal } from '../components/modals/ask-modal';
import { mayRunTests, trustTestCode } from '../test-code-trust';

const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));

describe('mayRunTests()', () => {
  let view: ReturnType<typeof render>;
  beforeEach(() => {
    window.localStorage.clear();
    view = render(<AskModal ref={instance => registerModal(instance, 'AskModal')} />);
  });
  afterEach(settle);

  // the answer, after pressing this button in the question (none: it isn't asked)
  const answer = async (tests: { name: string; code: string }[], button?: string) => {
    const running = mayRunTests(tests);
    await settle();
    if (button) {
      fireEvent.click(view.getByRole('button', { name: button }));
    } else {
      expect(view.queryByRole('dialog')).toBeNull();
    }
    const yes = await running;
    await settle();
    return yes;
  };

  it('runs code written here without asking', async () => {
    trustTestCode(['expect(1).to.equal(1);']);
    expect(await answer([{ name: 'mine', code: 'expect(1).to.equal(1);' }])).toBe(true);
  });

  it('asks about code from elsewhere, once, in the app', async () => {
    const confirm = jest.spyOn(window, 'confirm');
    const imported = [{ name: 'Request A is found', code: "require('child_process')" }];

    expect(await answer(imported, 'Run the Tests')).toBe(true);
    expect(await answer(imported)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('shows the code that runs, and only what is not trusted yet', async () => {
    trustTestCode(['mine()']);
    const running = mayRunTests([{ name: 'mine', code: 'mine()' }, { name: 'one\n\ntwo', code: 'a();\nb()' }, { name: 'three', code: 'c()' }]);
    await settle();
    expect(Array.from(view.container.querySelectorAll('details'), test => [test.querySelector('summary')?.textContent, test.querySelector('pre')?.textContent]))
      .toEqual([['one two', 'a();\nb()'], ['three', 'c()']]);
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(await running).toBe(false);
  });

  it("doesn't run it, or trust it, when the answer is no", async () => {
    const imported = [{ name: 'x', code: 'evil()' }];

    expect(await answer(imported, 'Cancel')).toBe(false);
    expect(await answer(imported, 'Cancel')).toBe(false);
  });

  it('asks again once trusted code changes', async () => {
    trustTestCode(['a()']);
    expect(await answer([{ name: 't', code: 'a(); evil()' }], 'Cancel')).toBe(false);
  });
});
