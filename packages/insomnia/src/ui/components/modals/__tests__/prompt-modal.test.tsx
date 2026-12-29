import { describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React, { createRef } from 'react';

import { PromptModal, type PromptModalHandle } from '../prompt-modal';

describe('<PromptModal />', () => {
  const open = (options: Parameters<PromptModalHandle['show']>[0]) => {
    const ref = createRef<PromptModalHandle>();
    const view = render(<PromptModal ref={ref} />);
    act(() => ref.current?.show(options));
    const input = view.container.ownerDocument.getElementById('prompt-input') as HTMLInputElement;
    const submit = view.getByText('Rename');
    return { input, submit };
  };

  it("won't take a blank name", () => {
    const onComplete = jest.fn<(value: string) => void>();
    const { input, submit } = open({ title: 'Rename Document', submitName: 'Rename', defaultValue: 'Pets', onComplete });

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(submit);
    expect(onComplete).not.toHaveBeenCalled();
    expect(input.validationMessage).toBe('Enter a name');

    fireEvent.change(input, { target: { value: 'Pet Store' } });
    expect(input.validationMessage).toBe('');
    fireEvent.click(submit);
    expect(onComplete).toHaveBeenCalledWith('Pet Store');
  });

  it('selects its default when asked, so typing replaces it', () => {
    const { input } = open({ title: 'New Folder', submitName: 'Rename', defaultValue: 'My Folder', selectText: true });
    fireEvent.focus(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'My Folder'.length]);
  });

  it('asks one thing at a time, in the order asked', () => {
    const answers: string[] = [];
    const ref = createRef<PromptModalHandle>();
    const view = render(<PromptModal ref={ref} />);
    const options = (title: string) => ({ title, submitName: 'Go', onComplete: (value: string) => void answers.push(`${title}: ${value}`) });
    act(() => {
      ref.current?.show(options('First'));
      ref.current?.show(options('Second'));
    });
    const answer = (value: string) => {
      fireEvent.change(document.getElementById('prompt-input')!, { target: { value } });
      fireEvent.click(view.getByText('Go'));
    };
    expect(view.queryByText('Second')).toBeNull();
    answer('one');
    expect(view.queryByText('First')).toBeNull();
    answer('two');
    expect(answers).toEqual(['First: one', 'Second: two']);
  });

  it('cancels one prompt for one Escape', () => {
    const cancelled: string[] = [];
    const ref = createRef<PromptModalHandle>();
    const view = render(<PromptModal ref={ref} />);
    act(() => ['One', 'Two', 'Three'].forEach(title => ref.current?.show({ title, onHide: () => void cancelled.push(title) })));
    fireEvent.keyDown(document.getElementById('prompt-input')!, { key: 'Escape', code: 'Escape' });
    expect(cancelled).toEqual(['One']);
    expect(view.queryByText('Two')).not.toBeNull();
    fireEvent.keyDown(document.getElementById('prompt-input')!, { key: 'Escape', code: 'Escape' });
    expect(cancelled).toEqual(['One', 'Two']);
  });
});
