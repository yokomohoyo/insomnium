import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';

import { globalBeforeEach } from '../../../../__jest__/before-each';
import * as models from '../../../../models';
import { registerProtoTools } from '../proto';

type Tool = (args: Record<string, string>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
const tools: Record<string, Tool> = {};
registerProtoTools({ tool: (name: string, _description: string, _schema: unknown, run: Tool) => {
  tools[name] = run;
} } as any);

describe('importing protos for an MCP client', () => {
  beforeEach(globalBeforeEach);

  it.each(['\\\\host\\share\\a.proto', '//host/share/a.proto', '\\\\?\\UNC\\host\\share\\a.proto'])('refuses %s without looking at it', async path => {
    const workspace = await models.workspace.create();
    // (refused here too, so a failing test reaches no other computer)
    const lookups = [
      jest.spyOn(fs.promises, 'readdir').mockRejectedValue(new Error('looked')),
      jest.spyOn(fs.promises, 'readFile').mockRejectedValue(new Error('looked')),
    ];
    const statSync = jest.spyOn(fs, 'statSync');
    try {
      for (const result of [
        await tools.import_proto_directory({ workspaceId: workspace._id, directoryPath: path }),
        await tools.import_proto_file({ workspaceId: workspace._id, filePath: path }),
      ]) {
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(process.platform === 'win32' || path.startsWith('/') ? /network share/ : /absolute path/);
      }
      lookups.forEach(lookup => expect(lookup).not.toHaveBeenCalled());
      expect(statSync).not.toHaveBeenCalled();
    } finally {
      [...lookups, statSync].forEach(spy => spy.mockRestore());
    }
  });
});
