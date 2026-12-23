import React, { type FC, useCallback, useEffect, useRef } from 'react';
import { useParams, useRouteLoaderData } from 'react-router-dom';

import { bulkText, rowsFromBulkText } from '../../../common/pair-rows';
import type { RequestParameter } from '../../../models/request';
import { useRequestSetter } from '../../hooks/use-request';
import type { RequestLoaderData, WebSocketRequestLoaderData } from '../../routes/request';
import { CodeEditor } from '../codemirror/code-editor';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';

interface Props {
  bulk: boolean;
  disabled?: boolean;
}

export const RequestParametersEditor: FC<Props> = ({
  bulk,
  disabled = false,
}) => {
  const { requestId } = useParams() as { requestId: string };
  const { activeRequest } = useRouteLoaderData('request/:requestId') as RequestLoaderData | WebSocketRequestLoaderData;
  const patchRequest = useRequestSetter();
  // by what's saved last: the loader's copy lags behind a quick edit
  const latest = useRef(activeRequest.parameters);
  useEffect(() => {
    latest.current = activeRequest.parameters;
  }, [activeRequest.parameters]);
  const handleBulkUpdate = useCallback((text: string) => {
    latest.current = rowsFromBulkText(text, latest.current);
    patchRequest(requestId, { parameters: latest.current });
  }, [patchRequest, requestId]);

  const onChangeParameter = useCallback((parameters: RequestParameter[]) => {
    patchRequest(requestId, { parameters });
  }, [patchRequest, requestId]);

  if (bulk) {
    return (
      <CodeEditor
        id="request-parameters-editor"
        onChange={handleBulkUpdate}
        defaultValue={bulkText(activeRequest.parameters)}
        enableNunjucks
        readOnly={disabled}
      />
    );
  }

  return (
    <KeyValueEditor
      allowMultiline
      namePlaceholder="name"
      valuePlaceholder="value"
      descriptionPlaceholder="description"
      pairs={activeRequest.parameters}
      onChange={onChangeParameter}
      isDisabled={disabled}
    />
  );
};
