// The kept findings (models/security-finding.ts) as a report to pass on, or
// one of them as text for a ticket. They're masked already. What's in them
// comes from a collection, an API's answers and the user, so none of it is
// markup: in Markdown it's code, or escaped, and in HTML text, with no link
// made of any of it.
import { answerText, hasAnswer, requestText } from '../common/findings';
import { withoutUnseen } from '../common/mask-exchange';
import type { AuditSeverity } from '../common/response-audit';
import { SECURITY_ADVICE } from '../common/security-rules';
import type { FindingState, SecurityFinding } from '../models/security-finding';
import { STYLE, text } from './security-report-html';

const SEVERITIES: AuditSeverity[] = ['high', 'medium', 'low', 'info'];
const SEVERITY: Record<AuditSeverity, string> = { high: 'High', medium: 'Medium', low: 'Low', info: 'Info' };

/** What became of a finding: fixed only as a retest showed, or as the user said */
export const stateText = ({ state, fixedBy }: Pick<SecurityFinding, 'state' | 'fixedBy'>) => ({
  open: 'Open',
  accepted: 'Accepted',
  falsePositive: 'False positive',
  fixed: fixedBy === 'retest' ? 'Fixed (retested)' : 'Marked as fixed by you',
} satisfies Record<FindingState, string>)[state];

const reported = (finding: SecurityFinding) => finding.state === 'fixed' && finding.fixedBy !== 'retest' ? 'Marked as fixed, not retested' : stateText(finding);

const day = (time: number) => new Date(time).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const isSettled = ({ state }: SecurityFinding) => state === 'accepted' || state === 'falsePositive';

/** The worst first, then the latest found */
export const inOrder = (findings: SecurityFinding[]) =>
  [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.found - a.found);

/** How to put it right, and then to see that it is */
export const adviceOf = ({ ruleId, source }: Pick<SecurityFinding, 'ruleId' | 'source'>) => SECURITY_ADVICE[ruleId]
  || (source === 'matrix' ? "Check the caller's role on the server for this request, and answer 403 to those who may not make it."
    : source === 'fuzz' ? 'Find what the payload reached, and check or escape the value there. Answer a plain 400 to what is not valid.' : '');

export const howToCheck = ({ source, user }: Pick<SecurityFinding, 'source' | 'user'>) => ({
  test: 'Retest it in Security Findings: it runs this one test again, on the same request.',
  response: "Send the request again, and look at the response's Security tab.",
  spec: 'Add the request to the spec, or retire it, and look at its Security tab.',
  token: "Run Check Token on the request again, with the server's key.",
  signOut: 'Run Check Sign-Out on the request again.',
  matrix: `Run the access matrix again${user ? `, and look at what ${user} gets` : ''}.`,
  fuzz: 'Run the fuzz again with the same payload.',
  note: 'Send the request again, and compare its answer.',
})[source];

interface Part {
  title: string;
  // the texts under it: code is as it came, prose is a sentence
  code?: string;
  prose?: string;
}

const partsOf = (finding: SecurityFinding): Part[] => {
  const { method, origin, path, user, evidence, detail, said, note, reason, exchange, baseline, requestName } = finding;
  const advice = adviceOf(finding);
  return [
    { title: 'What is wrong', prose: detail },
    { title: 'Where', code: [`${method} ${origin}${path}`.trim(), `Request: ${requestName}`, ...(user ? [`As: ${user}`] : []), ...(evidence ? [`In: ${evidence}`] : [])].join('\n') },
    ...(said ? [{ title: 'What the test saw', code: said }] : []),
    ...(exchange && hasAnswer(exchange) ? [{ title: 'What was sent', code: requestText(exchange) }, { title: 'What came back', code: answerText(exchange) }] : []),
    ...(baseline && hasAnswer(baseline) ? [{ title: 'The request as it is, to compare', code: `${requestText(baseline)}\n\n${answerText(baseline)}` }] : []),
    ...(note ? [{ title: 'Note', code: note }] : []),
    ...(isSettled(finding) ? [{ title: finding.state === 'accepted' ? 'Why it is accepted' : 'Why it is a false positive', code: reason || 'No reason was given.' }] : []),
    ...(advice ? [{ title: 'How to fix it', prose: advice }] : []),
    { title: 'How to check it', prose: howToCheck(finding) },
  ].filter(({ prose, code }: Part) => prose || code);
};

const facts = (finding: SecurityFinding) => [
  SEVERITY[finding.severity] + (finding.severity === finding.foundSeverity ? '' : ` (found as ${SEVERITY[finding.foundSeverity].toLowerCase()})`),
  reported(finding),
  ...(finding.owasp ? [finding.owasp] : []),
  `found ${day(finding.found)}`,
  ...(finding.retested ? [`last retested ${day(finding.retested)}`] : []),
];

const MASKED = 'Credentials and the values in answers were taken out: a body shows its names and the type of each value.';
const CAVEAT = "These are the problems that were found and kept. That there are no others isn't shown.";
const count = (findings: SecurityFinding[]) => SEVERITIES.map(severity => [severity, findings.filter(each => each.severity === severity).length] as const).filter(([, number]) => number)
  .map(([severity, number]) => `${number} ${severity}`).join(', ');

export interface ReportOptions {
  // which ones it has, when it isn't all ("Open")
  filter?: string;
  generated?: Date;
}

const sectionsOf = (findings: SecurityFinding[]) => {
  const ordered = inOrder(findings);
  return [
    { title: 'Open', findings: ordered.filter(({ state }) => state === 'open') },
    { title: 'Fixed', findings: ordered.filter(({ state }) => state === 'fixed') },
    { title: 'Accepted, and false positives', findings: ordered.filter(isSettled) },
  ].filter(section => section.findings.length);
};

// ~~~~~~~~ //
// Markdown //
// ~~~~~~~~ //

const plain = (value: string) => withoutUnseen(value).replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/[\\`*_[\]()<>!|#~@]/g, character => character === '<' ? '&lt;' : character === '>' ? '&gt;' : character === '@' ? '&#64;' : `\\${character}`)
  // (a site can make a link of an address by itself)
  .replace(/:\/\//g, '&#58;//').replace(/\bwww\./gi, 'www&#46;');

// a fence longer than any run of backticks in it, so nothing in it ends it
const fenced = (value: string) => {
  const clean = withoutUnseen(value);
  const fence = '`'.repeat(Math.max(3, ...(clean.match(/`+/g) || []).map(({ length }) => length + 1)));
  return [`${fence}text`, clean, fence];
};

const findingLines = (finding: SecurityFinding, level: string) => [
  `${level} ${plain(finding.title)}`, '', plain(facts(finding).join(' · ')), '',
  ...partsOf(finding).flatMap(({ title, prose, code }) => [`**${title}**`, '', ...(prose ? [plain(prose)] : fenced(code || '')), '']),
];

/** One finding, for a ticket */
export const findingMarkdown = (finding: SecurityFinding) => [...findingLines(finding, '##'), MASKED, ''].join('\n');

export const findingsMarkdownReport = (findings: SecurityFinding[], name: string, { filter, generated = new Date() }: ReportOptions = {}) => [
  `# Security findings: ${plain(name)}`, '',
  `${generated.toISOString()}. ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}${findings.length ? `: ${count(findings)}` : ''}.${filter ? ` Only some of those kept: ${plain(filter)}.` : ''}`, '',
  MASKED, '', CAVEAT, '',
  ...sectionsOf(findings).flatMap(section => [`## ${section.title}`, '', ...section.findings.flatMap(finding => findingLines(finding, '###'))]),
].join('\n');

// ~~~~ //
// HTML //
// ~~~~ //

const shown = (value: string) => text(withoutUnseen(value));

const findingHtml = (finding: SecurityFinding) => `<article>
<h3><span class="badge ${finding.severity}">${SEVERITY[finding.severity]}</span> ${shown(finding.title)}</h3>
<p class="faint">${shown(facts(finding).join(' · '))}</p>
${partsOf(finding).map(({ title, prose, code }) => `<h4>${text(title)}</h4>\n${prose ? `<p>${shown(prose)}</p>` : `<pre>${shown(code || '')}</pre>`}`).join('\n')}
</article>`;

const MORE_STYLE = `
article { border-top: 1px solid var(--line); padding: 8px 0 16px; }
h3 { font-size: 16px; margin: 12px 0 4px; overflow-wrap: anywhere; }
h4 { font-size: 14px; margin: 14px 0 4px; }
pre { font: 13px/1.45 ui-monospace, SFMono-Regular, Consolas, monospace; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

export const findingsHtmlReport = (findings: SecurityFinding[], name: string, { filter, generated = new Date() }: ReportOptions = {}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${shown(`Security findings: ${name}`)}</title>
<style>${STYLE}${MORE_STYLE}</style>
</head>
<body>
<main>
<h1>${shown(`Security findings: ${name}`)}</h1>
<p class="faint">${generated.toISOString()}. ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}${findings.length ? `: ${count(findings)}` : ''}.${filter ? ` Only some of those kept: ${shown(filter)}.` : ''}</p>
<p>${text(MASKED)}</p>
<p>${text(CAVEAT)}</p>
${sectionsOf(findings).map(section => `<section>\n<h2>${text(section.title)}</h2>\n${section.findings.map(findingHtml).join('\n')}\n</section>`).join('\n')}
</main>
</body>
</html>
`;
