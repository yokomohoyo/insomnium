// Runs the access matrix: sends each GET and HEAD as each of the collection's
// test users, and signed out, one at a time, and has common/access-matrix.ts
// say what the answers mean. No answer is kept: what a cell shows is in memory,
// for as long as the summary is.
import {
  countCells,   expectationFor, judgeMatrix, type MatrixAnswer, type MatrixCell, type MatrixColumn, type MatrixCounts, type MatrixFacts, matrixMaxRequests, type MatrixRow,
proofOf, proofRow, refusalTextOf, rolesWithoutUser, SIGNED_OUT_ROLE, whyNotSent,
} from '../common/access-matrix';
import { database as db } from '../common/database';
import { shownUrl } from '../common/shown-url';
import { testUserOf } from '../common/test-users';
import type { BaseModel } from '../models';
import * as models from '../models';
import type { Environment } from '../models/environment';
import { isEventStreamRequest, type Request } from '../models/request';
import { type RunnableRequest, sleep } from './runner';
import { openTestUser, sendAsTestUser, signInTestUser, type TestExchange, type TestScope, type TestUserColumn } from './test-send';

// a run stops after this many 429s and 5xx in a row: the API isn't coping
const STOP_AFTER = 5;
// how much of each answer is kept to look at, and of all of them
const KEPT_BODY = 64 * 1024;
const KEPT_IN_ALL = 32 * 1024 * 1024;

export interface MatrixUser {
  environmentId: string;
  name: string;
  role: string;
  signInRequestId?: string;
  checkRequestId?: string;
}

export const matrixUsers = (environments: Environment[]): MatrixUser[] => environments.flatMap(environment => {
  const user = testUserOf(environment);
  return user ? [{ environmentId: environment._id, name: environment.name, ...user }] : [];
});

export const matrixRows = (requests: RunnableRequest[]): MatrixRow[] => requests.map(({ request, folders, restricted }) => {
  const notSent = whyNotSent(request, isEventStreamRequest(request));
  return {
    requestId: request._id,
    name: request.name,
    folders,
    method: request.method,
    url: shownUrl(request.url),
    ...(request.access ? { access: request.access } : {}),
    ...(restricted ? { restricted: true } : {}),
    ...(notSent ? { notSent } : {}),
  };
});

/** Every request a run may send, with the users' checks: the ones whose hosts are asked about */
export const matrixRequestIds = (rows: MatrixRow[], users: MatrixUser[], signsIn = false) => [...new Set([
  ...rows.filter(({ notSent }) => !notSent).map(({ requestId }) => requestId),
  ...users.flatMap(({ checkRequestId, signInRequestId }) => [checkRequestId, signsIn ? signInRequestId : undefined].filter((id): id is string => Boolean(id))),
])];

/** An answer as it's kept to look at */
export interface KeptAnswer {
  statusCode: number;
  headers: { name: string; value: string }[];
  // left out when the run had kept as much as it may
  body?: string;
  // the body was longer than this
  bodyCut?: boolean;
  error?: string;
  // signed out: the names of what was taken out of the request
  removed: string[];
}

export interface AccessMatrixSummary {
  // what it was judged from: expectations changed afterwards are held against it again (rejudge)
  facts: MatrixFacts;
  rows: MatrixRow[];
  columns: MatrixColumn[];
  // by row, then by column
  cells: MatrixCell[][];
  counts: MatrixCounts;
  // the columns whose user could not be tested, by key, and why
  untestable: { key: string; name: string; role: string; note: string }[];
  // how many requests got an answer
  answered: number;
  // why the run ended early, when it did
  stopped?: string;
  // roles with expectations that no test user has
  rolesWithoutUser: string[];
  refusalText: string;
  // by column key and request id
  kept: Map<string, Map<string, KeptAnswer>>;
  // some bodies weren't kept, for room
  bodiesLeftOut: boolean;
}

type Judged = 'facts' | 'rows' | 'columns' | 'cells' | 'counts' | 'untestable' | 'rolesWithoutUser';

const judge = (facts: MatrixFacts): Pick<AccessMatrixSummary, Judged> => {
  const { rows, columns } = facts;
  const cells = judgeMatrix(facts);
  return {
    facts,
    rows,
    columns,
    cells,
    counts: countCells(rows, cells),
    untestable: columns.flatMap(column => {
      const { state, note } = proofOf(facts, column);
      return state === 'failed' ? [{ key: column.key, name: column.name, role: column.role, note }] : [];
    }),
    rolesWithoutUser: rolesWithoutUser(rows, columns.map(({ role }) => role)),
  };
};

/** A finished run against the expectations the requests have now. Nothing is sent. */
export const rejudge = (summary: AccessMatrixSummary, requests: RunnableRequest[]): AccessMatrixSummary => {
  const now = new Map(matrixRows(requests).map(row => [row.requestId, row]));
  return {
    ...summary,
    ...judge({ ...summary.facts, rows: summary.facts.rows.map(({ access: _access, restricted: _restricted, ...row }) => {
      const { access, restricted } = now.get(row.requestId) || {};
      return { ...row, ...(access ? { access } : {}), ...(restricted ? { restricted } : {}) };
    }) }),
  };
};

export interface MatrixProgress {
  // sent so far, of at most `total`
  sent: number;
  total: number;
  // who it's being sent as
  column: string;
}

export interface AccessMatrixOptions extends TestScope {
  workspaceId: string;
  requests: RunnableRequest[];
  users: MatrixUser[];
  // environments that aren't sent as, to tell a user's own values from what everyone sends
  compareWith?: string[];
  // signs each user that has a sign-in request in first, into the run's own cookies
  signIn?: boolean;
  // ms between sends
  pause?: number;
  onProgress?: (progress: MatrixProgress) => void;
  // (network/test-send.ts's: replaced in tests)
  open?: typeof openTestUser;
  send?: typeof sendAsTestUser;
  signInWith?: typeof signInTestUser;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

// what a request sends: if it's edited during the run, its answers as two users
// aren't to the same request
const asSent = ({ method, url, headers, parameters, segmentParams, authentication, body, preRequestScript }: Request) =>
  JSON.stringify([method, url, headers, parameters, segmentParams, authentication, body, preRequestScript]);

// the run is over, for everyone
class Ended extends Error {}

export async function runAccessMatrix({
  workspaceId, requests, users, compareWith = [], signIn = false, pause = 0, checkUrl, signal, onProgress,
  open = openTestUser, send = sendAsTestUser, signInWith = signInTestUser,
}: AccessMatrixOptions): Promise<AccessMatrixSummary> {
  if (!users.length) {
    throw new Error('The collection has no test users: mark an environment as one first.');
  }
  const refusalText = refusalTextOf(await models.workspace.getById(workspaceId));
  const rows = matrixRows(requests);
  const sendable = rows.filter(({ notSent }) => !notSent);
  const written = new Map(requests.map(({ request }) => [request._id, asSent(request)]));
  const scope: TestScope = { checkUrl, signal };
  const signedOut: MatrixColumn = { key: SIGNED_OUT_ROLE, name: 'Signed out', role: SIGNED_OUT_ROLE };
  const userColumns = users.map(({ environmentId, name, role }): MatrixColumn => ({ key: environmentId, name, role }));
  const facts: MatrixFacts = { rows, columns: [...userColumns, signedOut], answers: new Map() };
  const total = matrixMaxRequests(rows, users) + (signIn ? users.filter(({ signInRequestId }) => signInRequestId).length : 0);

  const kept = new Map<string, Map<string, KeptAnswer>>();
  let room = KEPT_IN_ALL;
  let bodiesLeftOut = false;
  let sent = 0;
  let answered = 0;
  let failing = 0;

  // one send, whoever it's as
  const next = async (column: MatrixColumn, sending: () => Promise<TestExchange>) => {
    if (sent) {
      await sleep(pause, signal);
    }
    if (signal?.aborted) {
      throw new Ended('The run was stopped.');
    }
    onProgress?.({ sent: ++sent, total, column: column.name });
    let exchange;
    try {
      exchange = await sending();
    } catch (err) {
      throw signal?.aborted ? new Ended('The run was stopped.') : err;
    }
    // (what a stop cut short isn't an answer)
    if (signal?.aborted) {
      throw new Ended('The run was stopped.');
    }
    answered += exchange.statusCode ? 1 : 0;
    failing = exchange.statusCode === 429 || exchange.statusCode >= 500 ? failing + 1 : 0;
    return exchange;
  };

  const answerOf = (exchange: TestExchange): MatrixAnswer => ({
    statusCode: exchange.statusCode,
    method: exchange.method,
    url: exchange.url,
    credentials: exchange.credentials,
    ...(exchange.authHash ? { authHash: exchange.authHash } : {}),
    ...(exchange.authTokenOf ? { authTokenOf: exchange.authTokenOf } : {}),
    ...(exchange.removedBeside ? { removedBeside: exchange.removedBeside } : {}),
    cookiesGiven: exchange.headers.filter(({ name }) => name.toLowerCase() === 'set-cookie').map(({ value }) => value.split('=')[0].trim()),
    ...(exchange.error ? { error: exchange.error } : {}),
    ...(exchange.redirectTo ? { redirectTo: exchange.redirectTo } : {}),
    ...(refusalText ? { refusalText: exchange.body.includes(refusalText) ? 'found' : exchange.bodyCut ? 'unknown' : 'absent' } : {}),
  });

  const keep = (column: MatrixColumn, requestId: string, { statusCode, headers, body, bodyCut, error, removed }: TestExchange) => {
    const start = body.slice(0, KEPT_BODY);
    const size = Buffer.byteLength(start);
    const fits = size <= room;
    if (fits) {
      room -= size;
    } else {
      bodiesLeftOut = true;
    }
    const answers = kept.get(column.key) || new Map<string, KeptAnswer>();
    kept.set(column.key, answers.set(requestId, {
      statusCode, headers, removed, ...(error ? { error } : {}),
      ...(fits ? { body: start, ...(bodyCut || start.length < body.length ? { bodyCut: true } : {}) } : {}),
    }));
  };

  const endIfFailing = () => {
    if (failing >= STOP_AFTER) {
      throw new Ended(`The run stopped early: ${STOP_AFTER} answers in a row were 429 or a server error.`);
    }
  };

  // every row (and a signed out caller's besides), as one column
  const sendRows = async (column: MatrixColumn, as: TestUserColumn, requestIds: string[], optionsOf: (requestId: string) => Parameters<typeof sendAsTestUser>[3]) => {
    const answers = new Map<string, MatrixAnswer>();
    facts.answers.set(column.key, answers);
    for (const requestId of requestIds) {
      const request = await models.request.getById(requestId);
      const was = written.get(requestId);
      // (never sent as something else: a GET may be a DELETE by now)
      const notSent = !request
        ? 'It was deleted during the run.'
        : was && was !== asSent(request)
          ? 'It was changed during the run.'
          : whyNotSent(request, isEventStreamRequest(request));
      if (notSent) {
        answers.set(requestId, { statusCode: 0, method: '', url: '', credentials: [], notSent });
        continue;
      }
      const exchange = await next(column, () => send(requestId, as, scope, optionsOf(requestId)));
      answers.set(requestId, answerOf(exchange));
      keep(column, requestId, exchange);
      endIfFailing();
    }
  };

  // (what tells a user's own credentials from what everyone sends)
  const otherThan = (user: MatrixUser) => [...users.map(({ environmentId }) => environmentId), ...compareWith].filter(id => id !== user.environmentId);

  // the check a user has chosen, or why it can't be used: its request may be gone, or one that isn't sent
  const chosenCheck = async (checkRequestId: string): Promise<MatrixColumn['check']> => {
    const request = await models.request.getById(checkRequestId);
    const inCollection = request && (await db.withAncestors<BaseModel>(request, [models.requestGroup.type, models.workspace.type])).some(({ _id }) => _id === workspaceId);
    if (!request || !inCollection) {
      throw new Error("Its check request isn't in this collection any more: choose another in Manage Environments.");
    }
    const why = whyNotSent(request, isEventStreamRequest(request));
    if (why) {
      throw new Error(`Its check request, "${request.name}", can't be used. ${why}`);
    }
    return { requestId: request._id, name: request.name, chosen: true };
  };

  // as one column, whose own trouble (its environment deleted, say) ends it and not the run
  const inColumn = async (column: MatrixColumn, work: () => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      if (err instanceof Ended) {
        throw err;
      }
      column.error = messageOf(err);
    }
  };

  for (const [index, { checkRequestId }] of users.entries()) {
    if (checkRequestId) {
      await inColumn(userColumns[index], async () => {
        userColumns[index].check = await chosenCheck(checkRequestId);
      });
    }
  }

  try {
    // Signed out first: its answers show which requests need a user at all,
    // which is what a user without a check request is checked with
    await inColumn(signedOut, async () => {
      const ids = new Set(sendable.map(({ requestId }) => requestId));
      const besides = new Set(userColumns.flatMap(({ check }) => check && !ids.has(check.requestId) ? [check.requestId] : []));
      const byId = new Map(rows.map(row => [row.requestId, row]));
      // rendered as someone it works for, and then without who they are
      const like = (requestId: string) => {
        const row = byId.get(requestId);
        const user = (row && users.find(({ role }) => expectationFor(row, role) === 'allowed')) || users.find(({ checkRequestId }) => checkRequestId === requestId) || users[0];
        return { signedOutLike: user.environmentId, otherEnvironmentIds: otherThan(user) };
      };
      await sendRows(signedOut, await open(workspaceId, null), [...ids, ...besides], like);
    });

    for (const [index, user] of users.entries()) {
      const column = userColumns[index];
      if (column.error) {
        continue;
      }
      await inColumn(column, async () => {
        const as = await open(workspaceId, user.environmentId);
        if (signIn && user.signInRequestId) {
          const { statusCode, error } = await next(column, () => signInWith(user.environmentId, scope, as));
          if (error || !statusCode || statusCode >= 400) {
            throw new Error(`Its sign-in failed: ${error || `it answered ${statusCode || 'nothing'}`}.`);
          }
        }
        const row = column.check ? undefined : proofRow(rows, user.role, facts.answers.get(SIGNED_OUT_ROLE));
        const check = column.check ||= row && { requestId: row.requestId, name: row.name, chosen: false };
        const options = { otherEnvironmentIds: otherThan(user) };
        const sendCheck = async () => check && answerOf(await next(column, () => send(check.requestId, as, scope, options)));
        if (check) {
          column.before = await sendCheck();
          endIfFailing();
          // not signed in: its answers would say nothing, and might lock it out.
          // (as if it answered after too, which it can't have)
          if (proofOf(facts, { ...column, after: column.before }).state === 'failed') {
            return;
          }
        }
        await sendRows(column, as, sendable.map(({ requestId }) => requestId), () => options);
        if (check) {
          column.after = await sendCheck();
        }
      });
    }
  } catch (err) {
    if (!(err instanceof Ended)) {
      throw err;
    }
    facts.stopped = err.message;
  }

  return {
    ...judge(facts),
    answered,
    ...(facts.stopped ? { stopped: facts.stopped } : {}),
    refusalText,
    kept,
    bodiesLeftOut,
  };
}
