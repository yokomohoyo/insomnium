import { useEffect } from 'react';
import { useRouteLoaderData } from 'react-router-dom';

import { refreshNunjucksTags } from '../components/codemirror/nunjucks-tag-refresh';
import type { WorkspaceLoaderData } from '../routes/workspace';

/** Shows the new values in the open editors' tags when an environment is saved or another one chosen */
export const useTagRefresh = () => {
  const { activeEnvironment, baseEnvironment, activeGlobalEnvironment } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const shown = [activeEnvironment, baseEnvironment, activeGlobalEnvironment].map(environment => `${environment?._id}:${environment?.modified}`).join();
  useEffect(refreshNunjucksTags, [shown]);
};
