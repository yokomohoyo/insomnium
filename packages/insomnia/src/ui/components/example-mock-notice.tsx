import React, { type FC, useCallback, useEffect, useState } from 'react';
import { useRevalidator, useRouteLoaderData } from 'react-router-dom';
import { useInterval } from 'react-use';

import { EXAMPLE_ID, lacksMock, startExampleMock } from '../../common/example-collection';
import { t } from '../../common/i18n';
import type { MockServerStatus } from '../../main/mock-servers';
import type { WorkspaceLoaderData } from '../routes/workspace';
import { showError } from './modals';
import { AsyncButton } from './themed-button/async-button';

// Over the example collection's requests while the mock server that answers
// them isn't running, as after a restart: a send would only say the connection
// was refused. It isn't started unasked, as nothing else listens unless asked.
const Notice: FC<{ baseUrl: unknown }> = ({ baseUrl }) => {
  // undefined until it's known
  const [running, setRunning] = useState<MockServerStatus | null>();
  const { revalidate } = useRevalidator();
  const check = useCallback(() => window.main.mockServer.status(EXAMPLE_ID).then(setRunning, () => undefined), []);
  useEffect(() => {
    check();
  }, [check]);
  // the Mock Server dialog and AI clients start and stop it too
  useInterval(check, 2000);

  if (running === undefined || !lacksMock(baseUrl, running)) {
    return null;
  }
  const start = async () => {
    try {
      setRunning(await startExampleMock(window.main.mockServer));
      // its port may be another
      revalidate();
    } catch (error) {
      showError({ title: t('The mock server could not be started'), message: (error as Error).message, error: error as Error });
    }
  };
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 px-[--padding-md] py-[--padding-sm] border-0 border-b border-solid border-[--hl-md] bg-[--hl-xs] text-[--color-font] text-sm">
      <span className="flex-1 min-w-[16rem]">
        <i className="fa fa-info-circle" /> {t("These requests are answered by the example's mock server on this computer, which isn't running. Start it to send them.")}
      </span>
      <AsyncButton variant="outlined" bg="default" radius="var(--radius-md)" size="small" onClick={start}>
        {t('Start Mock Server')}
      </AsyncButton>
    </div>
  );
};

export const ExampleMockNotice: FC = () => {
  const { activeWorkspace, activeEnvironment, baseEnvironment } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const baseUrl = baseEnvironment.data.base_url;
  // (an environment of the user's may send them somewhere else)
  if (activeWorkspace._id !== EXAMPLE_ID || (activeEnvironment?.data.base_url ?? baseUrl) !== baseUrl) {
    return null;
  }
  return <Notice baseUrl={baseUrl} />;
};
