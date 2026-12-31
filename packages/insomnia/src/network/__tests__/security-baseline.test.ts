import { describe, expect, it } from '@jest/globals';

import type { AuditFinding } from '../../common/response-audit';
import type { SecurityCheck } from '../../common/security-tests';
import { formatBaseline } from '../../server/security';
import { baselineMatcher, type BaselineOptions, compareWithBaseline, readBaseline } from '../security-baseline';
import { securityJsonReport, securityMarkdownReport, securitySarifReport } from '../security-report';
import { securityHtmlReport } from '../security-report-html';
import type { SecurityRunItem, SecurityRunSummary } from '../security-run';

const finding = (id: string, severity: AuditFinding['severity'], evidence?: string): AuditFinding =>
  ({ id, severity, owasp: 'API8:2023 Security Misconfiguration', title: `Title of ${id}`, detail: `Detail of ${id}.`, ...(evidence ? { evidence } : {}) });
const passed = (id: string, patch: Partial<SecurityCheck> = {}): SecurityCheck => ({ id, title: id, outcome: 'passed', note: '', ...patch });
const item = (requestId: string, findings: AuditFinding[], patch: Partial<SecurityRunItem> = {}): SecurityRunItem =>
  ({ requestId, name: requestId, folders: ['Orders'], method: 'GET', url: `https://api.example.com/${requestId}`, outcome: 'tested', findings, checks: [passed('baseline'), passed('no-credentials')], requests: 9, ...patch });
const summary = (items: SecurityRunItem[]): SecurityRunSummary => {
  const findings = { high: 0, medium: 0, low: 0, info: 0 };
  items.forEach(({ findings: found }) => found.forEach(({ severity }) => findings[severity]++));
  return { items, findings, requests: 9 * items.length, stopped: false, restrictedUntried: 0 };
};
// an earlier run's report, as --json writes it
const reportOf = (items: SecurityRunItem[]) => securityJsonReport(summary(items), 'Shop', new Date(0));

describe('readBaseline()', () => {
  it("reads an earlier JSON report's findings", () => {
    expect(readBaseline(reportOf([item('list', [finding('no-credentials', 'high'), finding('cookie-flags', 'low', 'sid')]), item('get', [])]))).toEqual([
      { key: 'GET Orders / list', id: 'no-credentials', severity: 'high', title: 'Title of no-credentials', request: 'Orders / list' },
      { key: 'GET Orders / list', id: 'cookie-flags', evidence: 'sid', severity: 'low', title: 'Title of cookie-flags', request: 'Orders / list' },
    ]);
  });

  it("refuses what isn't one, rather than read it as a run with nothing found", () => {
    expect(() => readBaseline('not json')).toThrow('it is not JSON');
    expect(() => readBaseline('{"runs":[]}')).toThrow('it is not a security report');
    expect(() => readBaseline('null')).toThrow('it is not a security report');
    expect(() => readBaseline('{"items":[{"name":"x"}]}')).toThrow('a request in it has no name, no method or no findings');
    expect(readBaseline('{"items":[]}')).toEqual([]);
  });
});

describe('compareWithBaseline()', () => {
  it('tells the findings an earlier run had from the new ones', () => {
    const baseline = readBaseline(reportOf([item('list', [finding('no-credentials', 'high'), finding('nosniff-missing', 'low')])]));
    const run = summary([item('list', [finding('no-credentials', 'high'), finding('token-unsigned', 'high'), finding('nosniff-missing', 'low')]), item('get', [finding('nosniff-missing', 'low')])]);

    expect(compareWithBaseline(run, baseline)).toEqual({ known: 2, fresh: { high: 1, medium: 0, low: 1, info: 0 }, fixed: [], unchecked: [] });
    expect(run.items[0].findings.map(({ id, known }) => [id, known])).toEqual([['no-credentials', true], ['token-unsigned', undefined], ['nosniff-missing', true]]);
    // the same rule on another request is new
    expect(run.items[1].findings[0].known).toBeUndefined();
  });

  it('lists what the baseline had that the run looked for and no longer finds', () => {
    const baseline = readBaseline(reportOf([
      item('list', [finding('no-credentials', 'high'), finding('nosniff-missing', 'low')]),
      item('other-folder', [finding('no-credentials', 'high')]),
      item('unreachable', [finding('no-credentials', 'high')]),
    ]));
    const run = summary([item('list', [finding('nosniff-missing', 'low')]), item('unreachable', [], { outcome: 'skipped', failed: true })]);

    expect(compareWithBaseline(run, baseline)).toEqual({
      known: 1,
      fresh: { high: 0, medium: 0, low: 0, info: 0 },
      // not the request another folder holds, nor the one that couldn't be tested: neither was looked at
      fixed: [{ key: 'GET Orders / list', id: 'no-credentials', severity: 'high', title: 'Title of no-credentials', request: 'Orders / list' }],
      unchecked: [expect.objectContaining({ request: 'Orders / other-folder' }), expect.objectContaining({ request: 'Orders / unreachable' })],
    });
  });

  // [what the baseline had, the request now, the run] and whether it's gone
  const audited = (statusCode: number): Partial<SecurityRunItem> => ({ method: 'GET', outcome: 'audited', statusCode, checks: [] });
  it.each<[string, AuditFinding, Partial<SecurityRunItem>, BaselineOptions, boolean]>([
    ['its test passed', finding('other-user', 'medium'), { checks: [passed('other-user')] }, {}, true],
    ['its test was skipped', finding('other-user', 'medium'), { checks: [passed('other-user', { outcome: 'skipped' })] }, {}, false],
    ['its test was unclear', finding('no-credentials', 'high'), { checks: [passed('baseline'), passed('no-credentials', { outcome: 'unclear' })] }, {}, false],
    ['the user was refused, and may have been signed out', finding('lower-privilege', 'high'), { checks: [passed('lower-privilege', { outcome: 'refused' })] }, {}, false],
    ["its test isn't there", finding('token-signature', 'high'), {}, {}, false],
    ['its rule is ignored now, and still found', finding('no-credentials', 'high'), { checks: [passed('no-credentials', { outcome: 'found' })] }, { ignored: ['no-credentials'] }, false],
    ['its rule is ignored, with no test to say so', finding('nosniff-missing', 'low'), {}, { ignored: ['nosniff-missing'] }, false],
    ['its rule has another name now', finding('renamed-rule', 'low'), {}, {}, false],
    ['the answer no longer shows it', finding('nosniff-missing', 'low'), {}, {}, true],
    ['the run was stopped before it answered', finding('nosniff-missing', 'low'), { checks: [passed('baseline', { outcome: 'unclear' })] }, {}, false],
    ['the last response no longer shows it', finding('nosniff-missing', 'low'), audited(201), {}, true],
    ['the last response was a refusal', finding('sensitive-fields', 'low'), audited(401), {}, false],
    ['the spec describes it now', finding('not-in-spec', 'low'), { outcome: 'skipped' }, { hasSpec: true }, true],
    ['there was no spec to compare with', finding('not-in-spec', 'low'), {}, {}, false],
    ['the quote was taken as it should be', finding('quote-in-parameter', 'high', 'q'), { checks: [passed('quote-in-parameter', { clear: ['q'] })] }, {}, true],
    ['another parameter is still broken', finding('quote-in-parameter', 'high', 'q'), { checks: [passed('quote-in-parameter', { outcome: 'found', clear: ['q'] })] }, {}, true],
    ["its parameter wasn't tried", finding('quote-in-parameter', 'high', 'q'), { checks: [passed('quote-in-parameter', { clear: ['page'] })] }, {}, false],
  ])('says a finding is gone only when it was looked for: %s', (_name, had, patch, options, isGone) => {
    const { fixed, unchecked } = compareWithBaseline(summary([item('list', [], patch)]), readBaseline(reportOf([item('list', [had])])), options);

    expect([fixed.map(({ id }) => id), unchecked.map(({ id }) => id)]).toEqual(isGone ? [[had.id], []] : [[], [had.id]]);
  });

  it("doesn't say it's gone when one of two requests by that name couldn't be tested", () => {
    const run = summary([item('list', []), item('list', [], { checks: [passed('no-credentials', { outcome: 'unclear' })] })]);
    for (const items of [run.items, [...run.items].reverse()]) {
      expect(compareWithBaseline(summary(items), readBaseline(reportOf([item('list', [finding('no-credentials', 'high')])])))).toMatchObject({ fixed: [], unchecked: [{ id: 'no-credentials' }] });
    }
  });

  it('knows a finding whose evidence changed, and counts a second one of the same rule as new', () => {
    const baseline = readBaseline(reportOf([item('list', [finding('rate-limit', 'low', '15 requests in a row'), finding('cookie-flags', 'low', 'sid')])]));
    const run = summary([item('list', [
      finding('rate-limit', 'low', '100 requests in a row'),
      // a new cookie with the fault, listed before the one the baseline has
      finding('cookie-flags', 'low', 'cart'),
      finding('cookie-flags', 'low', 'sid'),
    ])]);

    expect(compareWithBaseline(run, baseline)).toMatchObject({ known: 2, fresh: { low: 1 }, fixed: [] });
    expect(run.items[0].findings.map(({ evidence, known }) => [evidence, Boolean(known)])).toEqual([['100 requests in a row', true], ['cart', false], ['sid', true]]);
  });

  it('counts a finding that got more severe as new, and one that got less so as known', () => {
    const baseline = readBaseline(reportOf([item('list', [finding('quote-in-parameter', 'low', 'id'), finding('lower-privilege', 'high')])]));
    const run = summary([item('list', [finding('quote-in-parameter', 'high', 'id'), finding('lower-privilege', 'medium')])]);

    // the milder one isn't gone: it's what got worse
    expect(compareWithBaseline(run, baseline)).toEqual({ known: 1, fresh: { high: 1, medium: 0, low: 0, info: 0 }, fixed: [], unchecked: [] });
    expect(run.items[0].findings.map(({ id, known }) => [id, Boolean(known)])).toEqual([['quote-in-parameter', false], ['lower-privilege', true]]);
  });

  it('knows a finding of any severity from a baseline that has none', () => {
    const report = JSON.parse(reportOf([item('list', [finding('quote-in-parameter', 'low', 'id')])]));
    delete report.items[0].findings[0].severity;
    const run = summary([item('list', [finding('quote-in-parameter', 'high', 'id')])]);

    expect(compareWithBaseline(run, readBaseline(JSON.stringify(report)))).toMatchObject({ known: 1, fresh: { high: 0 }, fixed: [] });
  });

  it('can be told of each request as the run goes', () => {
    const matcher = baselineMatcher(readBaseline(reportOf([item('list', [finding('no-credentials', 'high')])])));
    const first = item('list', [finding('no-credentials', 'high')]);
    matcher.mark(first);

    expect(first.findings[0].known).toBe(true);
    expect(matcher.result()).toMatchObject({ known: 1, fixed: [] });
  });
});

describe('the reports, against a baseline', () => {
  const baseline = readBaseline(reportOf([item('list', [finding('no-credentials', 'high'), finding('hsts-missing', 'low')])]));
  const run = summary([item('list', [finding('no-credentials', 'high'), finding('token-unsigned', 'high')])]);
  const comparison = compareWithBaseline(run, baseline);

  it('says in Markdown which findings are new, the new ones first, and what is gone', () => {
    const markdown = securityMarkdownReport(run, 'Shop', new Date(0), comparison);

    expect(markdown).toContain('Against the baseline: 1 new, 1 known, 1 no longer found.');
    expect(markdown).toContain('| Severity | Baseline | Finding | Where | Request | Risk |');
    expect(markdown.indexOf('| High | **New** | Title of token-unsigned |')).toBeGreaterThan(0);
    expect(markdown.indexOf('| High | **New** |')).toBeLessThan(markdown.indexOf('| High | Known | Title of no-credentials |'));
    expect(markdown).toContain('## No longer found');
    expect(markdown).toContain('- Title of hsts-missing: Orders / list');
    // and nothing of it without one
    expect(securityMarkdownReport(run, 'Shop', new Date(0))).not.toContain('Baseline');
  });

  it("lists apart, in each report, what wasn't checked", () => {
    const skipped = summary([item('list', [finding('no-credentials', 'high')], { outcome: 'skipped', failed: true })]);
    const open = compareWithBaseline(skipped, baseline);
    const markdown = securityMarkdownReport(skipped, 'Shop', new Date(0), open);
    const html = securityHtmlReport(skipped, 'Shop', new Date(0), open);

    expect(markdown).toContain('1 known, 0 no longer found, 1 not checked this time.');
    expect(markdown).toMatch(/## Not checked this time[^#]*- Title of hsts-missing: Orders \/ list/);
    expect(html).toMatch(/<h2>Not checked this time<\/h2>[^]*<li>Title of hsts-missing: Orders \/ list<\/li>/);
    expect([markdown, html].some(report => report.includes('looked for them and found none'))).toBe(false);
    expect(JSON.parse(securityJsonReport(skipped, 'Shop', new Date(0), open)).baseline.unchecked).toEqual([expect.objectContaining({ id: 'hsts-missing' })]);
    expect(formatBaseline(open)).toBe('Against the baseline: 0 new, 1 known, 1 not checked this time\n  Not checked this time, so they may still be there:\n  - Orders / list: Title of hsts-missing  [hsts-missing]');
  });

  it('says so in JSON, in a report that is itself a baseline', () => {
    const json = securityJsonReport(run, 'Shop', new Date(0), comparison);

    expect(JSON.parse(json).baseline).toEqual({ new: { high: 1, medium: 0, low: 0, info: 0 }, known: 1, fixed: [{ key: 'GET Orders / list', id: 'hsts-missing', severity: 'low', title: 'Title of hsts-missing', request: 'Orders / list' }], unchecked: [] });
    expect(readBaseline(json).map(({ id }) => id)).toEqual(['no-credentials', 'token-unsigned']);
    expect(JSON.parse(securityJsonReport(run, 'Shop', new Date(0)))).not.toHaveProperty('baseline');
  });

  it('gives each SARIF result its baseline state', () => {
    const results = JSON.parse(securitySarifReport(run, 'Shop', '1.0.0', comparison)).runs[0].results;

    expect(results.map(({ ruleId, baselineState }: { ruleId: string; baselineState: string }) => [ruleId, baselineState])).toEqual([['no-credentials', 'unchanged'], ['token-unsigned', 'new']]);
    expect(JSON.parse(securitySarifReport(run, 'Shop', '1.0.0')).runs[0].results[0]).not.toHaveProperty('baselineState');
  });
});
