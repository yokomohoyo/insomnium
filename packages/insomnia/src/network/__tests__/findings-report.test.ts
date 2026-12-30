import { describe, expect, it } from '@jest/globals';
import { marked } from 'marked';

import { SECURITY_ADVICE, SECURITY_RULES, securityRuleName } from '../../common/security-rules';
import { init, type SecurityFinding } from '../../models/security-finding';
import { adviceOf, findingMarkdown, findingsHtmlReport, findingsMarkdownReport, howToCheck, stateText } from '../findings-report';

const exchange = { method: 'GET', url: 'https://api.example.com/orders/42?page=•••', sent: [{ name: 'Accept', value: '*/*' }], statusCode: 200, headers: [{ name: 'Server', value: 'nginx' }], body: '{"id": "number"}', error: '' };
const finding = (patch: Partial<SecurityFinding> = {}) => ({
  ...init(), _id: 'sfn_1', requestId: 'req_1', requestName: 'Order', source: 'test', ruleId: 'no-credentials', title: 'It answers without credentials', severity: 'high', foundSeverity: 'high',
  owasp: 'API2:2023 Broken Authentication', detail: 'Anyone can read this.', method: 'GET', origin: 'https://api.example.com', path: '/orders/42', user: 'Ana', said: 'It answered 200.',
  exchange, baseline: { ...exchange, sent: [{ name: 'Authorization', value: '•••' }] }, found: Date.UTC(2026, 11, 30, 10), ...patch,
}) as SecurityFinding;
const generated = new Date(Date.UTC(2026, 11, 30, 12));

describe('the advice', () => {
  it('is there for every rule, and for no other', () => {
    expect(Object.keys(SECURITY_ADVICE).sort()).toEqual(Object.keys(SECURITY_RULES).sort());
    for (const id of Object.keys(SECURITY_RULES)) {
      expect(securityRuleName(id)).not.toBe(id);
      expect(adviceOf({ ruleId: id, source: 'test' }).length).toBeGreaterThan(20);
    }
  });

  it('says how to check each kind', () => {
    for (const source of ['test', 'response', 'spec', 'token', 'signOut', 'matrix', 'fuzz', 'note'] as const) {
      expect(howToCheck({ source, user: '' })).not.toBe('');
    }
    expect(adviceOf({ ruleId: '', source: 'note' })).toBe('');
  });
});

describe('stateText()', () => {
  it('says a retest showed it only when one did', () => {
    expect(stateText({ state: 'fixed', fixedBy: 'retest' })).toBe('Fixed (retested)');
    expect(stateText({ state: 'fixed', fixedBy: 'you' })).toBe('Marked as fixed by you');
    expect(stateText({ state: 'fixed', fixedBy: '' })).toBe('Marked as fixed by you');
    expect(findingMarkdown(finding({ state: 'fixed', fixedBy: 'you' }))).toContain('Marked as fixed, not retested');
  });
});

describe('the reports', () => {
  const all = [
    finding({ severity: 'low', foundSeverity: 'high', title: 'Low one' }), finding({ title: 'High one' }),
    finding({ title: 'Settled', state: 'accepted', reason: 'It is public.' }), finding({ title: 'Not so', state: 'falsePositive' }), finding({ title: 'Done', state: 'fixed', fixedBy: 'retest', retested: generated.getTime() }),
  ];

  it.each([{ kind: 'Markdown', write: findingsMarkdownReport }, { kind: 'HTML', write: findingsHtmlReport }])('have what was found, sent and advised, worst first ($kind)', ({ write }) => {
    const report = write(all, 'Shop', { generated, filter: 'Open' });
    const at = ['High one', 'Low one', 'Done', 'Settled', 'It is public.', 'Not so', 'No reason was given.'].map(title => report.indexOf(title));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    for (const part of ['Only some of those kept: Open', 'found as high', 'What was sent', 'What came back', 'The request as it is, to compare', 'How to fix it', 'How to check it', 'GET https://api.example.com/orders/42?page=•••', 'last retested 2026-12-30 12:00 UTC']) {
      expect(report).toContain(part);
    }
  });

  const hostile = [
    '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '[a](javascript:alert(1))', '![a](https://evil.example/x.png)', '`` ` ```', '```\n# not a heading\n<b>x</b>', '| a | b |\n|---|---|', '"><svg onload=alert(1)>',
    '&lt;script&gt;', '\n\n# not a heading\n', '~~~\n<i>', '- [ ] x', '@someone', 'https://evil.example/', 'www.evil.example', '\u202Egnp.exe', 'a\u0000\u001b[31mb', '````````````', '<!-- ', '[x]: https://evil.example', '\\`<b>',
  ];
  const everywhere = (value: string) => finding({
    title: value, detail: value, evidence: value, said: value, note: value, reason: value, user: value, requestName: value, owasp: value, path: value, state: 'accepted',
    exchange: { ...exchange, method: value, url: value, sent: [{ name: value, value }], headers: [{ name: value, value }], body: value },
    baseline: { ...exchange, statusCode: 0, error: value },
  });
  // (as a ticket system reads it)
  const read = (markdown: string) => marked.parse(markdown, { mangle: false, headerIds: false }) as string;
  const bad = (html: string) => {
    const page = new DOMParser().parseFromString(html, 'text/html');
    return [
      ...[...page.querySelectorAll('img, script, svg, a, b i, iframe, object, form, input, table, del')].map(({ outerHTML }) => outerHTML),
      ...[...page.querySelectorAll('*')].flatMap(({ attributes }) => [...attributes].filter(({ name }) => /^on|^href$|^src$/.test(name)).map(({ name }) => name)),
      ...[...page.querySelectorAll('h1, h2, h3')].map(({ textContent }) => textContent || '').filter(content => content === 'not a heading'),
      ...(/[\u0000-\u0008\u001b\u202a-\u202e\u2066-\u2069]/.test(page.body.textContent || '') ? ['an unseen character'] : []),
    ];
  };

  it.each(hostile)('show %j as it is, wherever it was', value => {
    const findings = [everywhere(value)];
    expect(bad(findingsHtmlReport(findings, value, { filter: value }))).toEqual([]);
    expect(bad(read(findingsMarkdownReport(findings, value, { filter: value })))).toEqual([]);
    expect(bad(read(findingMarkdown(findings[0])))).toEqual([]);
  });

  it('run and load nothing, and give no command to paste', () => {
    const html = findingsHtmlReport(all, 'Shop');
    expect(html).toContain("content=\"default-src 'none'; style-src 'unsafe-inline'\"");
    expect(html + findingsMarkdownReport(all, 'Shop')).not.toMatch(/\bcurl\b/i);
  });

  it('say so when there are none', () => {
    expect(findingsMarkdownReport([], 'Shop')).toContain('0 findings.');
    expect(findingsHtmlReport([], 'Shop')).toContain('0 findings.');
  });
});
