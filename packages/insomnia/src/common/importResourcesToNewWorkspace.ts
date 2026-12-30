import { type ApiSpec, isApiSpec } from '../models/api-spec';
import { isEnvironment } from '../models/environment';
import { isFlow, remapRequests } from '../models/flow';
import { isGrpcRequest } from '../models/grpc-request';
import { type BaseModel, getModel } from '../models/index';
import * as models from '../models/index';
import { isUnitTest } from '../models/unit-test';
import { isWorkspace, type Workspace } from '../models/workspace';
import { guard } from '../utils/guard';
import { refusalTextOf } from './access-matrix';
import { database as db } from './database';
import { isApiSpecImport, isSubEnvironmentResource, remapTemplateIds, remapTestUser, requestIdsOf, ResourceCache, sortKeyer, testUserJarsIn, withOwnIds } from './import';
import { generateId } from './misc';
import { ignoredRules } from './security-rules';
import { testUserOf } from './test-users';

// a new id for each resource, by the one it has in the import
export const newIds = (resources: BaseModel[]) => new Map(resources.flatMap(resource => {
  const model = isWorkspace(resource) || isApiSpec(resource) ? null : getModel(resource.type);
  return model ? [[resource._id, generateId(model.prefix)] as const] : [];
}));

export const importResourcesToNewWorkspace = async (projectId: string, _resources?: BaseModel[], workspaceToImport?: Workspace, ids?: Map<string, string>) => {

  const found = _resources || ResourceCache?.resources;
  guard(found, 'No resources to import');
  const resources = withOwnIds(found);
  const ResourceIdMap = new Map<any, any>(ids || newIds(resources));
  // in order to support import from api spec yaml
  if (ResourceCache?.type?.id && isApiSpecImport(ResourceCache.type)) {
    const newWorkspace = await models.workspace.create({
      name: workspaceToImport?.name,
      scope: 'design',
      parentId: projectId,
    });
    await models.apiSpec.updateOrCreateForParentId(newWorkspace._id, {
      contents: ResourceCache.content,
      contentType: 'yaml',
      fileName: workspaceToImport?.name,
    });
    return {
      resources,
      workspace: newWorkspace,
    };
  }
  const refusalText = refusalTextOf(workspaceToImport);
  const newWorkspace = await models.workspace.create({
    name: workspaceToImport?.name || 'Imported Workspace',
    scope: workspaceToImport?.scope || 'collection',
    parentId: projectId,
    // the Security tab's rules the collection ignores come with it
    securityIgnoredRules: ignoredRules(workspaceToImport?.securityIgnoredRules),
    ...(refusalText ? { accessRefusalText: refusalText } : {}),
  });
  const apiSpec = resources.find(r => r.type === 'ApiSpec' && r.parentId === workspaceToImport?._id) as ApiSpec;
  const hasApiSpec = newWorkspace.scope === 'design' && isApiSpec(apiSpec);
  // if workspace is not in the resources, there will be no apiSpec, if resource type is set to api spec this could cause a bug
  if (hasApiSpec) {
    // TODO: will overwrite existing api spec, not needed after migrate hack is removed
    await models.apiSpec.updateOrCreateForParentId(newWorkspace._id, {
      contents: apiSpec.contents,
      contentType: apiSpec.contentType,
      fileName: workspaceToImport?.name,
    });

  }

  // If we're importing into a new workspace
  // Map new IDs
  ResourceIdMap.set('__WORKSPACE_ID__', newWorkspace._id);
  if (workspaceToImport) {
    ResourceIdMap.set(workspaceToImport._id, newWorkspace._id);
  }

  const testUserJars = testUserJarsIn(resources);
  const resourcesWithoutWorkspaceAndApiSpec = resources.filter(
    resource => !isWorkspace(resource) && !isApiSpec(resource) && !testUserJars.has(resource)
  );

  // environments an importer gave the base environment as their parent (Bruno's,
  // Postman environment files): the import's own base, or else the new workspace's
  const isLost = (resource: BaseModel) => !ResourceIdMap.has(resource.parentId);
  let baseEnvironmentId: string | undefined;
  if (resources.some(resource => resource.parentId === '__BASE_ENVIRONMENT_ID__' || (isEnvironment(resource) && isLost(resource)))) {
    const importedBase = resourcesWithoutWorkspaceAndApiSpec.find(resource => isEnvironment(resource) && (resource.parentId === workspaceToImport?._id || resource.parentId === '__WORKSPACE_ID__'));
    baseEnvironmentId = importedBase
      ? ResourceIdMap.get(importedBase._id)
      : (await models.environment.getOrCreateForParentId(newWorkspace._id))._id;
    ResourceIdMap.set('__BASE_ENVIRONMENT_ID__', baseEnvironmentId);
  }

  // what says no parent, or one that isn't in the import, goes in the collection
  // itself, an environment under its base one
  const parentOf = (resource: BaseModel) => ResourceIdMap.get(resource.parentId) || (isEnvironment(resource) && baseEnvironmentId) || newWorkspace._id;
  const sortKeyed = sortKeyer();
  const requestIds = requestIdsOf(resources);
  for (const [index, unmapped] of resourcesWithoutWorkspaceAndApiSpec.entries()) {
    const resource = remapTestUser(remapTemplateIds(sortKeyed(unmapped, index), ResourceIdMap), ResourceIdMap, requestIds);
    const model = getModel(resource.type);

    if (model) {
      if (isGrpcRequest(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          protoFileId: ResourceIdMap.get(resource.protoFileId),
          parentId: parentOf(resource),
        });
      } else if (isUnitTest(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          requestId: ResourceIdMap.get(resource.requestId),
          parentId: parentOf(resource),
        });

        // and a flow to the new requests
      } else if (isFlow(resource)) {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          graph: resource.graph && remapRequests(resource.graph, id => ResourceIdMap.get(id)),
          parentId: parentOf(resource),
        });
      } else {
        await db.docCreate(model.type, {
          ...resource,
          _id: ResourceIdMap.get(resource._id),
          parentId: parentOf(resource),
        });
      }
    }
  }

  // Use the first environment as the active one: not a test user's, which would
  // have Send go as that user unasked
  const subEnvironments = resources.filter(isEnvironment).filter(isSubEnvironmentResource).filter(environment => !testUserOf(environment));

  if (subEnvironments.length > 0) {
    const firstSubEnvironment = subEnvironments[0];

    if (firstSubEnvironment) {
      const workspaceMeta = await models.workspaceMeta.getOrCreateByParentId(
        newWorkspace._id
      );

      await models.workspaceMeta.update(workspaceMeta, {
        activeEnvironmentId: ResourceIdMap.get(firstSubEnvironment._id),
      });
    }
  }
  return {
    resources: resources.map(r => ({
      ...r,
      _id: ResourceIdMap.get(r._id),
      parentId: ResourceIdMap.get(r.parentId),
    })),
    workspace: newWorkspace,
  };
};
