import React, { type FC, useEffect, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { type findingDrafter, isSettledAs, MOST_NOTE } from '../../../common/findings';
import { t } from '../../../common/i18n';
import type { AuditSeverity } from '../../../common/response-audit';
import * as models from '../../../models';
import type { SecurityFinding } from '../../../models/security-finding';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { FindingDetails, SEVERITIES, severityLabel } from '../finding-details';

interface Props {
  workspaceId: string;
  // reads what's needed to mask it; what's typed goes through it too
  prepare: () => Promise<ReturnType<typeof findingDrafter>>;
  // kept before: this updates it
  existing?: SecurityFinding;
  // one the user writes: the title is theirs
  isNote: boolean;
  onHide: () => void;
}

/** Shows what will be stored of a finding, as it will be, and stores that */
export const KeepFindingModal: FC<Props> = ({ workspaceId, prepare, existing, isNote, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  const [draftOf, setDraftOf] = useState<ReturnType<typeof findingDrafter>>();
  const [title, setTitle] = useState('');
  const [chosen, setChosen] = useState<AuditSeverity>();
  const [note, setNote] = useState(existing?.note || '');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  // (what it was opened with, whatever is drawn again under it)
  const [read] = useState(() => prepare);

  useEffect(() => {
    modalRef.current?.show();
    let isOpen = true;
    read().then(
      made => isOpen && setDraftOf(() => made),
      err => isOpen && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      isOpen = false;
    };
  }, [read]);

  const found = useMemo(() => draftOf?.({}), [draftOf]);
  // never less than it's kept as already
  const isLess = (severity: AuditSeverity) => Boolean(existing && models.securityFinding.isWorse(existing.severity, severity));
  const severity = chosen || (existing && found && isLess(found.severity) ? existing.severity : found?.severity);
  const draft = useMemo(() => draftOf?.({ ...(isNote ? { title } : {}), severity, note }), [draftOf, isNote, title, severity, note]);
  const canKeep = Boolean(draft) && !isSaving && (!isNote || title.trim() !== '');

  const keep = async () => {
    if (!draft || !canKeep) {
      return;
    }
    setIsSaving(true);
    setError('');
    try {
      await models.securityFinding.keep(workspaceId, draft);
      modalRef.current?.hide();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setIsSaving(false);
    }
  };

  return (
    <OverlayContainer onClick={event => event.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide} wide>
        <ModalHeader>{existing ? t('Keep Finding Again') : t('Keep Finding')}</ModalHeader>
        <ModalBody className="pad">
          <form
            className="flex flex-col gap-4"
            onSubmit={event => {
              event.preventDefault();
              keep();
            }}
          >
            {existing && found ? (
              <p className="m-0 notice txt-sm" data-testid="keep-finding-existing">
                {isSettledAs(existing, found.foundSeverity)
                  ? existing.state === 'accepted'
                    ? t('It is kept already, as accepted, and stays so. What is below takes the place of what showed it before.')
                    : t('It is kept already, as a false positive, and stays so. What is below takes the place of what showed it before.')
                  : existing.state === 'open'
                    ? t('It is kept already. What is below takes the place of what showed it before.')
                    : t('It is kept already, and will be open again. What is below takes the place of what showed it before.')}
              </p>
            ) : null}
            <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-3 gap-y-3 txt-sm">
              {isNote ? (
                <label className="contents">
                  <span className="mt-2">{t('Title:')}</span>
                  <input type="text" autoFocus className="input-box m-0 w-full" maxLength={200} value={title} placeholder={t('What is wrong')} onChange={event => setTitle(event.currentTarget.value)} />
                </label>
              ) : null}
              <label className="contents">
                <span className="mt-2">{t('Severity:')}</span>
                <select className="input-box m-0 w-[12rem]" value={severity || 'medium'} disabled={!draft} onChange={event => setChosen(event.currentTarget.value as AuditSeverity)}>
                  {SEVERITIES.map(each => <option key={each} value={each} disabled={isLess(each)}>{severityLabel(each)}</option>)}
                </select>
              </label>
              <label className="contents">
                <span className="mt-2">{t('Note:')}</span>
                <textarea className="input-box m-0 p-2 w-full" rows={3} maxLength={MOST_NOTE} value={note} placeholder={t('Why it matters, or how to see it again')} onChange={event => setNote(event.currentTarget.value)} />
              </label>
            </div>
          </form>
          {error ? <p className="notice error mt-4 mb-0" role="alert">{error}</p> : null}
          {!draft && !error ? <p className="faint mt-4 mb-0">{t('Reading what was sent…')}</p> : null}
          {draft ? (
            <section aria-label={t('What is kept')} data-testid="keep-finding-preview" className="mt-5">
              <h3 className="txt-md m-0">{t('What is kept')}</h3>
              <p className="faint txt-sm mt-1 mb-3">
                {t('Credentials and values are taken out: of a body, the names and the kind of each value stay. It is kept on this computer, and never synced or exported; the backups and snapshots of your data have it as well.')}
              </p>
              <p className="m-0 mb-3 [overflow-wrap:anywhere] selectable"><strong>{draft.title}</strong></p>
              <FindingDetails finding={draft} />
              {draft.note || existing?.note ? (
                <p className="txt-sm mt-4 mb-0 selectable [overflow-wrap:anywhere] whitespace-pre-wrap" data-testid="keep-finding-note"><strong>{t('Note:')}</strong> {draft.note || existing?.note}</p>
              ) : null}
            </section>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <div>
            <button type="button" className="btn" onClick={() => modalRef.current?.hide()}>{t('Cancel')}</button>
            <button type="button" className="btn" disabled={!canKeep} onClick={keep}>{t('Keep')}</button>
          </div>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};
