import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import { withoutIgnored } from '../../../common/security-rules';
import { isSafeToRepeat, RATE_LIMIT_MOST, RATE_LIMIT_REQUESTS, rateLimitBurst, type SecurityCheckOutcome, securityTestMaxRequests, type SecurityTestResult } from '../../../common/security-tests';
import { runRequestSecurityTests, type SecurityTestOptions } from '../../../network/security-tests';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { TestHostsField, useTestHosts } from '../test-hosts-field';
import { SecurityFindingList } from './response-security-viewer';

const OUTCOME_ICONS: Record<SecurityCheckOutcome, string> = {
  found: 'fa-circle-exclamation warning',
  passed: 'fa-circle-check success',
  skipped: 'fa-circle-minus faint',
  unclear: 'fa-circle-question info',
};
const outcomeLabel = (outcome: SecurityCheckOutcome) => ({ found: t('Found'), passed: t('Passed'), skipped: t('Not run'), unclear: t('Unclear') })[outcome];

interface Run {
  result?: SecurityTestResult;
  error?: string;
}
// each request's last run, for as long as the app is open and the request is
// as it was: nothing sent by the tests is kept, so neither is what they found
const runs = new Map<string, Run & { modified?: number }>();

interface TestedRequest {
  _id: string;
  method: string;
  modified?: number;
}

// what a request's last run found, if it has been run as it is now
const lastRun = (request: TestedRequest) => {
  // (what an edited request's tests found was about another request)
  const kept = runs.get(request._id);
  return kept && kept.modified === request.modified ? kept : undefined;
};
export const securityTestFindings = (request: TestedRequest) => lastRun(request)?.result?.findings || [];

interface Props {
  request: TestedRequest;
  workspaceId: string;
  // the active one, which it's sent with
  environmentId: string;
  // marked as for some users only, itself or by a folder it's in: the
  // less-privilege test is the one that matters for it
  restricted?: boolean;
  // the rules this collection ignores, and the way to ignore another
  ignored?: string[];
  onIgnore?: (id: string) => void;
  // a run has finished: what securityTestFindings gives has changed
  onResult?: () => void;
  // the workspace's other environments, to send the request as another user
  environments: { _id: string; name: string }[];
  // (the tests': replaced in tests)
  run?: (requestId: string, options: SecurityTestOptions) => Promise<SecurityTestResult>;
}

type Scope = Pick<SecurityTestOptions, 'checkUrl' | 'pause'>;

// Asks before anything is sent: how many requests, and to which hosts
const RunSecurityTestsModal: FC<{
  requests: number;
  workspaceId: string;
  requestId: string;
  environmentIds: string[];
  onRun: (scope: Scope) => void;
  onHide: () => void;
}> = ({ requests, workspaceId, requestId, environmentIds, onRun, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  const hosts = useTestHosts({ workspaceId, requestIds: [requestId], environmentIds });
  useEffect(() => {
    modalRef.current?.show();
  }, []);
  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide}>
        <ModalHeader>{t('Run Security Tests')}</ModalHeader>
        <ModalBody className="wide pad">
          <p className="no-margin-top">
            {t("This sends the request again up to {count} times, changed a little each time: without its credentials, with a quote in a parameter, many times in a row. Run it only against an API you're allowed to test.", { count: requests })}
          </p>
          <TestHostsField {...hosts.field} />
        </ModalBody>
        <ModalFooter>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Cancel')}</button>
            <button
              className="btn"
              disabled={!hosts.ready}
              onClick={async () => {
                const scope = await hosts.start();
                modalRef.current?.hide();
                onRun(scope);
              }}
            >
              {t('Run the Tests')}
            </button>
          </div>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};

// Tries the API for what one response can't show (common/security-tests.ts),
// when the user asks, and after they've agreed to what it sends
export const SecurityTestsPanel: FC<Props> = ({ request, workspaceId, environmentId, restricted, environments, ignored = [], onIgnore, onResult, run = runRequestSecurityTests }) => {
  const [, redraw] = useState(0);
  const [running, setRunning] = useState<AbortController>();
  const [asking, setAsking] = useState(false);
  const [otherEnvironmentId, setOtherEnvironmentId] = useState('');
  const [lowerEnvironmentId, setLowerEnvironmentId] = useState('');
  const [rateLimitRequests, setRateLimitRequests] = useState(RATE_LIMIT_REQUESTS);
  const requestId = useRef(request._id);
  requestId.current = request._id;
  // a run doesn't outlive the request being looked at
  useEffect(() => () => running?.abort(), [running]);
  useEffect(() => {
    setOtherEnvironmentId('');
    setLowerEnvironmentId('');
    setRunning(undefined);
    setAsking(false);
  }, [request._id]);

  const safe = isSafeToRepeat(request.method);
  const last = lastRun(request);
  const findings = withoutIgnored(last?.result?.findings || [], ignored);

  const start = async (scope: Scope) => {
    const { _id: id, modified } = request;
    const controller = new AbortController();
    setRunning(controller);
    let outcome: Run;
    try {
      outcome = { result: await run(id, { environmentId, otherEnvironmentId: otherEnvironmentId || null, lowerEnvironmentId: lowerEnvironmentId || null, rateLimitRequests, signal: controller.signal, ...scope }) };
    } catch (err) {
      outcome = { error: err instanceof Error ? err.message : String(err) };
    }
    runs.set(id, { ...outcome, modified });
    if (requestId.current === id) {
      setRunning(current => current === controller ? undefined : current);
      redraw(count => count + 1);
    }
    onResult?.();
  };

  return (
    <section aria-label={t('Security tests')} className="margin-top">
      <hr />
      <h3 className="txt-md margin-top-sm">{t('Tests')}</h3>
      <p className="txt-sm faint">
        {safe
          ? t("Sends this request again, changed a little each time, to see what the API does: without its credentials, with a token it shouldn't accept, as another user, with less privilege, from another site, over plain http, with a quote in a parameter, and many times in a row. Nothing they send is kept.")
          : t('Only a GET or HEAD request is tested: a {method} would change things once more for every test.', { method: request.method })}
      </p>
      {safe && restricted ? (
        <p className="txt-sm notice warning" data-testid="security-restricted-note">
          <i className="fa fa-user-shield" aria-hidden />
          {' '}
          {lowerEnvironmentId
            ? t('This request is marked as only for some API users: it will be tried with less privilege.')
            : environments.length
              ? t('This request is marked as only for some API users. Choose an environment under With less privilege whose user should not be able to make it.')
              : t('This request is marked as only for some API users. Add an environment whose user should not be able to make it, to try it with less privilege.')}
        </p>
      ) : null}
      {safe ? (
        <>
          <div className="grid grid-cols-[max-content_12rem] items-center gap-x-3 gap-y-3 txt-sm mt-4">
            {environments.length ? (
              <label className="contents">
                <span>{t('As another user:')}</span>
                <select
                  className="input-box m-0 w-full"
                  disabled={Boolean(running)}
                  value={otherEnvironmentId}
                  onChange={event => setOtherEnvironmentId(event.currentTarget.value)}
                >
                  <option value="">{t('Not tested')}</option>
                  {environments.map(({ _id, name }) => <option key={_id} value={_id}>{name}</option>)}
                </select>
              </label>
            ) : null}
            {environments.length ? (
              <label className="contents" title={t('For a request only some users may make: an environment whose user may not')}>
                <span>{t('With less privilege:')}</span>
                <select
                  className="input-box m-0 w-full"
                  disabled={Boolean(running)}
                  value={lowerEnvironmentId}
                  onChange={event => setLowerEnvironmentId(event.currentTarget.value)}
                >
                  <option value="">{t('Not tested')}</option>
                  {environments.map(({ _id, name }) => <option key={_id} value={_id}>{name}</option>)}
                </select>
              </label>
            ) : null}
            <label className="contents" title={t('How many times in a row the request is sent, looking for a rate limit. A limit above this number would not show; 0 leaves the test out.')}>
              <span>{t('Rate limit burst:')}</span>
              <input
                type="number"
                className="input-box m-0 w-full"
                min={0}
                max={RATE_LIMIT_MOST}
                disabled={Boolean(running)}
                value={rateLimitRequests}
                onChange={event => setRateLimitRequests(rateLimitBurst(event.currentTarget.value === '' ? 0 : Number(event.currentTarget.value)))}
              />
            </label>
          </div>
          <div className="flex items-center gap-3 mt-4">
            <button className="btn btn--clicky" disabled={Boolean(running)} onClick={() => setAsking(true)}>
              {running ? <><i className="fa fa-spinner fa-spin" aria-hidden /> {t('Running…')}</> : t('Run Security Tests')}
            </button>
            {running ? <button className="btn btn--clicky" onClick={() => running.abort()}>{t('Stop')}</button> : null}
          </div>
          {asking ? (
            <RunSecurityTestsModal
              requests={securityTestMaxRequests(rateLimitRequests)}
              workspaceId={workspaceId}
              requestId={request._id}
              environmentIds={[environmentId, otherEnvironmentId, lowerEnvironmentId].filter(Boolean)}
              onRun={start}
              onHide={() => setAsking(false)}
            />
          ) : null}
        </>
      ) : null}
      {!running && last?.error ? <p className="danger txt-sm margin-top-sm">{t('The tests could not run: {error}', { error: last.error })}</p> : null}
      {!running && last?.result ? (
        <div className="margin-top-sm">
          {findings.length ? <SecurityFindingList findings={findings} label={t('Security test findings')} onIgnore={onIgnore} /> : null}
          <ul aria-label={t('Security tests run')} className="list-none m-0 p-0">
            {last.result.checks.map(check => (
              <li key={check.id} className="flex items-start gap-2 py-1 txt-sm" data-testid={`security-check-${check.id}`}>
                <i className={`fa ${OUTCOME_ICONS[check.outcome]}`} aria-hidden />
                <div className="selectable">
                  <strong>{check.title}</strong>
                  <span className="faint margin-left-sm">{outcomeLabel(check.outcome)}</span>
                  <div className="faint">{check.note}</div>
                </div>
              </li>
            ))}
          </ul>
          <p className="faint txt-sm margin-top-sm">
            {t('{count} requests were sent. A test that passed found nothing this once; it does not show the API is secure.', { count: last.result.requests })}
          </p>
        </div>
      ) : null}
    </section>
  );
};
