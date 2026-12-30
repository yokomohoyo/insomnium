import React, { type FC, useCallback, useEffect, useRef, useState } from 'react';
import { useFetcher, useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';

import { getProductName } from '../../../common/constants';
import { database as db } from '../../../common/database';
import { t } from '../../../common/i18n';
import { RENDER_PURPOSE_NO_RENDER } from '../../../common/render';
import { selectFileOrFolder } from '../../../common/select-file-or-folder';
import { ascendingNameSort } from '../../../common/sorting';
import type { FolderSyncStatus } from '../../../main/folder-sync';
import * as models from '../../../models';
import { isRequest } from '../../../models/request';
import { isRequestGroup } from '../../../models/request-group';
import { isDesign, type Workspace } from '../../../models/workspace';
import type { WorkspaceAction } from '../../../plugins';
import { getWorkspaceActions } from '../../../plugins';
import * as pluginContexts from '../../../plugins/context';
import { guard } from '../../../utils/guard';
import { projectPath, workspaceHomePath, workspacePath } from '../../routes/paths';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { Dropdown, DropdownButton, type DropdownHandle, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { showAlert, showError, showModal, showPrompt } from '../modals';
import { AskModal } from '../modals/ask-modal';
import { CaptureModal } from '../modals/capture-modal';
import { ExportRequestsModal } from '../modals/export-requests-modal';
import { FindingsModal } from '../modals/findings-modal';
import { configGenerators } from '../modals/generate-config-modal';
import { ImportModal } from '../modals/import-modal';
import { MockServerModal } from '../modals/mock-server-modal';
import { RunnerModal } from '../modals/runner-modal';
import { SecurityRunModal } from '../modals/security-run-modal';
import { WorkspaceDuplicateModal } from '../modals/workspace-duplicate-modal';
import { WorkspaceSettingsModal } from '../modals/workspace-settings-modal';

console.log('[configGenerators] ', configGenerators);

export const WorkspaceDropdown: FC = () => {
  const { organizationId, projectId, workspaceId } = useParams<{ organizationId: string; projectId: string; workspaceId: string }>();
  guard(organizationId, 'Expected organizationId');
  const {
    activeWorkspace,
    activeWorkspaceMeta,
    activeProject,
    activeEnvironment,
    clientCertificates,
    caCertificate,
    projects,
  } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const activeWorkspaceName = activeWorkspace.name;
  const [isDuplicateModalOpen, setIsDuplicateModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isRunnerOpen, setIsRunnerOpen] = useState(false);
  const [isSecurityRunOpen, setIsSecurityRunOpen] = useState(false);
  const [isFindingsOpen, setIsFindingsOpen] = useState(false);
  const [isMockServerOpen, setIsMockServerOpen] = useState(false);
  const [isCaptureOpen, setIsCaptureOpen] = useState(false);
  const workspaceName = activeWorkspace.name;
  const projectName = activeProject.name ?? getProductName();
  const fetcher = useFetcher();
  // a collection gets a spec, and a document gives one up (kept, for if it
  // becomes a document again)
  const isDocument = isDesign(activeWorkspace);
  const convertFetcher = useFetcher();
  const navigate = useNavigate();
  const converted = convertFetcher.data as { scope: string } | undefined;
  useEffect(() => {
    if (convertFetcher.state === 'idle' && converted) {
      navigate(workspaceHomePath({ organizationId, projectId: activeWorkspace.parentId, workspaceId: activeWorkspace._id }, converted));
    }
  }, [convertFetcher.state, converted, navigate, organizationId, activeWorkspace.parentId, activeWorkspace._id]);
  const convert = () => {
    const submit = () => convertFetcher.submit(
      { scope: isDocument ? 'collection' : 'design' },
      { action: workspacePath({ organizationId, projectId: activeWorkspace.parentId, workspaceId: activeWorkspace._id }, 'convert'), method: 'post', encType: 'application/json' },
    );
    if (!isDocument) {
      submit();
      return;
    }
    showModal(AskModal, {
      title: t('Convert to Collection'),
      message: t('"{name}" keeps its requests and tests. Its spec is put aside, and comes back if you convert it to a design document again.', { name: activeWorkspaceName }),
      yesText: t('Convert'),
      noText: t('Cancel'),
      onDone: async (isYes: boolean) => {
        if (isYes) {
          submit();
        }
      },
    });
  };

  const [actionPlugins, setActionPlugins] = useState<WorkspaceAction[]>([]);
  const [loadingActions, setLoadingActions] = useState<Record<string, boolean>>({});
  const dropdownRef = useRef<DropdownHandle>(null);

  const handlePluginClick = useCallback(async ({ action, plugin, label }: WorkspaceAction, workspace: Workspace) => {
    setLoadingActions({ ...loadingActions, [label]: true });
    try {
      const context = {
        ...(pluginContexts.app.init(RENDER_PURPOSE_NO_RENDER) as Record<string, any>),
        ...pluginContexts.data.init(activeProject._id),
        ...(pluginContexts.store.init(plugin) as Record<string, any>),
        ...(pluginContexts.network.init() as Record<string, any>),
      };

      const docs = await db.withDescendants(workspace);
      const requests = docs
        .filter(isRequest)
        .filter(doc => (
          !doc.isPrivate
        ));
      const requestGroups = docs.filter(isRequestGroup);
      await action(context, {
        requestGroups,
        requests,
        workspace,
      });
    } catch (err) {
      showError({
        title: t('Plugin Action Failed'),
        error: err,
      });
    }
    setLoadingActions({ ...loadingActions, [label]: false });
    dropdownRef.current?.hide();
  }, [activeProject._id, loadingActions]);

  // the folder this collection is kept in step with, as readable files
  const [folderSync, setFolderSync] = useState<FolderSyncStatus | null>(null);
  const syncFolder = folderSync?.synced ? folderSync.folder : null;
  // the project's other collections and documents, to switch to
  const [siblings, setSiblings] = useState<Workspace[]>([]);
  const handleDropdownOpen = useCallback(async () => {
    const actionPlugins = await getWorkspaceActions();
    setActionPlugins(actionPlugins);
    setFolderSync(await window.main.folderSync.status({ workspaceId: activeWorkspace._id }));
    setSiblings((await models.workspace.findByParentId(activeWorkspace.parentId)).filter(workspace => workspace._id !== activeWorkspace._id).sort(ascendingNameSort));
  }, [activeWorkspace._id, activeWorkspace.parentId]);
  const showSyncProblems = ({ folder, synced, problems }: FolderSyncStatus) => showAlert({
    title: t('Folder Sync Problems'),
    message: (
      <div className="break-words selectable">
        <p className="m-0">
          {synced
            ? t('Not all of "{name}" is in step with "{folder}":', { name: activeWorkspaceName, folder })
            : t('"{name}" isn\'t being synced to "{folder}":', { name: activeWorkspaceName, folder })}
        </p>
        <ul className="list-disc margin-top-sm margin-bottom-sm pl-5">
          {problems.map(problem => <li key={problem}>{problem}</li>)}
        </ul>
        {synced ? null : <p className="m-0">{t('To try again, choose Sync to a Folder in the menu.')}</p>}
      </div>
    ),
  });
  const startSync = async (folder: string, confirmed = false) => {
    try {
      const started = await window.main.folderSync.start({ workspaceId: activeWorkspace._id, folder, confirmed });
      if (!started) {
        // there are files in it already, which would come into the collection
        showModal(AskModal, {
          title: t('Sync to a Folder'),
          message: (
            <div className="break-words">
              <p className="m-0">{t('"{folder}" already has collection files. Their requests, scripts and environments come into "{name}", replacing its own where both have the same one.', { folder, name: activeWorkspaceName })}</p>
              <p className="m-0 margin-top-sm">{t('While it is synced, a change anyone makes to the files, such as one pulled with Git, changes the collection too.')}</p>
            </div>
          ),
          yesText: t('Sync'),
          noText: t('Cancel'),
          onDone: async (isYes: boolean) => {
            if (isYes) {
              await startSync(folder, true);
            }
          },
        });
        return;
      }
      setFolderSync(started);
      if (started.problems.length) {
        showSyncProblems(started);
      }
    } catch (err) {
      showAlert({ title: t('Sync to a Folder'), message: err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err) });
    }
  };
  const syncToFolder = async () => {
    const { canceled, filePath } = await selectFileOrFolder({ itemTypes: ['directory'] });
    if (canceled || !filePath) {
      return;
    }
    await startSync(filePath);
  };
  const stopSyncingToFolder = async () => {
    await window.main.folderSync.stop({ workspaceId: activeWorkspace._id });
    setFolderSync(null);
  };

  return (
    <>
      <Dropdown
        dataTestId='workspace-dropdown'
        aria-label={t('Workspace Dropdown')}
        ref={dropdownRef}
        closeOnSelect={false}
        className="wide workspace-dropdown"
        onOpen={handleDropdownOpen}
        triggerButton={
          <DropdownButton className="row">
            <div
              className="ellipsis"
              style={{
                maxWidth: '400px',
              }}
              title={activeWorkspaceName}
            >
              {activeWorkspaceName}
            </div>
            <i className="fa fa-caret-down space-left" />
          </DropdownButton>
        }
      >
        <DropdownItem aria-label={t('Duplicate')}>
          <ItemContent
            label={t('Duplicate')}
            icon="copy"
            onClick={() => setIsDuplicateModalOpen(true)}
          />
        </DropdownItem>
        <DropdownItem aria-label={t('Rename')}>
          <ItemContent
            label={t('Rename')}
            icon="pen-to-square"
            onClick={() => {
              showPrompt({
                title: isDocument ? t('Rename Document') : t('Rename Collection'),
                defaultValue: activeWorkspaceName,
                submitName: t('Rename'),
                selectText: true,
                label: t('Name'),
                onComplete: name =>
                  fetcher.submit(
                    { name, workspaceId: activeWorkspace._id },
                    {
                      action: projectPath({ organizationId, projectId: activeWorkspace.parentId }, 'workspace/update'),
                      method: 'post',
                      encType: 'application/json',
                    }
                  ),
              });
            }}
          />
        </DropdownItem>
        <DropdownSection aria-label={t('Meta section')}>

          <DropdownItem aria-label={t('Run Collection')}>
            <ItemContent
              icon="play"
              label={t('Run Collection')}
              onClick={() => setIsRunnerOpen(true)}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Security Checks')}>
            <ItemContent
              icon="shield-halved"
              label={t('Security Checks')}
              onClick={() => setIsSecurityRunOpen(true)}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Security Findings')}>
            <ItemContent
              icon="bookmark"
              label={t('Security Findings')}
              onClick={() => setIsFindingsOpen(true)}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Mock Server')}>
            <ItemContent
              icon="server"
              label={t('Mock Server')}
              onClick={() => setIsMockServerOpen(true)}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Capture Traffic')}>
            <ItemContent
              icon="satellite-dish"
              label={t('Capture Traffic…')}
              onClick={() => setIsCaptureOpen(true)}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Import')}>
            <ItemContent
              icon="file-import"
              label={t('Import')}
              onClick={() => setIsImportModalOpen(true)}
            />
          </DropdownItem>

        <DropdownItem aria-label={t('Export')}>
          <ItemContent
            icon="file-export"
            label={t('Export')}
            onClick={() => setIsExportModalOpen(true)}
          />
        </DropdownItem>

          <DropdownItem aria-label={isDocument ? t('Convert to Collection') : t('Convert to Design Document')}>
            <ItemContent
              icon={isDocument ? 'bars' : 'file-code'}
              label={isDocument ? t('Convert to Collection') : t('Convert to Design Document')}
              onClick={convert}
            />
          </DropdownItem>

          <DropdownItem aria-label={syncFolder ? t('Show the Synced Folder') : t('Sync to a Folder')}>
            <ItemContent
              icon="folder-open"
              label={syncFolder ? t('Show the Synced Folder') : t('Sync to a Folder…')}
              onClick={() => (syncFolder ? window.shell.showItemInFolder(syncFolder) : syncToFolder())}
            />
          </DropdownItem>

          {(folderSync?.problems.length ? (
            <DropdownItem aria-label={t('Folder Sync Problems')}>
              <ItemContent
                icon="triangle-exclamation"
                iconStyle={{ color: 'var(--color-warning)' }}
                label={t('Folder Sync Problems…')}
                onClick={() => showSyncProblems(folderSync)}
              />
            </DropdownItem>
          // (the menu leaves out a null, though its types don't say so)
          ) : null) as JSX.Element}

          <DropdownItem aria-label={t('Stop Syncing to the Folder')}>
            <ItemContent
              icon="link-slash"
              label={t('Stop Syncing to the Folder')}
              isDisabled={!folderSync}
              onClick={stopSyncingToFolder}
            />
          </DropdownItem>

          <DropdownItem aria-label={t('Settings')}>
            <ItemContent
              icon="wrench"
              label={t('Settings')}
              onClick={() => setIsSettingsModalOpen(true)}
            />
          </DropdownItem>
        </DropdownSection>
        <DropdownSection
          aria-label={t('Switch to')}
          title={t('Switch to')}
        >
          {siblings.map(workspace => (
            <DropdownItem key={workspace._id} aria-label={workspace.name}>
              <ItemContent
                icon={isDesign(workspace) ? 'file-code' : 'bars'}
                label={workspace.name}
                onClick={() => navigate(workspaceHomePath({ organizationId, projectId: workspace.parentId, workspaceId: workspace._id }, workspace))}
              />
            </DropdownItem>
          ))}
        </DropdownSection>
        <DropdownSection
          aria-label={t('Plugins Section')}
          title={t('Plugins')}
        >
          {actionPlugins.map((p: WorkspaceAction) => (
            <DropdownItem
              key={p.label}
              aria-label={p.label}
            >
              <ItemContent
                icon={loadingActions[p.label] ? 'refresh fa-spin' : p.icon || 'code'}
                label={p.label}
                stayOpenAfterClick
                onClick={() => handlePluginClick(p, activeWorkspace)}
              />
            </DropdownItem>
          ))}
        </DropdownSection>

      </Dropdown>
      {isMockServerOpen && (
        <MockServerModal workspace={activeWorkspace} onHide={() => setIsMockServerOpen(false)} />
      )}
      {isCaptureOpen && (
        <CaptureModal workspace={activeWorkspace} onHide={() => setIsCaptureOpen(false)} />
      )}
      {isRunnerOpen && (
        <RunnerModal
          parentId={activeWorkspace._id}
          name={activeWorkspaceName}
          onHide={() => setIsRunnerOpen(false)}
        />
      )}
      {isSecurityRunOpen && (
        <SecurityRunModal
          parentId={activeWorkspace._id}
          name={activeWorkspaceName}
          onHide={() => setIsSecurityRunOpen(false)}
        />
      )}
      {isFindingsOpen && (
        <FindingsModal
          workspaceId={activeWorkspace._id}
          name={activeWorkspaceName}
          environmentId={activeEnvironment._id}
          onHide={() => setIsFindingsOpen(false)}
        />
      )}
      {isDuplicateModalOpen && (
        <WorkspaceDuplicateModal
          onHide={() => setIsDuplicateModalOpen(false)}
          workspace={activeWorkspace}
          projects={projects}
        />
      )}
      {isImportModalOpen && (
        <ImportModal
          onHide={() => setIsImportModalOpen(false)}
          from={{ type: 'file' }}
          projectName={projectName}
          workspaceName={workspaceName}
          organizationId={organizationId}
          defaultProjectId={projectId}
          defaultWorkspaceId={workspaceId}
        />
      )}
      {isExportModalOpen && (
        <ExportRequestsModal
          workspace={activeWorkspace}
          onHide={() => setIsExportModalOpen(false)}
        />
      )}
      {isSettingsModalOpen && (
        <WorkspaceSettingsModal
          workspace={activeWorkspace}
          workspaceMeta={activeWorkspaceMeta}
          clientCertificates={clientCertificates}
          caCertificate={caCertificate}
          onHide={() => setIsSettingsModalOpen(false)}
        />
      )}
    </>
  );
};
