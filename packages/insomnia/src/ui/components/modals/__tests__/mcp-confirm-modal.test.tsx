import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import type { InAppQuestion } from '../../../../main/mcp/ask-in-app';
import { McpConfirmModal } from '../mcp-confirm-modal';

// the main process, as the page hears it and answers it
const listeners: Record<string, (event: unknown, ...args: any[]) => void> = {};
const mcpConfirmShown = jest.fn();
const answerMcpConfirm = jest.fn();
(window as any).main = {
  on: (channel: string, listener: (event: unknown, ...args: any[]) => void) => {
    listeners[channel] = listener;
    return () => delete listeners[channel];
  },
  mcpConfirmShown,
  answerMcpConfirm,
};

const question = (patch: Partial<InAppQuestion> = {}): InAppQuestion => ({
  id: 'q1',
  type: 'warning',
  title: 'Run security tests?',
  message: 'An MCP client wants to run the security tests on "Orders" (Shop).',
  detail: 'GET https://shop.example.com/orders\n\nThe request is sent again up to 25 times.',
  yes: 'Run the Tests',
  no: "Don't Run",
  ...patch,
});
// a question can be answered yes once it's been there a moment
const readIt = () => act(() => jest.advanceTimersByTime(600));
const ask = (asked: InAppQuestion) => act(() => listeners['mcp.confirm']({}, asked));

describe('<McpConfirmModal />', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.now() });
    mcpConfirmShown.mockReset();
    answerMcpConfirm.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("doesn't take a second click, or Enter, for an answer to the next question", () => {
    const { getByRole } = render(<McpConfirmModal />);
    ask(question());
    ask(question({ id: 'q2', title: 'Push with Git?', yes: 'Push', no: 'Cancel' }));
    readIt();

    fireEvent.click(getByRole('button', { name: 'Run the Tests' }));
    expect(document.activeElement).toBe(getByRole('button', { name: 'Cancel' }));
    fireEvent.click(getByRole('button', { name: 'Push' }));
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(answerMcpConfirm.mock.calls).toEqual([['q1', true]]);

    readIt();
    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(answerMcpConfirm.mock.calls).toEqual([['q1', true], ['q2', false]]);
  });

  it('shows nothing until it is asked something', () => {
    const { queryByRole } = render(<McpConfirmModal />);

    expect(queryByRole('dialog')).toBeNull();
    expect(mcpConfirmShown).not.toHaveBeenCalled();
  });

  it('shows the question, says it has, and has the no as the default', () => {
    const { getByRole, getByTestId } = render(<McpConfirmModal />);

    ask(question());

    const dialog = getByRole('dialog');
    expect(dialog.textContent).toContain('Run security tests?');
    expect(dialog.textContent).toContain('An MCP client wants to run the security tests on "Orders" (Shop).');
    expect(getByTestId('mcp-confirm-detail').textContent).toBe('GET https://shop.example.com/orders\n\nThe request is sent again up to 25 times.');
    expect(mcpConfirmShown).toHaveBeenCalledWith('q1');
    expect(document.activeElement).toBe(getByRole('button', { name: "Don't Run" }));
    expect(answerMcpConfirm).not.toHaveBeenCalled();
  });

  it("shows a command in its own box, apart from the app's words", () => {
    const { getByTestId } = render(<McpConfirmModal />);

    ask(question({ command: ['"npx"', '"a b"'], detail: 'Run it only if you trust it.' }));

    expect(Array.from(getByTestId('command-preview').children, line => line.textContent)).toEqual(['"npx"', '"a b"']);
    expect(getByTestId('mcp-confirm-detail').textContent).toBe('Run it only if you trust it.');
  });

  it("has the tests' code to read, closed when there are several", () => {
    const { getByTestId, getByRole } = render(<McpConfirmModal />);

    ask(question({ code: [{ name: 'is up', text: 'a();\nb();' }, { name: 'is fast', text: 'c();' }] }));
    const several = [...getByTestId('code-preview').querySelectorAll('details')];
    expect(several.map(({ open }) => open)).toEqual([false, false]);
    expect(several[0].querySelector('summary')?.textContent).toBe('is up');
    expect(several[0].querySelector('pre')?.textContent).toBe('a();\nb();');
    expect(document.activeElement).toBe(getByRole('button', { name: "Don't Run" }));
    fireEvent.click(getByRole('button', { name: "Don't Run" }));

    ask(question({ id: 'q2', code: [{ name: 'is up', text: 'a();' }] }));
    expect(getByTestId('code-preview').querySelector('details')?.open).toBe(true);
  });

  it("says what's asked to a screen reader, from the button in focus", () => {
    const { getByRole } = render(<McpConfirmModal />);
    ask(question());

    const described = getByRole('button', { name: "Don't Run" }).getAttribute('aria-describedby')?.split(' ') || [];
    expect(described.map(id => document.getElementById(id)?.textContent)).toEqual([question().message, question().detail]);
  });

  it('answers yes only from its yes button', () => {
    const { getByRole, queryByRole } = render(<McpConfirmModal />);
    ask(question());
    readIt();

    fireEvent.click(getByRole('button', { name: 'Run the Tests' }));

    expect(answerMcpConfirm.mock.calls).toEqual([['q1', true]]);
    expect(queryByRole('dialog')).toBeNull();
  });

  it('answers no from its no button', () => {
    const { getByRole } = render(<McpConfirmModal />);
    ask(question());

    fireEvent.click(getByRole('button', { name: "Don't Run" }));

    expect(answerMcpConfirm.mock.calls).toEqual([['q1', false]]);
  });

  it('answers no when it is closed any other way', () => {
    const { getByRole, queryByRole } = render(<McpConfirmModal />);
    ask(question());

    fireEvent.click(getByRole('button', { name: 'Close dialog' }));

    expect(answerMcpConfirm.mock.calls).toEqual([['q1', false]]);
    expect(queryByRole('dialog')).toBeNull();
  });

  it('closes without an answer when the client gives up on its request', () => {
    const { queryByRole } = render(<McpConfirmModal />);
    ask(question());

    act(() => listeners['mcp.confirm.cancel']({}, 'q1'));

    expect(queryByRole('dialog')).toBeNull();
    expect(answerMcpConfirm).not.toHaveBeenCalled();
  });

  it('asks one at a time, in the order asked', () => {
    const { getByRole } = render(<McpConfirmModal />);
    ask(question());
    ask(question({ id: 'q2', title: 'Push with Git?', yes: 'Push', no: 'Cancel' }));

    expect(getByRole('dialog').textContent).toContain('Run security tests?');
    expect(mcpConfirmShown.mock.calls).toEqual([['q1']]);
    fireEvent.click(getByRole('button', { name: "Don't Run" }));

    expect(getByRole('dialog').textContent).toContain('Push with Git?');
    expect(mcpConfirmShown.mock.calls).toEqual([['q1'], ['q2']]);
    readIt();
    fireEvent.click(getByRole('button', { name: 'Push' }));
    expect(answerMcpConfirm.mock.calls).toEqual([['q1', false], ['q2', true]]);
  });
});
