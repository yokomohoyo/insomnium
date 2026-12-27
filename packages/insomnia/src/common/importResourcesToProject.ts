import type { BaseModel } from '../models/index';
import { DEFAULT_PROJECT_ID } from '../models/project';
import { isWorkspace, type Workspace } from '../models/workspace';
import { guard } from '../utils/guard';
import { database as db } from './database';
import { importGlobalEnvironments } from './global-environments';
import { ResourceCache, withOwnIds } from './import';
import { importResourcesToNewWorkspace, newIds } from './importResourcesToNewWorkspace';

// Each workspace with what's in it. What says no workspace of its own goes with
// the first, as when there is only one.
const resourcesByWorkspace = (resources: BaseModel[]) => {
  const workspaces = resources.filter(isWorkspace);
  const byId = new Map(resources.map(resource => [resource._id, resource]));
  const groups = new Map<Workspace, BaseModel[]>(workspaces.map(workspace => [workspace, []]));
  for (const resource of resources) {
    let root = resource;
    const seen = new Set<string>();
    while (!isWorkspace(root) && !seen.has(root._id)) {
      seen.add(root._id);
      root = byId.get(root.parentId) || root;
    }
    groups.get(isWorkspace(root) ? root : workspaces[0])?.push(resource);
  }
  return groups;
};

export async function importResourcesToProject({ projectId = DEFAULT_PROJECT_ID, _resources }: { projectId?: string; _resources?: BaseModel[] }) {

  const found = _resources || ResourceCache!.resources;
  guard(found, 'No resources to import');
  const scanned = withOwnIds(found);

  const bufferId = await db.bufferChanges();
  // globals (Postman's) go to the project, not a new collection
  const resources = await importGlobalEnvironments(projectId, scanned);
  if (!resources.length) {
    await db.flushChanges(bufferId);
    return { resources: scanned };
  }
  if (!resources.find(isWorkspace)) {
    await importResourcesToNewWorkspace(projectId, resources);
    await db.flushChanges(bufferId);
    return { resources };
  }
  const byWorkspace = resourcesByWorkspace(resources);
  // one set of new ids, so what refers to another collection's request still does
  const ids = newIds(resources);
  const r = await Promise.all([...byWorkspace]
    .map(([workspace, own]) => importResourcesToNewWorkspace(projectId, own, workspace, ids)));

  await db.flushChanges(bufferId);
  return { resources: r.flat() };
}
