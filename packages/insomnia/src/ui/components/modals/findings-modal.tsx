import React, { type FC, useEffect, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useNavigate, useParams } from 'react-router-dom';

import { MOST_REASON, statePatch } from '../../../common/findings';
import { t } from '../../../common/i18n';
import * as models from '../../../models';
import type { FindingState, SecurityFinding } from '../../../models/security-finding';
import { planRetest, type RetestPlan } from '../../../network/finding-retest';
import { collectionSecrets } from '../../../network/finding-secrets';
import { adviceOf, findingMarkdown, howToCheck, inOrder } from '../../../network/findings-report';
import type { runRequestSecurityTests } from '../../../network/security-tests';
import { requestPath } from '../../routes/paths';
import { saveReport } from '../../save-report';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { FindingDetails, SEVERITY_CLASSES, SEVERITY_ICONS, severityLabel } from '../finding-details';
import { useKeptFindings } from '../keep-finding';
import type { useTestHosts } from '../test-hosts-field';
import { AskModal } from './ask-modal';
import { FindingsReportModal } from './findings-report-modal';
import { showModal } from './index';
import { RetestFindingModal } from './retest-finding-modal';

const STATES: FindingState[] = ['open', 'fixed', 'accepted', 'falsePositive'];
const stateLabel = (state: FindingState) => ({ open: t('Open'), fixed: t('Fixed'), accepted: t('Accepted'), falsePositive: t('False positive') })[state];
// (a retest showed it, or the user says so: they aren't the same)
const statusOf = ({ state, fixedBy }: SecurityFinding) => state !== 'fixed' ? stateLabel(state) : fixedBy === 'retest' ? t('Fixed (retested)') : t('Marked as fixed by you');
const message = (err: unknown) => err instanceof Error ? err.message : String(err);
const time = (at: number) => new Date(at).toLocaleString();

interface Props {
  workspaceId: string;
  name: string;
  // the active one, for a retest whose own is gone
  environmentId: string;
  onHide: () => void;
  // (replaced in tests)
  run?: typeof runRequestSecurityTests;
  readHosts?: Parameters<typeof useTestHosts>[0]['read'];
}

type Current = Pick<Props, 'workspaceId' | 'environmentId' | 'run' | 'readHosts'> & { finding: SecurityFinding; onDelete: () => void; onOpen: (requestId: string) => void };

// One of them, whole, with what can be done about it
const Finding: FC<Current> = ({ finding, workspaceId, environmentId, onDelete, onOpen, run, readHosts }) => {
  const [state, setState] = useState(finding.state);
  const [reason, setReason] = useState(finding.reason);
  const [error, setError] = useState('');
  const [plan, setPlan] = useState<RetestPlan>();
  // the one it was opened with stays, whatever changes under it
  const [retesting, setRetesting] = useState<RetestPlan>();
  const [copied, setCopied] = useState(false);

  // A retest, or another window, changed it. Not in an effect: its first run
  // could come after a state was chosen, and undo that
  const [shown, setShown] = useState(finding);
  if (shown.state !== finding.state || shown.reason !== finding.reason) {
    setShown(finding);
    setState(finding.state);
    setReason(finding.reason);
    setError('');
  }
  useEffect(() => {
    let isCurrent = true;
    planRetest(finding, workspaceId, environmentId).then(
      found => isCurrent && setPlan(found),
      err => isCurrent && setError(message(err)),
    );
    return () => {
      isCurrent = false;
    };
  }, [finding, workspaceId, environmentId]);

  const settles = state === 'accepted' || state === 'falsePositive';
  const isChanged = state !== finding.state || (settles && reason.trim() !== finding.reason);
  const save = async () => {
    setError('');
    try {
      const patch = statePatch(finding, state, reason, await collectionSecrets(workspaceId, finding.requestId));
      if (!await models.securityFinding.update(finding, patch)) {
        setError(t('This finding was deleted meanwhile.'));
      }
    } catch (err) {
      setError(message(err));
    }
  };

  const advice = adviceOf(finding);
  return (
    <div className="flex flex-col gap-4" data-testid="finding">
      <div>
        <h3 className="txt-md m-0 [overflow-wrap:anywhere] selectable">{finding.title}</h3>
        <p className="faint txt-sm m-0 mt-1">
          <span className={SEVERITY_CLASSES[finding.severity]}>{severityLabel(finding.severity)}</span>
          {finding.severity === finding.foundSeverity ? null : ` (${t('found as {severity}', { severity: severityLabel(finding.foundSeverity) })})`}
          {` · ${statusOf(finding)} · ${t('Found {time}', { time: time(finding.found) })}`}
        </p>
        <p className="txt-sm m-0 mt-1 [overflow-wrap:anywhere]">
          {plan && !plan.request
            ? <span className="faint">{t('{name} (this request is gone)', { name: finding.requestName })}</span>
            : <button type="button" className="text-left whitespace-normal font-bold underline-offset-2 hover:underline [overflow-wrap:anywhere]" title={t('Open the request')} onClick={() => onOpen(finding.requestId)}>{finding.requestName || finding.path}</button>}
        </p>
      </div>
      <form
        className="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-3 gap-y-3 txt-sm"
        onSubmit={event => {
          event.preventDefault();
          save();
        }}
      >
        <label className="contents">
          <span className="mt-2">{t('State:')}</span>
          <select className="input-box m-0 w-full max-w-[16rem]" value={state} onChange={event => setState(event.currentTarget.value as FindingState)}>
            {STATES.map(each => <option key={each} value={each}>{each !== 'fixed' ? stateLabel(each) : finding.state === 'fixed' ? statusOf(finding) : t('Marked as fixed by you')}</option>)}
          </select>
        </label>
        {settles ? (
          <label className="contents">
            <span className="mt-2">{state === 'accepted' ? t('Reason:') : t('Reason (optional):')}</span>
            <textarea className="input-box m-0 p-2 w-full" rows={2} maxLength={MOST_REASON} required={state === 'accepted'} value={reason} onChange={event => setReason(event.currentTarget.value)} />
          </label>
        ) : null}
        {isChanged ? (
          <>
            <span />
            <div className="flex gap-2">
              <button type="submit" className="btn btn--clicky" disabled={state === 'accepted' && !reason.trim()}>{t('Save')}</button>
              <button
                type="button"
                className="btn btn--clicky"
                onClick={() => {
                  setState(finding.state);
                  setReason(finding.reason);
                }}
              >
                {t('Cancel')}
              </button>
            </div>
          </>
        ) : null}
      </form>
      {error ? <p className="notice error m-0" role="alert">{error}</p> : null}
      <div>
        <div className="flex flex-wrap items-center gap-2">
          {plan && !plan.why ? <button type="button" className="btn btn--clicky" onClick={() => setRetesting(plan)}>{t('Retest')}</button> : null}
          <button
            type="button"
            className="btn btn--clicky"
            onClick={() => {
              window.clipboard.writeText(findingMarkdown(finding));
              setCopied(true);
            }}
          >
            {copied ? t('Copied') : t('Copy as Markdown')}
          </button>
          <button type="button" className="btn btn--clicky" onClick={() => saveReport({ title: 'Save Markdown', defaultPath: 'finding.md' }, () => findingMarkdown(finding))}>{t('Save Markdown')}</button>
          <button type="button" className="btn btn--clicky" onClick={onDelete}>{t('Delete')}</button>
        </div>
        {plan?.why ? <p className="faint txt-sm m-0 mt-2" data-testid="finding-no-retest">{t("Can't be retested here. {why}", { why: plan.why })}</p> : null}
        {finding.retested ? <p className="txt-sm m-0 mt-2 selectable [overflow-wrap:anywhere]" data-testid="finding-retested"><strong>{t('Retested {time}:', { time: time(finding.retested) })}</strong> {finding.retestSaid}</p> : null}
      </div>
      {finding.note ? <p className="m-0 selectable [overflow-wrap:anywhere] whitespace-pre-wrap"><strong>{t('Note:')}</strong> {finding.note}</p> : null}
      <FindingDetails finding={finding} />
      {advice ? <p className="m-0 selectable"><strong>{t('How to fix it:')}</strong> {advice}</p> : null}
      <p className="m-0 selectable"><strong>{t('How to check it:')}</strong> {howToCheck(finding)}</p>
      {retesting ? <RetestFindingModal finding={finding} plan={retesting} workspaceId={workspaceId} run={run} readHosts={readHosts} onHide={() => setRetesting(undefined)} /> : null}
    </div>
  );
};

/** The security findings that were kept in a collection: what became of each, a retest, and reports */
export const FindingsModal: FC<Props> = ({ workspaceId, name, environmentId, onHide, run, readHosts }) => {
  const modalRef = useRef<ModalHandle>(null);
  const navigate = useNavigate();
  const { organizationId, projectId } = useParams() as { organizationId: string; projectId: string };
  const kept = useKeptFindings(workspaceId);
  const [filter, setFilter] = useState<FindingState | ''>('');
  const [chosen, setChosen] = useState('');
  const [reporting, setReporting] = useState(false);
  const [error, setError] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const filterSelect = useRef<HTMLSelectElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  // one that's being deleted, and its place: the next one there gets the focus
  const deleting = useRef<{ id: string; at: number }>();
  useEffect(() => {
    modalRef.current?.show();
  }, []);

  const all = useMemo(() => inOrder(kept || []), [kept]);
  const shown = useMemo(() => filter ? all.filter(({ state }) => state === filter) : all, [all, filter]);
  // (one that's saved with another state is still looked at, though the filter has it no more)
  const current = all.find(({ _id }) => _id === chosen) || shown[0];

  useEffect(() => {
    const deleted = deleting.current;
    // (the list can be read for another change before it's gone)
    if (!deleted || !kept || kept.some(({ _id }) => _id === deleted.id)) {
      return;
    }
    const next = shown[Math.min(deleted.at, shown.length - 1)];
    deleting.current = undefined;
    setChosen(next?._id || '');
    const button = next && [...list.current?.querySelectorAll<HTMLElement>('button') || []][shown.indexOf(next)];
    (button || filterSelect.current || doneButton.current)?.focus();
    // (once what was deleted is out of the list)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kept]);

  const remove = (finding: SecurityFinding) => showModal(AskModal, {
    title: t('Delete Finding'),
    message: t('Delete "{title}", with your note and what showed it?', { title: finding.title }),
    yesText: t('Delete'),
    noText: t('Cancel'),
    onDone: async (isYes: boolean) => {
      if (isYes) {
        deleting.current = { id: finding._id, at: Math.max(0, shown.findIndex(({ _id }) => _id === finding._id)) };
        await models.securityFinding.remove(finding).catch(err => setError(message(err)));
      }
    },
  });
  const removeAll = () => showModal(AskModal, {
    title: t('Delete All Findings'),
    message: t('{count, plural, one {Delete the finding} other {Delete all # findings}} of this collection, whatever is shown now? Backups and snapshots made before still have them, until those are deleted too.', { count: all.length }),
    yesText: t('Delete All'),
    noText: t('Cancel'),
    onDone: async (isYes: boolean) => {
      if (isYes) {
        deleting.current = { id: all[0]._id, at: 0 };
        await models.securityFinding.removeByWorkspaceId(workspaceId).catch(err => setError(message(err)));
      }
    },
  });
  const openRequest = (requestId: string) => {
    modalRef.current?.hide();
    navigate(requestPath({ organizationId, projectId, workspaceId }, requestId));
  };

  return (
    <OverlayContainer onClick={event => event.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide} wide tall>
        <ModalHeader>{t('Security Findings: {name}', { name })}</ModalHeader>
        <ModalBody className="pad">
          <div className="pr-6">
            {error ? <p className="notice error mt-0" role="alert">{error}</p> : null}
            {kept && !all.length ? (
              <p className="mt-0" data-testid="findings-none">
                {t("Nothing is kept yet. Keep what a response's Security tab, a security test, the access matrix or a fuzz run finds, and it's here to follow up: on this computer, with its credentials and values taken out.")}
              </p>
            ) : null}
            {all.length ? (
              <>
                <div className="grid grid-cols-[max-content_minmax(0,16rem)] items-center gap-x-3 txt-sm mb-4">
                  <label className="contents">
                    <span>{t('Show:')}</span>
                    <select ref={filterSelect} className="input-box m-0 w-full" value={filter} onChange={event => setFilter(event.currentTarget.value as FindingState | '')}>
                      <option value="">{t('All')} ({all.length})</option>
                      {STATES.map(each => <option key={each} value={each}>{stateLabel(each)} ({all.filter(({ state }) => state === each).length})</option>)}
                    </select>
                  </label>
                </div>
                {/* (a long list scrolls by itself: the one chosen in it stays in sight) */}
                <div className="flex flex-wrap gap-6 items-start">
                  <ul ref={list} aria-label={t('Security findings')} className="list-none m-0 p-0 min-w-0 flex-[2_1_14rem] max-h-[55vh] overflow-y-auto">
                    {shown.map(finding => (
                      <li key={finding._id}>
                        <button
                          type="button"
                          aria-current={finding._id === current?._id}
                          className={`w-full text-left whitespace-normal flex items-start gap-2 p-2 rounded ${finding._id === current?._id ? 'bg-[--hl-sm]' : 'hover:bg-[--hl-xs]'}`}
                          onClick={() => setChosen(finding._id)}
                        >
                          <i className={`fa mt-1 ${SEVERITY_ICONS[finding.severity]} ${SEVERITY_CLASSES[finding.severity]}`} role="img" aria-label={severityLabel(finding.severity)} />
                          <span className="min-w-0 flex-1">
                            <span className="block [overflow-wrap:anywhere]">{finding.title}</span>
                            <span className="block faint txt-sm truncate">{[finding.requestName, finding.part && finding.ruleId === 'quote-in-parameter' ? finding.part : finding.user].filter(Boolean).join(' · ')}</span>
                            <span className="block faint txt-sm">{statusOf(finding)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                    {shown.length ? null : <li className="faint txt-sm">{t('None of the findings is in this state.')}</li>}
                  </ul>
                  <section aria-label={t('The finding')} className="min-w-0 flex-[3_1_20rem]">
                    {current ? <Finding key={current._id} finding={current} workspaceId={workspaceId} environmentId={environmentId} run={run} readHosts={readHosts} onDelete={() => remove(current)} onOpen={openRequest} /> : null}
                  </section>
                </div>
              </>
            ) : null}
          </div>
        </ModalBody>
        <ModalFooter>
          <div className="flex gap-2">
            {all.length ? <button className="btn btn--compact modal__footer-secondary" onClick={removeAll}>{t('Delete All…')}</button> : null}
            {shown.length ? <button className="btn btn--compact modal__footer-secondary" onClick={() => setReporting(true)}>{t('Report…')}</button> : null}
          </div>
          <button ref={doneButton} className="btn" onClick={() => modalRef.current?.hide()}>{t('Done')}</button>
        </ModalFooter>
      </Modal>
      {reporting ? <FindingsReportModal name={name} findings={shown} filter={filter ? stateLabel(filter) : undefined} onHide={() => setReporting(false)} /> : null}
    </OverlayContainer>
  );
};
