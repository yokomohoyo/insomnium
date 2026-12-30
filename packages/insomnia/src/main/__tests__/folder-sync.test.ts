/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import { FolderSync } from '../folder-sync';

describe('FolderSync', () => {
  let root: string;
  let workspaceId: string;
  let folderId: string;
  let requestId: string;
  let sync: FolderSync;
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
  const write = (rel: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  };

  beforeEach(async () => {
    await globalBeforeEach();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-sync-'));
    workspaceId = (await models.workspace.create({ name: 'Shop', parentId: 'proj_1', scope: 'collection' }))._id;
    await models.environment.getOrCreateForParentId(workspaceId);
    folderId = (await models.requestGroup.create({ name: 'Orders', parentId: workspaceId }))._id;
    requestId = (await models.request.create({ name: 'List orders', parentId: folderId, url: 'https://shop.example.com/orders' }))._id;
    sync = new FolderSync(workspaceId, root);
    await sync.start();
    // driven by hand here, rather than by the watcher
    sync.stop();
  });
  afterEach(() => {
    sync.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes the collection out as files', () => {
    expect(read('insomnium.yaml')).toContain(`_id: ${workspaceId}`);
    expect(read('Orders/_folder.yaml')).toContain('name: Orders');
    expect(read('Orders/List orders.yaml')).toContain('url: https://shop.example.com/orders');
    expect(fs.existsSync(path.join(root, 'environments/_base.yaml'))).toBe(true);
    // and the schema they name, for editors
    expect(JSON.parse(read('.insomnium/folder.schema.json')).title).toContain('Insomnium collection');
  });

  describe('the schema, when its place is a link', () => {
    let elsewhere: string;
    beforeEach(async () => {
      elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-sync-elsewhere-'));
      fs.rmSync(path.join(root, '.insomnium'), { recursive: true });
      const request = await models.request.getById(requestId);
      await models.request.update(request!, { method: 'HEAD' });
    });
    afterEach(() => {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    });
    const expectRefused = () => {
      expect(sync.problems).toEqual([expect.stringContaining('.insomnium/folder.schema.json')]);
      // the rest is still written
      expect(read('Orders/List orders.yaml')).toContain('method: HEAD');
    };

    it("isn't written through a linked folder", async () => {
      fs.writeFileSync(path.join(elsewhere, 'folder.schema.json'), 'mine');
      // (a junction, which needs no rights on Windows; a plain link elsewhere)
      fs.symlinkSync(elsewhere, path.join(root, '.insomnium'), 'junction');

      await sync.reconcile();

      expect(fs.readFileSync(path.join(elsewhere, 'folder.schema.json'), 'utf8')).toBe('mine');
      expectRefused();
    });

    it("isn't written through a linked folder that leads nowhere", async () => {
      const gone = path.join(elsewhere, 'gone');
      fs.symlinkSync(gone, path.join(root, '.insomnium'), 'junction');

      await sync.reconcile();

      expect(fs.existsSync(gone)).toBe(false);
      expectRefused();
    });

    it("isn't written through a linked file", async () => {
      const target = path.join(elsewhere, 'mine.json');
      fs.writeFileSync(target, 'mine');
      fs.mkdirSync(path.join(root, '.insomnium'));
      try {
        fs.symlinkSync(target, path.join(root, '.insomnium/folder.schema.json'), 'file');
      } catch (err) {
        // Windows makes file links only with Developer Mode or as an administrator
        if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') {
          console.warn('No right to make file links here: not checked');
          return;
        }
        throw err;
      }

      await sync.reconcile();

      expect(fs.readFileSync(target, 'utf8')).toBe('mine');
      expectRefused();
    });
  });

  it('takes in an edit made in the folder', async () => {
    write('Orders/List orders.yaml', read('Orders/List orders.yaml').replace('/orders', '/orders?limit=5'));

    await sync.reconcile();

    expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/orders?limit=5');
  });

  it('keeps a folder and a request whose long names would be cut in an emoji', async () => {
    const long = `${'a'.repeat(79)}\u{1f680} go`;
    await models.requestGroup.update((await models.requestGroup.getById(folderId))!, { name: long });
    await models.request.update((await models.request.getById(requestId))!, { name: long });

    await sync.reconcile();
    await sync.reconcile();
    await sync.reconcile();

    expect((await models.requestGroup.getById(folderId))?.name).toBe(long);
    expect((await models.request.getById(requestId))?.name).toBe(long);
    expect(fs.existsSync(path.join(root, 'a'.repeat(79), `${'a'.repeat(79)}.yaml`))).toBe(true);
  });

  it('keeps who may make a request, and the text that means a refusal, in the files', async () => {
    const access = { '': 'refused', Admin: 'allowed' } as const;
    await models.request.update((await models.request.getById(requestId))!, { access });
    await sync.reconcile();
    write('Orders/List orders.yaml', read('Orders/List orders.yaml').replace('Admin: allowed', 'Admin: refused'));
    write('insomnium.yaml', `${read('insomnium.yaml')}accessRefusalText: not allowed\n`);
    await sync.reconcile();
    expect((await models.request.getById(requestId))?.access).toEqual({ '': 'refused', Admin: 'refused' });
    expect((await models.workspace.getById(workspaceId))?.accessRefusalText).toBe('not allowed');
    expect(read('insomnium.yaml')).toContain('accessRefusalText: not allowed');

    write('insomnium.yaml', read('insomnium.yaml').replace(/^accessRefusalText.*\n/m, ''));
    await sync.reconcile();
    expect(await models.workspace.getById(workspaceId)).not.toHaveProperty('accessRefusalText');
  });

  it('writes nothing about access for a collection that says nothing of it', () => {
    expect(read('insomnium.yaml') + read('Orders/List orders.yaml') + read('environments/_base.yaml')).not.toMatch(/access|testUser/i);
  });

  it('takes in a new file, and gives it its id', async () => {
    write('Orders/Refund.yaml', 'type: Request\nname: Refund\nmethod: POST\nurl: https://shop.example.com/refunds\n');

    await sync.reconcile();

    const [refund] = (await models.request.findByParentId(folderId)).filter(request => request.name === 'Refund');
    expect(refund).toMatchObject({ method: 'POST', url: 'https://shop.example.com/refunds' });
    expect(read('Orders/Refund.yaml')).toContain(`_id: ${refund._id}`);
  });

  it('removes what was deleted from the folder', async () => {
    fs.rmSync(path.join(root, 'Orders/List orders.yaml'));

    await sync.reconcile();

    expect(await models.request.getById(requestId)).toBeNull();
    expect(await models.requestGroup.getById(folderId)).toBeTruthy();
  });

  it('writes out a change made in the app, and moves a renamed request', async () => {
    const request = await models.request.getById(requestId);
    await models.request.update(request!, { name: 'All orders', method: 'HEAD' });

    await sync.reconcile();

    expect(fs.existsSync(path.join(root, 'Orders/List orders.yaml'))).toBe(false);
    expect(read('Orders/All orders.yaml')).toContain('method: HEAD');
  });

  it('moves a request whose file moved to another folder', async () => {
    write('Archive/_folder.yaml', 'type: RequestGroup\nname: Archive\n');
    write('Archive/List orders.yaml', read('Orders/List orders.yaml'));
    fs.rmSync(path.join(root, 'Orders/List orders.yaml'));

    await sync.reconcile();

    const [archive] = (await models.requestGroup.findByParentId(workspaceId)).filter(folder => folder.name === 'Archive');
    expect((await models.request.getById(requestId))?.parentId).toBe(archive._id);
  });

  it('leaves other files in the folder alone', async () => {
    write('docker-compose.yaml', 'services: {}\n');
    write('.git/config', '[core]\n');

    await sync.reconcile();

    expect(read('docker-compose.yaml')).toBe('services: {}\n');
    expect((await models.request.findByParentId(workspaceId))).toEqual([]);
  });

  it("refuses a folder that has another collection's files", async () => {
    const other = (await models.workspace.create({ name: 'Other', parentId: 'proj_1' }))._id;

    await expect(new FolderSync(other, root).start()).rejects.toThrow('This folder has another collection, "Shop"');
  });

  it('takes in what changed in the folder while the app was closed', async () => {
    write('Orders/List orders.yaml', read('Orders/List orders.yaml').replace('List orders', 'Orders, all'));

    const reopened = new FolderSync(workspaceId, root);
    await reopened.start();
    reopened.stop();

    expect((await models.request.getById(requestId))?.name).toBe('Orders, all');
    expect(fs.existsSync(path.join(root, 'Orders/Orders, all.yaml'))).toBe(true);
  });

  it('keeps an edit made in the app when the folder has other YAML', async () => {
    write('docker-compose.yaml', 'services: {}\n');
    await sync.reconcile();
    const request = await models.request.getById(requestId);
    await models.request.update(request!, { url: 'https://shop.example.com/v2/orders' });

    await sync.reconcile();
    await sync.reconcile();

    expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/v2/orders');
    expect(read('Orders/List orders.yaml')).toContain('/v2/orders');
  });

  it("leaves a file it can't read, and what it held, until it reads again", async () => {
    write('Orders/List orders.yaml', '<<<<<<< HEAD\nurl: one\n=======\nurl: [two\n');
    write('Orders/_folder.yaml', 'type: RequestGroup\nname: [Orders\n');

    await sync.reconcile();
    await sync.reconcile();

    expect(await models.request.getById(requestId)).toBeTruthy();
    expect(await models.requestGroup.getById(folderId)).toBeTruthy();
    expect(read('Orders/List orders.yaml')).toContain('<<<<<<< HEAD');
    expect(read('Orders/_folder.yaml')).toContain('name: [Orders');
    expect(sync.problems.join('\n')).toContain('Orders/_folder.yaml');

    // fixed, it comes in
    write('Orders/_folder.yaml', `_id: ${folderId}\ntype: RequestGroup\nname: Orders\n`);
    write('Orders/List orders.yaml', `_id: ${requestId}\ntype: Request\nname: List orders\nmethod: GET\nurl: https://shop.example.com/fixed\n`);
    await sync.reconcile();
    expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/fixed');
  });

  it('leaves a file broken while the app was closed, and writes no copy of it', async () => {
    const broken = 'type: Request\nname: [broken\n';
    write('Orders/List orders.yaml', broken);

    const reopened = new FolderSync(workspaceId, root);
    await reopened.start();
    reopened.stop();

    expect(await models.request.getById(requestId)).toBeTruthy();
    expect(read('Orders/List orders.yaml')).toBe(broken);
    expect(fs.readdirSync(path.join(root, 'Orders')).sort()).toEqual(['List orders.yaml', '_folder.yaml']);
  });

  it('takes in a file without an _id once, under its own name', async () => {
    write('Orders/scratch.yaml', 'type: Request\nname: Refund\nurl: https://shop.example.com/refunds\n');

    await sync.reconcile();
    await sync.reconcile();
    await sync.reconcile();

    const refunds = (await models.request.findByParentId(folderId)).filter(request => request.name === 'Refund');
    expect(refunds).toHaveLength(1);
    expect(fs.existsSync(path.join(root, 'Orders/scratch.yaml'))).toBe(false);
    expect(read('Orders/Refund.yaml')).toContain(`_id: ${refunds[0]._id}`);
  });

  it("makes a copy of a copied file, and of another collection's document", async () => {
    write('Orders/Copy.yaml', read('Orders/List orders.yaml').replace('name: List orders', 'name: Copy').replace('/orders', '/copy'));
    const other = (await models.workspace.create({ name: 'Other', parentId: 'proj_1' }))._id;
    const theirs = (await models.request.create({ name: 'Theirs', parentId: other, url: 'https://other.example.com' }))._id;
    write('Theirs.yaml', `_id: ${theirs}\ntype: Request\nname: Theirs here\nurl: https://shop.example.com/theirs\n`);

    await sync.reconcile();

    expect((await models.request.getById(requestId))).toMatchObject({ name: 'List orders', url: 'https://shop.example.com/orders' });
    const [copy] = (await models.request.findByParentId(folderId)).filter(request => request.name === 'Copy');
    expect(copy._id).not.toBe(requestId);
    expect(copy.url).toBe('https://shop.example.com/copy');
    expect(await models.request.getById(theirs)).toMatchObject({ parentId: other, name: 'Theirs', url: 'https://other.example.com' });
    const [here] = (await models.request.findByParentId(workspaceId)).filter(request => request.name === 'Theirs here');
    expect(here._id).not.toBe(theirs);
  });

  it("takes nothing in from another collection's insomnium.yaml", async () => {
    const other = (await models.workspace.create({ name: 'Other', parentId: 'proj_1' }))._id;
    write('insomnium.yaml', `_id: ${other}\ntype: Workspace\nname: Other\n`);

    await sync.reconcile();

    expect((await models.request.getById(requestId))?.parentId).toBe(folderId);
    expect((await models.requestGroup.getById(folderId))?.parentId).toBe(workspaceId);
    expect(sync.problems.join('\n')).toContain("is another collection's");
  });

  it('keeps the examples of a private request, which stay out of the folder', async () => {
    const secret = (await models.request.create({ name: 'Secret', parentId: workspaceId, isPrivate: true }))._id;
    const example = (await models.responseExample.create({ name: 'Ok', parentId: secret }))._id;
    await sync.reconcile();

    const reopened = new FolderSync(workspaceId, root);
    await reopened.start();
    reopened.stop();

    expect(await models.responseExample.getById(example)).toBeTruthy();
  });

  it("names its files around ones that aren't the collection's", async () => {
    write('Status.yaml', 'services: {}\n');
    await sync.reconcile();
    await models.request.create({ name: 'Status', parentId: workspaceId, url: 'https://shop.example.com/status' });

    await sync.reconcile();

    expect(read('Status.yaml')).toBe('services: {}\n');
    expect(read('Status (2).yaml')).toContain('url: https://shop.example.com/status');
  });

  describe("a folder that can't be read for now", () => {
    const readdir = fs.promises.readdir;
    const unreadable = () => jest.spyOn(fs.promises, 'readdir').mockImplementation(((dir: string, options: object) => String(dir) === path.join(root, 'Orders')
      ? Promise.reject(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
      : readdir(dir, options as never)) as never);

    it('keeps its requests, and its files as they are', async () => {
      await models.request.update((await models.request.getById(requestId))!, { url: 'https://shop.example.com/changed' });
      const spy = unreadable();
      try {
        await sync.reconcile();
      } finally {
        spy.mockRestore();
      }
      expect(await models.requestGroup.getById(folderId)).toBeTruthy();
      expect(await models.request.getById(requestId)).toBeTruthy();
      expect(read('Orders/List orders.yaml')).toContain('url: https://shop.example.com/orders');
      expect(sync.problems.join()).toContain("Orders: it can't be read");

      // and the change goes out once it reads again
      await sync.reconcile();
      expect(read('Orders/List orders.yaml')).toContain('url: https://shop.example.com/changed');
    });

    it("keeps them when it's so at the start, and at the next one", async () => {
      const added = (await models.request.create({ name: 'Added', parentId: folderId, url: 'https://shop.example.com/added' }))._id;
      const spy = unreadable();
      try {
        const reopened = new FolderSync(workspaceId, root);
        await reopened.start();
        reopened.stop();
      } finally {
        spy.mockRestore();
      }
      const again = new FolderSync(workspaceId, root);
      await again.start();
      again.stop();
      expect(await models.request.getById(requestId)).toBeTruthy();
      expect(await models.request.getById(added)).toBeTruthy();
      expect(read('Orders/Added.yaml')).toContain('url: https://shop.example.com/added');
    });
  });

  it("keeps the app's change when its file can't be written, and writes it once it can", async () => {
    await models.request.update((await models.request.getById(requestId))!, { url: 'https://shop.example.com/new' });
    const writeFile = fs.promises.writeFile;
    const spy = jest.spyOn(fs.promises, 'writeFile').mockImplementation((async (file: string, ...rest: [string]) => {
      if (String(file).endsWith('List orders.yaml')) {
        throw new Error('EPERM: operation not permitted');
      }
      return writeFile(file, ...rest);
    }) as any);
    try {
      await sync.reconcile();
      await sync.reconcile();
      expect((await models.request.getById(requestId))?.url).toBe('https://shop.example.com/new');
      expect(sync.problems).toEqual(['Orders/List orders.yaml: EPERM: operation not permitted']);
    } finally {
      spy.mockRestore();
    }
    await sync.reconcile();
    expect(read('Orders/List orders.yaml')).toContain('url: https://shop.example.com/new');
    expect(sync.problems).toEqual([]);
  });

  const reopen = async () => {
    const reopened = new FolderSync(workspaceId, root);
    await reopened.start();
    reopened.stop();
    return reopened;
  };

  it('leaves the files when the collection is deleted in the app', async () => {
    await models.workspace.remove((await models.workspace.getById(workspaceId))!);

    await sync.reconcile();

    expect(read('Orders/List orders.yaml')).toContain(requestId);
    expect(fs.existsSync(path.join(root, 'insomnium.yaml'))).toBe(true);
    expect(await models.workspaceMeta.getByParentId(workspaceId)).toBeFalsy();
  });

  it("keeps the collection, and doesn't make the folder again, when it's gone", async () => {
    fs.rmSync(root, { recursive: true });

    await sync.reconcile();

    expect(fs.existsSync(root)).toBe(false);
    expect(await models.request.getById(requestId)).toBeTruthy();
    expect(sync.problems).toEqual([`${root} isn't there`]);
  });

  describe("a folder whose own file is deleted, while its requests' files stay", () => {
    beforeEach(() => fs.rmSync(path.join(root, 'Orders/_folder.yaml')));
    const expectKept = async () => {
      expect((await models.request.getById(requestId))?.parentId).toBe(folderId);
      expect(read('Orders/_folder.yaml')).toContain(folderId);
      expect(read('Orders/List orders.yaml')).toContain(requestId);
      expect(fs.readdirSync(path.join(root, 'Orders'))).toHaveLength(2);
    };

    it('keeps the folder and its requests, and writes its file again', async () => {
      await sync.reconcile();
      await expectKept();
    });

    it('does so when it was deleted while the app was closed', async () => {
      const reopened = await reopen();
      await reopened.reconcile();
      await expectKept();
    });
  });

  it("removes a folder that's deleted with everything in it", async () => {
    fs.rmSync(path.join(root, 'Orders'), { recursive: true });

    await sync.reconcile();

    expect(await models.requestGroup.getById(folderId)).toBeNull();
    expect(await models.request.getById(requestId)).toBeNull();
  });

  it("keeps the sub environments, and a request of a type it doesn't know, at the next start", async () => {
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    const staging = await models.environment.create({ parentId: base._id, name: 'Staging', data: { a: 1 } });
    await sync.reconcile();
    fs.rmSync(path.join(root, 'environments/_base.yaml'));
    write('Orders/List orders.yaml', read('Orders/List orders.yaml').replace('type: Request', 'type: Reqest'));

    const reopened = await reopen();
    await reopened.reconcile();

    expect((await models.environment.getById(staging._id))?.data).toEqual({ a: 1 });
    expect(await models.request.getById(requestId)).toBeTruthy();
    expect(read('Orders/List orders.yaml')).toContain('type: Reqest');
    expect(fs.readdirSync(path.join(root, 'environments')).sort()).toEqual(['Staging.yaml', '_base.yaml']);
  });

  it('takes in a base environment without its _id as the one there is', async () => {
    const base = await models.environment.getOrCreateForParentId(workspaceId);
    write('environments/_base.yaml', 'type: Environment\nname: Base\ndata:\n  host: new.example.com\n');

    await sync.reconcile();

    expect(await models.environment.findByParentId(workspaceId)).toHaveLength(1);
    expect((await models.environment.getById(base._id))?.data).toEqual({ host: 'new.example.com' });
    expect(read('environments/_base.yaml')).toContain(`_id: ${base._id}`);
  });

  it("takes in the others when a file can't be read, and keeps what it held", async () => {
    write('Orders/Refund.yaml', 'type: Request\nname: Refund\n');
    const readFile = fs.promises.readFile;
    const spy = jest.spyOn(fs.promises, 'readFile').mockImplementation((async (file: string, ...rest: ['utf8']) => {
      if (String(file).endsWith('List orders.yaml')) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      return readFile(file, ...rest);
    }) as any);
    try {
      await sync.reconcile();
    } finally {
      spy.mockRestore();
    }

    expect((await models.request.findByParentId(folderId)).map(request => request.name).sort()).toEqual(['List orders', 'Refund']);
    expect(fs.readdirSync(path.join(root, 'Orders')).sort()).toEqual(['List orders.yaml', 'Refund.yaml', '_folder.yaml']);
  });

  it("takes in values that aren't of the kind the app has there", async () => {
    write('Orders/Odd.yaml', 'type: Request\nname: 404\nurl:\nheaders:\nparameters:\n');

    await sync.reconcile();
    await sync.reconcile();

    const odd = (await models.request.findByParentId(folderId)).find(request => request._id !== requestId);
    expect(odd).toMatchObject({ name: '404', url: '', headers: [], parameters: [] });
    expect(read('Orders/404.yaml')).toContain(odd!._id);
  });

  it("takes out of a request what's taken out of its file", async () => {
    const request = (await models.request.getById(requestId))!;
    await models.request.update(request, { description: 'old', preRequestScript: 'console.log(1)', headers: [{ name: 'X-A', value: '1' }], metaSortKey: 7 });
    for (const name of ['One', 'Two']) {
      await models.responseExample.create({ parentId: requestId, name });
    }
    await sync.reconcile();
    const rel = 'Orders/List orders.yaml';
    const [first] = await models.responseExample.findByParentId(requestId);
    write(rel, `_id: ${requestId}\ntype: Request\nname: List orders\nurl: https://shop.example.com/v2\nexamples:\n  - _id: ${first._id}\n    name: ${first.name}\n`);

    await sync.reconcile();

    const now = (await models.request.getById(requestId))!;
    expect(now).toMatchObject({ url: 'https://shop.example.com/v2', description: '', headers: [], metaSortKey: 7, created: request.created });
    expect(now.preRequestScript).toBeUndefined();
    expect((await models.responseExample.findByParentId(requestId)).map(({ name }) => name)).toEqual([first.name]);
    expect(read(rel)).not.toContain('console.log(1)');
  });

  it("keeps a WebSocket request's message while its file is gone", async () => {
    const socket = await models.webSocketRequest.create({ parentId: folderId, name: 'Feed' });
    await models.webSocketPayload.create({ parentId: socket._id, value: 'hello' });
    await sync.reconcile();
    const text = read('Orders/Feed.yaml');
    fs.rmSync(path.join(root, 'Orders/Feed.yaml'));
    await sync.reconcile();
    expect(await models.webSocketRequest.getById(socket._id)).toBeNull();
    write('Orders/Feed.yaml', text);
    await sync.reconcile();
    expect(await models.webSocketRequest.getById(socket._id)).not.toBeNull();
    expect((await models.webSocketPayload.getByParentId(socket._id))?.value).toBe('hello');
  });
});
