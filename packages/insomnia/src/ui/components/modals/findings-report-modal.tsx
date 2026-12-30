import React, { type FC, useEffect, useMemo, useRef } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import type { SecurityFinding } from '../../../models/security-finding';
import { findingsHtmlReport, findingsMarkdownReport } from '../../../network/findings-report';
import { saveReport } from '../../save-report';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';

interface Props {
  name: string;
  findings: SecurityFinding[];
  // the state they were chosen by, when they aren't all
  filter?: string;
  onHide: () => void;
}

/** What a report of the findings says, before it's saved to be passed on */
export const FindingsReportModal: FC<Props> = ({ name, findings, filter, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  const markdown = useMemo(() => findingsMarkdownReport(findings, name, { filter }), [findings, name, filter]);
  useEffect(() => {
    modalRef.current?.show();
  }, []);
  const save = (extension: 'html' | 'md') => saveReport({
    title: extension === 'html' ? 'Save HTML report' : 'Save Markdown report',
    defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '-')}-findings.${extension}`,
  }, () => extension === 'html' ? findingsHtmlReport(findings, name, { filter }) : markdown);
  return (
    <OverlayContainer onClick={event => event.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide} wide tall>
        <ModalHeader>{t('Findings Report')}</ModalHeader>
        <ModalBody className="pad">
          <p className="txt-sm mt-0 mb-4">{t('Read it before you pass it on: it names your hosts, paths and requests, and has your notes and reasons. The HTML report says the same.')}</p>
          <pre className="m-0 p-2 font-mono txt-sm whitespace-pre-wrap [overflow-wrap:anywhere] selectable border border-solid border-[--hl-md] rounded" tabIndex={0} aria-label={t('Findings Report')}>{markdown}</pre>
        </ModalBody>
        <ModalFooter>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Cancel')}</button>
            <button className="btn" onClick={() => save('md')}>{t('Save Markdown')}</button>
            <button className="btn" onClick={() => save('html')}>{t('Save HTML')}</button>
          </div>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};
