import React, { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';

import { database } from '../../../common/database';
import { getPlatformKeyCombinations } from '../../../common/hotkeys';
import { t } from '../../../common/i18n';
import { fuzzyMatchAll } from '../../../common/misc';
import type { HotKeyRegistry } from '../../../common/settings';
import * as models from '../../../models';
import { isGrpcRequest } from '../../../models/grpc-request';
import { isMcpRequest } from '../../../models/mcp-request';
import { isRequest } from '../../../models/request';
import { isRequestGroup, type RequestGroup } from '../../../models/request-group';
import { isWebSocketRequest } from '../../../models/websocket-request';
import { isDesign, type Workspace } from '../../../models/workspace';
import { type Action, findActions, usePublishedActions } from '../../actions';
import { requestPath, workspaceHomePath } from '../../routes/paths';
import type { RootLoaderData } from '../../routes/root';
import type { Child, WorkspaceLoaderData } from '../../routes/workspace';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalHeader } from '../base/modal-header';
import { Hotkey } from '../hotkey';
import { getMethodShortHand } from '../tags/method-tag';

interface Props {
  // 'recent' orders requests by when they were last opened and starts on the
  // previous one, so Ctrl+Tab then Enter goes back; 'all' has the project's
  // other collections and the actions too
  mode: 'all' | 'recent';
  onHide: () => void;
}

interface Row {
  id: string;
  open: () => void;
  content: ReactNode;
}

const TAG = 'w-10 flex-shrink-0 flex text-[0.65rem] rounded-sm border border-solid border-[--hl-sm] items-center justify-center';

const requestContent = (doc: Exclude<Child['doc'], RequestGroup>, folder: string) => (
  <>
    {/* the tags the sidebar shows */}
    {isRequest(doc) && <span className={`${TAG} http-method-${doc.method}`}>{getMethodShortHand(doc)}</span>}
    {isWebSocketRequest(doc) && <span className={`${TAG} info`}>WS</span>}
    {isMcpRequest(doc) && <span className={`${TAG} success`}>MCP</span>}
    {isGrpcRequest(doc) && <span className={`${TAG} method-grpc`}>gRPC</span>}
    <span className="truncate">{doc.name || doc.url || t('Untitled request')}</span>
    {folder && <span className="truncate faint text-sm ml-auto">{folder}</span>}
  </>
);

const actionContent = ({ label, icon, hotKey }: Action, hotKeyRegistry: HotKeyRegistry) => (
  <>
    <span className="w-10 flex-shrink-0 flex items-center justify-center faint">
      <i className={`fa fa-${icon}`} aria-hidden />
    </span>
    <span className="truncate">{label}</span>
    {hotKey && getPlatformKeyCombinations(hotKeyRegistry[hotKey]).length > 0 && (
      <span className="flex-shrink-0 faint text-sm ml-auto"><Hotkey keyBindings={hotKeyRegistry[hotKey]} /></span>
    )}
  </>
);

export const RequestSwitcherModal = ({ mode, onHide }: Props) => {
  const modalRef = useRef<ModalHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const optionId = (row: Row) => `${listId}-${row.id}`;
  const navigate = useNavigate();
  const { organizationId, projectId, workspaceId, requestId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
    requestId?: string;
  };
  const { collection } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const { settings: { hotKeyRegistry } } = useRouteLoaderData('root') as RootLoaderData;
  const actions = usePublishedActions();
  const [typed, setTyped] = useState('');
  // after a > there are only actions
  const actionsOnly = mode === 'all' && typed.trimStart().startsWith('>');
  const filter = actionsOnly ? typed.trimStart().slice(1) : typed;
  const [selected, setSelected] = useState(0);
  const [lastActive, setLastActive] = useState<Record<string, number> | null>(null);
  // the project's other collections, to jump to as well
  const [collections, setCollections] = useState<Workspace[]>([]);

  useEffect(() => {
    if (mode !== 'all') {
      return;
    }
    models.workspace.findByParentId(projectId).then(workspaces => setCollections(workspaces.filter(workspace => workspace._id !== workspaceId)));
  }, [mode, projectId, workspaceId]);

  useEffect(() => {
    modalRef.current?.show();
  }, []);

  const requests = useMemo(() => {
    const folderNames = new Map(collection.filter(({ doc }) => isRequestGroup(doc)).map(({ doc }) => [doc._id, doc.name]));
    return collection.flatMap(({ doc, ancestors = [] }) => isRequestGroup(doc) ? [] : [{
      doc,
      folder: ancestors.map(id => folderNames.get(id)).filter(Boolean).join(' / '),
    }]);
  }, [collection]);

  useEffect(() => {
    if (mode !== 'recent') {
      return;
    }
    const parentId = { $in: requests.map(({ doc }) => doc._id) };
    Promise.all([
      database.find(models.requestMeta.type, { parentId }),
      database.find(models.grpcRequestMeta.type, { parentId }),
    ]).then(metas => {
      setLastActive(Object.fromEntries(metas.flat().map(meta => [meta.parentId, (meta as { lastActive?: number }).lastActive || 0])));
    });
  }, [mode, requests]);

  const matches = useMemo(() => {
    if (actionsOnly) {
      return [];
    }
    if (filter.trim()) {
      // every word has to match, best match first (ties keep sidebar order)
      return requests
        .flatMap(entry => {
          const match = fuzzyMatchAll(filter, [entry.doc.name, entry.folder, entry.doc.url], { splitSpace: true });
          return match ? [{ ...entry, score: match.score }] : [];
        })
        .sort((a, b) => b.score - a.score);
    }
    if (mode === 'recent' && lastActive) {
      return [...requests].sort((a, b) => (lastActive[b.doc._id] || 0) - (lastActive[a.doc._id] || 0));
    }
    return requests;
  }, [requests, filter, mode, lastActive, actionsOnly]);

  const collectionMatches = useMemo(() => {
    if (actionsOnly) {
      return [];
    }
    if (!filter.trim()) {
      return collections;
    }
    return collections
      .flatMap(workspace => {
        const match = fuzzyMatchAll(filter, [workspace.name], { splitSpace: true });
        return match ? [{ workspace, score: match.score }] : [];
      })
      .sort((a, b) => b.score - a.score)
      .map(({ workspace }) => workspace);
  }, [collections, filter, actionsOnly]);
  const { found, first } = useMemo(() => mode === 'all'
    ? findActions(filter, actions, actionsOnly ? [] : requests.map(({ doc, folder }) => [doc.name, folder, doc.url]))
    : { found: [], first: false }, [mode, filter, actions, actionsOnly, requests]);

  // closed first: the focus goes back to where it was, and what an action opens
  // takes it from there, so that closing that gives it back there too
  const choose = (run: () => void) => {
    modalRef.current?.hide();
    setTimeout(run);
  };
  const actionRows: Row[] = found.map(action => ({ id: action.id, open: () => choose(action.run), content: actionContent(action, hotKeyRegistry) }));
  const requestRows: Row[] = matches.map(({ doc, folder }) => ({
    id: doc._id,
    open: () => choose(() => navigate(requestPath({ organizationId, projectId, workspaceId }, doc._id))),
    content: requestContent(doc, folder),
  }));
  const collectionRows: Row[] = collectionMatches.map(workspace => ({
    id: workspace._id,
    open: () => choose(() => navigate(workspaceHomePath({ organizationId, projectId, workspaceId: workspace._id }, workspace))),
    content: (
      <>
        <span className={`${TAG} faint`}>{isDesign(workspace) ? 'DOC' : 'COL'}</span>
        <span className="truncate">{workspace.name}</span>
      </>
    ),
  }));
  const actionSection = { heading: t('Actions'), rows: actionRows };
  const sections: { heading: string; unseen?: boolean; rows: Row[] }[] = [
    ...(first ? [actionSection] : []),
    // (at the top they need no heading to be seen)
    { heading: t('Requests'), unseen: !first, rows: requestRows },
    { heading: t('Collections'), rows: collectionRows },
    ...(first ? [] : [actionSection]),
  ].filter(({ rows }) => rows.length);
  const rows = sections.flatMap(section => section.rows);

  const listed = rows.map(({ id }) => id).join();
  useEffect(() => {
    setSelected(mode === 'recent' && !filter && matches[0]?.doc._id === requestId && matches.length > 1 ? 1 : 0);
    // only for another search or other rows, not when the selection moves
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, listed]);

  useEffect(() => {
    listRef.current?.querySelectorAll('[role="option"]')[selected]?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    // the keys are an input method's, to choose what's typed
    if (event.nativeEvent.isComposing) {
      return;
    }
    const move = (by: number) => {
      event.preventDefault();
      setSelected(index => Math.min(Math.max(index + by, 0), rows.length - 1));
    };
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && event.ctrlKey && !event.shiftKey)) {
      move(1);
    } else if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.ctrlKey && event.shiftKey)) {
      move(-1);
    } else if (event.key === 'Enter' && rows[selected]) {
      event.preventDefault();
      rows[selected].open();
    }
  };

  return (
    <OverlayContainer>
      <Modal ref={modalRef} onHide={onHide}>
        <ModalHeader>{mode === 'recent' ? t('Recent Requests') : t('Go to a Request or Action')}</ModalHeader>
        <ModalBody className="pad">
          <div className="form-control form-control--outlined">
            <input
              autoFocus
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={rows.length > 0}
              aria-controls={listId}
              aria-activedescendant={rows[selected] && optionId(rows[selected])}
              aria-label={mode === 'recent' ? t('Filter requests') : t('Filter requests and actions')}
              placeholder={mode === 'recent' ? t('Filter by name, folder or URL') : t('Name, folder, URL or action (> for actions only)')}
              value={typed}
              onChange={event => setTyped(event.target.value)}
              onKeyDown={onKeyDown}
            />
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label={mode === 'recent' ? t('Requests') : t('Requests and actions')} className="max-h-[50vh] overflow-y-auto">
            {sections.map(({ heading, unseen, rows: sectionRows }, section) => (
              <div key={heading} role="group" aria-labelledby={`${listId}-${section}`}>
                <div id={`${listId}-${section}`} hidden={unseen} className="px-[--padding-sm] pt-[--padding-sm] pb-1 text-xs uppercase faint">
                  {heading}
                </div>
                {sectionRows.map(row => {
                  const index = rows.indexOf(row);
                  return (
                    <div
                      key={row.id}
                      id={optionId(row)}
                      role="option"
                      aria-selected={index === selected}
                      className={`flex items-center gap-2 px-[--padding-sm] py-1 cursor-pointer rounded-sm ${index === selected ? 'bg-[--hl-sm]' : ''}`}
                      onMouseMove={() => setSelected(index)}
                      onClick={row.open}
                    >
                      {row.content}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {/* (there before it has anything to say, for a screen reader to say it) */}
          <p role="status" className={rows.length ? 'sr-only' : 'faint'}>{rows.length ? '' : t('Nothing matches.')}</p>
        </ModalBody>
      </Modal>
    </OverlayContainer>
  );
};
