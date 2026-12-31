import React, { type FC } from 'react';

import { partOfRule } from '../../../common/findings';
import { t } from '../../../common/i18n';
import type { AuditFinding } from '../../../common/response-audit';
import { evidenceKey, type SecurityCheck, type SecurityCheckOutcome, type SecurityTestEvidence, type SecurityTestResult } from '../../../common/security-tests';
import type { FindingEvidence } from '../keep-finding';

const OUTCOME_ICONS: Record<SecurityCheckOutcome, string> = {
  found: 'fa-circle-exclamation warning',
  passed: 'fa-circle-check success',
  refused: 'fa-ban info',
  skipped: 'fa-circle-minus faint',
  unclear: 'fa-circle-question info',
};
const outcomeLabel = (outcome: SecurityCheckOutcome) => ({ found: t('Found'), passed: t('Passed'), refused: t('Refused'), skipped: t('Not run'), unclear: t('Unclear') })[outcome];

// what a run has to show for one of its findings, for as long as it's in memory
export const evidenceOfRun = ({ checks, evidence, baseline }: SecurityTestResult & Partial<SecurityTestEvidence>) => (finding: AuditFinding): FindingEvidence => ({
  exchange: evidence?.get(evidenceKey(finding.id, partOfRule(finding))) || evidence?.get(evidenceKey(finding.id)),
  baseline,
  said: checks.find(({ id }) => id === finding.id)?.note,
});

// each check of a run: what came of it, and what it saw
export const SecurityCheckList: FC<{ checks: SecurityCheck[]; label: string }> = ({ checks, label }) => (
  <ul aria-label={label} className="list-none m-0 p-0">
    {checks.map(check => (
      <li key={check.id} className="flex items-start gap-2 py-1 txt-sm" data-testid={`security-check-${check.id}`}>
        <i className={`fa ${OUTCOME_ICONS[check.outcome]}`} aria-hidden />
        <div className="selectable force-wrap min-w-0">
          <strong>{check.title}</strong>
          <span className="faint margin-left-sm">{outcomeLabel(check.outcome)}</span>
          <div className="faint">{check.note}</div>
        </div>
      </li>
    ))}
  </ul>
);
