import React, { type FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRevalidator, useRouteLoaderData } from 'react-router-dom';

import { type AccessExpectation, type CellState, matrixMaxRequests, refusalTextOf, rolesWithoutUser, SIGNED_OUT_ROLE, withExpectation } from '../../common/access-matrix';
import { database as db } from '../../common/database';
import { t } from '../../common/i18n';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { matrixHtmlReport, matrixJsonReport, matrixMarkdownReport, type MatrixReportPart } from '../../network/access-matrix-report';
import { type AccessMatrixSummary, type MatrixProgress, matrixRows, matrixUsers, rejudge, runAccessMatrix } from '../../network/access-matrix-run';
import type { listRunnableRequests, RunnableRequest } from '../../network/runner';
import type { WorkspaceLoaderData } from '../routes/workspace';
import { saveReport } from '../save-report';
import { AccessMatrixGrid, cameBack, expectationLabel, type GridPlace, STATE_ICONS, stateLabel } from './access-matrix-grid';
import { ModalBody } from './base/modal-body';
import { ModalFooter } from './base/modal-footer';
import { AccessAnswersModal } from './modals/access-answers-modal';
import { TestHostsField, type useTestHosts } from './test-hosts-field';

const REPORTS = {
  html: { button: 'Save HTML', label: 'HTML report', extension: 'html', write: matrixHtmlReport },
  markdown: { button: 'Save Markdown', label: 'Markdown report', extension: 'md', write: matrixMarkdownReport },
  json: { button: 'Save JSON', label: 'JSON report', extension: 'json', write: matrixJsonReport },
};

// what a run found that's worth a look, first
const WORST: CellState[] = ['unexpected', 'unclear', 'untested', 'expected', 'unset'];

interface Props {
  // a folder's id, or the collection's
  parentId: string;
  name: string;
  folders: string[];
  list: typeof listRunnableRequests;
  onRunning: (running: boolean) => void;
  // the window's: its two tabs keep one list
  hosts: ReturnType<typeof useTestHosts>;
  // (replaced in tests)
  run?: typeof runAccessMatrix;
}

/**
 * The access matrix: which of the collection's test users may make which
 * request, and whether the API agrees. What's expected is the requests' own,
 * saved as it's set; what a run finds is here until the window closes.
 */
export const AccessMatrixPanel: FC<Props> = ({ parentId, name, folders, list, onRunning, hosts, run = runAccessMatrix }) => {
  const { workspaceId } = useParams() as { workspaceId: string };
  const { subEnvironments, activeWorkspace } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const { revalidate } = useRevalidator();
  const [requests, setRequests] = useState<RunnableRequest[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [refusalText, setRefusalText] = useState(refusalTextOf(activeWorkspace));
  const [selected, setSelected] = useState<GridPlace>({ row: 0, column: 0 });
  const [finished, setFinished] = useState<{ summary: AccessMatrixSummary; order: string[] }>();
  const [isWorstFirst, setIsWorstFirst] = useState(true);
  const [progress, setProgress] = useState<MatrixProgress>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<{ requestId: string; columnKey: string }>();
  const controller = useRef<AbortController>();
  // a stable dependency for the effect, though the array is new each render
  const folderKey = JSON.stringify(folders);

  useEffect(() => {
    list(parentId, JSON.parse(folderKey)).then(found => {
      setRequests(found);
      setIsLoaded(true);
    });
  }, [list, parentId, folderKey]);
  // closing the window stops the run
  useEffect(() => () => controller.current?.abort(), []);

  const users = useMemo(() => matrixUsers(subEnvironments), [subEnvironments]);
  // after a run, the columns it had: a user can have changed since
  const columns = useMemo(() => finished?.summary.columns || [
    ...users.map(({ environmentId, name, role }) => ({ key: environmentId, name, role })),
    { key: SIGNED_OUT_ROLE, name: t('Signed out'), role: SIGNED_OUT_ROLE },
  ], [finished, users]);
  const allRows = useMemo(() => matrixRows(requests), [requests]);
  const rows = useMemo(() => {
    if (!finished || !isWorstFirst) {
      return allRows;
    }
    const places = new Map(finished.order.map((requestId, index) => [requestId, index]));
    return [...allRows].sort((a, b) => (places.get(a.requestId) ?? 0) - (places.get(b.requestId) ?? 0));
  }, [allRows, finished, isWorstFirst]);
  const summary = finished?.summary;
  const results = useMemo(() => summary && new Map(summary.rows.map(({ requestId }, index) => [requestId, summary.cells[index]])), [summary]);
  const unused = rolesWithoutUser(allRows, users.map(({ role }) => role));
  const most = matrixMaxRequests(allRows, users);

  // One save at a time, each on what's stored by then, so that setting several
  // in a row keeps them all
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback((work: () => Promise<unknown>) => {
    saving.current = saving.current.then(work).catch(err => setError(err instanceof Error ? err.message : String(err)));
    return saving.current;
  }, []);

  const set = (expectation?: AccessExpectation) => {
    const { row, column } = selected;
    const roles = [...new Set((column === -1 ? columns : [columns[column]]).map(({ role }) => role))];
    // (one that's never sent has nothing to compare with: only taken out)
    const ids = new Set((row === -1 ? rows : [rows[row]]).filter(({ notSent }) => !notSent || !expectation).map(({ requestId }) => requestId));
    const changed = (access: Request['access']) => roles.reduce<Request['access']>((now, role) => withExpectation(now, role, expectation), access);
    const next = requests.map(item => ids.has(item.request._id) ? { ...item, request: { ...item.request, access: changed(item.request.access) } } : item);
    setRequests(next);
    setFinished(done => done && { ...done, summary: rejudge(done.summary, next) });
    save(async () => {
      const stored = (await list(parentId, folders)).map(({ request }) => request).filter(({ _id }) => ids.has(_id));
      const modified = Date.now();
      const upsert = stored
        .map(request => ({ ...request, modified, access: changed(request.access) }))
        .filter((request, index) => JSON.stringify(request.access) !== JSON.stringify(stored[index].access));
      if (upsert.length) {
        await db.batchModifyDocs({ upsert, remove: [] });
      }
    });
  };

  const saveRefusalText = () => save(async () => {
    const workspace = await models.workspace.getById(workspaceId);
    const text = refusalText.trim();
    if (workspace && refusalTextOf(workspace) !== text) {
      // (undefined takes it out: a collection without one stays as it was)
      await models.workspace.update(workspace, { accessRefusalText: text || undefined });
      revalidate();
    }
  });

  const start = async () => {
    const abort = new AbortController();
    controller.current = abort;
    setError('');
    setFinished(undefined);
    setProgress(undefined);
    setRunning(true);
    onRunning(true);
    try {
      await saveRefusalText();
      const { checkUrl, pause } = await hosts.start();
      const now = await list(parentId, folders);
      setRequests(now);
      const done = await run({ workspaceId, requests: now, users, checkUrl, pause, signal: abort.signal, onProgress: setProgress });
      const worst = (index: number) => Math.min(...done.cells[index].map(({ state, expectation }) => state === 'untested' && !expectation ? WORST.length : WORST.indexOf(state)));
      const order = done.rows.map(({ requestId }, index) => ({ requestId, worst: worst(index) })).sort((a, b) => a.worst - b.worst).map(({ requestId }) => requestId);
      setFinished({ summary: done, order });
      setSelected({ row: 0, column: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setRunning(false);
    onRunning(false);
  };

  const open = ({ row, column }: GridPlace) => {
    if (summary && row >= 0 && column >= 0 && !rows[row].notSent) {
      setOpened({ requestId: rows[row].requestId, columnKey: columns[column].key });
    }
  };

  const row = rows[selected.row];
  const column = columns[selected.column];
  const cell = row && column && results?.get(row.requestId)?.[selected.column];
  const columnName = column && (column.key ? `${column.name} (${column.role})` : t('Signed out'));
  const target = row && column
    ? t('{request}, {user}', { request: row.name, user: columnName })
    : row ? t('{request}, every user', { request: row.name })
      : column ? t('Every request, {user}', { user: columnName })
        : t('Every request, every user');

  if (isLoaded && !users.length) {
    return (
      <>
        <ModalBody className="pad">
          <p className="mt-0" data-testid="access-matrix-no-users">{t('The access matrix sends each request as each of your test users, and signed out, and shows who was let in where they should not be.')}</p>
          <p>{t('This collection has no test users yet. In Manage Environments, mark an environment for each user as a test user, and say what its role is.')}</p>
          {unused.length ? <p className="faint">{t('The requests expect something of these roles already: {roles}', { roles: unused.join(', ') })}</p> : null}
        </ModalBody>
        <ModalFooter><span /></ModalFooter>
      </>
    );
  }

  return (
    <>
      <ModalBody className="pad">
        {/* clear of the scroll bar */}
        <div className="pr-6 flex flex-col gap-4">
          {!running && !summary && (
            <>
              <p className="faint txt-sm m-0" data-testid="access-matrix-intro">
                {t("Sends each GET and HEAD as each test user, and signed out, and compares the answers with what's expected below. No other request is sent for itself, but a tag that asks for another request's response sends that one, whatever its method. No answer is kept, but what those tags get, tokens, and variables a script saves are stored as they are for a normal send.")}
                {' '}
                {t('Sign each user in first, in Manage Environments: the run does not.')}
                {' '}
                <strong className="warning">{t("Run it only against an API you're allowed to test.")}</strong>
              </p>
              <TestHostsField {...hosts.field} disabled={running} />
              <div className="grid grid-cols-[max-content_minmax(0,24rem)] items-center gap-x-3 gap-y-3 txt-sm">
                <label className="contents" title={t('For an API that answers 200 and says no in the body. Leave it empty if yours answers 401 or 403.')}>
                  <span>{t('Text that means refused:')}</span>
                  <input type="text" className="input-box m-0 w-full" placeholder={t('none')} value={refusalText} onChange={event => setRefusalText(event.currentTarget.value)} onBlur={saveRefusalText} />
                </label>
              </div>
            </>
          )}
          {error && <p className="notice error m-0">{error}</p>}
          {running && (
            <p className="m-0 faint" role="status" data-testid="access-matrix-progress">
              {progress ? t('Sending {sent} of up to {total}, as {user}', { sent: progress.sent, total: progress.total, user: progress.column }) : t('Starting…')}
            </p>
          )}
          {summary && (
            <div data-testid="access-matrix-summary" role="status">
              <p className={`m-0 font-bold ${summary.counts.unexpected ? 'danger' : summary.counts.unsettled || summary.untestable.length || summary.stopped ? 'warning' : 'success'}`}>
                {t('{unexpected} not as expected, {expected} as expected, {unclear} unclear, {untested} not tested', { ...summary.counts })}
                {' · '}
                {t('{count, plural, one {# request answered} other {# requests answered}}', { count: summary.answered })}
              </p>
              {summary.stopped ? <p className="warning m-0 mt-2">{summary.stopped}</p> : null}
              {summary.untestable.map(({ key, name, note }) => (
                <p key={key} className="warning m-0 mt-2"><strong>{t('{user} could not be tested.', { user: name })}</strong> {note}</p>
              ))}
              {summary.bodiesLeftOut ? <p className="faint txt-sm m-0 mt-2">{t('Some answers are too many to keep: their bodies were left out.')}</p> : null}
            </div>
          )}
          {unused.length ? (
            <p className="warning txt-sm m-0" data-testid="access-matrix-unused-roles">
              {t('The requests also expect something of roles that no test user has: {roles}. Those are not tested.', { roles: unused.join(', ') })}
            </p>
          ) : null}
          {isLoaded && !rows.length ? <p className="faint m-0">{t('There are no HTTP requests here.')}</p> : null}
          {rows.length ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 txt-sm" role="toolbar" aria-label={t("What's expected")}>
                <span className="min-w-0 force-wrap" data-testid="access-matrix-target">{target}</span>
                <span className="flex gap-2">
                  <button type="button" className="btn btn--compact btn--outlined" disabled={running} title={t('Or press A')} onClick={() => set('allowed')}>{expectationLabel('allowed')}</button>
                  <button type="button" className="btn btn--compact btn--outlined" disabled={running} title={t('Or press R')} onClick={() => set('refused')}>{expectationLabel('refused')}</button>
                  <button type="button" className="btn btn--compact btn--outlined" disabled={running} title={t('Or press N')} onClick={() => set()}>{expectationLabel()}</button>
                </span>
                {summary ? (
                  <label className="flex items-center gap-2 ml-auto cursor-pointer">
                    <input
                      type="checkbox"
                      className="m-0"
                      checked={isWorstFirst}
                      onChange={event => {
                        setIsWorstFirst(event.currentTarget.checked);
                        setSelected({ row: 0, column: 0 });
                      }}
                    />
                    {t('Mismatches first')}
                  </label>
                ) : null}
              </div>
              <AccessMatrixGrid rows={rows} columns={columns} results={results} selected={selected} onSelect={setSelected} onSet={set} onOpen={open} disabled={running} />
              <p className="faint txt-sm m-0">
                {summary
                  ? t('Arrow keys move, Enter shows the answers, and A, R and N set what is expected.')
                  : t('Select a request, a user or one cell, and say what is expected. Arrow keys move, and A, R and N set it.')}
              </p>
              {cell ? (
                <div className="txt-sm" data-testid="access-matrix-detail" aria-live="polite">
                  <i className={`fa ${STATE_ICONS[cell.state]}`} aria-hidden />
                  {' '}
                  <strong>{cell.state === 'unset' ? cameBack(cell) : stateLabel(cell.state)}</strong>
                  {' '}
                  <span className="selectable">{cell.note}</span>
                  {row.notSent ? null : <button type="button" className="btn btn--compact btn--outlined margin-left-sm" onClick={() => open(selected)}>{t('Compare the Answers')}</button>}
                </div>
              ) : null}
            </div>
          ) : null}
          {summary ? <p className="faint txt-sm m-0">{t('This is what each user was answered this once; it does not show that the API is secure.')}</p> : null}
        </div>
        {opened && summary ? <AccessAnswersModal workspaceId={workspaceId} summary={summary} {...opened} onHide={() => setOpened(undefined)} /> : null}
      </ModalBody>
      <ModalFooter>
        <div className="flex gap-2 min-w-0 overflow-x-auto">
          {summary && (Object.keys(REPORTS) as (keyof typeof REPORTS)[]).map(kind => (
            <button
              key={kind}
              className="btn btn--compact modal__footer-secondary"
              onClick={() => {
                const part: MatrixReportPart = { name, summary };
                saveReport({ title: `Save ${REPORTS[kind].label}`, defaultPath: `${name.replace(/[\\/:*?"<>|]/g, '-')}-access.${REPORTS[kind].extension}` }, () => REPORTS[kind].write([part]));
              }}
            >
              {REPORTS[kind].button}
            </button>
          ))}
        </div>
        {running
          ? <button className="btn" onClick={() => controller.current?.abort()}>{t('Stop')}</button>
          : (
            <div className="flex gap-2">
              {/* the hosts and the text again, before another run */}
              {summary ? <button className="btn" onClick={() => setFinished(undefined)}>{t('Back to Setup')}</button> : null}
              {summary ? null : <button className="btn" disabled={!hosts.ready || !most} onClick={start}>{t('Run the Matrix (up to {max} requests)', { max: most })}</button>}
            </div>
          )}
      </ModalFooter>
    </>
  );
};
