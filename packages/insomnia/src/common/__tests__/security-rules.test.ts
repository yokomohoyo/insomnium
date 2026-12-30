/**
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from '@jest/globals';

import { ignoredRules, SECURITY_ADVICE, SECURITY_RULES, securityRuleName, withoutIgnored } from '../security-rules';
import { notInSpecFinding } from '../spec-inventory';

const source = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

describe('SECURITY_RULES', () => {
  it('names every rule a response is audited by', () => {
    const ids = [...source('response-audit.ts').matchAll(/^\s+id: '([a-z-]+)',$/gm)].map(match => match[1]);

    expect(ids.length).toBeGreaterThan(10);
    expect(ids.filter(id => !(id in SECURITY_RULES))).toEqual([]);
  });

  it('names every test that can find something', () => {
    const ids = [...source('security-tests.ts').matchAll(/await test\('([a-z-]+)'/g)].map(match => match[1]);

    expect(ids.length).toBeGreaterThan(5);
    expect(ids.filter(id => !(id in SECURITY_RULES))).toEqual([]);
  });

  it('names every check of a token and of a sign-out that can find something', () => {
    const ids = [
      ...[...source('token-checks.ts').matchAll(/^\s+id: '([a-z-]+)',$/gm)].map(match => match[1]),
      ...[...(source('../network/token-checks.ts') + source('../network/sign-out-check.ts')).matchAll(/(?:attempt\(|^\s+id: )'([a-z-]+)',/gm)].map(match => match[1]),
    ];

    expect([...new Set(ids)].sort()).toEqual(['session-after-sign-out', 'token-algorithm', 'token-audience', 'token-expired', 'token-issuer', 'token-not-yet', 'token-signature']);
    expect(ids.filter(id => !(id in SECURITY_RULES) || !(id in SECURITY_ADVICE))).toEqual([]);
  });

  it("names the spec inventory's rule", () => {
    expect(notInSpecFinding('GET /x').id in SECURITY_RULES).toBe(true);
  });

  it("has no rule that isn't one of those", () => {
    const sources = source('response-audit.ts') + source('security-tests.ts') + source('spec-inventory.ts') + source('token-checks.ts') + source('../network/token-checks.ts') + source('../network/sign-out-check.ts');

    expect(Object.keys(SECURITY_RULES).filter(id => !sources.includes(`'${id}'`))).toEqual([]);
  });
});

describe('ignoredRules()', () => {
  it('keeps the ids that are rules, once each', () => {
    expect(ignoredRules(['rate-limit', 'nosniff-missing', 'rate-limit', 'not-a-rule', 7, null])).toEqual(['rate-limit', 'nosniff-missing']);
  });

  it('is nothing for a setting that was never set', () => {
    expect(ignoredRules(undefined)).toEqual([]);
    expect(ignoredRules('rate-limit')).toEqual([]);
  });
});

describe('withoutIgnored()', () => {
  it('leaves out the findings of ignored rules', () => {
    const findings = [{ id: 'plain-http' }, { id: 'rate-limit' }, { id: 'plain-http' }];

    expect(withoutIgnored(findings, ['plain-http'])).toEqual([{ id: 'rate-limit' }]);
    expect(withoutIgnored(findings, [])).toBe(findings);
  });
});

describe('securityRuleName()', () => {
  it("is the rule's name, or its id when it has none", () => {
    expect(securityRuleName('rate-limit')).toBe('No sign of a rate limit');
    expect(securityRuleName('gone')).toBe('gone');
  });
});
