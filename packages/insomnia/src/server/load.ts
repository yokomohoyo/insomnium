import fs from 'node:fs';

import { changeEnvironmentData } from '../common/environment-secrets';
import { scanResources } from '../common/import';
import { importResourcesToProject } from '../common/importResourcesToProject';
import * as models from '../models';
import { DEFAULT_PROJECT_ID } from '../models/project';
import type { Workspace } from '../models/workspace';
import type { LeftOut } from '../utils/importers/left-out';

// One line for each kind of thing left out, with the names of the first few
// (a file's own text, so without what would break the line)
export const leftOutLines = (notImported: LeftOut[]) => {
  const groups = new Map<string, LeftOut[]>();
  for (const item of notImported) {
    const key = JSON.stringify([item.what, item.why]);
    const items = groups.get(key) || [];
    items.push(item);
    groups.set(key, items);
  }
  return [...groups.values()].map(items => {
    const names = items.flatMap(({ name }) => (name ? [name] : []));
    const listed = [...names.slice(0, 5), ...(names.length > 5 ? [`${names.length - 5} more`] : [])].join(', ');
    const { what, why } = items[0];
    return `${what}${items.length > 1 ? ` (${items.length})` : ''}${listed ? `: ${listed}` : ''}${why ? ` (${why})` : ''}`.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ');
  });
};

// Imports a collection file the way the app's Import does, into the in-memory
// database, and returns the workspaces it added.
export async function loadCollection(filePath: string): Promise<Workspace[]> {
  const content = await fs.promises.readFile(filePath, 'utf8');
  const { errors, requests = [], resources = [], notImported = [] } = await scanResources({ content });
  if (errors.length) {
    throw new Error(`Could not import ${filePath}: ${errors.join('; ')}`);
  }
  if (!requests.length) {
    throw new Error(`${filePath} has no requests`);
  }
  for (const line of leftOutLines(notImported)) {
    console.warn(`[import] ${filePath}: not imported: ${line}`);
  }
  return (await importResourcesToProject({ projectId: DEFAULT_PROJECT_ID, _resources: resources })).workspaces;
}

// Makes the named sub environment active in each workspace that has one, and
// writes the variables into it. Without a name they go into the base one, which
// any environment chosen later has them from, and at load into the active one
// too: an import makes its first sub environment active, whose own would win.
// Later (requireName false) the active one is what a client chose, as it is.
// Throws when a name is given that no workspace has, unless requireName is
// false (a workspace brought up to date on its own).
export async function applyEnvironment(workspaces: Workspace[], name: string | undefined, variables: Record<string, string>, requireName = true) {
  const names = new Set<string>();
  let found = !name || !requireName;
  for (const workspace of workspaces) {
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    const subs = await models.environment.findByParentId(base._id);
    subs.forEach(sub => names.add(sub.name));
    const chosen = name ? subs.find(sub => sub.name === name) : undefined;
    if (chosen) {
      found = true;
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspace._id);
      await models.workspaceMeta.update(meta, { activeEnvironmentId: chosen._id });
    }
    if (Object.keys(variables).length) {
      const meta = chosen || !requireName ? null : await models.workspaceMeta.getByParentId(workspace._id);
      const active = subs.find(({ _id }) => _id === meta?.activeEnvironmentId);
      for (const target of chosen ? [chosen] : [base, ...(active ? [active] : [])]) {
        await changeEnvironmentData(target, { set: variables });
      }
    }
  }
  if (!found) {
    throw new Error(`No environment named '${name}'. The collections have: ${[...names].join(', ') || 'no sub environments'}`);
  }
}
