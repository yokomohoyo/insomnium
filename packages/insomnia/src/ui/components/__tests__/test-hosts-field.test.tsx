import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../__jest__/before-each';
import * as models from '../../../models';
import { TestHostsField, useTestHosts } from '../test-hosts-field';

type Started = Awaited<ReturnType<ReturnType<typeof useTestHosts>['start']>>;

describe('<TestHostsField />', () => {
  let workspaceId: string;
  let started: Started;
  const read = jest.fn<NonNullable<Parameters<typeof useTestHosts>[0]['read']>>();

  const Run = ({ environmentIds = ['env_ana'] }: { environmentIds?: string[] }) => {
    const hosts = useTestHosts({ workspaceId, requestIds: ['req_1'], environmentIds, read });
    return (
      <>
        <TestHostsField {...hosts.field} />
        <button
          disabled={!hosts.ready}
          onClick={async () => {
 started = await hosts.start();
}}
        >Run</button>
      </>
    );
  };
  const box = (name: RegExp) => screen.findByRole('checkbox', { name }) as Promise<HTMLInputElement>;
  const isReady = () => !(screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled;
  const stored = async () => (await models.workspaceMeta.getByParentId(workspaceId))?.testHosts;
  const add = (host: string) => {
    fireEvent.change(screen.getByLabelText('Another host:'), { target: { value: host } });
    fireEvent.keyDown(screen.getByLabelText('Another host:'), { key: 'Enter' });
  };

  beforeEach(async () => {
    await globalBeforeEach();
    workspaceId = (await models.workspace.create({ name: 'Shop' }))._id;
    read.mockReset().mockResolvedValue({ hosts: ['a.test:4010', 'b.test'], unknown: [] });
  });

  it('ticks no host by itself, and keeps those the user ticks with the pause', async () => {
    render(<Run />);
    expect((await box(/^a\.test:4010/)).checked).toBe(false);
    expect((await box(/^b\.test/)).checked).toBe(false);
    expect(isReady()).toBe(false);

    fireEvent.click(await box(/^a\.test:4010/));
    fireEvent.change(screen.getByLabelText('Milliseconds between requests:'), { target: { value: '150' } });
    // nothing is kept until it runs
    expect(await stored()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(started?.pause).toBe(150));
    expect(() => started.checkUrl('http://a.test:4010/x')).not.toThrow();
    expect(() => started.checkUrl('http://b.test/')).toThrow('Not sent');
    expect(await models.workspaceMeta.getByParentId(workspaceId)).toMatchObject({ testHosts: ['a.test:4010'], testPause: 150 });
  });

  it('has those listed before, also by a wildcard, and forgets one that is unticked', async () => {
    await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['*.example.com', 'old.test'] });
    read.mockResolvedValue({ hosts: ['shop.example.com'], unknown: [] });
    render(<Run />);

    const covered = await box(/^shop\.example\.com covered by an entry below$/);
    expect([covered.checked, covered.disabled, isReady()]).toEqual([true, true, true]);
    fireEvent.click(await box(/^old\.test/));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(async () => expect(await stored()).toEqual(['*.example.com']));

    fireEvent.click(await box(/^\*\.example\.com/));
    expect(isReady()).toBe(false);
  });

  it('adds a host as it is written, and says when it is none', async () => {
    render(<Run />);
    await box(/^b\.test/);
    add('https://b.test/x');
    expect(screen.getByRole('alert').textContent).toContain("isn't a host");
    add('*');
    expect(screen.getByRole('alert')).toBeTruthy();
    add('  *.B.Test ');
    expect(screen.queryByRole('alert')).toBeNull();
    expect((await box(/^\*\.b\.test/)).checked).toBe(true);
  });

  it("names the requests whose host can't be told", async () => {
    read.mockResolvedValue({ hosts: [], unknown: [{ requestId: 'req_1', name: 'Lost' }] });
    render(<Run />);
    expect((await screen.findByTestId('test-hosts-unknown')).textContent).toContain('The host of Lost');
    expect(isReady()).toBe(false);
    add('b.test');
    expect(isReady()).toBe(true);
  });

  it('shows what a tag also sends that may change something', async () => {
    read.mockResolvedValue({ hosts: ['b.test'], unknown: [], changing: [{ requestId: 'req_1', name: 'Close account', method: 'DELETE', url: 'http://b.test/account' }] });
    const { rerender } = render(<Run />);
    expect((await screen.findByTestId('test-hosts-changing')).textContent).toContain('DELETE http://b.test/account (Close account)');

    read.mockResolvedValue({ hosts: ['b.test'], unknown: [], changing: [] });
    rerender(<Run key="again" />);
    await box(/^b\.test/);
    expect(screen.queryByTestId('test-hosts-changing')).toBeNull();
  });

  it("isn't ready with the hosts of the users chosen before", async () => {
    await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['b.test'] });
    const { rerender } = render(<Run />);
    await waitFor(() => expect(isReady()).toBe(true));
    read.mockReturnValue(new Promise(() => {}));
    rerender(<Run environmentIds={['env_ana', 'env_ben']} />);
    expect(isReady()).toBe(false);
    expect(read).toHaveBeenLastCalledWith(['req_1'], ['env_ana', 'env_ben']);
  });

  it("says why when the hosts can't be read", async () => {
    read.mockRejectedValue(new Error('no such request'));
    render(<Run />);
    expect(await screen.findByText('no such request')).toBeTruthy();
    expect(isReady()).toBe(false);
  });
});
