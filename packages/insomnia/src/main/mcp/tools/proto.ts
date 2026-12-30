import path from 'node:path';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { database } from '../../../common/database';
import { isNetworkPath } from '../../../common/network-path';
import * as models from '../../../models';
import { addDirectoryFromPath, addFileFromPath, setProtoValidator } from '../../../network/grpc/proto-loader';
import { loadMethods } from '../../ipc/grpc';
import { validateProto } from '../../proto-worker';
import { fail, json, notFound } from './util';

// addFileFromPath and addDirectoryFromPath validate through IPC in the renderer
setProtoValidator(validateProto);

// LLM-supplied path: require absolute + traversal-free (and .proto for single
// imports) so it can't be steered into reading an arbitrary file off disk, and
// on this computer, as Windows signs in to a share just to look at it.
function assertSafeProtoPath(rawPath: string, requireProtoExt: boolean): void {
  if (!rawPath || !path.isAbsolute(rawPath)) {
    throw new Error(`'${rawPath}' must be an absolute path.`);
  }
  if (isNetworkPath(rawPath)) {
    throw new Error(`'${rawPath}' is on a network share, which an MCP client can't import from: ask the user to import it in the app.`);
  }
  if (path.normalize(rawPath).split(path.sep).includes('..')) {
    throw new Error('path must not contain \'..\' traversal.');
  }
  if (requireProtoExt && !rawPath.toLowerCase().endsWith('.proto')) {
    throw new Error(`'${rawPath}' is not a .proto file.`);
  }
}

export function registerProtoTools(server: McpServer) {
  server.tool(
    'list_proto_files',
    'List proto files known to a workspace (uploaded individually or as part of a directory).',
    { workspaceId: z.string() },
    async ({ workspaceId }) => {
      const filtered = await database.findDescendants(workspaceId, [models.protoFile.type]);
      return json(filtered.map(p => ({ id: p._id, name: p.name, parentId: p.parentId })));
    },
  );

  server.tool(
    'get_proto_methods',
    'Load a proto file and return its services + methods (with auto-generated request body templates when available).',
    { protoFileId: z.string() },
    async ({ protoFileId }) => {
      try {
        const methods = await loadMethods(protoFileId);
        return json(methods.map(m => ({ fullPath: m.fullPath, type: m.type, example: m.example })));
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.tool(
    'import_proto_directory',
    'Recursively import all .proto files under directoryPath into a workspace. Mirrors the "Add Directory" button in the UI. Per-file parse errors are returned; partial imports still succeed for the files that parsed.',
    {
      workspaceId: z.string(),
      directoryPath: z.string().describe('Absolute path to the proto root directory on disk.'),
    },
    async ({ workspaceId, directoryPath }) => {
      const workspace = await models.workspace.getById(workspaceId);
      if (!workspace) {
        return notFound('workspace');
      }
      try {
        assertSafeProtoPath(directoryPath, false);
      } catch (err) {
        return fail((err as Error).message);
      }
      const result = await addDirectoryFromPath(directoryPath, workspace);
      const loaded = result.success ? result.loaded : [];
      return json({
        success: result.success,
        loadedCount: loaded.length,
        loaded: loaded.map(f => ({ id: f._id, name: f.name, parentId: f.parentId })),
        errors: result.errors,
      });
    },
  );

  server.tool(
    'import_proto_file',
    'Import a single .proto file into a workspace.',
    {
      workspaceId: z.string(),
      filePath: z.string(),
    },
    async ({ workspaceId, filePath }) => {
      const workspace = await models.workspace.getById(workspaceId);
      if (!workspace) {
        return notFound('workspace');
      }
      try {
        assertSafeProtoPath(filePath, true);
      } catch (err) {
        return fail((err as Error).message);
      }
      const result = await addFileFromPath(filePath, workspace);
      return json({
        success: result.success,
        loaded: result.success ? result.loaded.map(f => ({ id: f._id, name: f.name })) : [],
        errors: result.errors,
      });
    },
  );
}
