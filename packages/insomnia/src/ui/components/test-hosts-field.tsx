import React, { type FC, useEffect, useRef, useState } from 'react';

import { t } from '../../common/i18n';
import { checkTestHosts, isTestHostListed, normalizeTestHost } from '../../common/test-hosts';
import * as models from '../../models';
import { checkRequestsOf } from '../../network/prove-refusal';
import { type ChangingRequest, hostsOf } from '../../network/test-send';

// (a host is written without its scheme: one an entry covers for http alone is
// asked about)
const isCovered = (host: string, listed: readonly string[]) =>
  isTestHostListed(`http://${host}/`, listed) && isTestHostListed(`https://${host}/`, listed);

interface Options {
  workspaceId: string;
  // the requests to be sent, sign-in and check requests too, and as whom
  requestIds: string[];
  environmentIds: string[];
  // the ones whose users may be shown to be signed in, which sends their check requests too
  checkedIds?: string[];
  // (replaced in tests)
  read?: (...asked: Parameters<typeof hostsOf>) => Promise<Omit<Awaited<ReturnType<typeof hostsOf>>, 'changing'> & { changing?: ChangingRequest[] }>;
}

interface FieldProps {
  // the hosts the requests go to; undefined while they're read
  found?: string[];
  unknown: string[];
  // what response tags send that may change something
  changing: ChangingRequest[];
  // the hosts ticked before, whether or not they still are
  offered: string[];
  chosen: string[];
  error: string;
  pause: number;
  onChoose: (host: string, chosen: boolean) => void;
  onPause: (pause: number) => void;
}

/**
 * The hosts a test run may send to, and the pause between its requests, as
 * kept for the collection on this computer. A host that isn't listed yet is
 * shown for the user to tick, never ticked for them. start() keeps what's
 * ticked, and gives the run its check.
 */
export const useTestHosts = ({ workspaceId, requestIds, environmentIds, checkedIds = [], read = hostsOf }: Options) => {
  const [listed, setListed] = useState<string[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [pause, setPause] = useState(0);
  const [found, setFound] = useState<{ key: string; hosts: string[]; unknown: string[]; changing: ChangingRequest[]; error: string }>();
  // stable dependencies, though the arrays are new each render
  const key = JSON.stringify([requestIds, environmentIds, checkedIds]);

  useEffect(() => {
    let current = true;
    models.workspaceMeta.getByParentId(workspaceId).then(meta => {
      if (current) {
        const hosts = (meta?.testHosts || []).map(normalizeTestHost).filter((host): host is string => !!host);
        setListed(hosts);
        setChosen(hosts);
        setAdded([]);
        setPause(meta?.testPause || 0);
      }
    });
    return () => {
      current = false;
    };
  }, [workspaceId]);

  useEffect(() => {
    let current = true;
    const [requests, environments, checked] = JSON.parse(key) as string[][];
    const readAll = async () => {
      const checks = requests.length && checked.length ? await checkRequestsOf(checked) : [];
      return read([...new Set([...requests, ...checks])], environments);
    };
    readAll()
      .then(({ hosts, unknown, changing = [] }) => ({ hosts, unknown: unknown.map(({ name }) => name), changing, error: '' }))
      .catch(err => ({ hosts: [], unknown: [], changing: [], error: err instanceof Error ? err.message : String(err) }))
      .then(result => current && setFound({ key, ...result }));
    return () => {
      current = false;
    };
  }, [key, read]);

  const latest = found?.key === key && listed ? found : undefined;
  const field: FieldProps = {
    found: latest?.hosts,
    unknown: latest?.unknown || [],
    changing: latest?.changing || [],
    offered: [...new Set([...(listed || []), ...added])],
    chosen,
    error: latest?.error || '',
    pause,
    onChoose: (host, isChosen) => {
      setChosen(hosts => isChosen ? [...new Set([...hosts, host])] : hosts.filter(other => other !== host));
      // (it stays in the list once it's unticked)
      setAdded(hosts => [...new Set([...hosts, host])]);
    },
    onPause: setPause,
  };
  return {
    // there's a host it may send to
    ready: !!latest && !latest.error && (latest.hosts.some(host => isCovered(host, chosen)) || (latest.unknown.length > 0 && chosen.length > 0)),
    field,
    start: async () => {
      const meta = await models.workspaceMeta.getOrCreateByParentId(workspaceId);
      if (JSON.stringify([meta.testHosts, meta.testPause]) !== JSON.stringify([chosen, pause])) {
        await models.workspaceMeta.update(meta, { testHosts: chosen, testPause: pause });
      }
      return { checkUrl: checkTestHosts(chosen), pause };
    },
  };
};

export const TestHostsField: FC<FieldProps & { disabled?: boolean }> = ({ found, unknown, changing, offered, chosen, error, pause, onChoose, onPause, disabled }) => {
  const [entry, setEntry] = useState('');
  const [entryError, setEntryError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const add = () => {
    const host = normalizeTestHost(entry);
    if (!host) {
      setEntryError(t("That isn't a host: write one as api.example.com, *.example.com or localhost:3000."));
      input.current?.focus();
      return;
    }
    onChoose(host, true);
    setEntry('');
    setEntryError('');
  };
  const here = found || [];
  const others = offered.filter(host => !here.includes(host));
  const row = (host: string, note?: string, isCoveredByOther = false) => (
    <li key={host}>
      <label className="flex items-center gap-3 txt-sm cursor-pointer">
        <input
          type="checkbox"
          className="m-0 flex-shrink-0"
          disabled={disabled || isCoveredByOther}
          checked={isCoveredByOther || chosen.includes(host)}
          onChange={event => onChoose(host, event.currentTarget.checked)}
        />
        <span className="force-wrap">{host}</span>
        {note ? <span className="faint">{note}</span> : null}
      </label>
    </li>
  );
  return (
    <fieldset className="border-0 p-0 m-0 min-w-0" data-testid="test-hosts">
      <legend className="font-bold p-0 mb-2">{t('Hosts this may test')}</legend>
      <p className="faint txt-sm m-0 mb-3">
        {t("Tick the ones you're allowed to test. Nothing is sent to any other, wherever a redirect, a token request or a script leads. The list is kept for this collection, on this computer.")}
      </p>
      {error ? <p className="notice error txt-sm">{error}</p> : null}
      {!found ? <p className="faint txt-sm m-0">{t('Reading the hosts…')}</p> : null}
      <ul aria-label={t('Hosts this may test')} className="list-none m-0 p-0 flex flex-col gap-2 max-h-[12rem] overflow-y-auto">
        {here.map(host => {
          const isCoveredByOther = !chosen.includes(host) && isCovered(host, chosen);
          return row(host, isCoveredByOther ? t('covered by an entry below') : chosen.includes(host) ? undefined : t('not ticked: its requests are not sent'), isCoveredByOther);
        })}
        {others.map(host => row(host, found ? t('not used by these requests') : undefined))}
      </ul>
      {unknown.length ? (
        <p className="warning txt-sm mt-3 mb-0" data-testid="test-hosts-unknown">
          {t("The host of {names} can't be told before it's sent. It's sent only if its host is ticked here.", { names: unknown.join(', ') })}
        </p>
      ) : null}
      {changing.length ? (
        <div className="warning txt-sm mt-3" data-testid="test-hosts-changing">
          <p className="m-0">{t('These are also sent, by a response tag, and may change something:')}</p>
          <ul className="m-0 pl-5 max-h-[8rem] overflow-y-auto">
            {changing.map(({ requestId, name, method, url }) => <li key={requestId} className="force-wrap">{`${method} ${url} (${name})`}</li>)}
          </ul>
        </div>
      ) : null}
      <div className="grid grid-cols-[max-content_12rem_max-content] items-center gap-x-3 gap-y-3 txt-sm mt-4">
        <label className="contents">
          <span>{t('Another host:')}</span>
          <input
            ref={input}
            type="text"
            className="input-box m-0 w-full"
            placeholder="*.example.com"
            disabled={disabled}
            value={entry}
            aria-invalid={!!entryError}
            onChange={event => {
              setEntry(event.currentTarget.value);
              setEntryError('');
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add();
              }
            }}
          />
        </label>
        <button type="button" className="btn btn--clicky" disabled={disabled || !entry.trim()} onClick={add}>{t('Add Host')}</button>
        <label className="contents" title={t('A wait between one request and the next, to go easy on the server. The rate limit burst has none.')}>
          <span>{t('Milliseconds between requests:')}</span>
          <input
            type="number"
            className="input-box m-0 w-full"
            min={0}
            disabled={disabled}
            value={pause}
            onChange={event => onPause(Math.max(0, Number(event.currentTarget.value) || 0))}
          />
        </label>
      </div>
      {entryError ? <p role="alert" className="danger txt-sm mt-2 mb-0">{entryError}</p> : null}
    </fieldset>
  );
};
