import classnames from 'classnames';
import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useFetcher, useParams, useRouteLoaderData } from 'react-router-dom';

import { cleanCommitMessage, commitPrompt } from '../../../common/ai-prompts';
import { t } from '../../../common/i18n';
import { strings } from '../../../common/strings';
import * as models from '../../../models';
import { isCollection } from '../../../models/workspace';
import type { DocDiff } from '../../../sync/git/doc-diff';
import type { CommitToGitRepoResult, GitChangesLoaderData, GitRollbackChangesResult } from '../../routes/git-actions';
import { gitPath } from '../../routes/paths';
import type { RootLoaderData } from '../../routes/root';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { IndeterminateCheckbox } from '../base/indeterminate-checkbox';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { PromptButton } from '../base/prompt-button';
import { Tooltip } from '../tooltip';
import { showAlert } from '.';

interface Item {
  path: string;
  type: string;
  status: string;
  staged: boolean;
  added: boolean;
  editable: boolean;
}

export const GitStagingModal: FC<ModalProps> = ({
  onHide,
}) => {
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
  };
  const modalRef = useRef<ModalHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [checkAllModified, setCheckAllModified] = React.useState(false);
  const [checkAllUnversioned, setCheckAllUnversioned] = React.useState(false);
  // rows the user ticked or unticked; always controlled, so select-all never flips the input's mode
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const gitChangesFetcher = useFetcher<GitChangesLoaderData>();
  const gitCommitFetcher = useFetcher<CommitToGitRepoResult>();
  const rollbackFetcher = useFetcher<GitRollbackChangesResult>();

  const isLoadingGitChanges = gitChangesFetcher.state !== 'idle';

  useEffect(() => {
    modalRef.current?.show();
  }, []);

  useEffect(() => {
    if (gitChangesFetcher.state === 'idle' && !gitChangesFetcher.data) {
      gitChangesFetcher.load(gitPath({ organizationId, projectId, workspaceId }, 'changes'));
    }
  }, [organizationId, projectId, workspaceId, gitChangesFetcher]);

  const {
    changes,
    branch,
    statusNames,
  } = gitChangesFetcher.data || {
    changes: [],
    branch: '',
    statusNames: {},
  };

  const hasChanges = Boolean(changes.length);
  // the changes couldn't be read: not the same as there being none
  const loadErrors = gitChangesFetcher.data?.errors ?? [];
  const isPicked = (item: { path: string; staged: boolean }) => picked[item.path] ?? item.staged;
  const pick = (path: string, checked: boolean) => setPicked(prev => ({ ...prev, [path]: checked }));
  // rows stay ticked once select-all is unticked
  const keepPicked = (items: { path: string }[]) => setPicked(prev => ({ ...prev, ...Object.fromEntries(items.map(i => [i.path, true])) }));

  const modifiedChanges = changes.filter(i => !i.status.includes('added'));
  const unversionedChanges = changes.filter(i => i.status.includes('added'));

  const commitErrors = gitCommitFetcher.data?.errors;
  const rollbackErrors = rollbackFetcher.data?.errors;
  const errors = commitErrors || rollbackErrors;

  useEffect(() => {
    if (commitErrors && commitErrors.length > 0) {
      showAlert({
        title: t('Commit Failed'),
        message: commitErrors.join('\n'),
      });
    }
  }, [commitErrors]);

  useEffect(() => {
    if (rollbackErrors && rollbackErrors.length > 0) {
      showAlert({
        title: t('Rollback Failed'),
        message: rollbackErrors.join('\n'),
      });
    }
  }, [rollbackErrors]);

  const [hasDone, setHasDone] = useState(false);

  // a message suggested by the AI assistant, from the changes being committed
  const { settings } = useRouteLoaderData('root') as RootLoaderData;
  const canSuggest = Boolean(settings.aiBaseUrl && settings.aiModel);
  const [message, setMessage] = useState('');
  const [isSuggesting, setSuggesting] = useState(false);
  const suggestMessage = async () => {
    const chosen = new Set((formRef.current ? new FormData(formRef.current).getAll('paths') : []).map(String));
    const committed = changes.filter(change => chosen.has(change.path) || !change.editable
      || (checkAllModified && !change.status.includes('added'))
      || (checkAllUnversioned && change.status.includes('added')));
    setSuggesting(true);
    try {
      const reply = await window.main.ai.chat({
        messages: commitPrompt((committed.length ? committed : changes).map(change => ({ ...change, name: statusNames?.[change.path] || change.path }))),
      });
      setMessage(cleanCommitMessage(reply));
    } catch (err) {
      showAlert({ title: t('Suggest a Message'), message: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    }
    setSuggesting(false);
  };

  return (
    <OverlayContainer>
      <Modal onHide={onHide} ref={modalRef}>
        <ModalHeader>{t('Commit Changes')}</ModalHeader>
        <ModalBody className="wide pad">
          <gitCommitFetcher.Form
            id="git-staging-form"
            // method="post"
            ref={formRef}
            // action={`/organization/${organizationId}/project/${projectId}/workspace/${workspaceId}/git/commit`}
            onSubmit={async e => {
              e.preventDefault();
              if (formRef.current) {
                const data = new FormData(formRef.current);
                data.append('changeType', 'modified');
                await gitCommitFetcher.submit(data, {
                  action: gitPath({ organizationId, projectId, workspaceId }, 'commit'),
                  method: 'post',
                });
                setHasDone(true);

              }
            }}
          >
            {hasChanges ? (
              <>
                <div className="form-control form-control--outlined">
                  <textarea
                    rows={3}
                    required
                    placeholder={t('A descriptive message to describe changes made')}
                    aria-label={t('Message')}
                    name="message"
                    value={message}
                    onChange={event => setMessage(event.currentTarget.value)}
                  />
                </div>
                {canSuggest && (
                  <div className="txt-sm">
                    <button
                      type="button"
                      className="btn btn--micro btn--outlined"
                      disabled={isSuggesting}
                      title={t('Sends the names of the changed items and their changed fields, not their values')}
                      onClick={suggestMessage}
                    >
                      <i className={`fa ${isSuggesting ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'} space-right`} />
                      {t('Suggest a Message')}
                    </button>
                  </div>
                )}
                {modifiedChanges.length > 0 && (
                  <div className="pad-top">
                    <strong>{t('Modified Objects')}</strong>
                    <PromptButton
                      className="btn pull-right btn--micro"
                      onClick={e => {
                        e.preventDefault();
                        if (formRef.current) {
                          const data = new FormData(formRef.current);
                          // all of them, ticked or not
                          data.delete('paths');
                          data.append('changeType', 'modified');

                          rollbackFetcher.submit(data, {
                            action: gitPath({ organizationId, projectId, workspaceId }, 'rollback'),
                            method: 'post',
                          });
                        }
                      }}
                    >
                      {t('Rollback All')}
                    </PromptButton>
                    <table className="table--fancy table--outlined margin-top-sm">
                      <thead>
                        <tr className="table--no-outline-row">
                          <th>
                            <label className="wide no-pad">
                              <span className="txt-md">
                                <IndeterminateCheckbox
                                  className="space-right"
                                  // @ts-expect-error -- TSCONVERSION
                                  type="checkbox"
                                  checked={checkAllModified}
                                  name="allModified"
                                  onChange={() => {
                                    if (checkAllModified) {
                                      keepPicked(modifiedChanges);
                                    }
                                    setCheckAllModified(!checkAllModified);
                                  }}
                                  indeterminate={!checkAllModified}
                                />
                              </span>{' '}
                              {t('name')}
                            </label>
                          </th>
                          <th className="text-right">{t('Description')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {modifiedChanges.map(item => (
                          <tr key={item.path} className="table--no-outline-row">
                            <td>
                              <label className="no-pad wide">
                                <input
                                  disabled={!item.editable || checkAllModified}
                                  className="space-right"
                                  type="checkbox"
                                  checked={checkAllModified || isPicked(item)}
                                  onChange={event => pick(item.path, event.currentTarget.checked)}
                                  value={item.path}
                                  name="paths"
                                />{' '}
                                {statusNames?.[item.path] || t('n/a')}
                              </label>
                              <ChangedFields diff={item.diff} />
                            </td>
                            <td className="text-right">
                              {item.editable && (
                                <Tooltip
                                  message={item.added ? t('Delete') : t('Rollback')}
                                >
                                  <button
                                    aria-label={item.added ? t('Delete') : t('Rollback')}
                                    className="btn btn--micro space-right"
                                    onClick={e => {
                                      e.preventDefault();
                                      if (formRef.current) {
                                        const data = new FormData(
                                          formRef.current
                                        );
                                        data.append('changeType', 'modified');
                                        data.delete('paths');
                                        data.append('paths', item.path);

                                        rollbackFetcher.submit(data, {
                                          action: gitPath({ organizationId, projectId, workspaceId }, 'rollback'),
                                          method: 'post',
                                        });
                                      }
                                    }}
                                  >
                                    <i
                                      className={classnames(
                                        'fa',
                                        item.added ? 'fa-trash' : 'fa-undo'
                                      )}
                                    />
                                  </button>
                                </Tooltip>
                              )}
                              <OperationTooltip item={item} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {unversionedChanges.length > 0 && (
                  <div className="pad-top">
                    <strong>{t('Unversioned Objects')}</strong>
                    <PromptButton
                      className="btn pull-right btn--micro"
                      onClick={e => {
                        e.preventDefault();
                        if (formRef.current) {
                          const data = new FormData(formRef.current);
                          data.delete('paths');
                          data.append('changeType', 'unversioned');

                          rollbackFetcher.submit(data, {
                            action: gitPath({ organizationId, projectId, workspaceId }, 'rollback'),
                            method: 'post',
                          });
                        }
                      }}
                    >
                      {t('Delete All')}
                    </PromptButton>
                    <table className="table--fancy table--outlined margin-top-sm">
                      <thead>
                        <tr className="table--no-outline-row">
                          <th>
                            <label className="wide no-pad">
                              <span className="txt-md">
                                <IndeterminateCheckbox
                                  className="space-right"
                                  // @ts-expect-error -- TSCONVERSION
                                  type="checkbox"
                                  name="allUnversioned"
                                  checked={checkAllUnversioned}
                                  onChange={() => {
                                    if (checkAllUnversioned) {
                                      keepPicked(unversionedChanges);
                                    }
                                    setCheckAllUnversioned(!checkAllUnversioned);
                                  }}
                                  indeterminate={!checkAllUnversioned}
                                />
                              </span>{' '}
                              {t('name')}
                            </label>
                          </th>
                          <th className="text-right">{t('Description')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {unversionedChanges.map(item => (
                          <tr key={item.path} className="table--no-outline-row">
                            <td>
                              <label className="no-pad wide">
                                <input
                                  disabled={
                                    !item.editable || checkAllUnversioned
                                  }
                                  className="space-right"
                                  type="checkbox"
                                  value={item.path}
                                  name="paths"
                                  checked={checkAllUnversioned || isPicked(item)}
                                  onChange={event => pick(item.path, event.currentTarget.checked)}
                                />{' '}
                                {statusNames?.[item.path] || t('n/a')}
                              </label>
                            </td>
                            <td className="text-right">
                              {item.editable && (
                                <Tooltip
                                  message={item.added ? t('Delete') : t('Rollback')}
                                >
                                  <button
                                    aria-label={item.added ? t('Delete') : t('Rollback')}
                                    className="btn btn--micro space-right"
                                    onClick={e => {
                                      e.preventDefault();
                                      if (formRef.current) {
                                        const data = new FormData(
                                          formRef.current
                                        );
                                        data.append(
                                          'changeType',
                                          'unversioned'
                                        );
                                        data.delete('paths');
                                        data.append('paths', item.path);

                                        rollbackFetcher.submit(data, {
                                          action: gitPath({ organizationId, projectId, workspaceId }, 'rollback'),
                                          method: 'post',
                                        });
                                      }
                                    }}
                                  >
                                    <i
                                      className={classnames(
                                        'fa',
                                        item.added ? 'fa-trash' : 'fa-undo'
                                      )}
                                    />
                                  </button>
                                </Tooltip>
                              )}
                              <OperationTooltip item={item} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : !isLoadingGitChanges && loadErrors.length > 0 ? (
              <p className="notice error selectable" data-testid="git-changes-error">{loadErrors.join('\n')}</p>
            ) : (
              <div className="txt-sm faint italic">
                {isLoadingGitChanges ? <>
                  <i className="fa fa-spinner fa-spin space-right" />
                  {t('Loading changes...')}</> : errors && errors?.length > 0 ? t('network error..') : hasDone ? t('Committed.') : t('No new changes to commit.')}
              </div>
            )}
          </gitCommitFetcher.Form>
        </ModalBody>
        <ModalFooter>
          <div className="margin-left italic txt-sm">
            <i className="fa fa-code-fork" /> {branch}{' '}
          </div>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>
              {t('Close')}
            </button>
            <button
              type="submit"
              form="git-staging-form"
              className="btn"
              disabled={gitCommitFetcher.state !== 'idle' || !hasChanges}
            >
              <i className={`fa ${gitCommitFetcher.state === 'idle' ? 'fa-check' : 'fa-spinner fa-spin'} space-right`} />
              {t('Commit')}
            </button>
          </div>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};

GitStagingModal.displayName = 'GitStagingModal';

// which fields changed since the last commit, and from what to what
const ChangedFields = ({ diff }: { diff?: DocDiff }) => {
  if (!diff || (!diff.changes.length && !diff.noise)) {
    return null;
  }
  if (!diff.changes.length) {
    return <div className="txt-sm faint">{t('Only its order or timestamps changed')}</div>;
  }
  return (
    <details className="txt-sm" data-testid="changed-fields">
      <summary className="faint">{t('Changed: {fields}', { fields: diff.changes.map(change => change.field).join(', ') })}</summary>
      <ul className="no-margin">
        {diff.changes.map(change => (
          <li key={change.field} className="selectable">
            <code>{change.field}</code>{' '}
            {change.detail ?? (
              <>
                <span className="danger">{change.before ?? t('(none)')}</span> → <span className="success">{change.after ?? t('(none)')}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
};

const OperationTooltip = ({ item }: { item: Item }) => {
  // the workspace committed is the one open, a collection or a design document
  const { activeWorkspace } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const type = item.type !== models.workspace.type ? item.type
    : isCollection(activeWorkspace) ? strings.collection.singular : strings.document.singular;
  if (item.status.includes('added')) {
    return (
      <Tooltip message={t('Added')}>
        <i className="fa fa-plus-circle success" /> {type}
      </Tooltip>
    );
  }
  if (item.status.includes('modified')) {
    return (
      <Tooltip message={t('Modified')}>
        <i className="fa fa-plus-circle faded" /> {type}
      </Tooltip>
    );
  }
  if (item.status.includes('deleted')) {
    return (
      <Tooltip message={t('Deleted')}>
        <i className="fa fa-minus-circle danger" /> {type}
      </Tooltip>
    );
  }
  return (
    <Tooltip message={t('Unknown')}>
      <i className="fa fa-question-circle info" /> {type}
    </Tooltip>
  );
};
