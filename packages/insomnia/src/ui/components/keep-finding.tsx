import React, { type ReactNode, useCallback, useEffect, useState } from 'react';

import { type ChangeBufferEvent, database } from '../../common/database';
import { findingDrafter, keptFinding, otherUserOf, type OtherUsers, partOfRule, sourceOfRule } from '../../common/findings';
import type { KnownSecrets, SentExchange } from '../../common/mask-exchange';
import type { AuditFinding } from '../../common/response-audit';
import * as models from '../../models';
import { type FindingSource, parentIdOf, type SecurityFinding } from '../../models/security-finding';
import { collectionSecrets } from '../../network/finding-secrets';
import { requestAsSent, requestAsWritten } from '../../network/request-as-written';
import { KeepFindingModal } from './modals/keep-finding-modal';

/** A collection's findings, as they are now, in this window or another; undefined until they're read */
export const useKeptFindings = (workspaceId: string) => {
  const [kept, setKept] = useState<{ workspaceId: string; findings: SecurityFinding[] }>();
  useEffect(() => {
    let reads = 0;
    let isCurrent = true;
    const read = async () => {
      const mine = ++reads;
      const findings = await models.securityFinding.findByWorkspaceId(workspaceId);
      // (a later read has what's newer)
      if (isCurrent && mine === reads) {
        setKept({ workspaceId, findings });
      }
    };
    const listener = (changes: ChangeBufferEvent[]) => {
      if (changes.some(([, doc]) => doc.type === models.securityFinding.type && doc.parentId === parentIdOf(workspaceId))) {
        read();
      }
    };
    database.onChange(listener);
    read();
    return () => {
      isCurrent = false;
      database.offChange(listener);
    };
  }, [workspaceId]);
  return kept?.workspaceId === workspaceId ? kept.findings : undefined;
};

// what showed a finding, credentials and all: it's masked before it's shown or stored
export interface FindingEvidence {
  exchange?: SentExchange;
  baseline?: SentExchange;
  // what the check said came back
  said?: string;
  // the request's URL as it went, when no exchange has it
  url?: string;
  // what went, as a digest, when it was made while the exchange was there
  asSent?: string;
  // the credentials this went with, when it isn't those of the whole context
  knownSecrets?: KnownSecrets;
}

export interface KeepSubject {
  request: { _id: string; name: string; method: string };
  finding: AuditFinding;
  source: FindingSource;
  part: string;
  // what it was sent with, and whose credentials showed it: the same, when not given
  environmentId: string;
  userEnvironmentId?: string;
  // what to call them; the environment's name, when not given
  user?: string;
  // when what found it began, for telling whether the request was edited since
  ranAt?: number;
  evidence: () => FindingEvidence | Promise<FindingEvidence>;
  // the credentials that went; null when nobody knows, so that less is kept
  knownSecrets: KnownSecrets;
}

const nameOfEnvironment = async (id: string) => id ? (await models.environment.getById(id))?.name || '' : '';

const prepare = async (workspaceId: string, { request, finding, source, part, environmentId, userEnvironmentId = environmentId, user, ranAt, evidence, knownSecrets }: KeepSubject) => {
  const { exchange, baseline, said, url, asSent, knownSecrets: sentWith = knownSecrets } = await evidence();
  let alsoSecret: string[] | null = null;
  try {
    alsoSecret = await collectionSecrets(workspaceId, request._id);
  } catch (err) {
    console.warn("Failed to read the collection's secrets: less of the finding is kept", err);
  }
  return findingDrafter({
    request, finding, source, part, said, url, exchange, baseline, environmentId, userEnvironmentId,
    user: user ?? await nameOfEnvironment(userEnvironmentId),
    // (the only kind that's tested again)
    asWritten: source === 'test' && ranAt ? await requestAsWritten(request._id, ranAt) : '',
    asSent: asSent ?? (source === 'test' && sentWith && alsoSecret ? await requestAsSent(request._id, baseline, [...sentWith, ...alsoSecret]) : ''),
    secrets: alsoSecret ? sentWith : null,
    alsoSecret: [...alsoSecret || [], ...sentWith || []],
  });
};

export interface Keeping {
  kept: SecurityFinding[];
  ask: (subject: KeepSubject) => void;
  // render it once, where the hook is
  modal: ReactNode;
}

/** Keeping findings of a collection: the ones it has, and the dialog that adds one */
export const useKeeping = (workspaceId: string): Keeping => {
  const kept = useKeptFindings(workspaceId) || [];
  const [asked, setAsked] = useState<{ subject: KeepSubject; count: number }>();
  const ask = useCallback((subject: KeepSubject) => setAsked(last => ({ subject, count: (last?.count || 0) + 1 })), []);
  const subject = asked?.subject;
  return {
    kept,
    ask,
    modal: subject ? (
      <KeepFindingModal
        key={asked.count}
        workspaceId={workspaceId}
        isNote={subject.source === 'note'}
        existing={keptFinding(kept, subject.request._id, subject.source, subject.finding.id, subject.part)}
        prepare={() => prepare(workspaceId, subject)}
        onHide={() => setAsked(undefined)}
      />
    ) : null,
  };
};

export interface KeepContext extends OtherUsers {
  request: KeepSubject['request'];
  // the one it was sent with
  environmentId: string;
  ranAt?: number;
  evidenceOf?: (finding: AuditFinding) => FindingEvidence | Promise<FindingEvidence>;
  knownSecrets: KnownSecrets;
}

/** What a list of a request's findings needs for its Keep buttons (SecurityFindingList) */
export const keepActions = ({ kept, ask }: Pick<Keeping, 'kept' | 'ask'>, { request, environmentId, ranAt, evidenceOf, knownSecrets, ...users }: KeepContext) => ({
  onKeep: (finding: AuditFinding) => ask({
    request,
    finding,
    source: sourceOfRule(finding.id),
    part: partOfRule(finding, users),
    environmentId,
    userEnvironmentId: otherUserOf(finding.id, users) || environmentId,
    ranAt,
    evidence: () => evidenceOf?.(finding) || {},
    knownSecrets,
  }),
  stateOf: (finding: AuditFinding) => keptFinding(kept, request._id, sourceOfRule(finding.id), finding.id, partOfRule(finding, users)),
});

/** The same, for one request: render `modal` beside the list */
export const useKeepFinding = ({ workspaceId, ...context }: KeepContext & { workspaceId: string }) => {
  const keeping = useKeeping(workspaceId);
  return { ...keepActions(keeping, context), modal: keeping.modal };
};
