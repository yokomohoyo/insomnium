import React, { type FC, useCallback } from 'react';
import { useFetcher, useParams, useRouteLoaderData  } from 'react-router-dom';
import styled from 'styled-components';

import { t } from '../../../common/i18n';
import { debugPath } from '../../routes/paths';
import type { RootLoaderData } from '../../routes/root';
import { Hotkey } from '../hotkey';
import { Pane, PaneBody, PaneHeader } from './pane';

// scrolls where the pane is low, and is no wider than it where it's narrow
const Content = styled.div({
  maxHeight: '100%',
  overflowY: 'auto',
  '&&&': {
    minWidth: 'min(20em, 100%)',
  },
});

export const PlaceholderRequestPane: FC = () => {
  const {
    settings,
  } = useRouteLoaderData('root') as RootLoaderData;
  const { hotKeyRegistry } = settings;
  const requestFetcher = useFetcher();
  const { organizationId, projectId, workspaceId } = useParams() as { organizationId: string; projectId: string; workspaceId: string };
  const createHttpRequest = useCallback(() =>
    requestFetcher.submit({ requestType: 'HTTP', parentId: workspaceId },
      {
        action: debugPath({ organizationId, projectId, workspaceId }, 'request/new'),
        method: 'post',
        encType: 'application/json',
      }), [requestFetcher, organizationId, projectId, workspaceId]);

  return (
    <Pane type="request">
      <PaneHeader />
      <PaneBody placeholder>
        <Content>
          <table className="table--fancy">
            <tbody>
              <tr>
                <td>{t('New Request')}</td>
                <td className="text-right">
                  <code>
                    <Hotkey
                      keyBindings={hotKeyRegistry.request_createHTTP}
                      useFallbackMessage
                    />
                  </code>
                </td>
              </tr>
              <tr>
                <td>{t('Switch Requests')}</td>
                <td className="text-right">
                  <code>
                    <Hotkey
                      keyBindings={hotKeyRegistry.request_quickSwitch}
                      useFallbackMessage
                    />
                  </code>
                </td>
              </tr>
              <tr>
                <td>{t('Edit Environments')}</td>
                <td className="text-right">
                  <code>
                    <Hotkey
                      keyBindings={hotKeyRegistry.environment_showEditor}
                      useFallbackMessage
                    />
                  </code>
                </td>
              </tr>
            </tbody>
          </table>

          <div className="text-center pane__body--placeholder__cta">
            <button className="btn inline-block btn--clicky" onClick={createHttpRequest}>
              {t('New HTTP Request')}
            </button>
          </div>
        </Content>
      </PaneBody>
    </Pane>
  );
};
