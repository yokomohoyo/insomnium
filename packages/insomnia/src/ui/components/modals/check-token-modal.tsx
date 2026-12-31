import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { t } from '../../../common/i18n';
import type { TokenPlace } from '../../../common/security-tests';
import { readTokenKey } from '../../../common/token-checks';
import { type CheckRun, runTokenChecks, TOKEN_CHECK_MOST_SENT } from '../../../network/token-checks';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { useKeepFinding } from '../keep-finding';
import { TestHostsField, useTestHosts } from '../test-hosts-field';
import { SecurityFindingList } from '../viewers/response-security-viewer';
import { evidenceOfRun, SecurityCheckList } from '../viewers/security-check-list';

type Place = TokenPlace['kind'];
const PLACES: Place[] = ['authorization', 'header', 'cookie', 'query'];
const placeLabel = (place: Place) => ({ authorization: t('Authorization header'), header: t('Another header'), cookie: t('Cookie'), query: t('Query parameter') })[place];

interface Props {
  request: { _id: string; name: string; method: string };
  workspaceId: string;
  environmentId: string;
  onHide: () => void;
  // (replaced in tests)
  run?: typeof runTokenChecks;
}

// Whether the API checks what a token says, tried with the key that signs it.
// The key is read from its field once, for the run, and is never in a state
export const CheckTokenModal: FC<Props> = ({ request, workspaceId, environmentId, onHide, run = runTokenChecks }) => {
  const { _id: requestId } = request;
  const modalRef = useRef<ModalHandle>(null);
  const keyRef = useRef<HTMLTextAreaElement>(null);
  const controller = useRef<AbortController>();
  const [place, setPlace] = useState<Place | ''>('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CheckRun>();
  // (it comes below what was asked, which may be all that fits)
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) {
      resultRef.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [result]);
  const keep = useKeepFinding({
    workspaceId,
    request,
    environmentId,
    evidenceOf: result && evidenceOfRun(result),
    knownSecrets: result?.knownSecrets || null,
  });
  const hosts = useTestHosts({ workspaceId, requestIds: [requestId], environmentIds: [environmentId] });

  const clearKey = () => {
    if (keyRef.current) {
      keyRef.current.value = '';
    }
  };
  useEffect(() => {
    modalRef.current?.show();
    return () => controller.current?.abort();
  }, []);

  const start = async () => {
    const written = keyRef.current?.value || '';
    clearKey();
    setError('');
    setResult(undefined);
    const stop = new AbortController();
    try {
      const key = readTokenKey(written);
      controller.current = stop;
      setRunning(true);
      const { checkUrl, pause } = await hosts.start();
      setResult(await run(requestId, { environmentId, key, ...(place ? { place } : {}), signal: stop.signal, checkUrl, pause }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setRunning(false);
  };

  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal
        ref={modalRef}
        wide
        onBeforeHide={clearKey}
        onHide={() => {
          controller.current?.abort();
          onHide();
        }}
      >
        <ModalHeader>{t('Check Token')}</ModalHeader>
        <ModalBody className="wide pad">
          <p className="mt-0 mb-4">
            {t("This signs the request's own JSON Web Token again with one thing changed each time, such as when it expires or who it's for, and sees whether the API still takes it. It sends the request up to {count} times. Run it only against an API you're allowed to test.", { count: TOKEN_CHECK_MOST_SENT })}
          </p>
          <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-3 gap-y-3 txt-sm mb-4">
            <label className="contents">
              <span className="pt-1">{t('Token in:')}</span>
              <select className="input-box m-0 w-full max-w-[16rem]" disabled={running} value={place} onChange={event => setPlace(event.currentTarget.value as Place | '')}>
                <option value="">{t('The first one found')}</option>
                {PLACES.map(each => <option key={each} value={each}>{placeLabel(each)}</option>)}
              </select>
            </label>
            <label className="contents">
              <span className="pt-1">{t('Signing key:')}</span>
              <textarea
                ref={keyRef}
                className="input-box m-0 w-full monospace"
                rows={5}
                disabled={running}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                aria-describedby="check-token-key-note"
              />
            </label>
            <span />
            <p id="check-token-key-note" className="faint m-0">
              {t("The secret, or the private key as PEM or JWK. With only the public key, just the last check can be made. The key is used for this run alone: it isn't saved, and has to be pasted again for the next.")}
            </p>
          </div>
          <TestHostsField {...hosts.field} disabled={running} />
          {error ? <p role="alert" className="notice error txt-sm margin-top force-wrap">{error}</p> : null}
          {result ? (
            <section ref={resultRef} aria-label={t('Results')} className="margin-top">
              {result.findings.length ? <SecurityFindingList findings={result.findings} label={t('Token findings')} onKeep={keep.onKeep} stateOf={keep.stateOf} /> : null}
              <SecurityCheckList checks={result.checks} label={t('Token checks run')} />
              <p className="faint txt-sm margin-top-sm">{t('{count} requests were sent. The results are gone when this is closed, but for the findings you keep.', { count: result.requests })}</p>
            </section>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <div>
            <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Close')}</button>
            {running
              ? <button className="btn" onClick={() => controller.current?.abort()}>{t('Stop')}</button>
              : <button className="btn" disabled={!hosts.ready} onClick={start}>{t('Run the Checks')}</button>}
          </div>
        </ModalFooter>
      </Modal>
      {keep.modal}
    </OverlayContainer>
  );
};
