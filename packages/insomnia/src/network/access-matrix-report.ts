// The access matrix's report (access-matrix-run.ts), to keep or pass on: who
// was let in where, against what the collection says. It has no bodies and no
// credentials, and shows a URL without its query's values. What it names comes
// from a collection or an API's answers, so none of it is markup.
import type { CellState, MatrixCell } from '../common/access-matrix';
import type { AccessMatrixSummary } from './access-matrix-run';
import { cell as tableCell } from './security-report';
import { STYLE, text } from './security-report-html';
import { shownUrl } from './security-run';

// a collection's name and its run: the command line can run several
export interface MatrixReportPart {
  name: string;
  summary: AccessMatrixSummary;
}

const STATES: Record<CellState, string> = { expected: 'As expected', unexpected: 'Not as expected', unclear: 'Unclear', untested: 'Not tested', unset: 'Not set' };
const MARKS: Record<CellState, string> = { expected: '✓', unexpected: '✗', unclear: '?', untested: '–', unset: '·' };
const TONES: Record<CellState, string> = { expected: 'ok', unexpected: 'high', unclear: 'medium', untested: 'faint', unset: 'faint' };

const nameOf = ({ folders, name }: { folders: string[]; name: string }) => [...folders, name].join(' / ');

// (an error can have the URL it was for)
export const noteOf = ({ note }: { note: string }) => note.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, shownUrl);

// "refused (403)", "unclear (302)"
const cameBack = ({ outcome, statusCode }: MatrixCell) => `${outcome === 'none' || outcome === 'unclear' ? '' : outcome}${statusCode ? ` (${statusCode})` : ''}`.trim();
export const describeCell = (cell: MatrixCell) => `${MARKS[cell.state]} ${STATES[cell.state]}${cameBack(cell) ? `: ${cameBack(cell)}` : ''}`;

const whoIs = ({ key, name, role }: { key: string; name: string; role: string }) => key ? `${name} (${role})` : name;
const FIRST: CellState[] = ['unexpected', 'unclear', 'untested'];

// the cells there's something to say of: mismatches first. What was never going
// to be sent says so once, not for each user
export const notableCells = ({ rows, columns, cells }: AccessMatrixSummary) => FIRST.flatMap(state => rows.flatMap((row, index) =>
  row.notSent ? [] : cells[index].flatMap((cell, at) => cell.state === state && (cell.expectation || state !== 'untested') ? [{ row, column: columns[at], cell }] : [])));

const intro = ({ counts, answered, stopped }: AccessMatrixSummary) =>
  `${counts.unexpected} not as expected, ${counts.expected} as expected, ${counts.unclear} unclear, ${counts.untested} not tested, ${counts.unset} with nothing expected. ${answered} ${answered === 1 ? 'request was' : 'requests were'} answered.${stopped ? ` ${stopped}` : ''}`;
const CAVEAT = 'This is what each user was answered this once, for these requests. It does not show that the API is secure.';

export const matrixJsonReport = (parts: MatrixReportPart[], generated = new Date()) => JSON.stringify({
  generated: generated.toISOString(),
  collections: parts.map(({ name, summary }) => ({
    name,
    counts: summary.counts,
    answered: summary.answered,
    ...(summary.stopped ? { stopped: summary.stopped } : {}),
    ...(summary.refusalText ? { refusalText: summary.refusalText } : {}),
    rolesWithoutUser: summary.rolesWithoutUser,
    users: summary.columns.map(({ key, name, role, check }) => {
      const failed = summary.untestable.find(user => user.key === key);
      return { name, role, signedOut: !key, tested: !failed, ...(failed ? { note: noteOf(failed) } : {}), ...(check ? { check: check.name } : {}) };
    }),
    requests: summary.rows.map(({ requestId, name, folders, method, url, notSent }, index) => ({
      requestId, name, folders, method, url, ...(notSent ? { notSent } : {}),
      cells: summary.cells[index].map((cell, at) => ({ user: summary.columns[at].name, role: summary.columns[at].role, ...cell, note: noteOf(cell) })),
    })),
  })),
}, null, 2);

// one line of Markdown, with nothing in it that Markdown or HTML would read
const plain = (value: string) => tableCell(value).replace(/[[\]`*_]/g, '\\$&').replace(/</g, '&lt;');

export const matrixMarkdownReport = (parts: MatrixReportPart[], generated = new Date()) => {
  const lines = [];
  for (const { name, summary } of parts) {
    const { rows, columns, cells, untestable, rolesWithoutUser, refusalText } = summary;
    lines.push(`# Access matrix: ${plain(name)}`, '', `${generated.toISOString()}. ${plain(intro(summary))}`, '', CAVEAT, '');
    if (refusalText) {
      lines.push(`A successful answer with this text counts as a refusal: ${plain(refusalText)}`, '');
    }
    if (untestable.length) {
      lines.push('## Users that could not be tested', '', ...untestable.map(user => `- **${plain(whoIs(user))}**: ${plain(noteOf(user))}`), '');
    }
    if (rolesWithoutUser.length) {
      lines.push(`Roles with expectations that no test user has: ${rolesWithoutUser.map(plain).join(', ')}.`, '');
    }
    lines.push(`| Request | ${columns.map(column => plain(whoIs(column))).join(' | ')} |`, `| --- |${columns.map(() => ' --- |').join('')}`);
    rows.forEach((row, index) => lines.push(`| ${plain(`${nameOf(row)} (${row.method} ${row.url})`)} | ${cells[index].map(cell => cell.state === 'unexpected' ? `**${plain(describeCell(cell))}**` : plain(describeCell(cell))).join(' | ')} |`));
    const notable = notableCells(summary);
    if (notable.length) {
      lines.push('', '## What to look at', '', ...notable.map(({ row, column, cell }) => `- ${STATES[cell.state]}: ${plain(nameOf(row))}, ${plain(whoIs(column))}. ${plain(noteOf(cell))}`));
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
};

export const matrixHtmlReport = (parts: MatrixReportPart[], generated = new Date()) => {
  const title = `Access matrix: ${parts.map(({ name }) => name).join(', ')}`;
  const html = [
    '<!doctype html>', '<html lang="en">', '<head>', '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${text(title)}</title>`, `<style>${STYLE}</style>`, '</head>', '<body>', '<main>',
  ];
  for (const { name, summary } of parts) {
    const { rows, columns, cells, counts, untestable, rolesWithoutUser, refusalText } = summary;
    html.push(
      `<h1>Access matrix: ${text(name)}</h1>`,
      `<p class="faint">${text(generated.toISOString())}. ${text(intro(summary))}</p>`,
      '<div class="tiles">',
      ...(['unexpected', 'expected', 'unclear', 'untested'] as const).map(state => `<div class="tile"><b class="${counts[state] ? TONES[state] : 'faint'}">${counts[state]}</b>${STATES[state]}</div>`),
      '</div>',
      `<p class="faint">${CAVEAT}</p>`,
    );
    if (refusalText) {
      html.push(`<p>A successful answer with this text counts as a refusal: <code>${text(refusalText)}</code></p>`);
    }
    if (untestable.length) {
      html.push('<h2>Users that could not be tested</h2>', '<ul>', ...untestable.map(user => `<li><strong>${text(whoIs(user))}</strong>: ${text(noteOf(user))}</li>`), '</ul>');
    }
    if (rolesWithoutUser.length) {
      html.push(`<p>Roles with expectations that no test user has: ${text(rolesWithoutUser.join(', '))}.</p>`);
    }
    html.push('<div class="scroll"><table>', `<thead><tr><th scope="col">Request</th>${columns.map(column => `<th scope="col">${text(whoIs(column))}</th>`).join('')}</tr></thead>`, '<tbody>');
    rows.forEach((row, index) => html.push(`<tr><th scope="row"><strong>${text(nameOf(row))}</strong><br>${text(row.method)} ${text(row.url)}</th>${cells[index].map(cell => `<td class="${TONES[cell.state]}" title="${text(noteOf(cell))}">${text(describeCell(cell))}</td>`).join('')}</tr>`));
    html.push('</tbody>', '</table></div>');
    const notable = notableCells(summary);
    if (notable.length) {
      html.push('<h2>What to look at</h2>', '<ul>', ...notable.map(({ row, column, cell }) => `<li><span class="badge ${TONES[cell.state]}">${STATES[cell.state]}</span> ${text(nameOf(row))}, ${text(whoIs(column))}. ${text(noteOf(cell))}</li>`), '</ul>');
    }
  }
  html.push('</main>', '</body>', '</html>');
  return `${html.join('\n')}\n`;
};
