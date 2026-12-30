// Keeps a collection and a folder of readable files in step
// (sync/folder/layout.ts says which files): the app writes the files when the
// collection changes, and takes in what changes in the folder (an editor's
// edit, a new file, a deleted one, a git checkout), as the latest. Whatever
// was changed in the folder while the app was closed comes in when it opens.
// Only files that read as the collection's are taken: other YAML in the folder
// (a repository's own) is left alone, never overwritten, and its names are
// kept clear of; so are dot folders such as .git, and links.
//
// What it takes in is only what changed: a file whose text differs from what
// the sync last wrote or read there. A document goes when its file is
// deleted, never because a file couldn't be read: that file is left as it is
// until it reads again (a half-saved edit, a merge conflict). When the
// collection itself is deleted, or the folder is gone, the sync leaves the
// other as it is.
import { ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';

import { type ChangeBufferEvent, database as db } from '../common/database';
import { generateId } from '../common/misc';
import type { BaseModel } from '../models';
import * as models from '../models';
import type { WorkspaceMeta } from '../models/workspace-meta';
import { COLLECTION_FILE, collectionFiles, comparable, FOLDER_FILE, type FolderDocs, folderDocs, holdsDocs, idsIn, REQUEST_TYPES, type SyncDoc } from '../sync/folder/layout';
import { folderSchema, SCHEMA_DIR, SCHEMA_FILE } from '../sync/folder/schema';

const SCHEMA_TEXT = JSON.stringify(folderSchema, null, 2) + '\n';

const SYNCED_TYPES = new Set(['Workspace', 'Environment', 'RequestGroup', ...REQUEST_TYPES, 'ResponseExample']);
// what the sync holds for a file of its own it couldn't read: never the file's text
const UNREAD = '\u0000';
const SETTLE_MS = 300;
// how often to look for a folder that's gone
const LOOK_AGAIN_MS = 10_000;

const newId = (type: string) => generateId(models.getModel(type)?.prefix || 'doc');

interface FolderContents {
  files: Map<string, string>;
  // what isn't a plain file or folder (links, devices), lowercase: the
  // collection's files are named around them, and never written through them
  blocked: Set<string>;
  // the folders and files that couldn't be read: what's in them isn't known, so
  // none of it is taken as deleted, or written over
  unreadable: string[];
}

const isUnder = (rel: string, folders: string[]) => folders.some(folder => rel === folder || rel.startsWith(`${folder}/`));

async function readFolder(root: string): Promise<FolderContents> {
  const files = new Map<string, string>();
  const blocked = new Set<string>();
  const unreadable: string[] = [];
  const walk = async (dir: string, relative: string) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(err => {
      // one that's gone has nothing in it; any other (no permission, busy) may have
      if (relative && err?.code !== 'ENOENT') {
        unreadable.push(relative);
      }
      return [];
    });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.yaml')) {
          await fs.promises.readFile(path.join(dir, entry.name), 'utf8').then(content => files.set(rel, content), err => {
            // (locked, by an editor say; one that's gone since is just gone)
            if (err?.code !== 'ENOENT') {
              unreadable.push(rel);
            }
          });
        }
      } else {
        blocked.add(rel.toLowerCase());
      }
    }
  };
  await walk(root, '');
  return { files, blocked, unreadable };
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const isWithin = (root: string, target: string) => target === root || target.startsWith(root + path.sep);

export class FolderSync {
  // the files as they were when the two were last in step (written, or taken
  // in, by the sync), and the documents each held
  written = new Map<string, string>();
  held = new Map<string, string[]>();
  ids = new Set<string>();
  private recorded = '';
  // what couldn't be read or written, the last time it tried
  problems: string[] = [];
  private watcher?: fs.FSWatcher;
  private timer?: NodeJS.Timeout;
  private running: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(readonly workspaceId: string, readonly root: string) {}

  async docs(): Promise<SyncDoc[]> {
    const workspace = await models.workspace.getById(this.workspaceId);
    if (!workspace) {
      return [];
    }
    return (await db.withDescendants(workspace)).filter(doc => SYNCED_TYPES.has(doc.type)) as SyncDoc[];
  }

  // the files' documents. The base environment is the collection's own, whatever its file says.
  private async parse(files: Map<string, string>, resolveId?: Parameters<typeof folderDocs>[2]) {
    const base = await models.environment.getByParentId(this.workspaceId);
    return folderDocs(files, newId, resolveId, base?._id);
  }

  // Would starting take in files that are there already? (Another collection's
  // are refused by start() instead.)
  async wouldTakeIn() {
    const { files, unreadable } = await readFolder(this.root);
    const workspace = files.has(COLLECTION_FILE) && (await this.parse(files)).docs.find(doc => doc.type === 'Workspace');
    if (workspace && workspace._id !== this.workspaceId) {
      return false;
    }
    return holdsDocs(files) || unreadable.some(rel => rel.endsWith('.yaml'));
  }

  async start() {
    await fs.promises.mkdir(this.root, { recursive: true });
    const { files, unreadable } = await readFolder(this.root);
    if (files.has(COLLECTION_FILE)) {
      const parsed = await this.parse(files);
      const workspace = parsed.docs.find(doc => doc.type === 'Workspace');
      if (workspace && workspace._id !== this.workspaceId) {
        throw new Error(`This folder has another collection, "${workspace.name}". Choose an empty folder, or this collection's own.`);
      }
      const meta = await models.workspaceMeta.getOrCreateByParentId(this.workspaceId);
      // all of it is new to this run: what changed while the app was closed comes in
      const taken = await this.takeIn(files, new Set(files.keys()), new Set(), parsed);
      // and what was deleted then, of what the folder held before; unless a
      // file or a folder couldn't be read, when what it held isn't known
      if (taken && !parsed.failed.size && !unreadable.length) {
        await this.removeMissing(new Set(meta.folderSyncIds || []), parsed, files);
      }
      // the collection's files it couldn't read (and those in a folder whose
      // own file it couldn't): the sync's, left alone until they read
      // and any other that names one of its documents (a request in a folder without its own file, say)
      const ours = new Set((await this.docs()).map(doc => doc._id));
      const folders = [...files.keys()].filter(rel => rel.endsWith(`/${FOLDER_FILE}`)).map(rel => rel.slice(0, rel.lastIndexOf('/')));
      for (const rel of files.keys()) {
        const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        if (!this.written.has(rel) && (parsed.failed.has(rel) || folders.some(folder => dir === folder || dir.startsWith(`${folder}/`)) || idsIn(files.get(rel)!).some(id => ours.has(id)))) {
          this.written.set(rel, UNREAD);
        }
      }
    }
    await this.writeOut();
    this.watch();
    if ([...this.written.values()].includes(UNREAD)) {
      this.schedule();
    }
  }

  private watch() {
    const watcher = fs.watch(this.root, { recursive: true }, (_event, file) => {
      if (file && String(file).split(/[\\/]/).some(part => part.startsWith('.'))) {
        return;
      }
      this.schedule();
    });
    // the folder was removed, or its drive unplugged: watched again once it's back
    watcher.on('error', () => {
      watcher.close();
      this.watcher = undefined;
      this.schedule();
    });
    this.watcher = watcher;
  }

  stop() {
    this.stopped = true;
    this.watcher?.close();
    clearTimeout(this.timer);
  }

  // after a change in the folder or the app has settled
  schedule(wait = SETTLE_MS) {
    clearTimeout(this.timer);
    if (this.stopped) {
      return;
    }
    this.timer = setTimeout(() => {
      this.running = this.running.then(() => this.reconcile()).catch(err => this.problem(messageOf(err)));
    }, wait);
  }

  isOurs(doc: BaseModel) {
    return SYNCED_TYPES.has(doc.type) && (doc._id === this.workspaceId || this.ids.has(doc._id) || (doc.parentId !== null && (doc.parentId === this.workspaceId || this.ids.has(doc.parentId))));
  }

  async reconcile() {
    this.problems = [];
    // the collection was deleted in the app: its files stay
    if (!await models.workspace.getById(this.workspaceId)) {
      this.stop();
      return;
    }
    // the folder was moved, or its drive unplugged: nothing in it was deleted,
    // and it isn't made again. The sync carries on once it's back.
    if (!await fs.promises.stat(this.root).catch(() => null)) {
      this.problem(`${this.root} isn't there`);
      this.watcher?.close();
      this.watcher = undefined;
      this.schedule(LOOK_AGAIN_MS);
      return;
    }
    if (!this.watcher && !this.stopped) {
      this.watch();
    }
    const { files, unreadable } = await readFolder(this.root);
    const changed = new Set([...files.keys()].filter(rel => files.get(rel) !== this.written.get(rel)));
    const deleted = new Set([...this.written.keys()].filter(rel => !files.has(rel) && !isUnder(rel, unreadable)));
    if (changed.size || deleted.size) {
      await this.takeIn(files, changed, deleted);
    }
    await this.writeOut();
  }

  private problem(text: string) {
    this.problems.push(text);
    console.warn('[folder-sync]', text);
  }

  // is the id already some other collection's, or another kind of document's?
  private async takenElsewhere(id: string) {
    for (const type of SYNCED_TYPES) {
      if (await db.get(type, id)) {
        return true;
      }
    }
    return false;
  }

  // The changed files into the collection, and the documents of the deleted
  // ones out of it. Returns whether the folder is this collection's.
  async takeIn(files: Map<string, string>, changed: Set<string>, deleted: Set<string>, given?: FolderDocs) {
    this.problems = [];
    const parsed = given || await this.parse(files);
    parsed.problems.forEach(problem => this.problem(problem));
    const workspace = parsed.docs.find(doc => doc.type === 'Workspace');
    if (!workspace) {
      return false;
    }
    if (workspace._id !== this.workspaceId) {
      this.problem(`${COLLECTION_FILE} is another collection's now, so nothing in the folder is taken in`);
      return false;
    }
    const current = new Map((await this.docs()).map(doc => [doc._id, doc]));

    // A file that's a copy of another (the same _id), or holds another
    // collection's or another kind's _id, is a new document; the one of
    // several that the sync wrote (or else the first) keeps the _id.
    const key = (id: string, rel: string) => `${rel}\u0000${id}`;
    const original = new Map<string, number>();
    parsed.docs.forEach((doc, index) => {
      const previous = original.get(doc._id);
      const heldHere = (index: number) => (this.held.get(parsed.paths[index]) || []).includes(doc._id);
      if (previous === undefined || (heldHere(index) && !heldHere(previous))) {
        original.set(doc._id, index);
      }
    });
    const anew = new Map<string, string>();
    for (const [index, doc] of parsed.docs.entries()) {
      if (doc.type === 'Workspace') {
        continue;
      }
      const prefix = models.getModel(doc.type)?.prefix;
      const existing = current.get(doc._id);
      if (original.get(doc._id) !== index
        || (prefix && !doc._id.startsWith(`${prefix}_`))
        || (existing && existing.type !== doc.type)
        || (!existing && changed.has(parsed.paths[index]) && await this.takenElsewhere(doc._id))) {
        anew.set(key(doc._id, parsed.paths[index]), newId(doc.type));
      }
    }
    const resolved = anew.size ? await this.parse(files, (id, _type, rel) => anew.get(key(id, rel))) : parsed;

    const taken = new Map<string, string[]>();
    for (const [index, doc] of resolved.docs.entries()) {
      const rel = resolved.paths[index];
      if (!changed.has(rel)) {
        continue;
      }
      if (doc.type === 'Workspace') {
        const existing = current.get(this.workspaceId);
        const accessRefusalText = typeof doc.accessRefusalText === 'string' ? doc.accessRefusalText : undefined;
        if (existing && (existing.name !== doc.name || existing.description !== doc.description || (existing.accessRefusalText ?? undefined) !== accessRefusalText)) {
          // (undefined takes it out)
          const renamed: SyncDoc = { ...existing, name: doc.name, description: doc.description ?? '', accessRefusalText };
          await db.update(renamed as BaseModel, true);
        }
        // (taken in, so that undoing the edit is one as well)
        taken.set(rel, [doc._id]);
        continue;
      }
      taken.set(rel, [...(taken.get(rel) || []), doc._id]);
      const existing = current.get(doc._id);
      if (!existing) {
        await db.upsert(doc as BaseModel, true);
        continue;
      }
      // The file has all of a document but these: what else it lacks was taken
      // out of it, and is the model's default again
      const { _id, type, parentId, name, created, metaSortKey } = existing;
      const merged = await models.initModel(type, { _id, type, parentId, name, created, metaSortKey }, doc) as SyncDoc;
      if (comparable(merged) !== comparable(existing) || existing.parentId !== doc.parentId) {
        await db.upsert(merged as BaseModel, true);
      }
    }
    // an example taken out of its request's file
    const listed = new Set(resolved.docs.map(doc => doc._id));
    for (const rel of taken.keys()) {
      for (const id of this.held.get(rel) || []) {
        const example = current.get(id);
        if (example?.type === models.responseExample.type && !listed.has(id)) {
          await db.remove(example as BaseModel, [...SYNCED_TYPES]);
        }
      }
    }
    // the files taken in are the sync's now: written over, or renamed, to their documents' own
    for (const [rel, ids] of taken) {
      this.written.set(rel, files.get(rel)!);
      this.held.set(rel, ids);
    }

    // only a deleted file's documents go, and not if they moved to another
    // file; nor a folder whose requests' files are still there (its own is written again)
    const inFolder = new Set(resolved.docs.map(doc => doc._id));
    for (const rel of deleted) {
      const dir = rel.endsWith(`/${FOLDER_FILE}`) ? rel.slice(0, -FOLDER_FILE.length) : null;
      if (dir && [...files.keys()].some(other => other.startsWith(dir) && this.held.get(other)?.length)) {
        this.written.delete(rel);
        continue;
      }
      for (const id of this.held.get(rel) || []) {
        const doc = current.get(id);
        if (doc && !inFolder.has(id) && this.isRemovable(doc)) {
          const stillThere = await db.get(doc.type, doc._id);
          if (stillThere) {
            await db.remove(stillThere, [...SYNCED_TYPES]);
          }
        }
      }
      this.held.delete(rel);
      this.written.delete(rel);
    }
    return true;
  }

  private isRemovable(doc: SyncDoc) {
    const isBaseEnvironment = doc.type === 'Environment' && doc.parentId === this.workspaceId;
    return doc.type !== 'Workspace' && !isBaseEnvironment && !doc.isPrivate;
  }

  // at the start: what the folder held before and doesn't now
  private async removeMissing(known: Set<string>, parsed: FolderDocs, files: Map<string, string>) {
    // (a file that's there but isn't taken in still has its document, and the folders it's in)
    const inFolder = new Set([...parsed.docs.map(doc => doc._id), ...[...files.values()].flatMap(idsIn)]);
    const parents = new Map((await this.docs()).map(doc => [doc._id, doc.parentId]));
    for (const id of [...inFolder]) {
      for (let parent = parents.get(id); parent && !inFolder.has(parent); parent = parents.get(parent)) {
        inFolder.add(parent);
      }
    }
    for (const doc of await this.docs()) {
      if (known.has(doc._id) && !inFolder.has(doc._id) && this.isRemovable(doc)) {
        const stillThere = await db.get(doc.type, doc._id);
        if (stillThere) {
          await db.remove(stillThere, [...SYNCED_TYPES]);
        }
      }
    }
  }

  // a path in the folder to write or remove, if it stays inside the folder
  private async inside(rel: string) {
    const file = path.join(this.root, ...rel.split('/'));
    const root = await fs.promises.realpath(this.root);
    // the nearest folder that's there already decides where it lands (a link
    // that leads nowhere is there too, and has no real path, so it's refused)
    let dir = path.dirname(file);
    while (!(await fs.promises.lstat(dir).catch(() => null))) {
      dir = path.dirname(dir);
    }
    if (!isWithin(root, await fs.promises.realpath(dir))) {
      throw new Error(`${rel} would be outside the folder`);
    }
    if ((await fs.promises.lstat(file).catch(() => null))?.isSymbolicLink()) {
      throw new Error(`${rel} is a link`);
    }
    return file;
  }

  // the collection out to its files, writing only what changed, and removing
  // the files of what's gone
  async writeOut() {
    const docs = await this.docs();
    if (!docs.length) {
      return;
    }
    const { files: onDisk, blocked, unreadable } = await readFolder(this.root);
    // what's in the folder and isn't the sync's: never written over
    const reserved = new Set([...blocked, ...unreadable.filter(rel => rel.endsWith('.yaml') && !this.written.has(rel)).map(rel => rel.toLowerCase()), ...[...onDisk.keys()].filter(rel => !this.written.has(rel)).map(rel => rel.toLowerCase())]);
    const files = collectionFiles(docs, reserved);
    // a file of the sync's that changed and wasn't taken in (it doesn't read,
    // or its folder's file doesn't) is an edit in progress: left as it is
    const pending = (rel: string) => this.written.has(rel) && onDisk.has(rel) && onDisk.get(rel) !== this.written.get(rel);

    // the schema the files name, kept up to date (a dot folder, so never read as the collection's)
    const schemaRel = `${SCHEMA_DIR}/${SCHEMA_FILE}`;
    try {
      const schemaPath = await this.inside(schemaRel);
      if ((await fs.promises.readFile(schemaPath, 'utf8').catch(() => null)) !== SCHEMA_TEXT) {
        await fs.promises.mkdir(path.dirname(schemaPath), { recursive: true });
        await fs.promises.writeFile(schemaPath, SCHEMA_TEXT);
      }
    } catch (err) {
      this.problem(`${schemaRel}: ${err instanceof Error ? err.message : err}`);
    }

    unreadable.forEach(folder => this.problem(`${folder}: it can't be read`));

    const written = new Map<string, string>();
    for (const [rel, content] of files) {
      if (isUnder(rel, unreadable)) {
        continue;
      }
      if (pending(rel)) {
        written.set(rel, this.written.get(rel)!);
        continue;
      }
      try {
        if (onDisk.get(rel) !== content) {
          const file = await this.inside(rel);
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          await fs.promises.writeFile(file, content);
        }
        written.set(rel, content);
      } catch (err) {
        this.problem(`${rel}: ${err instanceof Error ? err.message : err}`);
        // still as the sync left it: forgotten, it'd come in as a change made
        // in the folder, over the app's own
        const previous = this.written.get(rel);
        if (previous !== undefined) {
          written.set(rel, previous);
        }
      }
    }
    for (const [rel, content] of this.written) {
      if (isUnder(rel, unreadable)) {
        written.set(rel, content);
        continue;
      }
      if (files.has(rel) || !onDisk.has(rel)) {
        continue;
      }
      if (pending(rel)) {
        written.set(rel, this.written.get(rel)!);
        continue;
      }
      try {
        const file = await this.inside(rel);
        await fs.promises.rm(file, { force: true });
        // and the folder it was in, once empty
        for (let dir = path.dirname(file); isWithin(this.root, dir) && dir !== this.root; dir = path.dirname(dir)) {
          if ((await fs.promises.readdir(dir).catch(() => ['?'])).length) {
            break;
          }
          await fs.promises.rmdir(dir).catch(() => undefined);
        }
      } catch (err) {
        this.problem(`${rel}: ${err instanceof Error ? err.message : err}`);
        written.set(rel, this.written.get(rel)!);
      }
    }
    this.written = written;

    // what each file holds, and all the ids the folder has, as written
    const parsed = folderDocs(files, newId);
    this.held = new Map();
    parsed.docs.forEach((doc, index) => this.held.set(parsed.paths[index], [...(this.held.get(parsed.paths[index]) || []), doc._id]));
    this.ids = new Set(parsed.docs.map(doc => doc._id));
    // what's kept for the next start is what the folder does have: a document
    // whose file wasn't written isn't one deleted from it
    const inFolder = parsed.docs.filter((_doc, index) => written.has(parsed.paths[index])).map(doc => doc._id).sort();
    if (inFolder.join() !== this.recorded) {
      this.recorded = inFolder.join();
      const meta = await models.workspaceMeta.getOrCreateByParentId(this.workspaceId);
      await models.workspaceMeta.update(meta, { folderSyncIds: inFolder });
    }
  }
}

export interface FolderSyncStatus {
  folder: string;
  // false when it was synced before, and couldn't be when the app opened
  synced: boolean;
  // what isn't in step, and why
  problems: string[];
}

const syncs = new Map<string, FolderSync>();
// the collections whose sync couldn't be taken up when the app opened
const notRestored = new Map<string, FolderSyncStatus>();
let listening = false;

const listen = () => {
  if (listening) {
    return;
  }
  listening = true;
  db.onChange((changes: ChangeBufferEvent[]) => {
    for (const [workspaceId, sync] of syncs) {
      // deleted in the app (or with its project): the folder keeps its files
      if (changes.some(([event, doc]) => event === 'remove' && doc._id === workspaceId)) {
        sync.stop();
        syncs.delete(workspaceId);
        continue;
      }
      if (changes.some(([, doc]) => sync.isOurs(doc))) {
        sync.schedule();
      }
    }
  });
};

// Null, with nothing changed, when the folder already has files that would come
// into the collection and the user hasn't said yes to that (confirmed)
export async function startFolderSync({ workspaceId, folder, confirmed }: { workspaceId: string; folder: string; confirmed?: boolean }): Promise<FolderSyncStatus | null> {
  const sync = new FolderSync(workspaceId, path.resolve(folder));
  if (confirmed !== true && await sync.wouldTakeIn()) {
    return null;
  }
  await stopFolderSync({ workspaceId, forget: false });
  await sync.start();
  syncs.set(workspaceId, sync);
  notRestored.delete(workspaceId);
  listen();
  const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
  if (meta.syncFolderPath !== sync.root) {
    await models.workspaceMeta.update(meta, { syncFolderPath: sync.root });
  }
  return folderSyncStatus({ workspaceId });
}

export async function stopFolderSync({ workspaceId, forget = true }: { workspaceId: string; forget?: boolean }) {
  syncs.get(workspaceId)?.stop();
  syncs.delete(workspaceId);
  if (forget) {
    notRestored.delete(workspaceId);
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
    await models.workspaceMeta.update(meta, { syncFolderPath: '', folderSyncIds: [] });
  }
}

export function folderSyncStatus({ workspaceId }: { workspaceId: string }): FolderSyncStatus | null {
  const sync = syncs.get(workspaceId);
  return sync ? { folder: sync.root, synced: true, problems: [...new Set(sync.problems)] } : notRestored.get(workspaceId) || null;
}

// the folders collections were synced to when the app last closed
export async function restoreFolderSyncs() {
  const metas = await db.find<WorkspaceMeta>(models.workspaceMeta.type);
  for (const meta of metas.filter(meta => meta.syncFolderPath && meta.parentId)) {
    const workspaceId = meta.parentId as string;
    const folder = meta.syncFolderPath;
    if (!await models.workspace.getById(workspaceId)) {
      console.warn(`[folder-sync] The collection synced to ${folder} isn't there: not synced`);
      continue;
    }
    try {
      // (a folder that's gone isn't made again)
      if (!await fs.promises.stat(folder).catch(() => null)) {
        throw new Error(`${folder} isn't there`);
      }
      await startFolderSync({ workspaceId, folder, confirmed: true });
    } catch (err) {
      console.error(`[folder-sync] Couldn't sync ${workspaceId} to ${folder}:`, err);
      notRestored.set(workspaceId, { folder, synced: false, problems: [messageOf(err)] });
    }
  }
}

export interface FolderSyncBridgeAPI {
  start: (options: { workspaceId: string; folder: string; confirmed?: boolean }) => Promise<FolderSyncStatus | null>;
  stop: (options: { workspaceId: string }) => Promise<void>;
  status: (options: { workspaceId: string }) => Promise<FolderSyncStatus | null>;
}

export function registerFolderSyncHandlers() {
  ipcMain.handle('folderSync.start', (_, options: { workspaceId: string; folder: string; confirmed?: boolean }) => startFolderSync(options));
  ipcMain.handle('folderSync.stop', (_, options: { workspaceId: string }) => stopFolderSync(options));
  ipcMain.handle('folderSync.status', (_, options: { workspaceId: string }) => folderSyncStatus(options));
}
