import { useFetchers } from 'react-router-dom';

// The requests being sent, by their ids. From the router, which keeps a send
// going (and lists it) after its request's page has closed: opened again, the
// request still shows its timer and can still be cancelled.
export const useRunningRequests = (): Set<string> => new Set(
  // (useFetchers lists only the busy ones)
  useFetchers().flatMap(({ formAction }) => formAction?.match(/\/request\/([^/]+)\/(?:send|connect)$/)?.[1] ?? []),
);
