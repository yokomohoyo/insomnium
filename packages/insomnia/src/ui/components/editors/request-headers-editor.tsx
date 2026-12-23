import React, { type FC, useCallback, useEffect, useRef } from 'react';
import { useParams, useRouteLoaderData } from 'react-router-dom';

import { getCommonHeaderNames, getCommonHeaderValues } from '../../../common/common-headers';
import { bulkText, rowsFromBulkText } from '../../../common/pair-rows';
import type { RequestHeader } from '../../../models/request';
import { isWebSocketRequest } from '../../../models/websocket-request';
import { useRequestSetter } from '../../hooks/use-request';
import type { RequestLoaderData, WebSocketRequestLoaderData } from '../../routes/request';
import { CodeEditor } from '../codemirror/code-editor';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';

interface Props {
  bulk: boolean;
  isDisabled?: boolean;
}

export const RequestHeadersEditor: FC<Props> = ({
  bulk,
  isDisabled,
}) => {
  const { activeRequest } = useRouteLoaderData('request/:requestId') as RequestLoaderData | WebSocketRequestLoaderData;
  const patchRequest = useRequestSetter();
  const { requestId } = useParams() as { requestId: string };

  // by what's saved last: the loader's copy lags behind a quick edit
  const latest = useRef(activeRequest.headers);
  useEffect(() => {
    latest.current = activeRequest.headers;
  }, [activeRequest.headers]);
  const handleBulkUpdate = useCallback((text: string) => {
    latest.current = rowsFromBulkText(text, latest.current);
    patchRequest(requestId, { headers: latest.current });
  }, [patchRequest, requestId]);

  const onChangeHeaders = useCallback((headers: RequestHeader[]) => {
    patchRequest(requestId, { headers });
  }, [patchRequest, requestId]);

  if (bulk) {
    return (
      <div className="tall">
        <CodeEditor
          id="request-headers-editor"
          onChange={handleBulkUpdate}
          defaultValue={bulkText(activeRequest.headers)}
          enableNunjucks
        />
      </div>
    );
  }

  return (
    <KeyValueEditor
      namePlaceholder="header"
      valuePlaceholder="value"
      descriptionPlaceholder="description"
      pairs={activeRequest.headers}
      handleGetAutocompleteNameConstants={getCommonHeaderNames}
      handleGetAutocompleteValueConstants={getCommonHeaderValues}
      onChange={onChangeHeaders}
      isDisabled={isDisabled}
      isWebSocketRequest={isWebSocketRequest(activeRequest)}
    />
  );
};
