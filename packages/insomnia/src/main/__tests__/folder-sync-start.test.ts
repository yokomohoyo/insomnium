/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { FolderSync, folderSyncStatus, restoreFolderSyncs, startFolderSync, stopFolderSync } from '../folder-sync';

describe('a folder sync, started', () => {
  // a folder that has the collection's files, not synced now
  let root: string;
  let other: string;
  let workspaceId: string;
  let requestId: string;

  beforeEach(async () => {
    await globalBeforeEach();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-sync-'));
    other = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-sync-other-'));
    workspaceId = (await models.workspace.create({ name: 'Shop', parentId: 'proj_1', scope: 'collection' }))._id;
    await models.environment.getOrCreateForParentId(workspaceId);
    requestId = (await models.request.create({ name: 'List orders', parentId: workspaceId, url: 'https://shop.example.com/orders' }))._id;
    const sync = new FolderSync(workspaceId, root);
    await sync.start();
    sync.stop();
  });
  afterEach(async () => {
    await stopFolderSync({ workspaceId });
    [root, other].forEach(folder => fs.rmSync(folder, { recursive: true, force: true }));
  });

  it('starts at once in a folder with none of a collection\'s files', async () => {
    fs.writeFileSync(path.join(other, 'ci.yaml'), 'jobs: {}\n');

    expect(await startFolderSync({ workspaceId, folder: other })).toEqual({ folder: other, synced: true, problems: [] });
    expect(fs.existsSync(path.join(other, 'insomnium.yaml'))).toBe(true);
  });

  it('changes nothing until confirmed when the folder has files to take in', async () => {
    const file = path.join(root, 'List orders.yaml');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('/orders', '/orders?limit=5'));

    expect(await startFolderSync({ workspaceId, folder: root })).toBeNull();
    expect(folderSyncStatus({ workspaceId })).toBeNull();
    expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/orders');

    expect(await startFolderSync({ workspaceId, folder: root, confirmed: true })).toMatchObject({ synced: true });
    expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/orders?limit=5');
  });

  it("asks too for a request's file in a folder without a collection's", async () => {
    fs.writeFileSync(path.join(other, 'New.yaml'), 'type: Request\nname: New\n');

    expect(await startFolderSync({ workspaceId, folder: other })).toBeNull();
    expect(fs.readdirSync(other)).toEqual(['New.yaml']);
  });

  it("refuses another collection's folder without asking", async () => {
    const second = await models.workspace.create({ name: 'Second', parentId: 'proj_1', scope: 'collection' });

    await expect(startFolderSync({ workspaceId: second._id, folder: root })).rejects.toThrow('another collection, "Shop"');
  });

  it("says why a sync couldn't be taken up again when the app opened", async () => {
    const gone = path.join(other, 'gone');
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
    await models.workspaceMeta.update(meta, { syncFolderPath: gone });

    await restoreFolderSyncs();

    expect(folderSyncStatus({ workspaceId })).toEqual({ folder: gone, synced: false, problems: [`${gone} isn't there`] });
    expect(fs.existsSync(gone)).toBe(false);
    await stopFolderSync({ workspaceId });
    expect(folderSyncStatus({ workspaceId })).toBeNull();
  });

  it('takes a sync up again without asking when the app opens', async () => {
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
    await models.workspaceMeta.update(meta, { syncFolderPath: root });

    await restoreFolderSyncs();

    expect(folderSyncStatus({ workspaceId })).toEqual({ folder: root, synced: true, problems: [] });
  });
});
