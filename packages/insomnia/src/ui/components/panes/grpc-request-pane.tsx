import React, { type FunctionComponent, useEffect, useRef, useState } from 'react';
import { useParams, useRouteLoaderData } from 'react-router-dom';
import styled from 'styled-components';

import { getCommonHeaderNames, getCommonHeaderValues } from '../../../common/common-headers';
import { t } from '../../../common/i18n';
import { generateId } from '../../../common/misc';
import { getRenderedGrpcRequest, getRenderedGrpcRequestMessage, RENDER_PURPOSE_SEND } from '../../../common/render';
import type { GrpcMethodInfo, GrpcMethodType } from '../../../main/ipc/grpc';
import * as models from '../../../models';
import type { GrpcRequestHeader } from '../../../models/grpc-request';
import { queryAllWorkspaceUrls } from '../../../models/helpers/query-all-workspace-urls';
import type { RenderError } from '../../../templating';
import { tryToInterpolateRequestOrShowRenderErrorModal } from '../../../utils/try-interpolate';
import { useOutsideChanges } from '../../hooks/use-outside-changes';
import { useRequestSetter } from '../../hooks/use-request';
import { useTagRefresh } from '../../hooks/use-tag-refresh';
import { useGitVCSVersion } from '../../hooks/use-vcs-version';
import { settleEdits } from '../../pending-edits';
import type { GrpcRequestState } from '../../routes/debug';
import type { GrpcRequestLoaderData } from '../../routes/request';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { PanelContainer, TabItem, Tabs } from '../base/tabs';
import { GrpcSendButton } from '../buttons/grpc-send-button';
import { CodeEditor, type CodeEditorHandle } from '../codemirror/code-editor';
import { OneLineEditor } from '../codemirror/one-line-editor';
import { AuthDropdown } from '../dropdowns/auth-dropdown';
import { GrpcMethodDropdown } from '../dropdowns/grpc-method-dropdown/grpc-method-dropdown';
import { AuthWrapper } from '../editors/auth/auth-wrapper';
import { ErrorBoundary } from '../error-boundary';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';
import { useDocBodyKeyboardShortcuts } from '../keydown-binder';
import { showAlert, showModal } from '../modals';
import { ErrorModal } from '../modals/error-modal';
import { ProtoFilesModal } from '../modals/proto-files-modal';
import { RequestRenderErrorModal } from '../modals/request-render-error-modal';
import { SvgIcon } from '../svg-icon';
import { Button } from '../themed-button';
import { Tooltip } from '../tooltip';
import { EmptyStatePane } from './empty-state-pane';
import { Pane, PaneBody, PaneHeader } from './pane';
interface Props {
  grpcState: GrpcRequestState;
  // from the state as it is then: a message can come in while a send renders
  setGrpcState: (change: (state: GrpcRequestState) => GrpcRequestState) => void;
  reloadRequests: (requestIds: string[]) => void;
}

const StyledUrlBar = styled.div`
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  align-items: stretch;
`;

const StyledUrlEditor = styled.div`
  flex: 1;
`;

const StyledDropdownWrapper = styled.div({
  flex: '1',
  display: 'flex',
  alignItems: 'center',
  paddingRight: 'var(--padding-sm)',
  gap: 'var(--padding-xs)',
});

const NO_MESSAGES = {
  requestMessages: [],
  responseMessages: [],
  headers: undefined,
  status: undefined,
  error: undefined,
};

const canClientStream = (methodType?: GrpcMethodType) => methodType === 'client' || methodType === 'bidi';
// getters, so each read is in the app's current language
export const GrpcMethodTypeName = {
  get unary() {
    return t('Unary');
  },
  get server() {
    return t('Server Streaming');
  },
  get client() {
    return t('Client Streaming');
  },
  get bidi() {
    return t('Bi-directional Streaming');
  },
} as const;

export const GrpcRequestPane: FunctionComponent<Props> = ({
  grpcState,
  setGrpcState,
  reloadRequests,
}) => {
  const { activeRequest } = useRouteLoaderData('request/:requestId') as GrpcRequestLoaderData;

  const [isProtoModalOpen, setIsProtoModalOpen] = useState(false);
  const { requestMessages, running, method, methods, methodsOf } = grpcState;
  const { protoFileId, protoMethodName } = activeRequest;

  useEffect(() => {
    // (a changed proto file has the page forget the methods: routes/debug.tsx)
    if (!protoFileId || (methods && methodsOf === protoFileId)) {
      return;
    }
    let current = true;
    const loadMethods = async () => {
      console.log(`[gRPC] loading proto file methods pf=${protoFileId}`);
      let loaded: GrpcMethodInfo[] = [];
      let failure: Error | undefined;
      try {
        loaded = await window.main.grpc.loadMethods(protoFileId);
      } catch (error) {
        // Empty list so the next render doesn't retry and show the error again.
        failure = error;
      }
      if (!current) {
        return;
      }
      if (failure) {
        showModal(ErrorModal, { title: t('Failed to load proto file methods'), error: failure });
      }
      setGrpcState(state => ({
        ...state,
        methods: loaded,
        methodsOf: protoFileId,
        method: loaded.find(({ fullPath }) => fullPath === protoMethodName),
      }));
    };
    loadMethods();
    return () => {
      current = false;
    };
    // (setGrpcState is made again on every render of the page)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods, methodsOf, protoFileId, protoMethodName]);

  const editorRef = useRef<CodeEditorHandle>(null);
  const gitVersion = useGitVCSVersion();
  const { workspaceId, requestId } = useParams() as { workspaceId: string; requestId: string };
  const patchRequest = useRequestSetter();
  const {
    activeEnvironment,
  } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const environmentId = activeEnvironment._id;
  useTagRefresh();
  // an editor starts again only when something else changed what it edits
  const outside = useOutsideChanges(activeRequest);
  const keyOf = (field: string) => `${gitVersion}::${outside(field)}`;

  const methodType = method?.type;
  // the request with what was typed last, which the props may not have yet
  const latestRequest = async () => {
    await settleEdits();
    return await models.grpcRequest.getById(requestId) || activeRequest;
  };
  const showFailure = (err: Error & { type?: string }) => {
    if (err.type === 'render') {
      showModal(RequestRenderErrorModal, {
        request: activeRequest,
        error: err as RenderError,
      });
    } else {
      showAlert({
        title: t('Unexpected Request Failure'),
        message: (
          <div>
            <p>{t('The request failed due to an unhandled error:')}</p>
            <code className="wide selectable">
              <pre className="force-pre-wrap">{err.message}</pre>
            </code>
          </div>
        ),
      });
    }
  };
  const handleRequestSend = async () => {
    if (method && !running) {
      try {
        const request = await getRenderedGrpcRequest({
          request: await latestRequest(),
          environmentId,
          purpose: RENDER_PURPOSE_SEND,
          skipBody: canClientStream(methodType),
        });
        setGrpcState(state => ({ ...state, ...NO_MESSAGES }));
        window.main.grpc.start({ request });
      } catch (err) {
        showFailure(err);
      }
    }
  };

  useDocBodyKeyboardShortcuts({
    request_send: handleRequestSend,
  });

  return (
    <>
      <Pane type="request">
        <PaneHeader>
          <StyledUrlBar>
            <div className="method-grpc pad-right pad-left vertically-center">gRPC</div>
            <StyledUrlEditor title={activeRequest.url}>
              <OneLineEditor
                id="grpc-url"
                key={keyOf('url')}
                type="text"
                defaultValue={activeRequest.url}
                placeholder="grpcb.in:9000"
                onChange={url => patchRequest(requestId, { url })}
                getAutocompleteConstants={() => queryAllWorkspaceUrls(workspaceId, models.grpcRequest.type, requestId)}
              />
            </StyledUrlEditor>
            <StyledDropdownWrapper>
              <GrpcMethodDropdown
                disabled={running}
                methods={methods ?? []}
                selectedMethod={method}
                handleChange={protoMethodName => {
                  const nextMethod = methods?.find(m => m.fullPath === protoMethodName);
                  // Auto-fill the body editor with the new method's template
                  // when the editor is empty or still holds the previous
                  // method's template. Don't clobber user edits.
                  if (nextMethod?.example) {
                    const currentBody = (editorRef.current?.getValue() ?? activeRequest.body.text ?? '').trim();
                    const previousTemplate = method?.example
                      ? JSON.stringify(method.example, null, 2).trim()
                      : '';
                    const isStale = currentBody === '' || currentBody === '{}' || currentBody === previousTemplate;
                    if (isStale) {
                      const next = JSON.stringify(nextMethod.example, null, 2);
                      editorRef.current?.setValue(next);
                      patchRequest(requestId, { protoMethodName, body: { text: next } });
                    } else {
                      patchRequest(requestId, { protoMethodName });
                    }
                  } else {
                    patchRequest(requestId, { protoMethodName });
                  }
                  setGrpcState(state => ({ ...state, ...NO_MESSAGES, method: nextMethod }));
                }}
              />
              <Button
                variant="text"
                data-testid="button-use-request-stubs"
                disabled={!method?.example}
                onClick={() => {
                  if (editorRef.current && method?.example) {
                    editorRef.current.setValue(JSON.stringify(method.example, null, 2));
                  }
                }}
              >
                <Tooltip message={t('Replace body with request template')} position="bottom" delay={500}>
                  <i className="fa fa-code" />
                </Tooltip>
              </Button>
              <Button
                variant="text"
                data-testid="button-server-reflection"
                disabled={!activeRequest.url}
                onClick={async () => {
                  try {
                    const request = await latestRequest();
                    const rendered = await tryToInterpolateRequestOrShowRenderErrorModal({ request, environmentId, payload: { url: request.url, metadata: request.metadata } });
                    const methods = await window.main.grpc.loadMethodsFromReflection(rendered);
                    // (saved first: while the request still has its proto file,
                    // that file's methods would be loaded over these)
                    await patchRequest(requestId, { protoFileId: '', protoMethodName: '' });
                    setGrpcState(state => ({ ...state, methods, methodsOf: '', method: undefined }));
                  } catch (error) {
                    showModal(ErrorModal, { error });
                  }
                }}
              >
                <Tooltip message={t('Click to use server reflection')} position="bottom" delay={500}>
                  <i className="fa fa-refresh" />
                </Tooltip>
              </Button>
              <Button
                data-testid="button-proto-file"
                variant="text"
                onClick={() => setIsProtoModalOpen(true)}
              >
                <Tooltip message={t('Click to change proto file')} position="bottom" delay={500}>
                  <i className="fa fa-file-code-o" />
                </Tooltip>
              </Button>
            </StyledDropdownWrapper>
            <GrpcSendButton
              running={running}
              methodType={methodType}
              handleCancel={() => window.main.grpc.cancel(requestId)}
              handleStart={handleRequestSend}
            />
          </StyledUrlBar>
        </PaneHeader>
        <PaneBody>
          {methodType && (
            <Tabs aria-label={t('Grpc request pane tabs')}>
              <TabItem key="method-type" title={GrpcMethodTypeName[methodType]}>
                <>
                  {running && canClientStream(methodType) && (
                    <ActionButtonsContainer>
                      <button
                        className='btn btn--compact btn--clicky-small margin-left-sm bg-default'
                        onClick={async () => {
                          try {
                            const body = await getRenderedGrpcRequestMessage({
                              request: await latestRequest(),
                              environmentId,
                              purpose: RENDER_PURPOSE_SEND,
                            });
                            window.main.grpc.sendMessage({ body, requestId });
                            setGrpcState(state => ({
                              ...state,
                              requestMessages: [...state.requestMessages, {
                                id: generateId(),
                                text: body.text || '',
                                created: Date.now(),
                              }],
                            }));
                          } catch (err) {
                            showFailure(err);
                          }
                        }}
                      >
                        {t('Stream')} <i className='fa fa-plus' />
                      </button>
                      <button
                        className='btn btn--compact btn--clicky-small margin-left-sm bg-surprise'
                        onClick={() => window.main.grpc.commit(requestId)}
                      >
                        {t('Commit')} <i className='fa fa-arrow-right' />
                      </button>
                    </ActionButtonsContainer>
                  )}
                  <Tabs key={keyOf('body')} aria-label={t('Grpc tabbed messages tabs')} isNested>
                    {[
                      <TabItem key="body" title={t('Body')}>
                        <CodeEditor
                          id="grpc-request-editor"
                          ariaLabel="Message"
                          ref={editorRef}
                          defaultValue={activeRequest.body.text}
                          onChange={text => patchRequest(requestId, { body: { text } })}
                          mode="application/json"
                          enableNunjucks
                          showPrettifyButton={true}
                        />
                      </TabItem>,
                      ...[...requestMessages].sort((a, b) => a.created - b.created).map((m, index) => (
                          <TabItem key={m.id} title={t('Stream {number}', { number: index + 1 })}>
                            <CodeEditor
                              id={'grpc-request-editor-tab' + m.id}
                              ariaLabel="Message"
                              defaultValue={m.text}
                              mode="application/json"
                              enableNunjucks
                              readOnly
                              autoPrettify
                            />
                          </TabItem>
                        )),
                    ]}
                  </Tabs>
                </>
              </TabItem>
              <TabItem key="headers" title={t('Headers')}>
                <PanelContainer className="tall wide">
                  <ErrorBoundary key={keyOf('metadata')} errorClassName="font-error pad text-center">
                    <KeyValueEditor
                      namePlaceholder={t('header')}
                      valuePlaceholder={t('value')}
                      descriptionPlaceholder={t('description')}
                      pairs={activeRequest.metadata}
                      isDisabled={running}
                      handleGetAutocompleteNameConstants={getCommonHeaderNames}
                      handleGetAutocompleteValueConstants={getCommonHeaderValues}
                      onChange={(metadata: GrpcRequestHeader[]) => patchRequest(requestId, { metadata })}
                    />
                  </ErrorBoundary>
                </PanelContainer>
              </TabItem>
              <TabItem
                key="auth"
                title={<><AuthDropdown disabled={running} /></>}
              >
                <PanelContainer className="tall wide">
                  <ErrorBoundary key={keyOf('authentication')} errorClassName="font-error pad text-center">
                    <AuthWrapper disabled={running} />
                  </ErrorBoundary>
                </PanelContainer>
              </TabItem>
            </Tabs>
          )}
          {!methodType && (
            <EmptyStatePane
              icon={<SvgIcon icon="bug" />}
              documentationLinks={[]}
              secondaryAction={t("Enter the server's address, then load its methods with server reflection or a proto file, from the buttons above")}
              title={t('Choose a method to call')}
            />
          )}
        </PaneBody>
      </Pane>
      {isProtoModalOpen && (
        <ProtoFilesModal
          reloadRequests={reloadRequests}
          defaultId={activeRequest.protoFileId}
          onHide={() => setIsProtoModalOpen(false)}
          onSave={async (protoFileId: string) => {
            if (activeRequest.protoFileId !== protoFileId) {
              patchRequest(requestId, {
                protoFileId,
                protoMethodName: undefined,
              });
              // (its methods load once the request has it)
              setGrpcState(state => ({ ...state, method: undefined }));
            }
            setIsProtoModalOpen(false);
          }}
        />
      )}
    </>
  );
};
const ActionButtonsContainer = styled.div({
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'flex-end',
  boxSizing: 'border-box',
  height: 'var(--line-height-sm)',
  borderBottom: '1px solid var(--hl-lg)',
  padding: 3,
});
