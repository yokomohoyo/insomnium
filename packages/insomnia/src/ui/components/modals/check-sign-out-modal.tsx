import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import * as models from '../../../models';
import { isEventStreamRequest } from '../../../models/request';
import { listRunnableRequests, type RunnableRequest } from '../../../network/runner';
import { describeSignOut, runSignOutCheck, SIGN_OUT_CHECK_MOST_SENT, SIGN_OUT_WAIT_MOST, SignOutChanged, type SignOutSend } from '../../../network/sign-out-check';
import type { CheckRun } from '../../../network/token-checks';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { useKeepFinding } from '../keep-finding';
import { TestHostsField, useTestHosts } from '../test-hosts-field';
import { SecurityFindingList } from '../viewers/response-security-viewer';
import { evidenceOfRun, SecurityCheckList } from '../viewers/security-check-list';

interface Props {
  request: { _id: string; name: string; method: string };
  workspaceId: string;
  environmentId: string;
  onHide: () => void;
  // (replaced in tests)
  run?: typeof runSignOutCheck;
  describe?: typeof describeSignOut;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

// Whether a login ends when it signs out. That ends a real session, so what's
// sent is shown each time, and has to be said yes to each time
export const CheckSignOutModal: FC<Props> = ({ request, workspaceId, environmentId, onHide, run = runSignOutCheck, describe = describeSignOut }) => {
  const { _id: requestId } = request;
  const modalRef = useRef<ModalHandle>(null);
  const controller = useRef<AbortController>();
  const [requests, setRequests] = useState<RunnableRequest[]>();
  const [user, setUser] = useState('');
  const [signOutRequestId, setSignOutRequestId] = useState('');
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [send, setSend] = useState<SignOutSend>();
  const [isAgreed, setIsAgreed] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CheckRun>();
  // (it comes below what was asked, which may be all that fits)
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) {
      resultRef.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [result]);
  const keep = useKeepFinding({
    workspaceId,
    request,
    environmentId,
    evidenceOf: result && evidenceOfRun(result),
    knownSecrets: result?.knownSecrets || null,
  });
  const hosts = useTestHosts({ workspaceId, requestIds: [requestId, signOutRequestId].filter(Boolean), environmentIds: [environmentId] });

  useEffect(() => {
    modalRef.current?.show();
    return () => controller.current?.abort();
  }, []);
  useEffect(() => {
    let current = true;
    Promise.all([listRunnableRequests(workspaceId), models.environment.getById(environmentId)]).then(([all, environment]) => {
      if (current) {
        setRequests(all.filter(({ request: each }) => each._id !== requestId && !isEventStreamRequest(each)));
        setUser(environment?.name || '');
      }
    });
    return () => {
      current = false;
    };
  }, [workspaceId, environmentId, requestId]);
  useEffect(() => {
    let current = true;
    setSend(undefined);
    setIsAgreed(false);
    setError('');
    if (signOutRequestId) {
      describe(signOutRequestId, environmentId)
        .then(described => current && setSend(described))
        .catch(err => current && setError(err instanceof Error ? err.message : String(err)));
    }
    return () => {
      current = false;
    };
  }, [signOutRequestId, environmentId, describe]);

  const start = async () => {
    if (!send) {
      return;
    }
    const stop = new AbortController();
    controller.current = stop;
    // a yes is for one run
    setIsAgreed(false);
    setError('');
    setResult(undefined);
    setRunning(true);
    try {
      const { checkUrl, pause } = await hosts.start();
      setResult(await run(requestId, { signOutRequestId, confirmed: send, environmentId, waitSeconds, signal: stop.signal, checkUrl, pause }));
    } catch (err) {
      if (err instanceof SignOutChanged) {
        setSend(err.send);
        setError(t("The sign-out request became another one as it was prepared, so it wasn't sent. Look at what it is now, and agree to it if it's right. What changed: {parts}.", { parts: err.changes.map(part => t(part)).join(', ') }));
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    setRunning(false);
  };

  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal
        ref={modalRef}
        wide
        onHide={() => {
          controller.current?.abort();
          onHide();
        }}
      >
        <ModalHeader>{t('Check Sign-Out')}</ModalHeader>
        <ModalBody className="wide pad">
          <p className="mt-0 mb-4">
            {t("This sends the request with its login, then the sign-out request once, then the request again with the old login, which should be refused by then. It sends up to {count} requests. Run it only against an API you're allowed to test.", { count: SIGN_OUT_CHECK_MOST_SENT })}
          </p>
          <div className="grid grid-cols-[max-content_minmax(0,16rem)] items-center gap-x-3 gap-y-3 txt-sm">
            <label className="contents">
              <span>{t('Sign-out request:')}</span>
              <select className="input-box m-0 w-full" disabled={running} value={signOutRequestId} onChange={event => setSignOutRequestId(event.currentTarget.value)}>
                <option value="">{t('Choose one')}</option>
                {(requests || []).map(({ request: each, folders }) => <option key={each._id} value={each._id}>{[...folders, `${each.method} ${each.name}`].join(' / ')}</option>)}
              </select>
            </label>
            <label className="contents">
              <span>{t('Seconds it may still work:')}</span>
              <input
                type="number"
                className="input-box m-0 w-full"
                min={0}
                max={SIGN_OUT_WAIT_MOST}
                disabled={running}
                value={waitSeconds}
                aria-describedby="check-sign-out-wait-note"
                onChange={event => setWaitSeconds(Math.min(SIGN_OUT_WAIT_MOST, Math.max(0, Math.round(Number(event.currentTarget.value)) || 0)))}
              />
            </label>
          </div>
          <p id="check-sign-out-wait-note" className="faint txt-sm margin-top-sm margin-bottom">
            {t('At 0, an old login that still works after the sign-out is a finding, however soon it ends. With a longer time, one that has ended by then is only noted.')}
          </p>
          <TestHostsField {...hosts.field} disabled={running} />
          {send ? (
            <div className="notice warning txt-sm margin-top text-left" data-testid="sign-out-question">
              <p className="m-0">{t('This will be sent once, and ends a real session, perhaps on all devices. Use a test account.')}</p>
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 my-3">
                <dt>{t('Request:')}</dt>
                <dd className="m-0 force-wrap selectable">{`${send.method} ${send.url}`}</dd>
                {send.body ? (
                  <>
                    <dt>{t('Body:')}</dt>
                    <dd className="m-0 force-wrap selectable">{send.body.mimeType ? t('{size} characters of {type}', { size: send.body.size, type: send.body.mimeType }) : t('{size} characters', { size: send.body.size })}</dd>
                  </>
                ) : null}
                <dt>{t('Host:')}</dt>
                <dd className="m-0 force-wrap selectable">{hostOf(send.url) || t("can't be told before it's sent")}</dd>
                <dt>{t('User:')}</dt>
                <dd className="m-0 force-wrap selectable">{t('the login of the environment {name}', { name: user })}</dd>
              </dl>
              <p className="m-0">{t("The login this app has saved for it won't work any more: sign in again afterwards.")}</p>
              <label className="flex items-center gap-3 mt-3 cursor-pointer">
                <input type="checkbox" className="m-0 flex-shrink-0" disabled={running} checked={isAgreed} onChange={event => setIsAgreed(event.currentTarget.checked)} />
                <span>{t('Sign this user out')}</span>
              </label>
            </div>
          ) : null}
          {error ? <p role="alert" className="notice error txt-sm margin-top force-wrap">{error}</p> : null}
          {result ? (
            <section ref={resultRef} aria-label={t('Results')} className="margin-top">
              {result.findings.length ? <SecurityFindingList findings={result.findings} label={t('Sign-out findings')} onKeep={keep.onKeep} stateOf={keep.stateOf} /> : null}
              <SecurityCheckList checks={result.checks} label={t('Sign-out checks run')} />
              <p className="faint txt-sm margin-top-sm">{t('{count} requests were sent. The results are gone when this is closed, but for the findings you keep.', { count: result.requests })}</p>
            </section>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Close')}</button>
            {running
              ? <button className="btn" onClick={() => controller.current?.abort()}>{t('Stop')}</button>
              : <button className="btn" disabled={!hosts.ready || !send || !isAgreed} onClick={start}>{t('Sign Out and Check')}</button>}
          </div>
        </ModalFooter>
      </Modal>
      {keep.modal}
    </OverlayContainer>
  );
};
