import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React, { type FC } from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import { answerText, requestText } from '../../../../common/findings';
import type { AuditFinding } from '../../../../common/response-audit';
import * as models from '../../../../models';
import { requestAsWritten } from '../../../../network/request-as-written';
import { type KeepContext, type KeepSubject, useKeepFinding, useKeeping } from '../../keep-finding';
import { SecurityFindingList } from '../../viewers/response-security-viewer';

jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const TOKEN = 'the-token-of-ana-herself';
const FINDING: AuditFinding = { id: 'no-credentials', severity: 'medium', title: 'It answers without credentials', detail: 'Anyone can read this.', owasp: 'API2:2023 Broken Authentication' };
const REQUEST = { _id: 'req_1', name: 'Order', method: 'GET' };
const exchange = { method: 'GET', url: 'https://api.example.com/orders/42?q=canary', sent: new Map([['authorization', `Bearer ${TOKEN}`]]), statusCode: 200, headers: [{ name: 'X-Thing', value: 'canary' }], body: '{"name": "canary", "id": 1}' };

let workspaceId: string;
let environmentId: string;
const List: FC<{ findings?: AuditFinding[] } & Partial<KeepContext>> = ({ findings = [FINDING], ...context }) => {
  const { modal, ...actions } = useKeepFinding({ workspaceId, request: REQUEST, environmentId, knownSecrets: [TOKEN], evidenceOf: () => ({ exchange, baseline: exchange, said: `It answered 200 to ${TOKEN}.` }), ...context });
  return <><SecurityFindingList findings={findings} label="Findings" {...actions} />{modal}</>;
};
const Note: FC<{ subject: KeepSubject }> = ({ subject }) => {
  const { ask, modal } = useKeeping(workspaceId);
  return <><button onClick={() => ask(subject)}>Write</button>{modal}</>;
};
const kept = () => models.securityFinding.findByWorkspaceId(workspaceId);
const dialog = async () => {
  const shown = await screen.findByRole('dialog');
  await within(shown).findByTestId('keep-finding-preview');
  return within(shown);
};
const keep = async () => {
  const shown = await dialog();
  fireEvent.click(shown.getByRole('button', { name: 'Keep' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

beforeEach(async () => {
  await globalBeforeEach();
  workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
  const base = await models.environment.getOrCreateForParentId(workspaceId);
  await models.environment.update(base, { data: { password: 'collection password' } });
  environmentId = (await models.environment.create({ parentId: base._id, name: 'Ana' }))._id;
});

describe('keeping a finding', () => {
  it('shows what is then stored, no more and no less, and says that it is kept', async () => {
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep It answers without credentials' }));
    const shown = await dialog();
    fireEvent.change(shown.getByLabelText('Severity:'), { target: { value: 'high' } });
    fireEvent.change(shown.getByLabelText('Note:'), { target: { value: `  seen with ${TOKEN} and collection password ` } });
    const preview = shown.getByTestId('keep-finding-preview').textContent || '';
    expect(preview).not.toMatch(/canary|the-token|collection password/);
    await keep();

    const [stored] = await kept();
    expect(stored).toMatchObject({ requestId: 'req_1', source: 'test', ruleId: 'no-credentials', severity: 'high', foundSeverity: 'medium', note: 'seen with ••• and •••', user: 'Ana', environmentId, userEnvironmentId: environmentId, state: 'open' });
    for (const text of [stored.title, stored.detail, stored.note, stored.said, stored.owasp, stored.user, stored.path, stored.origin, requestText(stored.exchange!), answerText(stored.exchange!), requestText(stored.baseline!)]) {
      expect(preview).toContain(text);
    }
    expect(JSON.stringify(stored)).not.toMatch(/canary|the-token|collection password/);
    expect((await screen.findByTestId('finding-kept')).textContent).toContain('Kept');
    expect(screen.getByRole('button', { name: 'Keep It answers without credentials again' })).toBeTruthy();
  });

  it('stores which request it was, unless that was edited since the test', async () => {
    const { modified } = await models.request.create({ ...REQUEST, parentId: workspaceId, url: 'https://api.example.com/orders/42' });
    for (const [ranAt, asWritten] of [[modified + 1, await requestAsWritten('req_1')], [modified - 1, ''], [undefined, '']] as [number | undefined, string][]) {
      const { unmount } = render(<List ranAt={ranAt} />);
      fireEvent.click(await screen.findByRole('button', { name: /^Keep / }));
      await keep();
      expect((await kept())[0].asWritten).toBe(asWritten);
      unmount();
    }
  });

  it('stores nothing when it is cancelled, or closed with Escape', async () => {
    render(<List />);
    const button = screen.getByRole('button', { name: /^Keep / });
    button.focus();
    fireEvent.click(button);
    fireEvent.click((await dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button);
    await dialog();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(await kept()).toEqual([]);
  });

  it('starts from what is kept already, and never makes it less severe', async () => {
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: /^Keep / }));
    let shown = await dialog();
    fireEvent.change(shown.getByLabelText('Severity:'), { target: { value: 'high' } });
    fireEvent.change(shown.getByLabelText('Note:'), { target: { value: 'mine' } });
    await keep();
    fireEvent.click(await screen.findByRole('button', { name: / again$/ }));
    shown = await dialog();
    expect(shown.getByTestId('keep-finding-existing').textContent).toContain('It is kept already.');
    expect((shown.getByLabelText('Note:') as HTMLTextAreaElement).value).toBe('mine');
    expect((shown.getByLabelText('Severity:') as HTMLSelectElement).value).toBe('high');
    expect((shown.getByRole('option', { name: 'Medium' }) as HTMLOptionElement).disabled).toBe(true);
    await keep();
    expect(await kept()).toEqual([expect.objectContaining({ note: 'mine', severity: 'high' })]);
  });

  it("knows another user's finding by that user", async () => {
    const ben = (await models.environment.create({ parentId: `env_base_${workspaceId}`, name: 'Ben' }))._id;
    const finding = { ...FINDING, id: 'lower-privilege' };
    const { rerender } = render(<List findings={[finding]} lowerEnvironmentId={ben} />);
    fireEvent.click(screen.getByRole('button', { name: /^Keep / }));
    await keep();
    expect(await kept()).toEqual([expect.objectContaining({ part: ben, user: 'Ben', userEnvironmentId: ben, environmentId })]);
    await screen.findByTestId('finding-kept');
    rerender(<List findings={[finding]} lowerEnvironmentId="env_other" />);
    expect(screen.queryByTestId('finding-kept')).toBeNull();
  });

  it("says why it can't, and stays open", async () => {
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: /^Keep / }));
    const shown = await dialog();
    const refusal = jest.spyOn(models.securityFinding, 'keep').mockRejectedValue(new Error('This collection has 500 findings'));
    fireEvent.click(shown.getByRole('button', { name: 'Keep' }));
    expect((await shown.findByRole('alert')).textContent).toContain('500 findings');
    refusal.mockRestore();
    expect(await kept()).toEqual([]);
  });

  it('needs a title for what the user writes, and each is another one', async () => {
    const subject = (part: string): KeepSubject => ({ request: REQUEST, finding: { id: '', severity: 'medium', title: '', detail: '', owasp: '' }, source: 'note', part, environmentId, evidence: async () => ({ exchange, knownSecrets: null }), knownSecrets: null });
    const { rerender } = render(<Note subject={subject('note_00000000000000000000000000000001')} />);
    fireEvent.click(screen.getByText('Write'));
    const shown = await dialog();
    expect((shown.getByRole('button', { name: 'Keep' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(shown.getByLabelText('Title:'), { target: { value: 'Prices can be changed' } });
    await keep();
    rerender(<Note subject={subject('note_00000000000000000000000000000002')} />);
    fireEvent.click(screen.getByText('Write'));
    fireEvent.change((await dialog()).getByLabelText('Title:'), { target: { value: 'Another' } });
    await keep();
    expect((await kept()).map(({ title }) => title).sort()).toEqual(['Another', 'Prices can be changed']);
    expect(JSON.stringify(await kept())).not.toContain('canary');
  });

  it('keeps less when what the collection has secret cannot be read', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failing = jest.spyOn(models.environment, 'getByParentId').mockRejectedValue(new Error('no'));
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: /^Keep / }));
    await keep();
    failing.mockRestore();
    warn.mockRestore();
    const [stored] = await kept();
    expect(stored.exchange?.sent.every(({ value }) => value === '•••') ?? true).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/canary|the-token/);
  });
});

describe('a settled finding in a list', () => {
  const settle = async (state: 'accepted' | 'falsePositive') => {
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: /^Keep / }));
    await keep();
    const [finding] = await kept();
    await models.securityFinding.update(finding, { state, reason: 'known', acceptedSeverity: 'medium' });
  };

  it('is out of sight, but for a line that shows it', async () => {
    await settle('accepted');
    const line = await screen.findByTestId('security-findings-settled');
    expect(line.textContent).toContain('1 is accepted or a false positive.');
    expect(screen.queryByTestId('security-finding-no-credentials')).toBeNull();
    fireEvent.click(within(line).getByRole('button', { name: 'Show' }));
    expect(screen.getByTestId('finding-kept').textContent).toContain('Accepted');
  });

  it('is shown when it is worse than it was then', async () => {
    await settle('falsePositive');
    await screen.findByTestId('security-findings-settled');
    render(<List findings={[{ ...FINDING, severity: 'high' }]} />);
    expect((await screen.findByTestId('finding-kept')).textContent).toContain('False positive');
  });
});
