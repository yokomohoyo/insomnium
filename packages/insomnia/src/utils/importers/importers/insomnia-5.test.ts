import { describe, expect, it } from '@jest/globals';

import type { UNKNOWN } from '../entities';
import type { LeftOut } from '../left-out';
import { convert } from './insomnia-5';

describe("an MCP client's command", () => {
  const importCommand = async (url: string) => {
    const left: LeftOut[] = [];
    const resources = await convert(JSON.stringify({ type: 'mcpClient.insomnia/5.0', name: 'Files', mcpRequest: { url, transportType: 'stdio' } }), item => left.push(item));
    const { command, args } = resources?.find(({ _type }) => _type as string === 'mcp_request') as UNKNOWN;
    return { command, args, left: left.map(({ what }) => what) };
  };

  it.each([
    ['npx -y "a b" \'c $d\' {{ _.root }}/x', 'npx', '-y\na b\nc $d\n{{ _.root }}/x'],
    ['"C:\\Program Files\\s.exe" --cost "\\$5"', 'C:\\Program Files\\s.exe', '--cost\n$5'],
    ['run insomniumtag0x {{ _.a }}', 'run', 'insomniumtag0x\n{{ _.a }}'],
  ])('is split into its program and arguments: %s', async (line, command, args) => {
    expect(await importCommand(line)).toEqual({ command, args, left: [] });
  });

  it.each([
    'ls $HOME/', 'ls "$HOME/"', 'run $constructor', 'run ${', 'run "${"', 'C:\\Users\\me\\s.exe --a', 'run \ue0000\ue000 {{ _.a }}', 'run "a', 'run a | b', 'run ""',
  ])('is in one piece, and said to be, when that would change it: %s', async line => {
    expect(await importCommand(line)).toEqual({ command: line, args: '', left: ['MCP command'] });
  });
});
