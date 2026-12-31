import { exportWorkspacesData, exportWorkspacesHAR } from '../../common/export';
import { fetchImportContentFromURI, scanResources } from '../../common/import';
import { importResourcesToProject } from '../../common/importResourcesToProject';
import { someOf } from '../../common/shown-text';
import { getWorkspaces, type HarExport, type InsomniaExport } from './data';

const importContent = async (projectId: string, content: string) => {
  const { resources, errors, notImported = [] } = await scanResources({ content });
  if (errors.length || !resources) {
    throw new Error(errors.join('; ') || 'No resources found to import.');
  }
  if (!resources.length) {
    const kinds = [...new Set(notImported.map(({ what }) => what))];
    throw new Error(`Nothing was imported${kinds.length ? `: the app can't import what it has (${someOf(kinds)})` : ', as there is nothing in it'}`);
  }
  await importResourcesToProject({ projectId, _resources: resources });
};

// Only in the case of running unit tests from Inso via send-request can activeProjectId be undefined. This is because the concept of a project doesn't exist in git/insomnia sync or an export file

export const init = (activeProjectId?: string) => ({
  data: {
    import: {
      uri: async (uri: string) => {
        if (!activeProjectId) {
          return;
        }

        const content = await fetchImportContentFromURI({
          uri,
          // Plugins are user-installed and already run with full Node.js
          // privileges in the renderer; permitting file:// here doesn't
          // widen the trust boundary.
          allowLocalFiles: true,
        });

        await importContent(activeProjectId, content);
      },
      raw: async (content: string) => {
        if (!activeProjectId) {
          return;
        }
        await importContent(activeProjectId, content);
      },
    },
    export: {
      insomnia: async ({
        workspace, includePrivate, format,
      }: InsomniaExport = {}) => exportWorkspacesData(
        workspace ? [workspace] : await getWorkspaces(activeProjectId),
        Boolean(includePrivate),
        format || 'json'
      ),

      har: async ({
        workspace, includePrivate,
      }: HarExport = {}) => exportWorkspacesHAR(
        workspace ? [workspace] : await getWorkspaces(activeProjectId),
        Boolean(includePrivate)
      ),
    },
  },
});
