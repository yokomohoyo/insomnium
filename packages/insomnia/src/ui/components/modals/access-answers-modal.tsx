import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { keptFinding } from '../../../common/findings';
import { t } from '../../../common/i18n';
import type { AccessMatrixSummary, KeptAnswer } from '../../../network/access-matrix-run';
import { cameBack, STATE_ICONS, stateLabel } from '../access-matrix-grid';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { useKeeping } from '../keep-finding';

interface Props {
  workspaceId: string;
  summary: AccessMatrixSummary;
  requestId: string;
  // the column it was opened at
  columnKey: string;
}

const Answer: FC<{ answer?: KeptAnswer }> = ({ answer }) => {
  if (!answer) {
    return <p className="faint">{t('Nothing was sent.')}</p>;
  }
  const { statusCode, error, headers, body, bodyCut, removed } = answer;
  return (
    <>
      <p className="font-bold m-0">{statusCode || error || t('No answer')}</p>
      {removed.length ? <p className="faint m-0 mt-2">{t('Taken out of the request: {names}', { names: removed.join(', ') })}</p> : null}
      {headers.length ? (
        <details className="mt-2">
          <summary className="cursor-pointer">{t('{count, plural, one {# header} other {# headers}}', { count: headers.length })}</summary>
          {/* eslint-disable-next-line react/no-array-index-key -- a header can come twice */}
          <ul className="list-none m-0 p-0 selectable">{headers.map(({ name, value }, index) => <li key={index} className="force-wrap"><strong>{name}:</strong> {value}</li>)}</ul>
        </details>
      ) : null}
      {body === undefined
        ? <p className="faint mt-2">{t("Its body wasn't kept: the run had kept as much as it may.")}</p>
        : body
          ? <pre className="mt-2 mb-0 p-2 font-mono whitespace-pre-wrap force-wrap border border-solid border-[--hl-md] rounded selectable max-h-[24rem] overflow-y-auto">{body}</pre>
          : <p className="faint mt-2">{t('No body')}</p>}
      {bodyCut ? <p className="faint m-0">{t('The start of it: the rest was left out.')}</p> : null}
    </>
  );
};

/** What two users were answered by one request, side by side: from the run, in memory only */
export const AccessAnswersModal: FC<ModalProps & Props> = ({ workspaceId, summary, requestId, columnKey, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  const { kept: findings, ask, modal } = useKeeping(workspaceId);
  const { rows, columns, cells, kept } = summary;
  const index = rows.findIndex(row => row.requestId === requestId);
  // against a user who was let in, when there is one: that's the answer a refused one shouldn't get
  const other = columns.find(({ key }, at) => key !== columnKey && cells[index][at].outcome === 'allowed') || columns.find(({ key }) => key !== columnKey);
  const [shown, setShown] = useState([columnKey, other?.key ?? columnKey]);

  useEffect(() => {
    modalRef.current?.show();
  }, []);

  // One who was let in, or kept out, against what's expected. What was sent
  // isn't known here, so it's kept without the answer's headers and body
  const keep = (at: number) => {
    const { name, method, url } = rows[index];
    const { key, name: user, role } = columns[at];
    const { statusCode, note, outcome } = cells[index][at];
    const who = key ? role : 'someone signed out';
    ask({
      request: { _id: requestId, name, method },
      finding: {
        id: '',
        severity: outcome === 'allowed' ? 'high' : 'medium',
        title: outcome === 'allowed' ? `${name} is allowed for ${who}, and should be refused` : `${name} is refused for ${who}, and should be allowed`,
        detail: note,
        owasp: 'API5:2023 Broken Function Level Authorization',
      },
      source: 'matrix',
      part: role,
      environmentId: key,
      user: key ? `${user} (${role})` : user,
      evidence: () => ({ url, ...(statusCode ? { exchange: { method, url, statusCode, headers: [], body: '' } } : {}) }),
      knownSecrets: null,
    });
  };

  return (
    <OverlayContainer onClick={event => event.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide} wide>
        <ModalHeader>{t('Answers: {name}', { name: rows[index].name })}</ModalHeader>
        <ModalBody className="pad txt-sm">
          <p className="faint mt-0 mb-4">{rows[index].method} {rows[index].url}</p>
          <div className="grid grid-cols-2 gap-4" data-testid="access-answers">
            {shown.map((key, side) => {
              const at = columns.findIndex(column => column.key === key);
              const cell = cells[index][at];
              return (
                <section key={side === 0 ? 'left' : 'right'} className="min-w-0" aria-label={columns[at].name}>
                  <select className="input-box m-0 w-full" aria-label={side === 0 ? t('First user') : t('Second user')} value={key} onChange={event => setShown(side === 0 ? [event.currentTarget.value, shown[1]] : [shown[0], event.currentTarget.value])}>
                    {columns.map(({ key: value, name, role }) => <option key={value} value={value}>{value ? `${name} (${role})` : t('Signed out')}</option>)}
                  </select>
                  <p className="my-3">
                    <i className={`fa ${STATE_ICONS[cell.state]}`} aria-hidden />
                    {' '}
                    <strong>{cell.state === 'unset' ? cameBack(cell) : stateLabel(cell.state)}</strong>
                    {' '}
                    <span className="faint">{cell.note}</span>
                  </p>
                  {cell.state === 'unexpected' ? (
                    <p className="my-3 flex items-center gap-2">
                      <button type="button" className="btn btn--compact btn--outlined" title={t('Keep it as a finding: who was answered what, without the answer itself')} onClick={() => keep(at)}>
                        {keptFinding(findings, requestId, 'matrix', '', columns[at].role) ? t('Keep Again') : t('Keep as Finding…')}
                      </button>
                      {keptFinding(findings, requestId, 'matrix', '', columns[at].role) ? <span className="faint">{t('Kept')}</span> : null}
                    </p>
                  ) : null}
                  <Answer answer={kept.get(key)?.get(requestId)} />
                </section>
              );
            })}
          </div>
        </ModalBody>
        <ModalFooter>
          <span className="faint txt-sm">{t('These answers are here until the window closes, and in no report.')}</span>
          <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Done')}</button>
        </ModalFooter>
      </Modal>
      {modal}
    </OverlayContainer>
  );
};
