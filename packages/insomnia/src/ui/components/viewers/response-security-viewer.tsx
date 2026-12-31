import React, { type FC, useEffect, useState } from 'react';

import { isSettledAs } from '../../../common/findings';
import { t } from '../../../common/i18n';
import { type AuditFinding, auditStoredResponse } from '../../../common/response-audit';
import { securityRuleName } from '../../../common/security-rules';
import type { Response } from '../../../models/response';
import type { SecurityFinding } from '../../../models/security-finding';
import { SEVERITY_CLASSES, SEVERITY_ICONS, severityLabel } from '../finding-details';

// What the response says about the API's security (common/response-audit.ts),
// looked for once per response; undefined until it has been
export const useResponseAudit = (response?: Response | null) => {
  const [audit, setAudit] = useState<{ responseId: string; findings: AuditFinding[] }>();
  useEffect(() => {
    if (!response) {
      return;
    }
    let current = true;
    auditStoredResponse(response)
      .catch(err => {
        console.warn('Failed to audit the response', err);
        return [];
      })
      .then(findings => {
        if (current) {
          setAudit({ responseId: response._id, findings });
        }
      });
    return () => {
      current = false;
    };
    // (a response doesn't change once it's kept)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [response?._id]);
  return response && audit?.responseId === response._id ? audit.findings : undefined;
};

export interface FindingActions {
  // stops a rule's findings being shown in this collection
  onIgnore?: (id: string) => void;
  // opens the dialog that keeps one (keep-finding.tsx); without it, nothing is offered
  onKeep?: (finding: AuditFinding) => void;
  // what's kept of one already
  stateOf?: (finding: AuditFinding) => SecurityFinding | undefined;
}

const keptLabel = ({ state }: SecurityFinding) => ({ open: t('Kept'), accepted: t('Accepted'), falsePositive: t('False positive'), fixed: t('Kept as fixed, and here again') })[state];

/** The ones to count and to warn of: not those accepted, or said to be false, for their request */
export const unsettled = <T extends AuditFinding>(findings: T[], stateOf?: FindingActions['stateOf']) =>
  findings.filter(finding => !isSettledAs(stateOf?.(finding), finding.severity));

export const SecurityFindingList: FC<{ findings: AuditFinding[]; label: string } & FindingActions> = ({ findings, label, onIgnore, onKeep, stateOf }) => {
  const [showsSettled, setShowsSettled] = useState(false);
  const open = unsettled(findings, stateOf);
  const settled = findings.length - open.length;
  return (
    <>
      <ul aria-label={label} className="list-none m-0 p-0">
        {(showsSettled ? findings : open).map(finding => {
          const kept = stateOf?.(finding);
          return (
            <li key={`${finding.id} ${finding.evidence || ''}`} className="flex items-start gap-2 py-2" data-testid={`security-finding-${finding.id}`}>
              <i className={`fa ${SEVERITY_ICONS[finding.severity]} ${SEVERITY_CLASSES[finding.severity]}`} aria-hidden />
              <div className="selectable flex-1 min-w-0">
                <div>
                  <span className="float-right flex gap-2 margin-left-sm">
                    {onKeep ? (
                      <button
                        className="btn btn--micro btn--outlined"
                        title={kept ? t('Keep what shows it now in place of what did') : t('Keep this finding, with what showed it, masked')}
                        aria-label={kept ? t('Keep {rule} again', { rule: finding.title }) : t('Keep {rule}', { rule: finding.title })}
                        onClick={() => onKeep(finding)}
                      >
                        {kept ? t('Keep Again') : t('Keep')}
                      </button>
                    ) : null}
                    {onIgnore ? (
                      <button
                        className="btn btn--micro btn--outlined"
                        title={t("Don't show this in this collection")}
                        aria-label={t('Ignore {rule}', { rule: finding.title })}
                        onClick={() => onIgnore(finding.id)}
                      >
                        {t('Ignore')}
                      </button>
                    ) : null}
                  </span>
                  <strong>{finding.title}</strong>
                  <span className={`txt-sm margin-left-sm ${SEVERITY_CLASSES[finding.severity]}`}>{severityLabel(finding.severity)}</span>
                  {kept ? <span className="txt-sm margin-left-sm faint" data-testid="finding-kept"><i className="fa fa-bookmark" aria-hidden /> {keptLabel(kept)}</span> : null}
                </div>
                {finding.evidence ? <code className="txt-sm">{finding.evidence}</code> : null}
                <div className="txt-sm">{finding.detail}</div>
                <div className="txt-sm faint">{finding.owasp}</div>
              </div>
            </li>
          );
        })}
      </ul>
      {settled ? (
        <p className="txt-sm faint flex items-center gap-2 my-2" data-testid="security-findings-settled">
          <span>{t('{count, plural, one {# is accepted or a false positive.} other {# are accepted or false positives.}}', { count: settled })}</span>
          <button className="btn btn--micro btn--outlined" aria-expanded={showsSettled} onClick={() => setShowsSettled(!showsSettled)}>{showsSettled ? t('Hide') : t('Show')}</button>
        </p>
      ) : null}
    </>
  );
};

// The rules this collection ignores, each with a way back
export const IgnoredSecurityRules: FC<{ ignored: string[]; onRestore: (id: string) => void }> = ({ ignored, onRestore }) => ignored.length ? (
  <section aria-label={t('Ignored security rules')} className="margin-top txt-sm faint">
    <hr />
    <p className="margin-top-sm">{t('Not shown in this collection:')}</p>
    <ul className="list-none m-0 p-0">
      {ignored.map(id => (
        <li key={id} className="flex items-center gap-2 py-1">
          <span>{securityRuleName(id)}</span>
          <button className="btn btn--micro btn--outlined" aria-label={t('Show {rule} again', { rule: securityRuleName(id) })} onClick={() => onRestore(id)}>
            {t('Show Again')}
          </button>
        </li>
      ))}
    </ul>
  </section>
) : null;

// The request against its design document's spec: which operation describes
// it, or a finding when none does. Nothing is sent to tell
export const SpecSecurityNote: FC<{ described: string[]; finding?: AuditFinding } & FindingActions> = ({ described, finding, ...actions }) => (
  <section aria-label={t('Against the spec')} className="margin-top">
    <hr />
    <h3 className="txt-md margin-top-sm">{t('Against the spec')}</h3>
    {finding ? (
      <SecurityFindingList findings={[finding]} label={t('Spec findings')} {...actions} />
    ) : described.length ? (
      <p className="faint txt-sm selectable" data-testid="security-spec-described">
        <i className="fa fa-circle-check success" aria-hidden />
        {' '}
        {t('The spec describes this request: {operation}', { operation: described.join(', ') })}
      </p>
    ) : (
      <p className="faint txt-sm" data-testid="security-spec-ignored">{t("The spec doesn't describe this request, and the collection ignores that.")}</p>
    )}
  </section>
);

// noResponse: the request failed, so there was nothing to look at
// onKeepNote: keeps something the user saw in it themselves
export const ResponseSecurityViewer: FC<{ findings?: AuditFinding[]; noResponse?: boolean; onKeepNote?: () => void } & FindingActions> = ({ findings, noResponse, onKeepNote, ...actions }) => {
  if (noResponse) {
    return <p className="faint">{t('The request got no response to check.')}</p>;
  }
  if (!findings) {
    return null;
  }
  return (
    <>
      {findings.length ? (
        <SecurityFindingList findings={findings} label={t('Security findings')} {...actions} />
      ) : (
        <p className="faint">{t('Nothing found in this response.')}</p>
      )}
      <p className="faint txt-sm margin-top">
        {t("These come from this one request and response: its URL, headers, cookies and body. Nothing more is sent to find them, so they can't show what takes trying the API, such as whether one user can read another's data.")}
      </p>
      {onKeepNote ? (
        <button className="btn btn--clicky margin-top-sm" title={t('Write down something you saw in this response yourself, with the response, masked')} onClick={onKeepNote}>{t('Keep as Finding…')}</button>
      ) : null}
    </>
  );
};
