import React, { type FC, Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { keptFinding } from '../../../common/findings';
import { customPayloads, FUZZ_LISTS, type FuzzMode, fuzzPlanSize, type FuzzPoint } from '../../../common/fuzz';
import { t } from '../../../common/i18n';
import { isSafeToRepeat } from '../../../common/security-tests';
import { fuzzCsv, fuzzJson } from '../../../network/fuzz-report';
import { FUZZ_MAX_ATTEMPTS, type FuzzAttemptResult, type FuzzRunSummary, listFuzzPoints, runFuzz } from '../../../network/fuzz-run';
import { saveReport } from '../../save-report';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { useKeeping } from '../keep-finding';
import { TestHostsField, useTestHosts } from '../test-hosts-field';

interface Props {
  request: { _id: string; name: string; method: string };
  workspaceId: string;
  // the active one, which it's sent with
  environmentId: string;
  // (the run's: replaced in tests)
  list?: typeof listFuzzPoints;
  run?: typeof runFuzz;
}

const shown = (payload: string) => payload.length > 80 ? `${payload.slice(0, 77)}… (${payload.length} characters)` : payload;

// attempts arriving in a burst are shown together, this often
const SHOW_ATTEMPTS_EVERY = 100;

// two attempts are of one finding when the same kind of payload went in the same place
const partOf = ({ pointId, payload }: FuzzAttemptResult) => `${pointId} ${FUZZ_LISTS.find(({ payloads }) => payloads.some(({ value }) => value === payload))?.id || 'custom'}`;

const AttemptRow: FC<{ attempt: FuzzAttemptResult; isKept: boolean; onKeep: (attempt: FuzzAttemptResult) => void }> = memo(({ attempt, isKept, onKeep }) => {
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr
        className={`cursor-pointer ${attempt.notable ? 'font-bold' : ''}`}
        data-testid={`fuzz-attempt-${attempt.index}`}
        onClick={() => setOpen(!open)}
      >
        <td className="faint">{attempt.index}</td>
        <td>{attempt.position}</td>
        <td><code className="txt-sm">{shown(attempt.payload)}</code></td>
        <td className={attempt.statusCode >= 500 ? 'danger' : attempt.statusCode >= 400 ? 'warning' : ''}>{attempt.statusCode || '—'}</td>
        <td>{attempt.bytes}</td>
        <td>{Math.round(attempt.elapsed)}</td>
        <td className={attempt.notable ? 'warning' : 'faint'}>
          {attempt.error ? <span className="danger">{attempt.error}</span> : attempt.flags.map(({ label }) => label).join('; ')}
        </td>
        <td>
          <button
            type="button"
            className="btn btn--micro btn--outlined"
            title={t('Keep it as a finding: what was sent and which status came back')}
            aria-label={isKept ? t('Keep attempt {index} again', { index: attempt.index }) : t('Keep attempt {index}', { index: attempt.index })}
            onClick={event => {
              // (a click on the row opens it)
              event.stopPropagation();
              onKeep(attempt);
            }}
          >
            {isKept ? t('Keep Again') : t('Keep')}
          </button>
        </td>
      </tr>
      {open ? (
        <tr>
          <td />
          <td colSpan={7}>
            <pre className="selectable txt-sm whitespace-pre-wrap break-words m-0" aria-label={t('The start of the answer to attempt {index}', { index: attempt.index })}>
              {attempt.snippet || t('(no body)')}
            </pre>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
});
AttemptRow.displayName = 'AttemptRow';

// Fuzzing one request (common/fuzz.ts): choose where the payloads go and which
// ones, see how many requests that is, and send them. The request's scripts
// run for every attempt, so they can sign what's sent, say what counts, and
// clean up after an attempt that made something.
export const FuzzModal: FC<ModalProps & Props> = ({ request, workspaceId, environmentId, onHide, list = listFuzzPoints, run = runFuzz }) => {
  const modalRef = useRef<ModalHandle>(null);
  const [points, setPoints] = useState<FuzzPoint[]>();
  // as it's sent, for a finding's place
  const [url, setUrl] = useState('');
  const { kept: findings, ask, modal } = useKeeping(workspaceId);
  const [chosenPoints, setChosenPoints] = useState<Set<string>>(new Set());
  const [chosenLists, setChosenLists] = useState<Set<string>>(new Set(['sql', 'types', 'fields']));
  const [custom, setCustom] = useState('');
  const [mode, setMode] = useState<FuzzMode>('one');
  const [allowed, setAllowed] = useState(false);
  const [attempts, setAttempts] = useState<FuzzAttemptResult[]>([]);
  const [summary, setSummary] = useState<FuzzRunSummary>();
  const [running, setRunning] = useState(false);
  const [onlyNotable, setOnlyNotable] = useState(false);
  const [error, setError] = useState('');
  const hosts = useTestHosts({ workspaceId, requestIds: [request._id], environmentIds: [environmentId] });
  const controller = useRef<AbortController>();
  const unshown = useRef<FuzzAttemptResult[]>([]);
  const showTimer = useRef<ReturnType<typeof setTimeout>>();
  const showAttempts = () => {
    clearTimeout(showTimer.current);
    showTimer.current = undefined;
    const arrived = unshown.current;
    unshown.current = [];
    if (arrived.length) {
      setAttempts(sent => [...sent, ...arrived]);
    }
  };
  useEffect(() => () => clearTimeout(showTimer.current), []);

  useEffect(() => {
    modalRef.current?.show();
    list(request._id, environmentId)
      .then(({ points: found, url: rendered }) => {
        setPoints(found);
        setUrl(rendered);
        setChosenPoints(new Set(found.filter(point => point.suggested).map(({ id }) => id)));
      })
      .catch(err => setError(err instanceof Error ? err.message : String(err)));
  }, [list, request._id, environmentId]);

  const payloads = useMemo(
    () => [...FUZZ_LISTS.filter(({ id }) => chosenLists.has(id)).flatMap(({ payloads: listed }) => listed), ...customPayloads(custom)],
    [chosenLists, custom],
  );
  const planned = useMemo(
    () => Math.min(FUZZ_MAX_ATTEMPTS, fuzzPlanSize((points || []).filter(({ id }) => chosenPoints.has(id)), payloads, mode)),
    [points, chosenPoints, payloads, mode],
  );
  // a request that changes things changes them once for every attempt
  const writes = !isSafeToRepeat(request.method);
  const started = running || attempts.length > 0;

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) {
      next.add(id);
    }
    return next;
  };

  const start = async () => {
    controller.current = new AbortController();
    setAttempts([]);
    setSummary(undefined);
    setError('');
    setRunning(true);
    try {
      const { checkUrl, pause } = await hosts.start();
      if (controller.current.signal.aborted) {
        setRunning(false);
        return;
      }
      const done = await run(request._id, {
        environmentId,
        pointIds: [...chosenPoints],
        payloads,
        mode,
        delay: pause,
        checkUrl,
        signal: controller.current.signal,
        onAttempt: attempt => {
          unshown.current.push(attempt);
          showTimer.current ??= setTimeout(showAttempts, SHOW_ATTEMPTS_EVERY);
        },
      });
      showAttempts();
      setSummary(done);
      setOnlyNotable(done.notable > 0);
    } catch (err) {
      showAttempts();
      setError(err instanceof Error ? err.message : String(err));
    }
    setRunning(false);
  };

  const { _id: requestId, name: requestName, method } = request;
  const keep = useCallback((attempt: FuzzAttemptResult) => {
    const { position, payload, statusCode, error: failure, flags } = attempt;
    const labels = flags.map(({ label }) => label).join('; ');
    ask({
      request: { _id: requestId, name: requestName, method },
      finding: {
        id: '',
        severity: 'medium',
        title: `Fuzzing ${position}: ${labels || failure || `answered ${statusCode}`}`,
        detail: 'A payload in place of a value got an answer worth a look. That is a place to look, not a proven fault.',
        owasp: '',
        evidence: `${position}, with ${payload.slice(0, 200)}`,
      },
      source: 'fuzz',
      part: partOf(attempt),
      environmentId,
      evidence: () => ({ url, said: labels, exchange: { method, url, statusCode, headers: [], body: '', ...(failure ? { error: failure } : {}) } }),
      knownSecrets: null,
    });
  }, [ask, requestId, requestName, method, environmentId, url]);

  const save = async (kind: 'csv' | 'json') => {
    if (!summary) {
      return;
    }
    await saveReport({
      title: kind === 'csv' ? 'Save CSV' : 'Save JSON',
      defaultPath: `${request.name.replace(/[\\/:*?"<>|]/g, '-')}-fuzz.${kind}`,
    }, () => kind === 'csv' ? fuzzCsv(summary) : fuzzJson(summary, request.name));
  };

  // closing it stops the run
  const hide = () => {
    controller.current?.abort();
    onHide?.();
  };

  const visible = onlyNotable ? attempts.filter(({ notable }) => notable) : attempts;

  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal ref={modalRef} onHide={hide} wide tall={started}>
        <ModalHeader>{t('Fuzz: {name}', { name: request.name })}</ModalHeader>
        <ModalBody className="pad">
          {/* clear of the scroll bar */}
          <div className="pr-6">
          {!started && (
            <div className="flex flex-col gap-5">
              <p className="faint txt-sm m-0">
                {t("Sends this request many times, each with one value swapped for a payload, and compares the answers with the request's own. Its scripts run for every attempt, with fuzzPayload, fuzzPosition and fuzzAttempt as variables: an after-response script's failed test marks an attempt, and it can clean up what an attempt made. Nothing sent is kept.")}
                {' '}
                <strong className="warning">{t("Run it only against an API you're allowed to test.")}</strong>
              </p>
              <div className="flex gap-10 items-start">
                <fieldset className="flex-1 border-0 p-0 m-0 min-w-0">
                  <legend className="font-bold p-0 mb-3">{t('Where')}</legend>
                  {!points && !error ? <p className="faint txt-sm">{t('Reading the request…')}</p> : null}
                  {points && !points.length ? <p className="faint txt-sm">{t('This request has no values to put a payload in.')}</p> : null}
                  <ul aria-label={t('Positions')} className="list-none m-0 p-0 pr-2 flex flex-col gap-2 max-h-[16rem] overflow-y-auto">
                    {(points || []).map(point => (
                      <li key={point.id}>
                        <label className="flex items-center gap-3 txt-sm cursor-pointer">
                          <input type="checkbox" className="m-0 flex-shrink-0" checked={chosenPoints.has(point.id)} onChange={() => setChosenPoints(toggle(chosenPoints, point.id))} />
                          <span className="truncate" title={point.original}>{point.label}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <div className="grid grid-cols-[max-content_12rem] items-center gap-x-3 gap-y-3 txt-sm mt-5">
                    <label className="contents" title={t('One at a time shows which input is at fault. All at once puts each payload in every position together. Every combination tries each mix of payloads over the positions, and grows fast.')}>
                      <span>{t('Positions:')}</span>
                      <select className="input-box m-0 w-full" value={mode} onChange={event => setMode(event.currentTarget.value as FuzzMode)}>
                        <option value="one">{t('One at a time')}</option>
                        <option value="together">{t('All at once')}</option>
                        <option value="combinations">{t('Every combination')}</option>
                      </select>
                    </label>
                  </div>
                </fieldset>
                <fieldset className="flex-1 border-0 p-0 m-0 min-w-0">
                  <legend className="font-bold p-0 mb-3">{t('With')}</legend>
                  <ul aria-label={t('Payload lists')} className="list-none m-0 p-0 flex flex-col gap-2">
                    {FUZZ_LISTS.map(({ id, name, about, payloads: listed }) => (
                      <li key={id}>
                        <label className="flex items-center gap-3 txt-sm cursor-pointer" title={about}>
                          <input type="checkbox" className="m-0 flex-shrink-0" checked={chosenLists.has(id)} onChange={() => setChosenLists(toggle(chosenLists, id))} />
                          <span>{name}</span>
                          <span className="faint">{listed.length}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <label className="txt-sm flex flex-col gap-2 mt-5">
                    {t('Your own, one a line (name=value adds a field to a JSON body)')}
                    <textarea className="input-box w-full font-mono txt-sm p-2 m-0" rows={3} value={custom} onChange={event => setCustom(event.currentTarget.value)} />
                  </label>
                </fieldset>
              </div>
              <TestHostsField {...hosts.field} />
              <p data-testid="fuzz-plan" className="txt-sm font-bold m-0">
                {t('{count, plural, one {# attempt} other {# attempts}}, and the request once as it is.', { count: planned })}
                {planned >= FUZZ_MAX_ATTEMPTS ? ` ${t('A run sends {max} at most.', { max: FUZZ_MAX_ATTEMPTS })}` : ''}
              </p>
              {writes ? (
                <label className="warning flex items-start gap-3 txt-sm text-left m-0 cursor-pointer">
                  <input type="checkbox" className="m-0 mt-1 flex-shrink-0" checked={allowed} onChange={event => setAllowed(event.currentTarget.checked)} />
                  <span>
                    {t('This is a {method}: every attempt may change data on the server. I am allowed to test this API, and what the attempts make or change can be put right.', { method: request.method })}
                  </span>
                </label>
              ) : null}
            </div>
          )}
          {error && <p className="notice error">{error}</p>}
          {started && (
            <section>
              <p data-testid="fuzz-summary" className={summary ? (summary.notable ? 'warning' : 'success') : 'faint'}>
                {summary
                  ? `${summary.notable ? t('{count, plural, one {# attempt is} other {# attempts are}} worth a look', { count: summary.notable }) : t('Nothing stood out')} · ${t('{count, plural, one {# request sent} other {# requests sent}}', { count: summary.requests })} · ${t('the request itself got {status}', { status: summary.baseline.statusCode || summary.baseline.error || t('no answer') })}${summary.stopped ? ` · ${t('stopped')}` : ''}`
                  : t('Sending: {done} of {total}', { done: attempts.length, total: planned })}
              </p>
              <label className="flex items-center gap-3 txt-sm my-3 cursor-pointer">
                <input type="checkbox" className="m-0 flex-shrink-0" checked={onlyNotable} onChange={event => setOnlyNotable(event.currentTarget.checked)} />
                {t('Only those worth a look')}
              </label>
              <table className="table--fancy table--striped table--compact w-full txt-sm" aria-label={t('Fuzz attempts')}>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{t('Where')}</th>
                    <th>{t('Payload')}</th>
                    <th>{t('Status')}</th>
                    <th>{t('Bytes')}</th>
                    <th>ms</th>
                    <th>{t('What it showed')}</th>
                    <th><span className="sr-only">{t('Keep')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(attempt => <AttemptRow key={attempt.index} attempt={attempt} isKept={Boolean(keptFinding(findings, request._id, 'fuzz', '', partOf(attempt)))} onKeep={keep} />)}
                </tbody>
              </table>
              {summary ? (
                <p className="faint txt-sm margin-top-sm">
                  {t("An attempt that stood out is a place to look, not a proven fault; one that didn't found nothing this once.")}
                </p>
              ) : null}
            </section>
          )}
        </div>
        </ModalBody>
        <ModalFooter>
          <div className="margin-left flex gap-2">
            {summary ? (
              <>
                <button className="btn btn--compact modal__footer-secondary" onClick={() => save('csv')}>Save CSV</button>
                <button className="btn btn--compact modal__footer-secondary" onClick={() => save('json')}>Save JSON</button>
                <button
                  className="btn btn--compact modal__footer-secondary"
                  onClick={() => {
 setAttempts([]); setSummary(undefined);
}}
                >{t('Change What Is Sent')}</button>
              </>
            ) : null}
          </div>
          {running
            ? <button className="btn" onClick={() => controller.current?.abort()}>{t('Stop')}</button>
            : (
              <button className="btn" disabled={!planned || !hosts.ready || (writes && !allowed)} onClick={start}>
                {t('{count, plural, one {Send # Request} other {Send # Requests}}', { count: planned + 1 })}
              </button>
            )}
        </ModalFooter>
      </Modal>
      {modal}
    </OverlayContainer>
  );
};
