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
import { type Action, useActions } from '../../actions';
import { projectPath, workspaceHomePath, workspacePath } from '../../routes/paths';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { Dropdown, DropdownButton, type DropdownHandle, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { inDialog } from '../base/modal';
import { useDocBodyKeyboardShortcuts } from '../keydown-binder';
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

const problemOf = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

interface MenuEntry {
  id: string;
  name: string;
  // where it isn't the name
  label?: string;
  icon: string;
  iconStyle?: React.CSSProperties;
  isDisabled?: boolean;
  onClick: () => void;
  // the quick switcher has it too, under a label that says what it's of
  action?: Pick<Action, 'label' | 'words' | 'hotKey'>;
}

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
  const openId = useRef(activeWorkspace._id);
  openId.current = activeWorkspace._id;
  // Asked each time it matters: a sync is taken up again a while after the app
  // opens, and another window can start or stop one
  const readFolderSync = useCallback(async () => {
    const status = await window.main.folderSync.status({ workspaceId: activeWorkspace._id });
    if (openId.current === activeWorkspace._id) {
      setFolderSync(status);
    }
    return status;
  }, [activeWorkspace._id]);
  // (for the label: choosing it asks again, and says when that fails)
  const refreshFolderSync = useCallback(() => readFolderSync().then(() => {}, () => {}), [readFolderSync]);
  useEffect(() => {
    setFolderSync(null);
    refreshFolderSync();
  }, [refreshFolderSync]);
  // the project's other collections and documents, to switch to
  const [siblings, setSiblings] = useState<Workspace[]>([]);
  const handleDropdownOpen = useCallback(async () => {
    const actionPlugins = await getWorkspaceActions();
    setActionPlugins(actionPlugins);
    await refreshFolderSync();
    setSiblings((await models.workspace.findByParentId(activeWorkspace.parentId)).filter(workspace => workspace._id !== activeWorkspace._id).sort(ascendingNameSort));
  }, [activeWorkspace._id, activeWorkspace.parentId, refreshFolderSync]);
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
      showAlert({ title: t('Sync to a Folder'), message: problemOf(err) });
    }
  };
  const syncToFolder = async () => {
    try {
      const status = await readFolderSync();
      if (status?.synced) {
        window.shell.showItemInFolder(status.folder);
        return;
      }
    } catch (err) {
      showAlert({ title: t('Sync to a Folder'), message: problemOf(err) });
      return;
    }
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

  const rename = () => showPrompt({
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

  const topEntries: MenuEntry[] = [
    {
      id: 'collection-duplicate',
      name: t('Duplicate'),
      icon: 'copy',
      onClick: () => setIsDuplicateModalOpen(true),
      action: { label: isDocument ? t('Duplicate Document') : t('Duplicate Collection') },
    },
    {
      id: 'collection-rename',
      name: t('Rename'),
      icon: 'pen-to-square',
      onClick: rename,
      action: { label: isDocument ? t('Rename Document') : t('Rename Collection') },
    },
  ];
  const entries: MenuEntry[] = [
    {
      id: 'collection-run',
      name: t('Run Collection'),
      icon: 'play',
      onClick: () => setIsRunnerOpen(true),
      action: { label: t('Run Collection'), words: t('load test') },
    },
    {
      id: 'collection-security-checks',
      name: t('Security Checks'),
      icon: 'shield-halved',
      onClick: () => setIsSecurityRunOpen(true),
      action: { label: t('Security Checks') },
    },
    {
      id: 'collection-findings',
      name: t('Security Findings'),
      icon: 'bookmark',
      onClick: () => setIsFindingsOpen(true),
      action: { label: t('Security Findings') },
    },
    {
      id: 'collection-mock-server',
      name: t('Mock Server'),
      icon: 'server',
      onClick: () => setIsMockServerOpen(true),
      action: { label: t('Mock Server') },
    },
    {
      id: 'collection-capture',
      name: t('Capture Traffic'),
      label: t('Capture Traffic…'),
      icon: 'satellite-dish',
      onClick: () => setIsCaptureOpen(true),
      action: { label: t('Capture Traffic'), words: 'proxy' },
    },
    {
      id: 'collection-import',
      name: t('Import'),
      icon: 'file-import',
      onClick: () => setIsImportModalOpen(true),
      action: { label: t('Import') },
    },
    {
      id: 'collection-export',
      name: t('Export'),
      icon: 'file-export',
      onClick: () => setIsExportModalOpen(true),
      action: { label: t('Export') },
    },
    {
      id: 'collection-convert',
      name: isDocument ? t('Convert to Collection') : t('Convert to Design Document'),
      icon: isDocument ? 'bars' : 'file-code',
      onClick: convert,
    },
    {
      id: 'collection-sync',
      name: syncFolder ? t('Show the Synced Folder') : t('Sync to a Folder'),
      label: syncFolder ? t('Show the Synced Folder') : t('Sync to a Folder…'),
      icon: 'folder-open',
      onClick: syncToFolder,
      action: { label: syncFolder ? t('Show the Synced Folder') : t('Sync to a Folder') },
    },
    ...(folderSync?.problems.length ? [{
      id: 'collection-sync-problems',
      name: t('Folder Sync Problems'),
      label: t('Folder Sync Problems…'),
      icon: 'triangle-exclamation',
      iconStyle: { color: 'var(--color-warning)' },
      onClick: () => showSyncProblems(folderSync),
    }] : []),
    {
      id: 'collection-stop-sync',
      name: t('Stop Syncing to the Folder'),
      icon: 'link-slash',
      isDisabled: !folderSync,
      onClick: stopSyncingToFolder,
    },
    {
      id: 'collection-settings',
      name: t('Settings'),
      icon: 'wrench',
      onClick: () => setIsSettingsModalOpen(true),
      action: { label: isDocument ? t('Document Settings') : t('Collection Settings'), hotKey: 'workspace_showSettings' },
    },
  ];
  useActions('collection', [...topEntries, ...entries].flatMap(({ id, icon, onClick, action }): Action[] =>
    action ? [{ id, icon, group: 'collection', run: onClick, ...action }] : []), refreshFolderSync);
  useDocBodyKeyboardShortcuts({
    workspace_showSettings: () => !inDialog() && setIsSettingsModalOpen(true),
  });
  // (called, not rendered: the menu reads its items' own elements)
  const menuItem = ({ id, name, label = name, icon, iconStyle, isDisabled, onClick }: MenuEntry) => (
    <DropdownItem key={id} aria-label={name}>
      <ItemContent icon={icon} iconStyle={iconStyle} label={label} isDisabled={isDisabled} onClick={onClick} />
    </DropdownItem>
  );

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
        {/* (the menu takes a list among its items, though its types don't say so) */}
        {topEntries.map(menuItem) as unknown as JSX.Element}
        <DropdownSection aria-label={t('Meta section')}>
          {entries.map(menuItem)}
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
