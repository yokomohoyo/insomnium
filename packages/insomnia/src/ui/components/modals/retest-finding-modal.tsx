import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import type { SecurityFinding } from '../../../models/security-finding';
import { retestFinding, type RetestPlan, type RetestResult } from '../../../network/finding-retest';
import type { runRequestSecurityTests } from '../../../network/security-tests';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { TestHostsField, useTestHosts } from '../test-hosts-field';

interface Props {
  finding: SecurityFinding;
  plan: RetestPlan;
  workspaceId: string;
  onHide: () => void;
  // (replaced in tests)
  run?: typeof runRequestSecurityTests;
  readHosts?: Parameters<typeof useTestHosts>[0]['read'];
}

const verdict = ({ outcome }: RetestResult) => ({
  fixed: t('Fixed: the test shows that the server does it right now.'),
  found: t('Still there: the test found it again.'),
  unclear: t('Could not tell. The finding stays as it was.'),
  unsaved: t('Not tested. The finding stays as it was.'),
  gone: t('The finding was deleted meanwhile.'),
})[outcome];
const VERDICT_CLASSES: Record<RetestResult['outcome'], string> = { fixed: 'success', found: 'danger', unclear: 'warning', unsaved: 'warning', gone: 'warning' };

/** Asks before it sends anything: how much, to which hosts, and as whom. Then says what came of it */
export const RetestFindingModal: FC<Props> = ({ finding: opened, plan, workspaceId, onHide, run, readHosts }) => {
  const modalRef = useRef<ModalHandle>(null);
  // (saving the result changes the one it was opened for)
  const [finding] = useState(opened);
  const [controller, setController] = useState<AbortController>();
  const [result, setResult] = useState<RetestResult>();
  // (it comes below what was asked, which may be all that fits)
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) {
      resultRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [result]);
  const hosts = useTestHosts({
    workspaceId,
    requestIds: [finding.requestId],
    environmentIds: [plan.environmentId, plan.userEnvironmentId].filter(Boolean),
    checkedIds: [plan.userEnvironmentId].filter(Boolean),
    ...(readHosts ? { read: readHosts } : {}),
  });
  useEffect(() => {
    modalRef.current?.show();
  }, []);
  // closing it stops the test
  useEffect(() => () => controller?.abort(), [controller]);

  const start = async () => {
    const abort = new AbortController();
    setResult(undefined);
    setController(abort);
    try {
      const { checkUrl, pause } = await hosts.start();
      setResult(await retestFinding(finding, plan, workspaceId, { checkUrl, pause, signal: abort.signal }, run));
    } catch (err) {
      setResult({ outcome: 'unsaved', said: err instanceof Error ? err.message : String(err) });
    }
    setController(undefined);
  };

  return (
    <OverlayContainer onClick={event => event.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide}>
        <ModalHeader>{t('Retest Finding')}</ModalHeader>
        <ModalBody className="wide pad">
          <p className="mt-0 mb-2 [overflow-wrap:anywhere]"><strong>{finding.title}</strong></p>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 txt-sm m-0 mb-4">
            <dt className="faint">{t('Request:')}</dt>
            <dd className="m-0 [overflow-wrap:anywhere]">{plan.request?.name || finding.requestName}</dd>
            <dt className="faint">{t('Environment:')}</dt>
            <dd className="m-0 [overflow-wrap:anywhere]">{plan.environmentName}</dd>
            {plan.userName ? (
              <>
                <dt className="faint">{t('As:')}</dt>
                <dd className="m-0 [overflow-wrap:anywhere]">{plan.userName}</dd>
              </>
            ) : null}
          </dl>
          <p className="txt-sm mt-0 mb-4">
            {t("This runs the one test that found it, twice, and sends the request as it is before and after: up to {count} requests. Run it only against an API you're allowed to test.", { count: plan.requests })}
          </p>
          {plan.isOther ? (
            <p className="notice warning txt-sm" data-testid="retest-other-environment">{t("The environment it was found with is gone, so this is sent with the active one. That can't show that it's fixed.")}</p>
          ) : null}
          <TestHostsField {...hosts.field} disabled={Boolean(controller)} />
          <div ref={resultRef} role="status" className="mt-4" data-testid="retest-result">
            {controller ? <p className="faint m-0"><i className="fa fa-spinner fa-spin" aria-hidden /> {t('Testing…')}</p> : null}
            {result ? (
              <>
                <p className={`m-0 font-bold ${VERDICT_CLASSES[result.outcome]}`}>{verdict(result)}</p>
                <p className="m-0 mt-1 txt-sm selectable [overflow-wrap:anywhere]">{result.said}</p>
              </>
            ) : null}
          </div>
        </ModalBody>
        <ModalFooter>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>{result ? t('Done') : t('Cancel')}</button>
            {controller
              ? <button className="btn" onClick={() => controller.abort()}>{t('Stop')}</button>
              : <button className="btn" disabled={!hosts.ready} onClick={start}>{result ? t('Retest Again') : t('Retest')}</button>}
          </div>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};
