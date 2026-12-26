import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { database as db } from '../../common/database';
import type { BaseModel } from '../../models';
import * as models from '../../models';
import { isProtoDirectory, type ProtoDirectory } from '../../models/proto-directory';
import { isProtoFile, type ProtoFile } from '../../models/proto-file';
import { isWorkspace } from '../../models/workspace';

interface WriteResult {
  filePath: string;
  dirs: string[];
}

// Reject symlinks at the predictable tmp path (local-attacker pre-create).
const ensureGrpcRootDir = (): string => {
  const rootDir = path.join(os.tmpdir(), 'insomnia-grpc');
  try {
    fs.mkdirSync(rootDir, { mode: 0o700, recursive: true });
  } catch (err: any) {
    if (err.code !== 'EEXIST') {
      throw err;
    }
  }
  const st = fs.lstatSync(rootDir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`insomnia-grpc tmp path is not a regular directory: ${rootDir}`);
  }
  return rootDir;
};

// A ProtoDirectory / ProtoFile `name` becomes a path segment on disk via
// path.join. A malicious value (`../../etc/passwd`, absolute path, embedded
// slash) lets an attacker who can populate the model - e.g. by getting the
// user to import a crafted workspace JSON - write arbitrary content anywhere
// the user can write. Require each name to be a single filesystem-safe
// component.
export const assertSafeNameSegment = (name: string, kind: 'proto file' | 'proto directory'): void => {
  if (typeof name !== 'string'
    || name.length === 0
    || name === '.'
    || name === '..'
    || name.includes('/')
    || name.includes('\\')
    || name.includes('\0')
    || path.isAbsolute(name)
    || path.basename(name) !== name) {
    throw new Error(`Invalid ${kind} name: ${JSON.stringify(name)}`);
  }
};

// Defense in depth: even after segment validation, confirm path.join did not
// produce a result outside the intended parent. Throws on any escape.
export const assertWithinRoot = (parent: string, child: string): void => {
  const rel = path.relative(parent, child);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path escapes parent directory: ${JSON.stringify(child)}`);
  }
};

// The temp name for a proto file or root directory: its id and when it was
// modified, which both come from the document, so an imported or synced one
// can say anything. Only a safe id and a number make it into the path.
const tempName = (doc: ProtoFile | ProtoDirectory, kind: 'proto file' | 'proto directory') => {
  assertSafeNameSegment(doc._id, kind);
  if (typeof doc.modified !== 'number' || !Number.isFinite(doc.modified)) {
    throw new Error(`Invalid ${kind} modified time: ${JSON.stringify(doc.modified)}`);
  }
  return `${doc._id}.${doc.modified}`;
};

// Write to a unique temp name, then rename into place, so a file that exists
// at fullPath always has its full content. Concurrent callers skip files that
// already exist and read them synchronously right away; a plain writeFile
// creates the file empty before the content lands. The file is created
// exclusively and readable by its owner only, as os.tmpdir() can be shared.
const writeFileAtomic = async (fullPath: string, content: string): Promise<void> => {
  const tmpPath = `${fullPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.promises.writeFile(tmpPath, content, { flag: 'wx', mode: 0o600 });
    await fs.promises.rename(tmpPath, fullPath);
  } catch (err: any) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
    // Windows can refuse to replace a file that is open or that another caller
    // just renamed into place; that is fine if it already has this content.
    const current = await fs.promises.readFile(fullPath, 'utf8').catch(() => null);
    if (['EPERM', 'EACCES', 'EEXIST'].includes(err?.code) && current === content) {
      return;
    }
    throw err;
  }
};

// Whether the file there has this content. The folder's name says when the root
// directory was last modified, which a file changed by a pull, an import or a
// team's sync doesn't change. (One that can't be read is left as it is)
const isWritten = async (fullPath: string, content: string) => {
  const current = await fs.promises.readFile(fullPath, 'utf8').catch(() => null);
  return current === null || current === content;
};

const recursiveWriteProtoDirectory = async (
  dir: ProtoDirectory,
  descendants: BaseModel[],
  currentDirPath: string,
  forceWrite: boolean,
): Promise<string[]> => {
  // Increment folder path
  assertSafeNameSegment(dir.name, 'proto directory');
  const dirPath = path.join(currentDirPath, dir.name);
  assertWithinRoot(currentDirPath, dirPath);
  fs.mkdirSync(dirPath, { recursive: true });
  // Get and write proto files
  const files = descendants.filter(isProtoFile).filter(f => f.parentId === dir._id);
  await Promise.all(files.map(async protoFile => {
    assertSafeNameSegment(protoFile.name, 'proto file');
    const fullPath = path.join(dirPath, protoFile.name);
    assertWithinRoot(dirPath, fullPath);
    if (!forceWrite && fs.existsSync(fullPath) && await isWritten(fullPath, protoFile.protoText)) {
      return;
    }
    // Returned so callers wait for the write; loadMethods reads the tree right after.
    return writeFileAtomic(fullPath, protoFile.protoText);
  }));
  // Get and write subdirectories
  const createdDirs = await Promise.all(
    descendants.filter(f => isProtoDirectory(f) && f.parentId === dir._id).map(f => recursiveWriteProtoDirectory(f, descendants, dirPath, forceWrite)),
  );
  return [dirPath, ...createdDirs.flat()];
};

export const writeProtoFile = async (protoFile: ProtoFile, forceWrite = false): Promise<WriteResult> => {
  // Find all ancestors
  const ancestors = await db.withAncestors(protoFile, [
    models.protoDirectory.type,
    models.workspace.type,
  ]);
  const ancestorDirectories = ancestors.filter(isProtoDirectory);

  // Is this file part of a directory?
  if (ancestorDirectories.length) {
    // Write proto file tree from root directory
    // Find the root ancestor directory
    const rootAncestorProtoDirectory = ancestors.find(
      // @ts-expect-error -- TSCONVERSION ancestor workspace can be undefined
      c => isProtoDirectory(c) && c.parentId === ancestors.find(isWorkspace)._id,
    );
    if (!ancestors.find(isWorkspace) || !rootAncestorProtoDirectory) {
      // should never happen
      return {
        filePath: path.join(...ancestorDirectories
          .map(f => f.name)
          .reverse()
          .slice(1), protoFile.name),
        dirs: [],
      };
    }
    // Find all descendants of the root ancestor directory
    const descendants = await db.withDescendants(rootAncestorProtoDirectory);
    const rootDir = ensureGrpcRootDir();
    const treeRoot = path.join(rootDir, tempName(rootAncestorProtoDirectory, 'proto directory'));
    assertWithinRoot(rootDir, treeRoot);
    const treeRootDirs = await recursiveWriteProtoDirectory(
      rootAncestorProtoDirectory,
      descendants,
      treeRoot,
      forceWrite
    );
    return {
      filePath: path.join(...ancestorDirectories
        .map(f => f.name)
        .reverse()
        .slice(1), protoFile.name),
      dirs: treeRootDirs,
    };
  } else {
    // Write single file
    const rootDir = ensureGrpcRootDir();

    const filePath = `${tempName(protoFile, 'proto file')}.proto`;
    const result = {
      filePath,
      dirs: [rootDir],
    };
    // Check if file already exists
    const fullPath = path.join(rootDir, filePath);
    assertWithinRoot(rootDir, fullPath);
    if (!forceWrite && fs.existsSync(fullPath)) {
      return result;
    }
    // Write file
    await writeFileAtomic(fullPath, protoFile.protoText);
    return result;
  }
};
