import React, { type FC, useEffect, useRef, useState } from 'react';
import { useFetcher, useParams, useRouteLoaderData } from 'react-router-dom';
import styled from 'styled-components';

import { type AuthType, CONTENT_TYPE_JSON } from '../../../common/constants';
import { socketIoArgs, socketIoEvent } from '../../../main/network/socket-io';
import { binaryEncodingOf } from '../../../main/network/websocket-frames';
import * as models from '../../../models';
import type { Environment } from '../../../models/environment';
import type { WebSocketRequest } from '../../../models/websocket-request';
import { tryToInterpolateRequestOrShowRenderErrorModal } from '../../../utils/try-interpolate';
import { buildQueryStringFromParams, joinUrlAndQueryString } from '../../../utils/url/querystring';
import { useReadyState, useShowConnectionWhenOpened } from '../../hooks/use-ready-state';
import { useRequestSetter } from '../../hooks/use-request';
import { useActiveRequestSyncVCSVersion, useGitVCSVersion } from '../../hooks/use-vcs-version';
import { requestPath } from '../../routes/paths';
import type { ConnectActionParams, WebSocketRequestLoaderData } from '../../routes/request';
import type { RootLoaderData } from '../../routes/root';
import { TabItem, Tabs } from '../base/tabs';
import { CodeEditor, type CodeEditorHandle } from '../codemirror/code-editor';
import { AuthDropdown } from '../dropdowns/auth-dropdown';
import { WebSocketPreviewMode } from '../dropdowns/websocket-preview-mode';
import { AuthWrapper } from '../editors/auth/auth-wrapper';
import { QueryEditorContainer, QueryEditorPreview } from '../editors/query-editor';
import { RequestHeadersEditor } from '../editors/request-headers-editor';
import { RequestParametersEditor } from '../editors/request-parameters-editor';
import { ErrorBoundary } from '../error-boundary';
import { MarkdownPreview } from '../markdown-preview';
import { showAlert, showModal, showPrompt } from '../modals';
import { RequestRenderErrorModal } from '../modals/request-render-error-modal';
import { RequestSettingsModal } from '../modals/request-settings-modal';
import { Pane, PaneHeader as OriginalPaneHeader } from '../panes/pane';
import { RenderedQueryString } from '../rendered-query-string';
import { WebSocketActionBar } from './action-bar';
import { GraphqlSubscriptionEditor } from './graphql-subscription-editor';
import { emptyMqtt, MqttEditor } from './mqtt-editor';
import { emptySocketIo, SocketIoEditor } from './socket-io-editor';

const supportedAuthTypes: AuthType[] = ['apikey', 'basic', 'bearer'];

const SendMessageForm = styled.form({
  width: '100%',
  height: '100%',
  position: 'relative',
  boxSizing: 'border-box',
});
const SendButton = styled.button<{ isConnected: boolean }>(({ isConnected }) => ({
  padding: '0 var(--padding-md)',
  marginLeft: 'var(--padding-xs)',
  height: '100%',
  border: '1px solid var(--hl-lg)',
  borderRadius: 'var(--radius-md)',
  background: isConnected ? 'var(--color-surprise)' : 'inherit',
  color: isConnected ? 'var(--color-font-surprise)' : 'inherit',
  ':hover': {
    filter: 'brightness(0.8)',
  },
}));

const PaneSendButton = styled.div({
  display: 'flex',
  flexDirection: 'row',
  justifyContent: 'flex-end',
  boxSizing: 'border-box',
  height: 'var(--line-height-sm)',
  borderBottom: '1px solid var(--hl-lg)',
  padding: 3,
});
const PaneHeader = styled(OriginalPaneHeader)({
  '&&': { alignItems: 'stretch' },
});
const PaneReadOnlyBannerContainer = styled.div({
  paddingTop: 'var(--padding-md)',
  paddingLeft: 'var(--padding-md)',
  paddingRight: 'var(--padding-md)',
});
const PaneReadOnlyBanner = () => {
  return (
    <PaneReadOnlyBannerContainer>
      <p className="notice info no-margin-top no-margin-bottom">
        This section is now locked since the connection has already been established. To change these settings, please disconnect first.
      </p>
    </PaneReadOnlyBannerContainer>
  );
};

const QueryEditorWrapper = styled.div({
  flex: '1 0 auto',
  overflowY: 'auto',
});

interface FormProps {
  request: WebSocketRequest;
  previewMode: string;
  environmentId: string;
  workspaceId: string;
}

export const WebSocketRequestForm: FC<FormProps> = ({
  request,
  previewMode,
  environmentId,
  workspaceId,
}) => {
  const editorRef = useRef<CodeEditorHandle>(null);
  // connecting goes through the route's connect action, as the URL bar's
  // button does, so the new response shows (it waits for it)
  const connectFetcher = useFetcher();
  const { organizationId, projectId } = useParams() as { organizationId: string; projectId: string };

  // What the editor starts from, once it's read. The editor may still be
  // loading then (see lazy-editor.tsx), so it's a prop, not set through the ref.
  const [message, setMessage] = useState<string>();
  useEffect(() => {
    const init = async () => {
      const payload = await models.webSocketPayload.getByParentId(request._id);
      // unless a saved message was chosen meanwhile
      setMessage(current => current ?? (payload?.value || ''));
    };

    init();
  }, [request._id]);
  const getMessage = () => editorRef.current?.getValue() ?? message ?? '';

  // with Socket.IO on, the message is an event's arguments
  const socketIo = request.socketIo?.enabled ? request.socketIo : undefined;
  // with MQTT on, it's published to a topic
  const mqtt = !socketIo && request.mqtt?.enabled ? { ...emptyMqtt(), ...request.mqtt } : undefined;
  // a hex or base64 message is sent as a binary frame
  const binary = binaryEncodingOf(previewMode);

  // NOTE: Nunjucks interpolation can throw errors
  const interpolateOpenAndSend = async (payload: string) => {
    try {
      const renderedMessage = await tryToInterpolateRequestOrShowRenderErrorModal({ request, environmentId, payload });
      const readyState = await window.main.webSocket.readyState.getCurrent({ requestId: request._id });
      if (socketIo) {
        if (!readyState) {
          showAlert({ title: 'Socket.IO', message: 'Connect first (the button by the URL), then send the event.' });
          return;
        }
        window.main.webSocket.event.send({ requestId: request._id, payload: socketIoEvent(socketIo.event || 'message', socketIoArgs(renderedMessage), socketIo.namespace) });
        return;
      }
      if (mqtt) {
        if (!readyState) {
          showAlert({ title: 'MQTT', message: 'Connect first (the button by the URL), then publish.' });
          return;
        }
        const topic = (await tryToInterpolateRequestOrShowRenderErrorModal({ request, environmentId, payload: mqtt.topic })).trim();
        if (!topic) {
          showAlert({ title: 'MQTT', message: 'Choose the topic to publish to, by the message.' });
          return;
        }
        await window.main.webSocket.event.send({ requestId: request._id, payload: renderedMessage, mqtt: { topic, qos: mqtt.qos, retain: mqtt.retain } });
        return;
      }
      if (!readyState) {
        const workspaceCookieJar = await models.cookieJar.getOrCreateForParentId(workspaceId);
        const rendered = await tryToInterpolateRequestOrShowRenderErrorModal({
          request,
          environmentId,
          payload: {
            url: request.url,
            headers: request.headers,
            authentication: request.authentication,
            parameters: request.parameters.filter(p => !p.disabled),
            workspaceCookieJar,
          },
        });
        const connectParams: ConnectActionParams = {
          url: joinUrlAndQueryString(rendered.url, buildQueryStringFromParams(rendered.parameters)),
          headers: rendered.headers,
          authentication: rendered.authentication,
          cookieJar: rendered.workspaceCookieJar,
          suppressUserAgent: false,
          initialPayload: renderedMessage,
          initialPayloadBinary: binary,
        };
        connectFetcher.submit(JSON.stringify(connectParams), {
          action: requestPath({ organizationId, projectId, workspaceId }, request._id, 'connect'),
          method: 'post',
          encType: 'application/json',
        });
        return;
      }
      await window.main.webSocket.event.send({ requestId: request._id, payload: renderedMessage, binary });
    } catch (err) {
      if (err.type === 'render') {
        showModal(RequestRenderErrorModal, {
          request,
          error: err,
        });
      } else {
        showAlert({
          title: 'Unexpected Request Failure',
          message: (
            <div>
              <p>The request failed due to an unhandled error:</p>
              <code className="wide selectable">
                <pre className="force-pre-wrap">{err.message}</pre>
              </code>
            </div>
          ),
        });
      }
    }
  };

  // messages saved with the request, to put back in the editor and send again
  const patchRequest = useRequestSetter();
  const savedMessages = request.savedMessages || [];
  const [chosen, setChosen] = useState<number>();
  const loadMessage = (index: number) => {
    const saved = savedMessages[index];
    if (saved) {
      setChosen(index);
      setMessage(saved.value);
      editorRef.current?.setValue(saved.value);
      upsertPayloadWithValue(saved.value);
    }
  };
  const saveMessage = () => showPrompt({
    title: 'Save Message',
    label: 'Name',
    defaultValue: `Message ${savedMessages.length + 1}`,
    submitName: 'Save',
    onComplete: name => {
      patchRequest(request._id, { savedMessages: [...savedMessages, { name: name.trim() || `Message ${savedMessages.length + 1}`, value: getMessage() }] });
      setChosen(savedMessages.length);
    },
  });
  const deleteMessage = () => {
    if (chosen !== undefined) {
      patchRequest(request._id, { savedMessages: savedMessages.filter((_, index) => index !== chosen) });
      setChosen(undefined);
    }
  };

  const upsertPayloadWithValue = async (value: string) => {
    const payload = await models.webSocketPayload.getByParentId(request._id);
    if (payload) {
      await models.webSocketPayload.update(payload, { value });
    } else {
      await models.webSocketPayload.create({
        parentId: request._id,
        value,
        mode: previewMode,
      });
    }
  };

  // TODO(@dmarby): Wrap the CodeEditor in a NunjucksEnabledProvider here?
  // To allow for disabling rendering of messages based on a per-request setting.
  // Same as with regular requests
  return (
    <SendMessageForm
      id="websocketMessageForm"
      onSubmit={event => {
        event.preventDefault();
        interpolateOpenAndSend(getMessage());
      }}
    >
      {mqtt && (
        <div className="flex items-center gap-2 pad-sm txt-sm">
          <label className="flex items-center gap-2 flex-1 pt-0">
            Topic
            <input
              type="text"
              aria-label="MQTT topic"
              className="input-box flex-1"
              defaultValue={mqtt.topic}
              placeholder="sensors/kitchen/temperature"
              onChange={event => patchRequest(request._id, { mqtt: { ...mqtt, ...request.mqtt, topic: event.currentTarget.value } })}
            />
          </label>
          <select
            aria-label="MQTT QoS"
            className="input-box"
            defaultValue={String(mqtt.qos)}
            onChange={event => patchRequest(request._id, { mqtt: { ...mqtt, ...request.mqtt, qos: event.currentTarget.value === '1' ? 1 : 0 } })}
          >
            <option value="0">QoS 0</option>
            <option value="1">QoS 1</option>
          </select>
          <label className="flex items-center gap-1 pt-0">
            <input
              type="checkbox"
              aria-label="MQTT retain"
              defaultChecked={mqtt.retain}
              onChange={event => patchRequest(request._id, { mqtt: { ...mqtt, ...request.mqtt, retain: event.currentTarget.checked } })}
            />
            Retain
          </label>
        </div>
      )}
      {socketIo && (
        <label className="flex items-center gap-2 pad-sm txt-sm">
          Event
          <input
            type="text"
            aria-label="Socket.IO event"
            className="input-box flex-1"
            defaultValue={socketIo.event}
            placeholder="message"
            onChange={event => patchRequest(request._id, { socketIo: { ...emptySocketIo(), ...request.socketIo, event: event.currentTarget.value } })}
          />
        </label>
      )}
      <div className="flex items-center gap-2 pad-sm">
        <select
          aria-label="Saved messages"
          value={chosen ?? ''}
          disabled={!savedMessages.length}
          onChange={event => loadMessage(Number(event.currentTarget.value))}
        >
          <option value="" disabled>{savedMessages.length ? 'Saved messages…' : 'No saved messages'}</option>
          {savedMessages.map((message, index) => (
            // eslint-disable-next-line react/no-array-index-key -- names can repeat, and the list is in order
            <option key={index} value={index}>{message.name}</option>
          ))}
        </select>
        <button type="button" className="btn btn--compact" onClick={saveMessage}>Save Message</button>
        {chosen !== undefined && <button type="button" className="btn btn--compact" onClick={deleteMessage}>Delete</button>}
      </div>
      {message !== undefined && (
        <CodeEditor
          id="websocket-message-editor"
          ariaLabel="Message"
          showPrettifyButton={!binary}
          uniquenessKey={request._id}
          mode={binary ? 'text/plain' : previewMode}
          ref={editorRef}
          defaultValue={message}
          onChange={upsertPayloadWithValue}
          enableNunjucks
        />
      )}
    </SendMessageForm>
  );
};

interface Props {
  environment: Environment | null;
}

// requestId is something we can read from the router params in the future.
// essentially we can lift up the states and merge request pane and response pane into a single page and divide the UI there.
// currently this is blocked by the way page layout divide the panes with dragging functionality
// TODO: @gatzjames discuss above assertion in light of request and settings drills
export const WebSocketRequestPane: FC<Props> = ({ environment }) => {
  const { activeRequest, activeRequestMeta } = useRouteLoaderData('request/:requestId') as WebSocketRequestLoaderData;

  const { workspaceId, requestId } = useParams() as { organizationId: string; projectId: string; workspaceId: string; requestId: string };
  const readyState = useReadyState({ requestId: activeRequest._id, protocol: 'webSocket' });
  useShowConnectionWhenOpened(readyState);
  const {
    settings,
  } = useRouteLoaderData('root') as RootLoaderData;
  const { useBulkParametersEditor } = settings;

  const disabled = readyState;

  const [previewMode, setPreviewMode] = useState(CONTENT_TYPE_JSON);

  useEffect(() => {
    let isMounted = true;
    const fn = async () => {
      const payload = await models.webSocketPayload.getByParentId(requestId);
      if (isMounted && payload) {
        setPreviewMode(payload.mode);
      }
    };
    fn();
    return () => {
      isMounted = false;
    };
  }, [requestId]);

  const changeMode = (mode: string) => {
    setPreviewMode(mode);
    upsertPayloadWithMode(mode);
  };

  const upsertPayloadWithMode = async (mode: string) => {
    // @TODO: multiple payloads
    const payload = await models.webSocketPayload.getByParentId(requestId);
    if (payload) {
      await models.webSocketPayload.update(payload, { mode });
    } else {
      await models.webSocketPayload.create({
        parentId: requestId,
        value: '',
        mode,
      });
    }
  };
  const [isRequestSettingsModalOpen, setIsRequestSettingsModalOpen] = useState(false);

  const gitVersion = useGitVCSVersion();
  const activeRequestSyncVersion = useActiveRequestSyncVCSVersion();
  const patchRequest = useRequestSetter();
  // Reset the response pane state when we switch requests, the environment gets modified, or the (Git|Sync)VCS version changes
  const uniqueKey = `${environment?.modified}::${requestId}::${gitVersion}::${activeRequestSyncVersion}::${activeRequestMeta.activeResponseId}`;

  return (
    <Pane type="request">
      <PaneHeader>
        <WebSocketActionBar
          key={uniqueKey}
          request={activeRequest}
          environmentId={environment?._id || ''}
          defaultValue={activeRequest.url}
          readyState={readyState}
          onChange={url => patchRequest(requestId, { url })}
        />
      </PaneHeader>
      <Tabs aria-label="Websocket request pane tabs">
        <TabItem key="websocket-preview-mode" title={<WebSocketPreviewMode previewMode={previewMode} onClick={changeMode} />}>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
            }}
          >
            <PaneSendButton>
              <SendButton
                type="submit"
                form="websocketMessageForm"
                isConnected={readyState}
              >
                Send
              </SendButton>
            </PaneSendButton>
            <WebSocketRequestForm
              key={uniqueKey}
              request={activeRequest}
              previewMode={previewMode}
              environmentId={environment?._id || ''}
              workspaceId={workspaceId}
            />
          </div>
        </TabItem>
        <TabItem
          key="socket-io"
          title={
            <>
              Socket.IO
              {activeRequest.socketIo?.enabled && (
                <span className="bubble space-left">
                  <i className="fa fa--skinny fa-check txt-xxs" />
                </span>
              )}
            </>
          }
        >
          {disabled && <PaneReadOnlyBanner />}
          <SocketIoEditor key={uniqueKey} request={activeRequest} disabled={disabled} />
        </TabItem>
        <TabItem
          key="mqtt"
          title={
            <>
              MQTT
              {activeRequest.mqtt?.enabled && (
                <span className="bubble space-left">
                  <i className="fa fa--skinny fa-check txt-xxs" />
                </span>
              )}
            </>
          }
        >
          {disabled && <PaneReadOnlyBanner />}
          <MqttEditor key={uniqueKey} request={activeRequest} disabled={disabled} />
        </TabItem>
        <TabItem
          key="graphql"
          title={
            <>
              GraphQL
              {activeRequest.graphqlSubscription?.enabled && (
                <span className="bubble space-left">
                  <i className="fa fa--skinny fa-check txt-xxs" />
                </span>
              )}
            </>
          }
        >
          {disabled && <PaneReadOnlyBanner />}
          <GraphqlSubscriptionEditor key={uniqueKey} request={activeRequest} disabled={disabled} />
        </TabItem>
        <TabItem key="auth" title={<AuthDropdown authTypes={supportedAuthTypes} disabled={disabled} />}>
          {disabled && <PaneReadOnlyBanner />}
          <AuthWrapper
            key={uniqueKey}
            disabled={disabled}
          />
        </TabItem>
        <TabItem key="query" title="Query">
          <QueryEditorContainer>
            {disabled && <PaneReadOnlyBanner />}
            <QueryEditorPreview className="pad pad-bottom-sm">
              <label className="label--small no-pad-top">Url Preview</label>
              <code className="txt-sm block faint">
                <ErrorBoundary
                  key={uniqueKey}
                  errorClassName="tall wide vertically-align font-error pad text-center"
                >
                  <RenderedQueryString request={activeRequest} />
                </ErrorBoundary>
              </code>
            </QueryEditorPreview>
            <QueryEditorWrapper>
              <ErrorBoundary
                key={uniqueKey}
                errorClassName="tall wide vertically-align font-error pad text-center"
              >
                <RequestParametersEditor
                  bulk={useBulkParametersEditor}
                  disabled={disabled}
                />
                {/*
                <RequestSegmentEditor
                  bulk={useBulkParametersEditor}
                  disabled={disabled}
                /> */}
              </ErrorBoundary>
            </QueryEditorWrapper>
          </QueryEditorContainer>
        </TabItem>
        <TabItem key="headers" title="Headers">
          {disabled && <PaneReadOnlyBanner />}
          <RequestHeadersEditor
            key={uniqueKey}
            bulk={false}
            isDisabled={readyState}
          />
        </TabItem>
        <TabItem
          key="docs"
          title={
            <>
              Docs
              {activeRequest.description && (
                <span className="bubble space-left">
                  <i className="fa fa--skinny fa-check txt-xxs" />
                </span>
              )}
            </>
          }
        >
          {activeRequest.description ? (
            <div>
              <div className="pull-right pad bg-default">
                <button className="btn btn--clicky" onClick={() => setIsRequestSettingsModalOpen(true)}>
                  Edit
                </button>
              </div>
              <div className="pad">
                <ErrorBoundary errorClassName="font-error pad text-center">
                  <MarkdownPreview
                    heading={activeRequest.name}
                    markdown={activeRequest.description}
                  />
                </ErrorBoundary>
              </div>
            </div>
          ) : (
            <div className="overflow-hidden editor vertically-center text-center">
              <p className="pad text-sm text-center">
                <span className="super-faint">
                  <i
                    className="fa fa-file-text-o"
                    style={{
                      fontSize: '8rem',
                      opacity: 0.3,
                    }}
                  />
                </span>
                <br />
                <br />
                  <button className="btn btn--clicky faint" onClick={() => setIsRequestSettingsModalOpen(true)}>
                  Add Description
                </button>
              </p>
            </div>
          )}
        </TabItem>
      </Tabs>
      {isRequestSettingsModalOpen && (
        <RequestSettingsModal
          request={activeRequest}
          onHide={() => setIsRequestSettingsModalOpen(false)}
        />
      )}
    </Pane>
  );
};
