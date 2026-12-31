import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { ResponsePane } from '../response-pane';

jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useRouteLoaderData: jest.fn(),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useFetcher: () => ({ submit: jest.fn() }),
  useFetchers: () => [],
}));
jest.mock('react-aria', () => ({
  ...(jest.requireActual('react-aria') as object),
  OverlayContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../../../hooks/use-request', () => ({
  useRequestMetaPatcher: () => jest.fn(),
}));
jest.mock('../../modals', () => ({
  showError: jest.fn(),
}));
jest.mock('../../dropdowns/preview-mode-dropdown', () => ({
  PreviewModeDropdown: ({ download }: { download: (pretty: boolean) => void }) => (
    <>
      <button onClick={() => download(false)}>Export raw response</button>
      <button onClick={() => download(true)}>Export prettified response</button>
    </>
  ),
}));
jest.mock('../../dropdowns/response-history-dropdown', () => ({ ResponseHistoryDropdown: () => null }));
jest.mock('../../viewers/response-viewer', () => ({ ResponseViewer: () => null }));
jest.mock('../../viewers/response-headers-viewer', () => ({ ResponseHeadersViewer: () => null }));
jest.mock('../../viewers/response-cookies-viewer', () => ({ ResponseCookiesViewer: () => null }));
jest.mock('../../viewers/response-timeline-viewer', () => ({ ResponseTimelineViewer: () => null }));

const mockRun = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('../../../../network/security-tests', () => ({ runRequestSecurityTests: (...args: unknown[]) => mockRun(...args) }));
jest.mock('../../../../network/test-send', () => ({
  ...(jest.requireActual('../../../../network/test-send') as object),
  hostsOf: async () => ({ hosts: ['api.example.com'], unknown: [], changing: [] }),
}));

const { useRouteLoaderData } = require('react-router-dom');
const { showError } = require('../../modals');

describe('<ResponsePane /> Save Response Body', () => {
  let tmpDir: string;
  let bodyPath: string;
  let activeResponse: Record<string, unknown>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-body-'));
    bodyPath = path.join(tmpDir, 'body.zip');
    fs.writeFileSync(bodyPath, zlib.gzipSync('{"a":1}'));

    activeResponse = {
      _id: 'res_1',
      type: 'Response',
      parentId: 'req_1',
      contentType: 'application/json',
      headers: [],
      bodyPath,
      bodyCompression: 'zip',
      timelinePath: '',
      statusCode: 200,
      statusMessage: 'OK',
      elapsedTime: 1,
      bytesRead: 7,
      bytesContent: 7,
      error: '',
      url: 'http://localhost',
    };
    useRouteLoaderData.mockImplementation((id: string) => id === 'root'
      ? { settings: { editorFontSize: 12 } }
      : {
        activeRequest: { _id: 'req_1', type: 'Request', name: 'My Request', method: 'GET' },
        activeRequestMeta: {},
        activeResponse,
        // (the workspace's, for the Security tab's tests)
        activeEnvironment: { _id: 'env_base' },
        subEnvironments: [],
        activeWorkspace: { _id: 'wrk_1', securityIgnoredRules: [] },
      });
    showError.mockClear();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const saveTo = async (label: string, filePath: string) => {
    window.dialog = { showSaveDialog: jest.fn(async () => ({ canceled: false, filePath })) } as unknown as Window['dialog'];
    const { getByText } = render(<ResponsePane />);
    fireEvent.click(getByText(label));
  };

  const expectSaveFailure = async (target: string, reason: string) => {
    await waitFor(() => expect(showError).toHaveBeenCalledTimes(1));
    const { message } = showError.mock.calls[0][0];
    expect(message).toContain(`Failed to save to ${target}: `);
    expect(message).toContain(reason);
  };

  it('saves the raw body', async () => {
    const target = path.join(tmpDir, 'body.json');

    await saveTo('Export raw response', target);

    await waitFor(() => expect(fs.existsSync(target) && fs.readFileSync(target, 'utf8')).toBe('{"a":1}'));
    expect(showError).not.toHaveBeenCalled();
  });

  it('saves the prettified body', async () => {
    const target = path.join(tmpDir, 'body.json');

    await saveTo('Export prettified response', target);

    await waitFor(() => expect(fs.existsSync(target) && fs.readFileSync(target, 'utf8')).toBe('{\n\t"a": 1\n}'));
    expect(showError).not.toHaveBeenCalled();
  });

  const exports = ['Export raw response', 'Export prettified response'];

  it.each(exports)('%s reports the failure when the body cannot be read', async label => {
    const target = path.join(tmpDir, 'body.json');
    // Reading a folder fails with EISDIR after it was opened
    fs.rmSync(bodyPath);
    fs.mkdirSync(bodyPath);

    await saveTo(label, target);

    await expectSaveFailure(target, 'EISDIR');
  });

  it.each(exports)('%s reports the failure when the body is missing', async label => {
    const target = path.join(tmpDir, 'body.json');
    fs.rmSync(bodyPath);

    await saveTo(label, target);

    await expectSaveFailure(target, 'the response body could not be read');
    expect(fs.existsSync(target)).toBe(false);
  });

  it.each(exports)('%s reports the failure when the response has no body', async label => {
    const target = path.join(tmpDir, 'body.json');
    activeResponse.bodyPath = '';

    await saveTo(label, target);

    await expectSaveFailure(target, 'the response body could not be read');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('reports the failure when the file cannot be written', async () => {
    const target = path.join(tmpDir, 'missing', 'body.json');

    await saveTo('Export prettified response', target);

    await expectSaveFailure(target, 'ENOENT');
  });
});

describe('<ResponsePane /> security findings', () => {
  let folder: string;
  let workspaceId: string;
  beforeEach(async () => {
    await globalBeforeEach();
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-findings-'));
    workspaceId = 'wrk_1';
    await models.workspace.create({ _id: workspaceId, name: 'Shop' });
    await models.environment.create({ _id: 'env_ana', parentId: (await models.environment.getOrCreateForParentId(workspaceId))._id, name: 'Ana' });
    const [bodyPath, timelinePath] = ['body', 'timeline'].map(name => path.join(folder, name));
    fs.writeFileSync(bodyPath, '{"name":"canary"}');
    fs.writeFileSync(timelinePath, JSON.stringify([{ name: 'HeaderOut', timestamp: 1, value: 'GET /orders HTTP/1.1\r\nAuthorization: Bearer canary-token\r\n' }]));
    const activeResponse = {
      _id: 'res_1', type: 'Response', parentId: 'req_1', environmentId: 'env_ana', contentType: 'application/json', headers: [{ name: 'Server', value: 'nginx/1.18.0' }], bodyPath, bodyCompression: null, timelinePath,
      statusCode: 200, statusMessage: 'OK', elapsedTime: 1, bytesRead: 7, bytesContent: 7, error: '', url: 'https://api.example.com/orders',
    };
    useRouteLoaderData.mockImplementation((id: string) => id === 'root'
      ? { settings: { editorFontSize: 12 } }
      : { activeRequest: { _id: 'req_1', type: 'Request', name: 'Orders', method: 'GET' }, activeRequestMeta: {}, activeResponse, activeEnvironment: { _id: 'env_active' }, subEnvironments: [], activeWorkspace: { _id: workspaceId, securityIgnoredRules: [] } });
  });
  afterEach(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it("keeps one with the user it was sent as, masked, and stops counting it once it's accepted", async () => {
    const { findByRole, findByTestId, getByRole, queryByTestId } = render(<ResponsePane />);
    const tab = await findByRole('tab', { name: /^Security\s*\d/ });
    const counted = () => Number(tab.textContent?.replace(/\D/g, '') || 0);
    const before = counted();
    fireEvent.click(tab);
    const row = await findByTestId('security-finding-version-disclosure');
    fireEvent.click(within(row).getByRole('button', { name: /^Keep / }));
    await findByTestId('keep-finding-preview');
    fireEvent.click(getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(queryByTestId('keep-finding-preview')).toBeNull());
    const [finding] = await models.securityFinding.findByWorkspaceId(workspaceId);
    expect(finding).toMatchObject({ source: 'response', ruleId: 'version-disclosure', user: 'Ana', environmentId: 'env_ana', evidence: 'Server: nginx/1.18.0', path: '/orders' });
    expect(finding.exchange?.sent).toEqual([{ name: 'Authorization', value: '•••' }]);
    expect(JSON.stringify(finding)).not.toContain('canary');
    expect(counted()).toBe(before);

    await models.securityFinding.update(finding, { state: 'accepted', reason: 'known', acceptedSeverity: finding.severity });
    await waitFor(() => expect(counted()).toBe(before - 1));
    expect((await findByTestId('security-findings-settled')).textContent).toContain('1 is accepted');
  });

  it('keeps what the user saw in it themselves', async () => {
    const { findByRole, findByTestId, getByLabelText, getByRole } = render(<ResponsePane />);
    fireEvent.click(await findByRole('tab', { name: /^Security/ }));
    for (const title of ['Prices are wrong', 'So are the names']) {
      fireEvent.click(await findByRole('button', { name: 'Keep as Finding…' }));
      await findByTestId('keep-finding-preview');
      fireEvent.change(getByLabelText('Title:'), { target: { value: title } });
      fireEvent.click(getByRole('button', { name: 'Keep' }));
      await waitFor(async () => expect((await models.securityFinding.findByWorkspaceId(workspaceId)).map(finding => finding.title)).toContain(title));
    }
    expect(await models.securityFinding.findByWorkspaceId(workspaceId)).toHaveLength(2);
  });

  it.each(['other-user', 'lower-privilege'])("counts on the tab what the tests' list shows, for the user it was accepted for alone (%s)", async id => {
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    const users = [await models.environment.create({ parentId: base._id, name: 'Ben' }), await models.environment.create({ parentId: base._id, name: 'Cat' })];
    await models.workspaceMeta.create({ parentId: workspaceId, testHosts: ['api.example.com'] });
    const loaded = useRouteLoaderData.getMockImplementation()!;
    // (each run is remembered by its request)
    const activeRequest = { _id: `req_${id}`, type: 'Request', name: 'Orders', method: 'GET' };
    useRouteLoaderData.mockImplementation((route: string) => route === 'root' ? loaded(route) : { ...loaded(route), activeRequest, subEnvironments: users });
    mockRun.mockResolvedValue({
      checks: [], requests: 3, responseFindings: [], url: 'https://api.example.com/orders', knownSecrets: [], evidence: new Map(),
      findings: [{ id, severity: 'high', title: 'Another user gets it', detail: 'x', owasp: '' }],
    });
    const { findByRole, findByTestId, findByLabelText, getByLabelText, getByRole, queryByTestId } = render(<ResponsePane />);
    const tab = await findByRole('tab', { name: /^Security\s*\d/ });
    const counted = () => Number(tab.textContent?.replace(/\D/g, '') || 0);
    const before = counted();
    fireEvent.click(tab);
    const runAs = async (user: string) => {
      fireEvent.change(getByLabelText(id === 'other-user' ? 'As another user:' : 'With less privilege:'), { target: { value: user } });
      const calls = mockRun.mock.calls.length;
      fireEvent.click(getByRole('button', { name: 'Run Security Tests' }));
      const button = await findByRole('button', { name: 'Run the Tests' }) as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      fireEvent.click(button);
      await waitFor(() => expect(mockRun).toHaveBeenCalledTimes(calls + 1));
      await findByLabelText('Security test findings');
    };

    await runAs(users[0]._id);
    await waitFor(() => expect(counted()).toBe(before + 1));
    fireEvent.click(within(await findByTestId(`security-finding-${id}`)).getByRole('button', { name: /^Keep / }));
    await findByTestId('keep-finding-preview');
    fireEvent.click(getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(queryByTestId('keep-finding-preview')).toBeNull());
    const [finding] = await models.securityFinding.findByWorkspaceId(workspaceId);
    await models.securityFinding.update(finding, { state: 'accepted', reason: 'known', acceptedSeverity: 'high' });
    await waitFor(() => expect(queryByTestId(`security-finding-${id}`)).toBeNull());
    expect(counted()).toBe(before);

    // for another user it's another finding
    await runAs(users[1]._id);
    await findByTestId(`security-finding-${id}`);
    expect(counted()).toBe(before + 1);
  });
});
