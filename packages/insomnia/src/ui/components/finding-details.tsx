import React, { type FC } from 'react';

import { answerText, type FindingDraft, hasAnswer, requestText } from '../../common/findings';
import { t } from '../../common/i18n';
import type { MaskedExchange } from '../../common/mask-exchange';
import type { AuditSeverity } from '../../common/response-audit';

export const SEVERITIES: AuditSeverity[] = ['high', 'medium', 'low', 'info'];
export const SEVERITY_CLASSES: Record<AuditSeverity, string> = { high: 'danger', medium: 'warning', low: 'info', info: 'faint' };
export const SEVERITY_ICONS: Record<AuditSeverity, string> = {
  high: 'fa-circle-exclamation',
  medium: 'fa-triangle-exclamation',
  low: 'fa-circle-info',
  info: 'fa-circle-info',
};
export const severityLabel = (severity: AuditSeverity) => ({ high: t('High'), medium: t('Medium'), low: t('Low'), info: t('Info') })[severity];

const PRE = 'm-0 mt-1 p-2 font-mono txt-sm whitespace-pre-wrap [overflow-wrap:anywhere] border border-solid border-[--hl-md] rounded selectable max-h-[16rem] overflow-y-auto';

const Exchange: FC<{ exchange: MaskedExchange }> = ({ exchange }) => (
  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(16rem,100%),1fr))] gap-4">
    <div className="min-w-0">
      <div className="faint txt-sm">{t('Sent')}</div>
      <pre className={PRE} tabIndex={0} aria-label={t('Sent')}>{requestText(exchange)}</pre>
    </div>
    <div className="min-w-0">
      <div className="faint txt-sm">{t('Came back')}</div>
      <pre className={PRE} tabIndex={0} aria-label={t('Came back')}>{answerText(exchange)}</pre>
    </div>
  </div>
);

/** All that's kept of a finding, but for what the user made of it: before it's kept, and after */
export const FindingDetails: FC<{ finding: FindingDraft }> = ({ finding }) => {
  const { method, origin, path, user, evidence, detail, said, owasp, exchange, baseline } = finding;
  const facts = [
    [t('Where:'), `${method} ${origin}${path}`.trim()],
    [t('As:'), user],
    [t('In:'), evidence],
    [t('Seen:'), said],
    [t('About:'), owasp],
  ].filter(([, value]) => value);
  return (
    <div className="flex flex-col gap-4">
      {detail ? <p className="m-0 selectable [overflow-wrap:anywhere] whitespace-pre-wrap">{detail}</p> : null}
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 txt-sm m-0">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="faint">{label}</dt>
            <dd className="m-0 selectable [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      {exchange && hasAnswer(exchange) ? <Exchange exchange={exchange} /> : null}
      {baseline && hasAnswer(baseline) ? (
        <details>
          <summary className="cursor-pointer txt-sm">{t('The request as it is, to compare')}</summary>
          <div className="mt-2"><Exchange exchange={baseline} /></div>
        </details>
      ) : null}
    </div>
  );
};
