import React, { type FC, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

import { type ChangeBufferEvent, database as db } from '../../../common/database';
import { selectFileOrFolder } from '../../../common/select-file-or-folder';
import * as models from '../../../models';
import { isProtoDirectory, type ProtoDirectory } from '../../../models/proto-directory';
import { isProtoFile, type ProtoFile } from '../../../models/proto-file';
import * as protoLoader from '../../../network/grpc/proto-loader';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { type ExpandedProtoDirectory, ProtoFileList } from '../proto-file/proto-file-list';
import { AsyncButton } from '../themed-button';
import { showAlert, showError, showPrompt } from '.';

const tryToSelectFilePath = async () => {
  try {
    const { filePath, canceled } = await selectFileOrFolder({
      itemTypes: ['file'],
      extensions: ['proto'],
    });
    if (!canceled && filePath) {
      return filePath;
    }
  } catch (error) {
    showError({ error });
  }
  return;
};
const tryToSelectFolderPath = async () => {
  try {
    const { filePath, canceled } = await selectFileOrFolder({
      itemTypes: ['directory'],
      extensions: ['proto'],
    });
    if (!canceled && filePath) {
      return filePath;
    }
  } catch (error) {
    showError({ error });
  }
  return;
};

const traverseDirectory = (dir: ProtoDirectory, files: ProtoFile[], directories: ProtoDirectory[]): ExpandedProtoDirectory => ({
  dir,
  files: files.filter(pf => pf.parentId === dir._id),
  subDirs: directories.filter(pd => pd.parentId === dir._id).map(subDir => traverseDirectory(subDir, files, directories)),
});

const getProtoDirectories = async (workspaceId: string) => {
  const allFiles = await models.protoFile.all();
  const allDirs = await models.protoDirectory.all();

  // Get directories where the parent is the workspace
  const rootDirs = await models.protoDirectory.findByParentId(workspaceId);
  // Expand each directory
  const expandedDirs = rootDirs.map(dir => traverseDirectory(dir, allFiles, allDirs));
  // Get files where the parent is the workspace
  const individualFiles = await models.protoFile.findByParentId(workspaceId);
  if (individualFiles.length) {
    return [
      {
        files: individualFiles,
        dir: null,
        subDirs: [],
      },
      ...expandedDirs,
    ];
  }

  return expandedDirs;
};

interface Props {
  defaultId?: string;
  onSave?: (arg0: string) => Promise<void>;
  onHide: () => void;
  reloadRequests: (requestIds: string[]) => void;
}

export const ProtoFilesModal: FC<Props> = ({ defaultId, onHide, onSave, reloadRequests }) => {
  const modalRef = useRef<ModalHandle>(null);
  const { workspaceId } = useParams() as { workspaceId: string };

  const [selectedId, setSelectedId] = useState(defaultId);
  const [protoDirectories, setProtoDirectories] = useState<ExpandedProtoDirectory[]>([]);

  // Per-workspace token overrides; empty = fall back to global Settings value.
  const [tokensExpanded, setTokensExpanded] = useState(false);
  const [wsBufToken, setWsBufToken] = useState('');
  const [wsGithubToken, setWsGithubToken] = useState('');
  const [bufHidden, setBufHidden] = useState(true);
  const [githubHidden, setGithubHidden] = useState(true);

  useEffect(() => {
    (async () => {
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
      setWsBufToken(meta.bufToken || '');
      setWsGithubToken(meta.githubToken || '');
    })();
  }, [workspaceId]);

  const saveBufToken = async (value: string) => {
    setWsBufToken(value);
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
    await models.workspaceMeta.update(meta, { bufToken: value });
  };

  const saveGithubToken = async (value: string) => {
    setWsGithubToken(value);
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
    await models.workspaceMeta.update(meta, { githubToken: value });
  };

  useEffect(() => modalRef.current?.show(), []);

  useEffect(() => {
    const fn = async () => {
      setProtoDirectories(await getProtoDirectories(workspaceId));
    };
    fn();
  }, [workspaceId]);

  useEffect(() => {
    const listener = async (changes: ChangeBufferEvent[]) => {
      for (const change of changes) {
        const [, doc] = change;
        if (isProtoFile(doc) || isProtoDirectory(doc)) {
          setProtoDirectories(await getProtoDirectories(workspaceId));
        }
      }
    };
    db.onChange(listener);
    return () => db.offChange(listener);
  }, [workspaceId]);

  const handleAddFile = async () => {
    const filePath = await tryToSelectFilePath();
    if (!filePath) {
      return;
    }

    const workspace = await models.workspace.getById(workspaceId);
    const addResult = await protoLoader.addFileFromPath(filePath, workspace!);
    if (addResult.success) {
      setSelectedId(addResult.loaded[0]._id);
    }

    if (addResult.errors.length > 0) {
      showError({
        title: 'Failed to add file',
        message: `Could not add ${filePath}:\n${addResult.errors.join('\n')}`,
      });
    }
  };

  const handleAddDirectory = async () => {
    const filePath = await tryToSelectFolderPath();
    if (!filePath) {
      return;
    }
    const workspace = await models.workspace.getById(workspaceId);
    // (the list is loaded once, not for every file)
    const flushId = await db.bufferChangesIndefinitely();
    const addResult = await protoLoader.addDirectoryFromPath(filePath, workspace!).finally(() => db.flushChanges(flushId));

    if (addResult.success && addResult.loaded.length > 0) {
      // Auto-select the first loaded file so user doesn't have to drill in to pick one.
      setSelectedId(addResult.loaded[0]._id);
    }
    if (addResult.errors.length > 0) {
      showError({
        title: 'Encountered some issues while adding directory',
        message: `Some proto files could not be added:\n${addResult.errors.join('\n')}`,
      });
    }
  };

  const importFromUrl = async (url: string) => {
    const trimmed = url.trim();
    if (!trimmed) return;
    try {
      const workspace = await models.workspace.getById(workspaceId);
      const settings = await models.settings.getOrCreate();
      const workspaceMeta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
      // Workspace override wins; fall back to global; empty = anonymous.
      const fetched = await window.main.grpc.fetchProto(trimmed, {
        bufToken: workspaceMeta.bufToken || settings.bufToken || undefined,
        githubToken: workspaceMeta.githubToken || settings.githubToken || undefined,
      });
      const result = await protoLoader.addProtoFromFetched(fetched, workspace!);
      if (result.success && result.loaded.length > 0) {
        setSelectedId(result.loaded[0]._id);
      }
      if (result.errors.length > 0) {
        showError({
          title: 'Some files failed to import',
          message: result.errors.join('\n'),
        });
      }
    } catch (err) {
      showError({
        title: 'Failed to fetch proto',
        message: (err as Error).message,
      });
    }
  };

  const handleImportFromUrl = () => {
    showPrompt({
      title: 'Import proto from URL',
      submitName: 'Import',
      placeholder: 'github.com/owner/repo/blob/main/svc.proto, buf.build/owner/repo, https://....proto',
      label: 'URL',
      onComplete: importFromUrl,
    });
  };

  const handleUpdate = async (protoFileOrDir: ProtoFile | ProtoDirectory) => {
    if (isProtoFile(protoFileOrDir)) {
      await handleUpdateProtoFile(protoFileOrDir);
    } else {
      await handleUpdateProtoDirectory(protoFileOrDir);
    }
  };

  const handleUpdateProtoFile = async (protoFile: ProtoFile) => {
    const filePath = await tryToSelectFilePath();
    if (!filePath) {
      return;
    }
    const updateResult = await protoLoader.updateFileFromPath(protoFile, filePath);

    if (updateResult.success) {
      const updatedFile = updateResult.loaded[0];

      const impacted = await models.grpcRequest.findByProtoFileId(updatedFile._id);
      const requestIds = impacted.map(g => g._id);
      if (requestIds?.length) {
        requestIds.forEach(requestId => window.main.grpc.cancel(requestId));
        reloadRequests(requestIds);
      }
    }

    if (updateResult.errors.length > 0) {
      showError({
        title: 'Failed to update file',
        message: `Could not update ${filePath}:\n${updateResult.errors.join('\n')}`,
      });
    }
  };

  const handleUpdateProtoDirectory = async (rootProtoDir: ProtoDirectory) => {
    const dirPath = await tryToSelectFolderPath();
    if (!dirPath) return;

    const updateResult = await protoLoader.updateDirectoryFromPath(dirPath, rootProtoDir);

    if (updateResult.errors.length > 0) {
      showError({
        title: 'Encountered some issues while updating directory',
        message: `Some proto files failed to update:\n${updateResult.errors.join('\n')}`,
      });
    }
  };

  const handleDeleteDirectory = (protoDirectory: ProtoDirectory) => {
    showAlert({
      title: `Delete ${protoDirectory.name}`,
      message: (
        <span>
          Really delete <strong>{protoDirectory.name}</strong> and all proto files contained within? All requests that use these proto files
          will stop working.
        </span>
      ),
      addCancel: true,
      onConfirm: async () => {
        models.protoDirectory.remove(protoDirectory);
        setSelectedId('');
      },
    });
  };
  const handleDeleteFile = (protoFile: ProtoFile) => {
    showAlert({
      title: `Delete ${protoFile.name}`,
      message: (
        <span>
          Really delete <strong>{protoFile.name}</strong>? All requests that use this proto file will stop working.
        </span>
      ),
      addCancel: true,
      onConfirm: () => {
        models.protoFile.remove(protoFile);
        if (selectedId === protoFile._id) {
          setSelectedId('');
        }
      },
    });
  };

  return (
    <Modal ref={modalRef} onHide={onHide}>
      <ModalHeader>Select Proto File</ModalHeader>
      <ModalBody className="wide pad">
        <div style={{ marginBottom: 'var(--padding-sm)' }}>
          <button
            type="button"
            className="btn btn--super-compact btn--outlined"
            onClick={() => setTokensExpanded(v => !v)}
            title="Override the global BSR / GitHub tokens for this workspace only. Empty fields fall back to Preferences → Proto Tokens."
          >
            <i className={`fa fa-caret-${tokensExpanded ? 'down' : 'right'}`} />
            &nbsp;Workspace token overrides{(wsBufToken || wsGithubToken) ? ' (active)' : ''}
          </button>
          {tokensExpanded && (
            <div className="pad-top-sm" style={{ display: 'grid', gap: 'var(--padding-sm)' }}>
              <label className="form-control form-control--outlined">
                <span className="faint txt-sm">BSR token (overrides global)</span>
                <div style={{ display: 'flex', gap: 'var(--padding-xs)' }}>
                  <input
                    type={bufHidden ? 'password' : 'text'}
                    value={wsBufToken}
                    onChange={e => saveBufToken(e.target.value)}
                    placeholder="leave blank to use global"
                    style={{ flex: 1 }}
                  />
                  <button type="button" className="btn btn--compact" aria-label={bufHidden ? 'Show token' : 'Hide token'} onClick={() => setBufHidden(v => !v)}>
                    <i className={`fa fa-eye${bufHidden ? '-slash' : ''}`} />
                  </button>
                </div>
              </label>
              <label className="form-control form-control--outlined">
                <span className="faint txt-sm">GitHub token (overrides global)</span>
                <div style={{ display: 'flex', gap: 'var(--padding-xs)' }}>
                  <input
                    type={githubHidden ? 'password' : 'text'}
                    value={wsGithubToken}
                    onChange={e => saveGithubToken(e.target.value)}
                    placeholder="leave blank to use global"
                    style={{ flex: 1 }}
                  />
                  <button type="button" className="btn btn--compact" aria-label={githubHidden ? 'Show token' : 'Hide token'} onClick={() => setGithubHidden(v => !v)}>
                    <i className={`fa fa-eye${githubHidden ? '-slash' : ''}`} />
                  </button>
                </div>
              </label>
            </div>
          )}
        </div>
        <div className="row-spaced margin-bottom bold">
          Files
          <span>
            <button className="btn btn--clicky margin-right-sm" onClick={handleImportFromUrl}>
              Import from URL
            </button>
            <AsyncButton className="margin-right-sm" onClick={handleAddDirectory} loadingNode={<i className="fa fa-spin fa-refresh" />}>
              Add Directory
            </AsyncButton>
            <AsyncButton onClick={handleAddFile} loadingNode={<i className="fa fa-spin fa-refresh" />}>
              Add Proto File
            </AsyncButton>
          </span>
        </div>
        <ProtoFileList
          protoDirectories={protoDirectories}
          selectedId={selectedId}
          handleSelect={id => setSelectedId(id)}
          handleUpdate={handleUpdate}
          handleDelete={handleDeleteFile}
          handleDeleteDirectory={handleDeleteDirectory}
        />
      </ModalBody>
      <ModalFooter>
        <div>
          <button
            className="btn"
            onClick={event => {
              event.preventDefault();
              if (typeof onSave === 'function' && selectedId) {
                onSave(selectedId);
              }
            }}
            disabled={!selectedId}
          >
            Save
          </button>
        </div>
      </ModalFooter>
    </Modal>
  );
};
