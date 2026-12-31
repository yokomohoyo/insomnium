import YAML from 'yaml';

import type { Converter, ImportRequest, UNKNOWN } from '../entities';
import { reporter, type ReportLeftOut } from '../left-out';
import { scriptAsText, withInheritedScripts } from '../scripts';
import type { Insomnia3Data } from './insomnia-3';

export const id = 'insomnia-4';
export const name = 'Insomnium v4';
export const description = 'Insomnium export format 4';

export interface Insomnia4Data extends Omit<Insomnia3Data, '__export_format'> {
  __export_format: 4;
}

const hasScripts = (resource: ImportRequest) => !!(resource.preRequestScript?.trim() || resource.afterResponseScript?.trim());

// Insomnia's folders have scripts too (9.3+), which run before those of each
// request under them. Insomnium's folders don't, so they're copied into the
// requests', and kept as text in the folder's description.
const withFolderScripts = (resources: ImportRequest[]) => {
  if (!resources.some(resource => resource._type === 'request_group' && hasScripts(resource))) {
    return resources;
  }
  const byId = new Map(resources.map(resource => [resource._id, resource]));
  const foldersAbove = (resource: ImportRequest) => {
    const folders: ImportRequest[] = [];
    for (let parent = byId.get(resource.parentId || undefined); parent?._type === 'request_group' && !folders.includes(parent); parent = byId.get(parent.parentId || undefined)) {
      folders.unshift(parent);
    }
    return folders;
  };
  return resources.map(resource => {
    if (resource._type === 'request_group' && hasScripts(resource)) {
      const note = 'copied into each request under this folder, which runs it';
      const blocks = ([['pre-request script', resource.preRequestScript], ['after-response script', resource.afterResponseScript]] as const)
        .flatMap(([title, code]) => code?.trim() ? [scriptAsText(`Insomnia ${title}`, note, code.trim())] : []);
      return { ...resource, description: [resource.description, ...blocks].filter(Boolean).join('\n\n') };
    }
    const folders = resource._type === 'request' ? foldersAbove(resource).filter(hasScripts) : [];
    if (!folders.length) {
      return resource;
    }
    const inherited = (code: (folder: ImportRequest) => string | undefined) =>
      folders.map(folder => ({ from: `Insomnia folder "${folder.name || ''}"`, code: code(folder) || '' }));
    const preRequestScript = withInheritedScripts(inherited(folder => folder.preRequestScript), resource.preRequestScript);
    const afterResponseScript = withInheritedScripts(inherited(folder => folder.afterResponseScript), resource.afterResponseScript);
    return {
      ...resource,
      ...(preRequestScript.trim() ? { preRequestScript } : {}),
      ...(afterResponseScript.trim() ? { afterResponseScript } : {}),
    };
  });
};

// Insomnia's folders have auth and headers for the requests under them too
const leaveOutFolderSettings = (resources: UNKNOWN[], report?: ReportLeftOut) => {
  const leaveOut = reporter(report);
  for (const folder of resources) {
    if (folder._type !== 'request_group') {
      continue;
    }
    const { type, disabled } = folder.authentication || {};
    if (type && type !== 'none' && !disabled) {
      leaveOut('Auth', folder.name, "Insomnium's folders have none: set it on the requests under it");
    }
    if (Array.isArray(folder.headers) && folder.headers.some((header: { name?: string; disabled?: boolean } | null) => header?.name && !header.disabled)) {
      leaveOut('Folder header', folder.name, "Insomnium's folders have none: add them to the requests under it");
    }
  }
};

export const convert: Converter = (rawData, report) => {
  let data;

  // Not this format, without parsing it: every import tries the importers in
  // turn, and parsing a large file of another kind (a spec) took a while
  if (!rawData.includes('__export_format')) {
    return null;
  }
  try {
    data = YAML.parse(rawData);
  } catch (error) {
    return null;
  }

  if (data.__export_format !== 4) {
    // Bail early if it's not the legacy format
    return null;
  } // This is the target export format so nothing needs to change

  if (!Array.isArray(data.resources)) {
    return data.resources;
  }
  const resources = data.resources.filter((resource: unknown) => !!resource && typeof resource === 'object');
  leaveOutFolderSettings(resources, report);
  return withFolderScripts(resources);
};
