import React, { type FC, useCallback, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';

import { getAppVersion } from '../../../common/constants';
import { t } from '../../../common/i18n';
import type { AuditSeverity } from '../../../common/response-audit';
import { ignoredRules } from '../../../common/security-rules';
import { isSafeToRepeat, RATE_LIMIT_MOST, RATE_LIMIT_REQUESTS, rateLimitBurst } from '../../../common/security-tests';
import { isEventStreamRequest } from '../../../models/request';
import { matrixRequestIds, matrixRows, matrixUsers, type runAccessMatrix } from '../../../network/access-matrix-run';
import { collectionSecrets } from '../../../network/finding-secrets';
import { requestAsSent } from '../../../network/request-as-written';
import { listRunnableRequests, type RunnableRequest } from '../../../network/runner';
import { securityJsonReport, securityMarkdownReport, securitySarifReport } from '../../../network/security-report';
import { securityHtmlReport } from '../../../network/security-report-html';
import { runSecurityChecks, type SecurityRunItem, securityRunMaxRequests, type SecurityRunSummary } from '../../../network/security-run';
import { runRequestSecurityTests } from '../../../network/security-tests';
import { requestPath } from '../../routes/paths';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { saveReport } from '../../save-report';
import { AccessMatrixPanel } from '../access-matrix-panel';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { keepActions, type KeepContext, type Keeping, useKeeping } from '../keep-finding';
import { TestHostsField, useTestHosts } from '../test-hosts-field';
import { SecurityFindingList } from '../viewers/response-security-viewer';
import { SecurityCheckList } from '../viewers/security-check-list';

// what a finished run saves as: a page to read, the run as it is, or results
// for a tool that takes code scanning's
const REPORTS = {
  html: { button: 'Save HTML', label: 'HTML report', extension: 'html', write: (summary: SecurityRunSummary, name: string) => securityHtmlReport(summary, name) },
  markdown: { button: 'Save Markdown', label: 'Markdown report', extension: 'md', write: (summary: SecurityRunSummary, name: string) => securityMarkdownReport(summary, name) },
  json: { button: 'Save JSON', label: 'JSON report', extension: 'json', write: (summary: SecurityRunSummary, name: string) => securityJsonReport(summary, name) },
  sarif: { button: 'Save SARIF', label: 'SARIF report', extension: 'sarif', write: (summary: SecurityRunSummary, name: string) => securitySarifReport(summary, name, getAppVersion()) },
};

const SEVERITIES: AuditSeverity[] = ['high', 'medium', 'low', 'info'];
const SEVERITY_CLASSES: Record<AuditSeverity, string> = { high: 'danger', medium: 'warning', low: 'info', info: 'faint' };
const severityLabel = (severity: AuditSeverity) => ({ high: t('high'), medium: t('medium'), low: t('low'), info: t('info') })[severity];
interface Props {
  // a folder's id, or the collection's
  parentId: string;
  name: string;
  // the folders above the requests, for their names (a folder's own name)
  folders?: string[];
  // (the run's: replaced in tests)
  run?: typeof runSecurityChecks;
  list?: typeof listRunnableRequests;
  runMatrix?: typeof runAccessMatrix;
  readHosts?: Parameters<typeof useTestHosts>[0]['read'];
}

type Tab = 'checks' | 'access';
const TABS: Tab[] = ['checks', 'access'];
const tabLabel = (tab: Tab) => tab === 'checks' ? t('Checks') : t('Access');

// sentWith: the environments of this run, which the ones chosen now may not be
const ItemRow: FC<{ item: SecurityRunItem; onOpen: (requestId: string) => void; keeping: Keeping; asSentOf: (requestId: string) => string; sentWith?: Pick<KeepContext, 'environmentId' | 'otherEnvironmentId' | 'lowerEnvironmentId' | 'ranAt'> }> = ({ item, onOpen, keeping, asSentOf, sentWith }) => {
  const worst = SEVERITIES.find(severity => item.findings.some(finding => finding.severity === severity));
  return (
    <li className="py-2 border-b border-solid border-[--hl-sm]" data-testid={`security-run-item-${item.requestId}`}>
      <details open={item.findings.length > 0 || item.failed}>
        <summary className="cursor-pointer">
          <span className="txt-sm faint">{[...item.folders, ''].join(' / ')}</span>
          <button
            className="btn btn--super-super-compact p-0 font-bold"
            title={t('Open the request')}
            onClick={event => {
 event.preventDefault(); onOpen(item.requestId);
}}
          >
            {item.name || item.url}
          </button>
          {item.restricted ? <i className="fa fa-user-shield warning margin-left-sm" title={t('Only some API users may call it')} aria-label={t('Only some API users may call it')} /> : null}
          <span className="txt-sm faint margin-left-sm">{item.method} {item.url}</span>
          <span className={`txt-sm margin-left-sm ${item.failed ? 'warning' : worst ? SEVERITY_CLASSES[worst] : item.outcome === 'skipped' ? 'faint' : 'success'}`}>
            {item.failed
              ? t('could not be tested')
              : item.outcome === 'skipped'
                ? t('not checked')
                : item.findings.length
                  ? t('{count, plural, one {# finding} other {# findings}}', { count: item.findings.length })
                  : t('nothing found')}
          </span>
        </summary>
        <div className="pad-left">
          {item.note ? <p className="txt-sm faint">{item.note}</p> : null}
          {item.findings.length ? <SecurityFindingList
            findings={item.findings}
            label={t('Findings for {name}', { name: item.name })}
            {...(sentWith ? keepActions(keeping, {
                request: { _id: item.requestId, name: item.name, method: item.method },
                ...sentWith,
                // (a run of many requests has no exchanges, nor the credentials that went)
                evidenceOf: ({ id }) => ({ url: item.url, asSent: asSentOf(item.requestId), said: item.checks.find(check => check.id === id)?.note }),
                knownSecrets: null,
              }) : {})}
          /> : null}
          {item.checks.length ? (
            <SecurityCheckList checks={item.checks} label={t('Tests run on {name}', { name: item.name })} />
          ) : null}
        </div>
      </details>
    </li>
  );
};

// The security checks over a folder or the collection: what the response
// pane's Security tab does for one request, for each of them in turn, with a
// report to keep. The Run button, which says how many requests it may send, is
// the go-ahead. Its Access tab is the access matrix (access-matrix-panel.tsx).
export const SecurityRunModal: FC<ModalProps & Props> = ({ parentId, name, folders = [], onHide, run = runSecurityChecks, list = listRunnableRequests, runMatrix, readHosts }) => {
  const modalRef = useRef<ModalHandle>(null);
  const navigate = useNavigate();
  const { organizationId, projectId, workspaceId } = useParams() as { organizationId: string; projectId: string; workspaceId: string };
  const { activeEnvironment, subEnvironments, activeWorkspace, activeApiSpec } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const [requests, setRequests] = useState<RunnableRequest[]>();
  const [otherEnvironmentId, setOtherEnvironmentId] = useState('');
  const [lowerEnvironmentId, setLowerEnvironmentId] = useState('');
  const [rateLimitRequests, setRateLimitRequests] = useState(RATE_LIMIT_REQUESTS);
  const [items, setItems] = useState<SecurityRunItem[]>([]);
  const [sentWith, setSentWith] = useState<Pick<KeepContext, 'environmentId' | 'otherEnvironmentId' | 'lowerEnvironmentId' | 'ranAt'>>();
  const keeping = useKeeping(workspaceId);
  const [summary, setSummary] = useState<SecurityRunSummary>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('checks');
  // once opened it stays, with what its run found
  const [isAccessOpened, setIsAccessOpened] = useState(false);
  const [isAccessRunning, setIsAccessRunning] = useState(false);
  const tabList = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController>();
  // what went for each, as a digest: the exchanges aren't kept
  const sentDigests = useRef(new Map<string, string>());
  const asSentOf = useCallback((requestId: string) => sentDigests.current.get(requestId) || '', []);
  // a stable dependency for the effect, though the array is new each render
  const folderKey = JSON.stringify(folders);

  useEffect(() => {
    modalRef.current?.show();
    list(parentId, JSON.parse(folderKey)).then(setRequests);
  }, [parentId, folderKey, list]);

  const maxRequests = securityRunMaxRequests(requests || [], rateLimitRequests);
  const others = subEnvironments.filter(({ _id }) => _id !== activeEnvironment._id);

  // the ones that are sent: with none, there's no host to ask about
  const sent = (requests || []).filter(({ request }) => isSafeToRepeat(request.method) && !isEventStreamRequest(request));
  const users = matrixUsers(subEnvironments);
  // one list for both tabs, about the requests of the one that's open
  const hosts = useTestHosts({
    workspaceId,
    ...(tab === 'access' ? {
      requestIds: matrixRequestIds(matrixRows(requests || []), users),
      environmentIds: users.map(({ environmentId }) => environmentId),
    } : {
      requestIds: sent.map(({ request }) => request._id),
      environmentIds: [...new Set([activeEnvironment._id, otherEnvironmentId, lowerEnvironmentId])].filter(Boolean),
      checkedIds: [otherEnvironmentId, lowerEnvironmentId].filter(Boolean),
    }),
    ...(readHosts ? { read: readHosts } : {}),
  });

  const selectTab = (next: Tab) => {
    setTab(next);
    setIsAccessOpened(opened => opened || next === 'access');
  };

  const start = async () => {
    controller.current = new AbortController();
    setItems([]);
    sentDigests.current = new Map();
    setSentWith({ environmentId: activeEnvironment._id, otherEnvironmentId, lowerEnvironmentId, ranAt: Date.now() });
    setSummary(undefined);
    setError('');
    setRunning(true);
    try {
      const { checkUrl, pause } = await hosts.start();
      const spec = activeWorkspace?.scope === 'design' && activeApiSpec?.contents ? activeApiSpec.contents : undefined;
      // a folder's run: the rest of the document's requests cover operations too
      const covering = spec && activeWorkspace && parentId !== activeWorkspace._id ? await list(activeWorkspace._id) : undefined;
      setSummary(await run(requests || [], {
        otherEnvironmentId: otherEnvironmentId || null,
        lowerEnvironmentId: lowerEnvironmentId || null,
        rateLimitRequests,
        ignored: ignoredRules(activeWorkspace?.securityIgnoredRules),
        // a design document's requests are also compared with its spec
        ...(spec ? { spec } : {}),
        ...(covering ? { covering } : {}),
        checkUrl,
        pause,
        signal: controller.current.signal,
        test: async (requestId, options) => {
          const tested = await runRequestSecurityTests(requestId, options);
          try {
            sentDigests.current.set(requestId, await requestAsSent(requestId, tested.baseline, [...tested.knownSecrets, ...await collectionSecrets(workspaceId, requestId)]));
          } catch (err) {
            console.warn("Failed to note what was sent: a retest can't tell that a finding of it is fixed", err);
          }
          return tested;
        },
        onItem: item => setItems(done => [...done, item]),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setRunning(false);
  };

  const save = async (kind: keyof typeof REPORTS) => {
    if (!summary) {
      return;
    }
    const report = REPORTS[kind];
    await saveReport({
      title: `Save ${report.label}`,
      defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '-')}-security.${report.extension}`,
    }, () => report.write(summary, name));
  };

  const openRequest = useCallback((requestId: string) => {
    modalRef.current?.hide();
    navigate(requestPath({ organizationId, projectId, workspaceId }, requestId));
  }, [navigate, organizationId, projectId, workspaceId]);

  // closing it stops the run
  const hide = () => {
    controller.current?.abort();
    onHide?.();
  };

  const found = summary ? SEVERITIES.filter(severity => summary.findings[severity]) : [];
  // the ones that should have been tested and weren't: "nothing found" isn't said of those
  const failed = items.filter(item => item.failed).length;
  const started = running || items.length > 0;

  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal ref={modalRef} onHide={hide} wide tall={started || tab === 'access'}>
        <div>
          <ModalHeader>{t('Security Checks: {name}', { name })}</ModalHeader>
          <div
            ref={tabList}
            role="tablist"
            aria-label={t('Security Checks')}
            className="flex gap-1 mt-3 border-b border-solid border-[--hl-md]"
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                return;
              }
              const next = tab === 'checks' ? 'access' : 'checks';
              const button = tabList.current?.querySelector<HTMLButtonElement>(`#security-run-tab-${next}`);
              if (button && !button.disabled) {
                selectTab(next);
                button.focus();
              }
            }}
          >
            {TABS.map(each => (
              <button
                key={each}
                type="button"
                role="tab"
                id={`security-run-tab-${each}`}
                aria-selected={tab === each}
                aria-controls={`security-run-panel-${each}`}
                tabIndex={tab === each ? 0 : -1}
                // one run at a time
                disabled={tab !== each && (running || isAccessRunning)}
                className={`px-4 py-2 border-b-2 border-solid ${tab === each ? 'border-[--color-surprise] font-bold' : 'border-transparent faint'}`}
                onClick={() => selectTab(each)}
              >
                {tabLabel(each)}
              </button>
            ))}
          </div>
        </div>
        {isAccessOpened ? (
          // (contents: the body and the footer are the dialog's own rows)
          <div id="security-run-panel-access" role="tabpanel" aria-labelledby="security-run-tab-access" className={tab === 'access' ? 'contents' : 'hidden'}>
            <AccessMatrixPanel parentId={parentId} name={name} folders={folders} list={list} hosts={hosts} onRunning={setIsAccessRunning} {...(runMatrix ? { run: runMatrix } : {})} />
          </div>
        ) : null}
        <div id="security-run-panel-checks" role="tabpanel" aria-labelledby="security-run-tab-checks" className={tab === 'checks' ? 'contents' : 'hidden'}>
        <ModalBody className="pad">
          {/* clear of the scroll bar */}
          <div className="pr-6">
          {/* what it will do, until it's doing it: the results want the room */}
          {!started && (
            <p className="faint txt-sm no-margin-top" data-testid="security-run-intro">
              {t('Checks each of these requests as its Security tab does, with the {environment} environment. A GET or HEAD is sent again, changed a little each time, and its answer looked at. Any other request is never sent: it gets what its last response showed. Nothing sent is kept.', { environment: activeEnvironment.name })}
              {' '}
              <strong className="warning">{t("Run it only against an API you're allowed to test.")}</strong>
            </p>
          )}
          {requests && !started && requests.some(({ restricted }) => restricted) && (
            <p className="txt-sm mt-3 mb-0" data-testid="security-run-marked">
              <i className="fa fa-user-shield warning" aria-hidden />
              {' '}
              {t('{count, plural, one {# request is} other {# requests are}} marked as only for some API users. With less privilege is tried on those alone.', { count: requests.filter(({ restricted }) => restricted).length })}
            </p>
          )}
          {requests && !started && (
            <p data-testid="security-run-plan" className="txt-sm font-bold mt-3 mb-0">
              {t('{count, plural, one {# request} other {# requests}}', { count: requests.length })}
              {': '}
              {t('up to {max} requests will be sent.', { max: maxRequests })}
            </p>
          )}
          {tab === 'checks' && !started && sent.length ? <div className="mt-4"><TestHostsField {...hosts.field} disabled={running} /></div> : null}
          {!started ? (
            // the labels in one column and what they set in the next
            <div className="grid grid-cols-[max-content_12rem] items-center gap-x-3 gap-y-3 txt-sm mt-4">
              {others.length ? (
                <label className="contents">
                  <span>{t('As another user:')}</span>
                  <select className="input-box m-0 w-full" disabled={running} value={otherEnvironmentId} onChange={event => setOtherEnvironmentId(event.currentTarget.value)}>
                    <option value="">{t('Not tested')}</option>
                    {others.map(({ _id, name: environment }) => <option key={_id} value={_id}>{environment}</option>)}
                  </select>
                </label>
              ) : null}
              {others.length ? (
                <label className="contents" title={t('For requests only some users may make, such as a folder of admin requests: an environment whose user may not')}>
                  <span>{t('With less privilege:')}</span>
                  <select className="input-box m-0 w-full" disabled={running} value={lowerEnvironmentId} onChange={event => setLowerEnvironmentId(event.currentTarget.value)}>
                    <option value="">{t('Not tested')}</option>
                    {others.map(({ _id, name: environment }) => <option key={_id} value={_id}>{environment}</option>)}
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
                  disabled={running}
                  value={rateLimitRequests}
                  onChange={event => setRateLimitRequests(rateLimitBurst(event.currentTarget.value === '' ? 0 : Number(event.currentTarget.value)))}
                />
              </label>
            </div>
          ) : null}
          {error && <p className="notice error">{error}</p>}
          {started && (
            <section>
              <p data-testid="security-run-summary" className={summary ? (summary.findings.high ? 'danger' : summary.findings.medium || failed ? 'warning' : 'success') : 'faint'}>
                {summary
                  ? `${found.length ? found.map(severity => `${summary.findings[severity]} ${severityLabel(severity)}`).join(', ') : t('Nothing found')} · ${t('{count, plural, one {# request sent} other {# requests sent}}', { count: summary.requests })}${failed ? ` · ${t('{count} could not be tested', { count: failed })}` : ''}${summary.stopped ? ` · ${t('stopped')}` : ''}`
                  : t('Checking: {done} of {total}', { done: items.length, total: requests?.length || 0 })}
              </p>
              <ul aria-label={t('Security check results')} className="list-none m-0 p-0">
                {items.map(item => <ItemRow key={item.requestId} item={item} onOpen={openRequest} keeping={keeping} asSentOf={asSentOf} sentWith={sentWith} />)}
              </ul>
              {summary?.restrictedUntried ? (
                <p className="notice warning txt-sm margin-top-sm" data-testid="security-run-restricted">
                  <i className="fa fa-user-shield" aria-hidden />
                  {' '}
                  {t('{count, plural, one {# request marked as only for some API users was} other {# requests marked as only for some API users were}} not tried with less privilege: no environment was chosen for it.', { count: summary.restrictedUntried })}
                </p>
              ) : null}
              {summary?.inventory ? (
                <details className="margin-top-sm txt-sm" data-testid="security-run-inventory">
                  <summary className="cursor-pointer">
                    {summary.inventory.uncovered.length === 1
                      ? t('1 of the spec\'s {total} operations has no request, so the checks didn\'t reach it', { total: summary.inventory.operations })
                      : summary.inventory.uncovered.length
                        ? t('{count} of the spec\'s {total} operations have no request, so the checks didn\'t reach them', { count: summary.inventory.uncovered.length, total: summary.inventory.operations })
                        : t('Each of the spec\'s {total} operations has a request', { total: summary.inventory.operations })}
                  </summary>
                  <ul aria-label={t('Operations with no request')} className="pad-left selectable">
                    {summary.inventory.uncovered.map(operation => <li key={operation}><code>{operation}</code></li>)}
                  </ul>
                </details>
              ) : null}
              {summary ? (
                <p className="faint txt-sm margin-top-sm">
                  {t('A request with nothing found had none of these problems this once; that does not show the API is secure.')}
                </p>
              ) : null}
            </section>
          )}
        </div>
        </ModalBody>
        <ModalFooter>
          <div className="flex gap-2 min-w-0 overflow-x-auto">
            {summary && (Object.keys(REPORTS) as (keyof typeof REPORTS)[]).map(kind => (
              <button key={kind} className="btn btn--compact modal__footer-secondary" onClick={() => save(kind)}>{REPORTS[kind].button}</button>
            ))}
          </div>
          {running
            ? <button className="btn" onClick={() => controller.current?.abort()}>{t('Stop')}</button>
            : (
              <button className="btn" disabled={!requests?.length || (sent.length > 0 && !hosts.ready)} onClick={start}>
                {started ? t('Run Again (up to {max} requests)', { max: maxRequests }) : t('Run the Checks (up to {max} requests)', { max: maxRequests })}
              </button>
            )}
        </ModalFooter>
        </div>
      </Modal>
      {keeping.modal}
    </OverlayContainer>
  );
};
