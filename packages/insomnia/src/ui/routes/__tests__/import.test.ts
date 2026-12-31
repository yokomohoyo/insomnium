import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { scanResources } from '../../../common/import';
import * as models from '../../../models';
import { DEFAULT_PROJECT_ID } from '../../../models/project';
import { type ImportResourcesActionResult, scanForResourcesAction, type ScanForResourcesActionResult } from '../import';
import { importResourcesAction } from '../importResourcesAction';

const scan = (fields: Record<string, string>) => {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value);
  }
  const request = { formData: async () => formData } as unknown as Request;
  return scanForResourcesAction({ request, params: {}, context: undefined } as unknown as Parameters<typeof scanForResourcesAction>[0]) as Promise<ScanForResourcesActionResult>;
};

describe('scanForResourcesAction() importFrom=file', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnium-import-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    'collection.sh',
    'my collection.sh',
    'a#b.sh',
    '100%25 done.sh',
    'colección-ü-日本.sh',
  ])('reads a picked file named %p', async name => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, 'curl https://example.com/users');

    const result = await scan({ importFrom: 'file', filePath });

    expect(result.errors).toEqual([]);
    expect(result.type?.id).toBe('curl');
    expect(result.requests?.[0]).toMatchObject({ url: 'https://example.com/users' });
  });

  it('passes a Windows path to the file system unchanged', async () => {
    const filePath = 'C:\\Users\\Jane Doe\\Downloads\\a#b 100%.json';
    const readFile = jest.spyOn(fs.promises, 'readFile')
      .mockResolvedValue(Buffer.from('curl https://example.com') as never);

    const result = await scan({ importFrom: 'file', filePath });

    expect(readFile).toHaveBeenCalledWith(filePath);
    expect(result.errors).toEqual([]);
  });

  const har = JSON.stringify({
    log: { entries: [{ request: { method: 'GET', url: 'https://example.com/users' } }] },
  });

  it.each([
    ['no byte order mark', Buffer.from(har, 'utf8')],
    ['a UTF-8 byte order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(har, 'utf8')])],
    ['UTF-16LE with a byte order mark', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(har, 'utf16le')])],
  ])('reads a JSON file with %s', async (_, bytes) => {
    const filePath = path.join(dir, 'export.har');
    fs.writeFileSync(filePath, bytes);

    const result = await scan({ importFrom: 'file', filePath });

    expect(result.errors).toEqual([]);
    expect(result.type?.id).toBe('har');
    expect(result.requests?.[0]).toMatchObject({ url: 'https://example.com/users' });
  });

  it('returns a read error instead of throwing', async () => {
    const result = await scan({ importFrom: 'file', filePath: path.join(dir, 'missing.json') });

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/ENOENT/);
  });
});

describe('scanForResourcesAction() importFrom=uri', () => {
  it('still refuses file:// URIs, as supplied by insomnia://app/import deep links', async () => {
    const result = await scan({ importFrom: 'uri', uri: 'file:///etc/passwd' });

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/Unsupported import URI scheme/);
    expect(result.requests).toBeUndefined();
  });
});

describe("the import dialog's two steps", () => {
  const importScanned = (fields: Record<string, string>) => {
    const formData = new FormData();
    Object.entries({ organizationId: 'org', projectId: DEFAULT_PROJECT_ID, ...fields }).forEach(([key, value]) => formData.append(key, value));
    return importResourcesAction({ request: { formData: async () => formData }, params: {}, context: undefined } as any) as Promise<ImportResourcesActionResult>;
  };
  const scanText = (content: string, fields: Record<string, string> = {}) => {
    window.clipboard = { readText: () => content } as any;
    return scan({ importFrom: 'clipboard', ...fields });
  };
  const spec = 'openapi: 3.0.0\ninfo: { title: Pets, version: 1.0.0 }\npaths: { /pets: { get: { summary: List pets } } }\n';

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.create({ _id: DEFAULT_PROJECT_ID, name: 'Default' });
  });

  it('say where a new import went', async () => {
    const scanned = await scanText(spec);
    expect(scanned.notImported).toEqual([]);
    expect(scanned).not.toHaveProperty('notImportedInWorkspace');
    // (an import from elsewhere in between, such as a plugin's)
    await scanResources({ content: 'curl https://example.com' });
    const result = await importScanned({});
    const [created] = await models.workspace.findByParentId(DEFAULT_PROJECT_ID);
    expect(result).toEqual({ done: true, projectId: DEFAULT_PROJECT_ID, workspaces: [{ _id: created._id, scope: 'design' }] });
  });

  it('say what a workspace would not get, and that it was added to', async () => {
    const { _id: workspaceId } = await models.workspace.create({ name: 'Mine', parentId: DEFAULT_PROJECT_ID, scope: 'collection' });
    const scanned = await scanText(spec, { workspaceId });
    expect(scanned.notImportedInWorkspace).toEqual([expect.objectContaining({ what: 'API spec' })]);
    expect(await importScanned({ workspaceId })).toEqual({ done: true, projectId: DEFAULT_PROJECT_ID, workspaces: [{ _id: workspaceId, scope: 'collection' }] });
    expect((await models.request.findByParentId(workspaceId)).map(({ name }) => name)).toEqual(['List pets']);
  });

  it('return what went wrong with the import, for the dialog to show', async () => {
    await scanText(spec);
    expect(await importScanned({ workspaceId: 'wrk_gone' })).toEqual({ done: false, errors: [expect.stringContaining('wrk_gone')] });
  });

  it("don't import an earlier scan after one that failed", async () => {
    await scanText(spec);
    expect((await scanText('nothing of the kind')).errors).toHaveLength(1);
    expect(await importScanned({})).toEqual({ done: false, errors: ['No resources to import'] });
  });
});
