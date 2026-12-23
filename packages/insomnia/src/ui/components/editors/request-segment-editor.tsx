import React, { type FC, useCallback, useEffect, useMemo } from 'react';
import { useParams, useRouteLoaderData } from 'react-router-dom';

import { generateId } from '../../../common/misc';
import { pairRows } from '../../../common/pair-rows';
import type { RequestSegment } from '../../../models/request';
import { useRequestSetter } from '../../hooks/use-request';
import type { RequestLoaderData, WebSocketRequestLoaderData } from '../../routes/request';
import { KeyValueEditor } from '../key-value-editor/key-value-editor';

interface Props {
  bulk: boolean;
  disabled?: boolean;
}

export const RequestSegmentEditor: FC<Props> = () => {
  const { requestId } = useParams() as { requestId: string };
  const { activeRequest } = useRouteLoaderData('request/:requestId') as RequestLoaderData | WebSocketRequestLoaderData;

  // console.log("activeRequest", activeRequest)

  const url = activeRequest.url;

  // a list of all :(.*?)/ regex matches
  const matches = useMemo(() => [...url.matchAll(/\:([\w_-]*?)(?=($|[^[\w_-]))/g)].filter(a => {
    // filter if it is a number as we assume it to be the port like :3000
    return Number.isNaN(parseInt(a[1])) && a[1] !== '';
  }), [url]);

  // pairs : empty with strings
  const segmentedCreatedViaUI = useMemo(() => {
    // a value stays with its name as others come and go, and with its place when it's renamed
    const saved = activeRequest?.segmentParams || [];
    const names = matches.map(a => ({ name: a[1] }));
    const was = pairRows<{ name: string }>(saved, names, (a, b) => a.name === b.name);
    return names.map(({ name }, i) => {
      const seg = saved[was[i]];
      return {
        name,
        value: seg?.value || '',
        disabled: seg?.disabled || false,
        id: seg?.id || generateId('pair'),
        fileName: seg?.fileName || '',
      };
    });
  }, [matches, activeRequest]);

  const patchRequest = useRequestSetter();
  // const handleBulkUpdate = useCallback((paramsString: string) => {
  //   const parameters: {
  //     name: string;
  //     value: string;
  //   }[] = [];

  //   const rows = paramsString.split(/\n+/);
  //   for (const row of rows) {
  //     const [rawName, rawValue] = row.split(/:(.*)$/);
  //     const name = (rawName || '').trim();
  //     const value = (rawValue || '').trim();

  //     if (!name && !value) {
  //       continue;
  //     }

  //     parameters.push({
  //       name,
  //       value,
  //     });
  //   }
  //   patchRequest(requestId, { parameters });
  // }, [patchRequest, requestId]);

  // let paramsString = '';
  // for (const param of activeRequest.parameters) {
  //   // Make sure it's not disabled
  //   if (param.disabled) {
  //     continue;
  //   }
  //   // Make sure it's not blank
  //   if (!param.name && !param.value) {
  //     continue;
  //   }

  //   paramsString += `${param.name}: ${param.value}\n`;
  // }

  const onChangeParameter = useCallback((segmentParams: RequestSegment[]) => {
  // console.log("onChange", segmentParams);

    patchRequest(requestId, {
      segmentParams: segmentParams,
      // parameters: segmentParams,
    });
  }, [patchRequest, requestId]);

  const segmentNames = segmentedCreatedViaUI.map(a => a.name).join(',');
  useEffect(() => {
    if (segmentedCreatedViaUI.length > 0) {
      onChangeParameter(segmentedCreatedViaUI);
    }
    // only when the names in the URL change: this writes to the request, which
    // makes new pairs, so depending on them would write on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segmentNames]);

  // if (bulk) {
  //   return (
  //     <CodeEditor
  //       id="request-parameters-editor"
  //       onChange={handleBulkUpdate}
  //       defaultValue={paramsString}
  //       enableNunjucks
  //       readOnly={disabled}
  //     />
  //   );
  // }

  // after the hooks: they have to run in the same order on every render
  if (matches.length === 0) {
    return <></>;
  }

  return (
    <>

      <KeyValueEditor
        title={'segment parameters (found in URL)'}
        hideToolbar={true}
        allowMultiline
        namePlaceholder="name"
        valuePlaceholder="value"
        descriptionPlaceholder="description"
        pairs={segmentedCreatedViaUI
          // activeRequest.parameters
          // activeRequest?.segmentParams || requestSegments
        }
        cantDelete={true}
        onChange={onChangeParameter}
        // isDisabled={disabled}
        isFieldInferred={true}
      />
    </>
  );
};
