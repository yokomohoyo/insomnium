import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import { withoutIgnored } from '../../../common/security-rules';
import { isSafeToRepeat, RATE_LIMIT_MOST, RATE_LIMIT_REQUESTS, rateLimitBurst, securityTestMaxRequests, type SecurityTestResult } from '../../../common/security-tests';
import { runRequestSecurityTests, type SecurityTestOptions, type SecurityTestRun } from '../../../network/security-tests';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { useKeepFinding } from '../keep-finding';
import { CheckSignOutModal } from '../modals/check-sign-out-modal';
import { CheckTokenModal } from '../modals/check-token-modal';
import { TestHostsField, useTestHosts } from '../test-hosts-field';
import { SecurityFindingList } from './response-security-viewer';
import { evidenceOfRun, SecurityCheckList } from './security-check-list';

// (what it saw, credentials and all, is only for keeping a finding)
type Result = SecurityTestResult & Partial<Pick<SecurityTestRun, 'evidence' | 'baseline' | 'knownSecrets'>>;
type Sender = Pick<SecurityTestOptions, 'otherEnvironmentId' | 'lowerEnvironmentId'> & { environmentId: string };
interface Run {
  result?: Result;
  error?: string;
  // as whom it was sent: another may be chosen by now
  sentAs: Sender & { ranAt: number };
}
// each request's last run, for as long as the app is open and the request is
// as it was: nothing sent by the tests is kept, so neither is what they found
const runs = new Map<string, Run & { modified?: number }>();

// the answers and credentials of this many runs stay in memory
const RUNS_WITH_EVIDENCE = 10;
const remember = (id: string, run: Run & { modified?: number }) => {
  // (the newest last)
  runs.delete(id);
  runs.set(id, run);
  [...runs].slice(0, -RUNS_WITH_EVIDENCE).forEach(([older, { result, ...rest }]) => {
    if (result?.evidence) {
      runs.set(older, { ...rest, result: { requests: result.requests, checks: result.checks, findings: result.findings } });
    }
  });
};

interface TestedRequest {
  _id: string;
  name: string;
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
// and as whom, which tells whose finding it is
export const securityTestSentAs = (request: TestedRequest) => lastRun(request)?.sentAs;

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
  run?: (requestId: string, options: SecurityTestOptions) => Promise<Result>;
}

type Scope = Pick<SecurityTestOptions, 'checkUrl' | 'pause'>;

// Asks before anything is sent: how many requests, and to which hosts
const RunSecurityTestsModal: FC<{
  requests: number;
  workspaceId: string;
  requestId: string;
  environmentIds: string[];
  checkedIds: string[];
  onRun: (scope: Scope) => void;
  onHide: () => void;
}> = ({ requests, workspaceId, requestId, environmentIds, checkedIds, onRun, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  const hosts = useTestHosts({ workspaceId, requestIds: [requestId], environmentIds, checkedIds });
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
  const [asking, setAsking] = useState<'tests' | 'token' | 'signOut' | ''>('');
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
    setAsking('');
  }, [request._id]);

  const safe = isSafeToRepeat(request.method);
  const last = lastRun(request);
  const findings = withoutIgnored(last?.result?.findings || [], ignored);

  const { onKeep, stateOf, modal } = useKeepFinding({
    workspaceId,
    request,
    ...(last?.sentAs || { environmentId }),
    evidenceOf: last?.result && evidenceOfRun(last.result),
    // (with no answers left, nobody knows)
    knownSecrets: last?.result?.knownSecrets || null,
  });

  const start = async (scope: Scope) => {
    const { _id: id, modified } = request;
    const controller = new AbortController();
    setRunning(controller);
    const sender: Sender = { environmentId, otherEnvironmentId: otherEnvironmentId || null, lowerEnvironmentId: lowerEnvironmentId || null };
    const sentAs = { ...sender, ranAt: Date.now() };
    let outcome: Run;
    try {
      outcome = { sentAs, result: await run(id, { ...sender, rateLimitRequests, signal: controller.signal, ...scope }) };
    } catch (err) {
      outcome = { sentAs, error: err instanceof Error ? err.message : String(err) };
    }
    remember(id, { ...outcome, modified });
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
          ? t("Sends this request again, changed a little each time, to see what the API does: without its credentials, with a token it shouldn't accept, as another user, with less privilege, from another site, over plain http, with a quote in a parameter, and many times in a row. Nothing they send is kept, unless you keep a finding.")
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
          <div className="flex flex-wrap items-center gap-3 mt-4">
            <button className="btn btn--clicky" disabled={Boolean(running)} onClick={() => setAsking('tests')}>
              {running ? <><i className="fa fa-spinner fa-spin" aria-hidden /> {t('Running…')}</> : t('Run Security Tests')}
            </button>
            {running ? <button className="btn btn--clicky" onClick={() => running.abort()}>{t('Stop')}</button> : null}
            <button className="btn btn--clicky" disabled={Boolean(running)} title={t("Whether the API checks a token's expiry, audience and issuer, with the key that signs it")} onClick={() => setAsking('token')}>
              {t('Check Token')}
            </button>
            <button className="btn btn--clicky" disabled={Boolean(running)} title={t('Whether a login still works after signing out')} onClick={() => setAsking('signOut')}>
              {t('Check Sign-Out')}
            </button>
          </div>
          {asking === 'token' ? <CheckTokenModal request={request} workspaceId={workspaceId} environmentId={environmentId} onHide={() => setAsking('')} /> : null}
          {asking === 'signOut' ? <CheckSignOutModal request={request} workspaceId={workspaceId} environmentId={environmentId} onHide={() => setAsking('')} /> : null}
          {asking === 'tests' ? (
            <RunSecurityTestsModal
              requests={securityTestMaxRequests(rateLimitRequests)}
              workspaceId={workspaceId}
              requestId={request._id}
              environmentIds={[environmentId, otherEnvironmentId, lowerEnvironmentId].filter(Boolean)}
              checkedIds={[otherEnvironmentId, lowerEnvironmentId].filter(Boolean)}
              onRun={start}
              onHide={() => setAsking('')}
            />
          ) : null}
        </>
      ) : null}
      {!running && last?.error ? <p className="danger txt-sm margin-top-sm">{t('The tests could not run: {error}', { error: last.error })}</p> : null}
      {!running && last?.result ? (
        <div className="margin-top-sm">
          {findings.length ? <SecurityFindingList findings={findings} label={t('Security test findings')} onIgnore={onIgnore} onKeep={onKeep} stateOf={stateOf} /> : null}
          <SecurityCheckList checks={last.result.checks} label={t('Security tests run')} />
          <p className="faint txt-sm margin-top-sm">
            {t('{count} requests were sent. A test that passed found nothing this once; it does not show the API is secure.', { count: last.result.requests })}
          </p>
        </div>
      ) : null}
      {modal}
    </section>
  );
};
