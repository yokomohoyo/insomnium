import type { Merge } from 'type-fest';

import { database as db } from '../common/database';
import { strings } from '../common/strings';
import type { BaseModel } from './index';
import * as models from './index';
import { DEFAULT_PROJECT_ID, isProjectId } from './project';

export const name = 'Workspace';
export const type = 'Workspace';
export const prefix = 'wrk';
export const canDuplicate = true;
export const canSync = true;
// kept by initModel when set, without a default: a collection without it stays as it was
export const optionalKeys = ['accessRefusalText'];

export interface BaseWorkspace {
  name: string;
  description: string;
  certificates?: any; // deprecated
  scope: 'design' | 'collection';
  // the Security tab's rules this collection doesn't want to hear about, by
  // their ids (common/security-rules.ts): the collection's, so they go where
  // it goes, in an export and to a team
  securityIgnoredRules: string[];
  // text that means a 2xx is a refusal, for the access matrix
  accessRefusalText?: string;
}

export type WorkspaceScope = BaseWorkspace['scope'];

export const WorkspaceScopeKeys = {
  design: 'design',
  collection: 'collection',
} as const;

export type Workspace = BaseModel & BaseWorkspace;

export const isWorkspace = (model: Pick<BaseModel, 'type'>): model is Workspace => (
  model.type === type
);

export const isDesign = (workspace: Pick<Workspace, 'scope'>) => (
  workspace.scope === WorkspaceScopeKeys.design
);

export const isCollection = (workspace: Pick<Workspace, 'scope'>) => (
  workspace.scope === WorkspaceScopeKeys.collection
);

export const init = (): BaseWorkspace => ({
  name: `New ${strings.collection.singular}`,
  description: '',
  scope: WorkspaceScopeKeys.collection,
  securityIgnoredRules: [],
});

export function migrate(doc: Workspace) {
  try {
    doc = _migrateEnsureName(doc);
    doc = _migrateScope(doc);
    doc = _migrateIntoDefaultProject(doc);
    return doc;
  } catch (e) {
    console.log('[db] Error during workspace migration', e);
    throw e;
  }
}

export function getById(id?: string) {
  return db.get<Workspace>(type, id);
}

export function findByParentId(parentId: string) {
  return db.find<Workspace>(type, { parentId });
}

export async function create(patch: Partial<Workspace> = {}) {
  expectParentToBeProject(patch.parentId);
  return db.docCreate<Workspace>(type, patch);
}

export async function all() {
  return await db.all<Workspace>(type);
}

export function count() {
  return db.count(type);
}

export function update(workspace: Workspace, patch: Partial<Workspace>) {
  expectParentToBeProject(patch.parentId);
  return db.docUpdate(workspace, patch);
}

export async function remove(workspace: Workspace) {
  await removeWithGitRepositories(workspace, [workspace]);
}

// Removes a document (a workspace, or its project) and the git repositories of
// the workspaces that go with it, as Reset does it: else their sign-ins stay
// saved, and are offered to other repositories
export async function removeWithGitRepositories(doc: BaseModel, workspaces: Workspace[]) {
  const metas = await Promise.all(workspaces.map(workspace => models.workspaceMeta.getByParentId(workspace._id)));
  await db.remove(doc);
  for (const repoId of new Set(metas.map(meta => meta?.gitRepositoryId))) {
    if (repoId && !await models.workspaceMeta.getByGitRepositoryId(repoId)) {
      const repository = await models.gitRepository.getById(repoId);
      if (repository) {
        await models.gitRepository.remove(repository);
      }
    }
  }
}

// Client certificates were once kept in the workspace. Only for a workspace read
// from this computer's own database (database.ts): certificates stay on the
// computer they were added on, so a list in a document from a repository, a
// synced folder or a file isn't taken.
export async function extractClientCertificates(workspace: Workspace) {
  if (!Array.isArray(workspace.certificates)) {
    return;
  }
  for (const cert of workspace.certificates) {
    await models.clientCertificate.create({
      parentId: workspace._id,
      host: cert.host || '',
      passphrase: cert.passphrase || null,
      cert: cert.cert || null,
      key: cert.key || null,
      pfx: cert.pfx || null,
      isPrivate: false,
    });
  }
}

/**
 * Ensure workspace has a valid String name. Due to real-world bug reports, we know
 * this happens (and it causes problems) so this migration will ensure that it is
 * corrected.
 */
function _migrateEnsureName(workspace: Workspace) {
  if (typeof workspace.name !== 'string') {
    workspace.name = 'My Workspace';
  }

  return workspace;
}

// Translate the old value
type OldScopeTypes = 'spec' | 'debug' | 'designer' | null;
type MigrationWorkspace = Merge<Workspace, { scope: OldScopeTypes | Workspace['scope'] }>;

/**
 * Ensure workspace scope is set to a valid entry
 */
function _migrateScope(workspace: MigrationWorkspace) {
  if (workspace.scope === WorkspaceScopeKeys.design || workspace.scope === WorkspaceScopeKeys.collection) {
    return workspace as Workspace;
  }
  if (workspace.scope === 'designer' || workspace.scope === 'spec') {
    workspace.scope = WorkspaceScopeKeys.design;
  } else {
    workspace.scope = WorkspaceScopeKeys.collection;
  }
  return workspace as Workspace;
}

function _migrateIntoDefaultProject(workspace: Workspace) {
  if (!workspace.parentId) {
    console.log(`[db] No workspace parentId found for ${workspace._id} setting default ${DEFAULT_PROJECT_ID}`);
    workspace.parentId = DEFAULT_PROJECT_ID;
  }

  return workspace;
}

function expectParentToBeProject(parentId?: string | null) {
  if (parentId && !isProjectId(parentId)) {
    throw new Error('Expected the parent of a Workspace to be a Project');
  }
}
