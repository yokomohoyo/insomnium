import '../gcp-audience';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react';
import React from 'react';

import { checkGcpAudience } from '../../network/gcp-id-token/get-token';
import { registerModal } from '../components/modals';
import { AskModal } from '../components/modals/ask-modal';

const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 5)));

describe('a Google ID token for another service', () => {
  let view: ReturnType<typeof render>;
  beforeEach(() => {
    window.localStorage.clear();
    view = render(<AskModal ref={instance => registerModal(instance, 'AskModal')} />);
  });
  afterEach(settle);

  const check = async (audience = 'https://billing.example.com', origin = 'https://other.example.org') => {
    const outcome = checkGcpAudience(audience, origin).then(() => 'sent', () => 'refused');
    await settle();
    return outcome;
  };
  const click = (name: string) => fireEvent.click(view.getByRole('button', { name }));

  it('is asked about in the app, with who it is for and where it goes', async () => {
    const outcome = checkGcpAudience('https://billing.example.com', 'https://other.example.org').then(() => 'sent');
    await settle();
    view.getByRole('dialog', { name: /Send a Google ID token for another service\?/ });
    expect(view.getAllByRole('definition').map(({ textContent }) => textContent)).toEqual(['https://billing.example.com', 'https://other.example.org']);
    click('Send the Token');
    expect(await outcome).toBe('sent');
    await settle();

    // and not again
    expect(await check()).toBe('sent');
    expect(view.queryByRole('dialog')).toBeNull();
  });

  it("isn't sent when the dialog is closed any other way", async () => {
    const ways = [
      () => click('Cancel'),
      () => fireEvent.keyDown(view.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 }),
      () => fireEvent.click(view.container.querySelector('.modal__backdrop')!),
    ];
    for (const close of ways) {
      const outcome = checkGcpAudience('https://billing.example.com', 'https://other.example.org').then(() => 'sent', () => 'refused');
      await settle();
      close();
      expect(await outcome).toBe('refused');
      await settle();
      expect(view.queryByRole('dialog')).toBeNull();
    }
  });

  it('asks once for the same token, and about another after it, without passing on its answer', async () => {
    const outcomes = ['https://a.example.com', 'https://a.example.com', 'https://b.example.com'].map(audience =>
      checkGcpAudience(audience, 'https://other.example.org').then(() => 'sent', () => 'refused'));
    await settle();
    expect(view.getAllByRole('definition')[0].textContent).toBe('https://a.example.com');
    click('Send the Token');
    await settle();
    expect(view.getAllByRole('definition')[0].textContent).toBe('https://b.example.com');
    expect(view.getByRole('dialog').contains(document.activeElement)).toBe(true);
    click('Cancel');
    expect(await Promise.all(outcomes)).toEqual(['sent', 'sent', 'refused']);
  });

  it("isn't sent when there's no way to ask", async () => {
    registerModal({ show: () => {
      throw new Error('not there');
    } }, 'AskModal');
    expect(await check()).toBe('refused');
  });
});
