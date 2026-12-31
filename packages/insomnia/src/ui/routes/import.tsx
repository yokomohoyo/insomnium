// Import
import fs from 'fs';
import type { ActionFunction } from 'react-router-dom';

import { cacheScan, fetchImportContentFromURI, leftOutOfWorkspace, scanResources, type ScanResult } from '../../common/import';
import type { WorkspaceScope } from '../../models/workspace';
import { guard } from '../../utils/guard';
import type { LeftOut } from '../../utils/importers/left-out';

export interface ScanForResourcesActionResult extends ScanResult {
  // what's left out besides when it's added to the workspace the form names
  notImportedInWorkspace?: LeftOut[];
}

// Windows tools often save with a byte order mark (Notepad and PowerShell 5.1
// write UTF-8 with a BOM, and PowerShell's `>` writes UTF-16LE). Decode those
// and drop the mark, as fetch's response.text() does for the uri branch, so
// JSON-based importers can parse the content.
const decodeFileContent = (buffer: Buffer) => {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.toString('utf16le', 2);
  }
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.toString('utf8', 3);
  }
  return buffer.toString('utf8');
};

const errorMessage = (err: unknown) => err instanceof Error ? err.message : String(err);

export const scanForResourcesAction: ActionFunction = async ({ request }): Promise<ScanForResourcesActionResult> => {
  const formData = await request.formData();

  const source = formData.get('importFrom');
  guard(typeof source === 'string', 'Source is required.');
  guard(['file', 'uri', 'clipboard'].includes(source), 'Unsupported import type');
  // (a scan that fails leaves nothing for the next step to import)
  cacheScan({});

  let content = '';
  if (source === 'uri') {
    const uri = formData.get('uri');
    if (typeof uri !== 'string' || uri === '') {
      return {
        errors: ['URI is required'],
      };
    }

    try {
      content = await fetchImportContentFromURI({
        uri,
      });
    } catch (err) {
      return {
        errors: [errorMessage(err)],
      };
    }
  } else if (source === 'file') {
    const filePath = formData.get('filePath');
    if (typeof filePath !== 'string' || filePath === '') {
      return {
        errors: ['File is required'],
      };
    }
    // filePath only comes from the file the user picked or dropped in the
    // Import modal (webUtils.getPathForFile), never from a deep link, so read
    // it directly. Going through fetchImportContentFromURI would hit its
    // file:// block, which exists for untrusted `uri` input.
    try {
      content = decodeFileContent(await fs.promises.readFile(filePath));
    } catch (err) {
      return {
        errors: [errorMessage(err)],
      };
    }
  } else {
    content = window.clipboard.readText();
  }

  if (!content) {
    return {
      errors: ['No content to import'],
    };
  }

  const result = await scanResources({ content });
  cacheScan(result);

  const workspaceId = formData.get('workspaceId');
  return typeof workspaceId === 'string' && workspaceId
    ? { ...result, notImportedInWorkspace: await leftOutOfWorkspace(result, workspaceId) }
    : result;
};

export interface ImportResourcesActionResult {
  errors?: string[];
  done: boolean;
  // where they went: the workspaces made, or the one added to
  projectId?: string;
  workspaces?: { _id: string; scope: WorkspaceScope }[];
}
