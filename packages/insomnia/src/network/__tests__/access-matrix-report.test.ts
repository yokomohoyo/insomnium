import { describe, expect, it } from '@jest/globals';

import { countCells, judgeMatrix, type MatrixAnswer, type MatrixFacts } from '../../common/access-matrix';
import { matrixHtmlReport, matrixJsonReport, matrixMarkdownReport } from '../access-matrix-report';
import type { AccessMatrixSummary } from '../access-matrix-run';

const answer = (statusCode: number, credentials: string[], patch: Partial<MatrixAnswer> = {}): MatrixAnswer =>
  ({ statusCode, method: 'GET', url: 'https://shop.example.com/x?token=hidden', credentials: credentials.map(hash => ({ kind: 'header', name: 'authorization', hash })), ...patch });
const row = (requestId: string, access: Record<string, string>, patch = {}) => ({ requestId, name: requestId, folders: ['Admin | <b>'], method: 'GET', url: 'https://shop.example.com/x?token=…', access, ...patch });
const check = { requestId: 'open', name: 'open', chosen: true };

const facts: MatrixFacts = {
  rows: [
    row('open', { Customer: 'allowed' }), row('left <img src=x> [open](http://x)\n|', { Customer: 'refused' }), row('refused', { Customer: 'refused' }),
    row('moved', { Customer: 'refused' }), row('down', {}), row('reset', {}, { method: 'POST', notSent: 'A POST is never sent.' }), row('unset', {}),
  ],
  columns: [
    { key: 'env_1', name: 'Ann <script>', role: 'Customer', check, before: answer(200, ['a']), after: answer(200, ['a']) },
    { key: 'env_2', name: 'Bob', role: 'Guest', error: 'Its sign-in failed: https://bob:hunter2@shop.example.com/login?password=hunter2 answered 500' },
    { key: '', name: 'Signed out', role: '' },
  ],
  answers: new Map([
    ['env_1', new Map([
      ['open', answer(200, ['a'])], ['left <img src=x> [open](http://x)\n|', answer(200, ['a'])], ['refused', answer(403, ['a'])],
      ['moved', answer(302, ['a'], { redirectTo: 'https://shop.example.com/login' })], ['down', answer(0, [], { error: 'No route to https://shop.example.com/x?token=hidden' })],
      ['unset', answer(200, ['a'])],
    ])],
    ['', new Map([['open', answer(401, [])]])],
  ]),
};
const cells = judgeMatrix(facts);
const summary: AccessMatrixSummary = {
  facts, rows: facts.rows, columns: facts.columns, cells, counts: countCells(facts.rows, cells), answered: 9, refusalText: 'no <i>entry', rolesWithoutUser: ['Auditor|'], bodiesLeftOut: false,
  untestable: [{ key: 'env_2', name: 'Bob', role: 'Guest', note: facts.columns[1].error! }],
  kept: new Map([['env_1', new Map([['open', { statusCode: 200, headers: [{ name: 'Set-Cookie', value: 'sid=kept-cookie' }], body: 'kept-body', removed: [] }]])]]),
};
const generated = new Date('2026-12-29T00:00:00Z');
const parts = [{ name: 'Shop & <co>', summary }];

describe('the reports of an access matrix', () => {
  const reports = { json: matrixJsonReport(parts, generated), markdown: matrixMarkdownReport(parts, generated), html: matrixHtmlReport(parts, generated) };

  it.each(Object.entries(reports))('%s has no body, cookie, credential or value of a query', (_kind, report) => {
    expect(report).not.toMatch(/kept-body|kept-cookie|hunter2|hidden/);
    expect(report).toContain('Bob');
    expect(report).toContain('Auditor');
  });

  it('has every state, by a word and not a colour alone', () => {
    for (const report of [reports.markdown, reports.html]) {
      for (const state of ['As expected', 'Not as expected', 'Unclear', 'Not tested', 'Not set']) {
        expect(report).toContain(state);
      }
    }
    const [collection] = JSON.parse(reports.json).collections;
    expect(collection.requests.map(({ cells }: any) => cells[0].state)).toEqual(['expected', 'unexpected', 'expected', 'unclear', 'unclear', 'untested', 'unset']);
    expect(collection.users).toEqual([
      { name: 'Ann <script>', role: 'Customer', signedOut: false, tested: true, check: 'open' },
      expect.objectContaining({ name: 'Bob', tested: false }),
      { name: 'Signed out', role: '', signedOut: true, tested: true },
    ]);
  });

  it('escapes what came from the collection or an answer', () => {
    expect(reports.html).not.toMatch(/<script|<img|<co>|<i>|<b>/i);
    expect(reports.html).toContain('Ann &lt;script&gt;');
    expect(reports.markdown).not.toMatch(/<(script|img|co|i|b)/i);
    expect(reports.markdown).not.toMatch(/(^|[^\\])\[open\\?\]\(/);
    // each row of the table has its own line, and as many cells as the heading
    const table = reports.markdown.split('\n').filter(line => line.startsWith('|'));
    expect(table).toHaveLength(9);
    expect(new Set(table.map(line => line.replace(/\\\|/g, '').split('|').length))).toEqual(new Set([6]));
  });

  it('puts the mismatches first', () => {
    const list = reports.markdown.slice(reports.markdown.indexOf('## What to look at')).split('\n').filter(line => line.startsWith('- '));
    expect(list[0]).toMatch(/^- Not as expected/);
    expect(list[1]).toMatch(/^- Unclear/);
  });
});
