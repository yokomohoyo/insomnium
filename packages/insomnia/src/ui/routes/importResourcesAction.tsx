import type { ActionFunction } from 'react-router-dom';

import { importResourcesToWorkspace, ResourceCache } from '../../common/import';
import { importResourcesToProject } from '../../common/importResourcesToProject';
import * as models from '../../models';
import { DEFAULT_PROJECT_ID } from '../../models/project';
import type { Workspace } from '../../models/workspace';
import { guard } from '../../utils/guard';
import type { ImportResourcesActionResult } from './import';

const placeOf = ({ _id, scope }: Workspace) => ({ _id, scope });

export const importResourcesAction: ActionFunction = async ({ request }): Promise<ImportResourcesActionResult> => {
  const formData = await request.formData();

  const organizationId = formData.get('organizationId');
  let projectId = formData.get('projectId');
  const workspaceId = formData.get('workspaceId');

  guard(typeof organizationId === 'string', 'OrganizationId is required.');
  // when importing through insomnia://app/import, projectId is not provided
  if (typeof projectId !== 'string' || !projectId) {
    projectId = DEFAULT_PROJECT_ID;
  }

  const project = await models.project.getById(projectId);
  guard(project, 'Project not found.');
  // (the dialog says what went wrong: thrown, it would take the place of the page)
  try {
    const resources = ResourceCache?.resources;
    guard(resources, 'No resources to import');
    if (typeof workspaceId === 'string' && workspaceId) {
      const { workspace } = await importResourcesToWorkspace({ workspaceId, resources });
      // TODO: find more elegant way to wait for import to finish
      return { done: true, projectId: workspace.parentId || project._id, workspaces: [placeOf(workspace)] };
    }

    const { workspaces } = await importResourcesToProject({ projectId: project._id, _resources: resources });
    return { done: true, projectId: project._id, workspaces: workspaces.map(placeOf) };
  } catch (err) {
    return { done: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
};
