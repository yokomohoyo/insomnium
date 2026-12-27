import { differenceInHours, differenceInMinutes, isThisWeek, isToday } from 'date-fns';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useFetcher, useParams, useRevalidator, useRouteLoaderData  } from 'react-router-dom';

import { t } from '../../../common/i18n';
import { decompressObject } from '../../../common/misc';
import * as requestOperations from '../../../models/helpers/request-operations';
import * as models from '../../../models/index';
import { isRequest, type Request } from '../../../models/request';
import type { Response } from '../../../models/response';
import type { WebSocketRequest } from '../../../models/websocket-request';
import { isWebSocketResponse, type WebSocketResponse } from '../../../models/websocket-response';
import { useRequestMetaPatcher } from '../../hooks/use-request';
import { settleEdits } from '../../pending-edits';
import { requestPath } from '../../routes/paths';
import type { RequestLoaderData, WebSocketRequestLoaderData } from '../../routes/request';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { tx } from '../../tx';
import { Dropdown, DropdownButton, type DropdownHandle, DropdownItem, DropdownSection, ItemContent } from '../base/dropdown';
import { useDocBodyKeyboardShortcuts } from '../keydown-binder';
import { showAlert, showModal } from '../modals';
import { AskModal } from '../modals/ask-modal';
import { CompareResponsesModal } from '../modals/compare-responses-modal';
import { SizeTag } from '../tags/size-tag';
import { StatusTag } from '../tags/status-tag';
import { TimeTag } from '../tags/time-tag';
import { URLTag } from '../tags/url-tag';
import { TimeFromNow } from '../time-from-now';

const MAX_EXAMPLE_BYTES = 1024 * 1024;
// a zero byte is in no text but UTF-16's
const isBinary = (body: Buffer, contentType: string) => !/charset=["']?utf-?(16|32)/i.test(contentType) && body.includes(0)
  || /^(image\/(?!svg)|audio\/|video\/|font\/|application\/(pdf|zip|gzip|octet-stream))/i.test(contentType);

export const ResponseHistoryDropdown = ({
  activeResponse,
}: { activeResponse: Response | WebSocketResponse }) => {
  const { requestId } = useParams() as { requestId: string };
  const dropdownRef = useRef<DropdownHandle>(null);
  const [isComparing, setIsComparing] = useState(false);
  const patchRequestMeta = useRequestMetaPatcher();
  const {
    activeEnvironment,
  } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const {
    responses,
    requestVersions,
  } = useRouteLoaderData('request/:requestId') as RequestLoaderData | WebSocketRequestLoaderData;
  const now = new Date();
  const categories: Record<string, (Response | WebSocketResponse)[]> = {
    minutes: [],
    hours: [],
    today: [],
    week: [],
    other: [],
  };

  const { organizationId, projectId, workspaceId } = useParams<{ organizationId: string; projectId: string; workspaceId: string }>();
  const fetcher = useFetcher();

  const handleSetActiveResponse = useCallback(async (requestId: string, activeResponse: Response | WebSocketResponse) => {
    const open = async (restore: boolean) => {
      if (isWebSocketResponse(activeResponse)) {
        window.main.webSocket.close({ requestId });
      }
      if (restore && activeResponse.requestVersionId) {
        await models.requestVersion.restore(activeResponse.requestVersionId);
      }
      await patchRequestMeta(requestId, { activeResponseId: activeResponse._id });
    };
    // the request goes back to what it was when this response came: not
    // without asking, when that loses edits that were never sent
    await settleEdits();
    const request = await requestOperations.getById(requestId);
    if (!activeResponse.requestVersionId || !request || !await models.requestVersion.hasUnsentEdits(request)) {
      return open(true);
    }
    dropdownRef.current?.hide();
    showModal(AskModal, {
      title: t('Restore the request?'),
      message: t('This request has changes that were never sent. Going back to the request this response was sent with loses them.'),
      yesText: t('Restore Request'),
      noText: t('Keep My Changes'),
      onDone: open,
    });
  }, [patchRequestMeta]);

  // the response as one the request should answer (models/response-example.ts)
  const { revalidate } = useRevalidator();
  const handleSaveAsExample = useCallback(async () => {
    if (isWebSocketResponse(activeResponse)) {
      return;
    }
    // an example is text, kept in the collection and its files
    const body = models.response.getBodyBuffer(activeResponse) as Buffer | null;
    const problem = body && body.length > MAX_EXAMPLE_BYTES
      ? t('Its body is too large to keep in the collection.')
      : body && isBinary(body, activeResponse.contentType) ? t("Its body isn't text.") : null;
    if (problem) {
      showAlert({ title: t('Not saved as an example'), message: problem });
      return;
    }
    await models.responseExample.create({
      parentId: requestId,
      name: `${activeResponse.statusCode} ${activeResponse.statusMessage}`.trim(),
      statusCode: activeResponse.statusCode,
      statusMessage: activeResponse.statusMessage,
      headers: activeResponse.headers.map(({ name, value }) => ({ name, value })),
      body: body ? models.response.decodeBody(body, activeResponse.contentType) : '',
    });
    revalidate();
  }, [activeResponse, requestId, revalidate]);

  const handleDeleteResponses = useCallback(async () => {
    if (isWebSocketResponse(activeResponse)) {
      window.main.webSocket.close({ requestId });
    }
    fetcher.submit({}, {
      action: requestPath({ organizationId, projectId, workspaceId }, requestId, 'response/delete-all'),
      method: 'post',
      encType: 'application/json',
    });
  }, [activeResponse, fetcher, organizationId, projectId, requestId, workspaceId]);

  const handleDeleteResponse = useCallback(async () => {
    if (activeResponse) {
      if (isWebSocketResponse(activeResponse)) {
        window.main.webSocket.close({ requestId });
      }
    }
    fetcher.submit({ responseId: activeResponse._id }, {
      action: requestPath({ organizationId, projectId, workspaceId }, requestId, 'response/delete'),
      method: 'post',
      encType: 'application/json',
    });
  }, [activeResponse, fetcher, requestId, organizationId, projectId, workspaceId]);

  responses.forEach((response: Response | WebSocketResponse) => {
    const responseTime = new Date(response.created);
    const match = Object.entries({
      'minutes': differenceInMinutes(now, responseTime) < 5,
      'hours': differenceInHours(now, responseTime) < 2,
      'today': isToday(responseTime),
      'week': isThisWeek(responseTime),
      'other': true,
    }).find(([, value]) => value === true)?.[0] || 'other';
    categories[match].push(response);
  });

  // each version unpacked once, not on every render
  const requests = useMemo(() => new Map(requestVersions.map(({ _id, compressedRequest }) =>
    [_id, decompressObject<Request | WebSocketRequest>(compressedRequest)])), [requestVersions]);

  const renderResponseRow = (response: Response | WebSocketResponse) => {
    const activeResponseId = activeResponse ? activeResponse._id : 'n/a';
    const active = response._id === activeResponseId;
    const request = requests.get(response.requestVersionId || '') || null;

    return (
      <DropdownItem
        key={response._id}
        aria-label={response._id}
      >
        <ItemContent
          isDisabled={active}
          icon={active ? 'thumb-tack' : 'empty'}
          onClick={() => handleSetActiveResponse(requestId, response)}
          label={
            <>
              <StatusTag
                small
                statusCode={response.statusCode}
                statusMessage={response.statusMessage || undefined}
                tooltipDelay={1000}
              />
              <URLTag
                small
                url={request?.url || ''}
                method={request && isRequest(request) ? request.method : ''}
                tooltipDelay={1000}
              />
              <TimeTag milliseconds={response.elapsedTime} small tooltipDelay={1000} />
              {!isWebSocketResponse(response) && (
                <SizeTag
                  bytesRead={response.bytesRead}
                  bytesContent={response.bytesContent}
                  small
                  tooltipDelay={1000}
                />
              )}
              {!response.requestVersionId ?
                <i
                  className="icon fa fa-info-circle"
                  title={t('Request will not be restored with this response because it was created before this ability was added')}
                />
                : null}
            </>
          }
        />
      </DropdownItem>
    );
  };

  useDocBodyKeyboardShortcuts({
    request_toggleHistory: () => dropdownRef.current?.toggle(true),
  });

  const environmentName = activeEnvironment ? activeEnvironment.name : t('Base');
  // two answers to tell apart: HTTP ones, which have a status, headers and a body
  const comparableResponses = responses.filter((response): response is Response => !isWebSocketResponse(response));
  const isLatestResponseActive = !responses.length || activeResponse._id === responses[0]._id;
  return (
    <>
    {isComparing && (
      <CompareResponsesModal responses={comparableResponses} activeResponseId={activeResponse._id} onHide={() => setIsComparing(false)} />
    )}
    <Dropdown
      ref={dropdownRef}
      aria-label={t('Response history dropdown')}
      key={activeResponse ? activeResponse._id : 'n/a'}
      closeOnSelect={false}
      className="tall pane__header__right"
      triggerButton={
        <DropdownButton className="btn btn--super-compact tall" title={t('Response history')}>
          {activeResponse && <TimeFromNow timestamp={activeResponse.created} titleCase />}
          {!isLatestResponseActive ? (
            <i className="fa fa-thumb-tack space-left" />
          ) : (
            <i className="fa fa-caret-down space-left" />
          )}
        </DropdownButton>
      }
    >
      <DropdownSection
        aria-label={t('{environment} Responses', { environment: environmentName })}
        title={<span>{tx('{environment} Responses', { environment: <strong>{environmentName}</strong> })}</span>}
      >
        <DropdownItem aria-label={t('Save as Example')}>
          <ItemContent
            icon="bookmark-o"
            label={t('Save as Example')}
            onClick={handleSaveAsExample}
          />
        </DropdownItem>
        <DropdownItem aria-label={t('Compare Responses')}>
          <ItemContent
            icon="exchange"
            label={t('Compare Responses')}
            isDisabled={comparableResponses.length < 2}
            onClick={() => {
              dropdownRef.current?.hide();
              setIsComparing(true);
            }}
          />
        </DropdownItem>
        <DropdownItem aria-label={t('Delete Current Response')}>
          <ItemContent
            icon="trash-o"
            label={t('Delete Current Response')}
            onClick={handleDeleteResponse}
          />
        </DropdownItem>
        <DropdownItem aria-label={t('Clear History')}>
          <ItemContent
            icon="trash-o"
            label={t('Clear History')}
            onClick={handleDeleteResponses}
          />
        </DropdownItem>
      </DropdownSection>

      <DropdownSection
        aria-label={t('Minutes Section')}
        title={t('Just Now')}
      >
        {categories.minutes.map(renderResponseRow)}
      </DropdownSection>

      <DropdownSection
        aria-label={t('Hours Section')}
        title={t('Less Than Two Hours Ago')}
      >
        {categories.hours.map(renderResponseRow)}
      </DropdownSection>

      <DropdownSection
        aria-label={t('Today Section')}
        title={t('Today')}
      >
        {categories.today.map(renderResponseRow)}
      </DropdownSection>

      <DropdownSection
        aria-label={t('Week Section')}
        title={t('This Week')}
      >
        {categories.week.map(renderResponseRow)}
      </DropdownSection>

      <DropdownSection
        aria-label={t('Other Section')}
        title={t('Older Than This Week')}
      >
        {categories.other.map(renderResponseRow)}
      </DropdownSection>
    </Dropdown>
    </>
  );
};
