import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import electron from 'electron';
import YAML from 'yaml';

import { globalBeforeEach } from '../../__jest__/before-each';
import { FolderSync } from '../../main/folder-sync';
import { registerCollectionTools } from '../../main/mcp/tools/collections';
import { registerDiscoveryTools } from '../../main/mcp/tools/discover';
import { registerEnvironmentTools } from '../../main/mcp/tools/environments';
import { registerRequestTools } from '../../main/mcp/tools/requests';
import * as models from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import type { Request } from '../../models/request';
import { init, keep, parentIdOf } from '../../models/security-finding';
import type { Workspace } from '../../models/workspace';
import { GIT_INSOMNIA_DIR } from '../../sync/git/git-vcs';
import { NeDBClient } from '../../sync/git/ne-db-client';
import { exportRequestsData, exportRequestsHAR, exportWorkspacesData, exportWorkspacesHAR } from '../export-data';
import { docsFromExport } from '../export-docs';
import { toOpenApiYaml } from '../export-openapi';
import { toPostmanCollection } from '../export-postman';
import { importResourcesToWorkspace, scanResources } from '../import';

window.app = electron.app;

const CANARY = 'CANARY-7f3a';

describe('a kept finding stays on this computer', () => {
  let workspace: models.BaseModel & { parentId: string };
  let request: models.BaseModel;
  let id: string;
  const change = async () => {
    const { finding } = await keep(workspace._id, {
      ...init(), requestId: request._id, title: CANARY, note: CANARY, detail: CANARY, requestName: CANARY,
      exchange: { method: 'GET', url: `https://x.example.com/${CANARY}`, sent: [], statusCode: 200, headers: [{ name: CANARY, value: CANARY }], body: CANARY, error: '' },
    });
    id = finding._id;
  };

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspace = await models.workspace.create({ name: 'Shop', parentId: DEFAULT_PROJECT_ID });
    await models.environment.getOrCreateForParentId(workspace._id);
    request = await models.request.create({ parentId: workspace._id, name: 'Orders', method: 'GET', url: 'https://x.example.com/orders' });
    await change();
  });

  it('is in no export', async () => {
    const workspaces = [await models.workspace.getById(workspace._id)] as Workspace[];
    const requests = [await models.request.getById(request._id)] as Request[];
    const found: string[] = [];
    for (const isPrivate of [true, false]) {
      for (const format of ['json', 'yaml'] as const) {
        found.push(await exportWorkspacesData(workspaces, isPrivate, format), await exportRequestsData(requests, isPrivate, format));
      }
      found.push(await exportWorkspacesHAR(workspaces, isPrivate), await exportRequestsHAR(requests, isPrivate));
    }
    const { resources } = JSON.parse(found[0]);
    found.push(JSON.stringify(toPostmanCollection(resources, 'Shop')), toOpenApiYaml(resources, 'Shop'), docsFromExport(resources, 'Shop', 'markdown'), docsFromExport(resources, 'Shop', 'html'));
    for (const text of found) {
      expect(text).toContain('Orders');
      expect(text).not.toContain(CANARY);
    }
  });

  it("isn't taken from an import", async () => {
    const resources = [
      { _id: 'wrk_new', _type: 'workspace', name: 'New', parentId: null },
      { _id: 'sfn_evil', _type: 'security_finding', type: 'SecurityFinding', parentId: parentIdOf(workspace._id), title: 'evil' },
      { _id: 'req_new', _type: 'request', type: 'SecurityFinding', parentId: 'wrk_new', name: 'evil', url: 'https://x.example.com' },
    ];
    const scanned = await scanResources({ content: JSON.stringify({ _type: 'export', __export_format: 4, resources }) });
    await importResourcesToWorkspace({ workspaceId: workspace._id, resources: scanned.resources || [] });
    expect((await models.securityFinding.findByWorkspaceId(workspace._id)).map(({ _id }) => _id)).toEqual([id]);
    expect((await models.request.all()).map(({ name }) => name)).toContain('evil');
  });

  it("isn't in a repository, nor taken from one", async () => {
    const client = new NeDBClient(workspace._id, workspace.parentId);
    const file = path.join(GIT_INSOMNIA_DIR, 'SecurityFinding', `${id}.yml`);
    expect(await client.readdir(GIT_INSOMNIA_DIR)).not.toContain('SecurityFinding');
    expect(await client.readdir(path.join(GIT_INSOMNIA_DIR, 'SecurityFinding'))).toEqual([]);
    await expect(client.readFile(file)).rejects.toThrow('ENOENT');
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await client.writeFile(file, YAML.stringify({ _id: id, type: 'SecurityFinding', parentId: parentIdOf(workspace._id), title: 'evil' }));
    await client.unlink(file);
    log.mockRestore();
    expect(await models.securityFinding.getById(id)).toMatchObject({ title: CANARY });
  });

  it("isn't written to a synced folder, before or after a change", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-folder-'));
    const sync = new FolderSync(workspace._id, root);
    await sync.start();
    sync.stop();
    const texts = () => (fs.readdirSync(root, { recursive: true }) as string[]).filter(name => fs.statSync(path.join(root, name)).isFile()).map(name => `${name}\n${fs.readFileSync(path.join(root, name), 'utf8')}`);
    const before = texts();
    expect(before.join('\n')).toContain('Orders');
    await change();
    await models.securityFinding.update((await models.securityFinding.getById(id))!, { state: 'fixed' });
    expect(texts()).toEqual(before);
    expect(before.join('\n')).not.toContain(CANARY);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is in no answer to an AI client', async () => {
    type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
    const handlers: Record<string, Handler> = {};
    const server = { tool: (name: string, ...rest: unknown[]) => {
      handlers[name] = rest[rest.length - 1] as Handler;
    } } as any;
    [registerCollectionTools, registerDiscoveryTools, registerEnvironmentTools, registerRequestTools].forEach(register => register(server));
    const readers = Object.keys(handlers).filter(name => /^(list|get|search|export|describe)/.test(name));
    expect(readers.length).toBeGreaterThan(8);
    for (const name of readers) {
      const answer = await handlers[name]({ workspaceId: workspace._id, requestId: request._id, projectId: workspace.parentId, query: 'CANARY', limit: 50, offset: 0 }).catch(err => ({ content: [{ text: String(err) }] }));
      expect([name, JSON.stringify(answer).includes(CANARY)]).toEqual([name, false]);
    }
  });
});
