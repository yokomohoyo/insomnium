import { expect, it, jest } from '@jest/globals';

import { requestPath } from '../../routes/paths';
import { useRunningRequests } from '../use-running-requests';

const mockFetchers: { formAction?: string }[] = [];
jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useFetchers: () => mockFetchers,
}));

it('gives the requests being sent or connected, and no other busy ones', () => {
  const ids = { organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' };
  mockFetchers.push(
    { formAction: requestPath(ids, 'req_sent', 'send') },
    { formAction: requestPath(ids, 'req_connected', 'connect') },
    { formAction: requestPath(ids, 'req_edited', 'update') },
    {},
  );
  expect([...useRunningRequests()]).toEqual(['req_sent', 'req_connected']);
});
