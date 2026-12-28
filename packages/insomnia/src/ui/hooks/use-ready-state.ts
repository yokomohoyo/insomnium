import { useEffect, useRef, useState } from 'react';
import { useRevalidator } from 'react-router-dom';

export function useReadyState({ requestId, protocol }: { requestId: string; protocol: 'curl' | 'webSocket' }): boolean {
  const [readyState, setReadyState] = useState<boolean>(false);

  // get readyState when requestId or protocol changes
  useEffect(() => {
    let isMounted = true;
    const fn = async () => {
      window.main[protocol].readyState.getCurrent({ requestId })
        .then((currentReadyState: boolean) => {
          if (isMounted) {
            setReadyState(currentReadyState);
          }
        });
    };
    fn();
    return () => {
      isMounted = false;
    };
  }, [protocol, requestId]);
  // listen for readyState changes
  useEffect(() => {
    let isMounted = true;
    const unsubscribe = window.main.on(`${protocol}.${requestId}.readyState`,
      (_, incomingReadyState: boolean) => {
        if (isMounted) {
          setReadyState(incomingReadyState);
        }
      });
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [protocol, requestId]);

  return readyState;
}

// Whether it's asked for a connection and not been answered yet: a server may
// never answer, so the request can be disconnected then too
export function useIsConnecting({ requestId, protocol }: { requestId: string; protocol: 'curl' | 'webSocket' }): boolean {
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    let current = true;
    setConnecting(false);
    const unsubscribe = window.main.on(`${protocol}.${requestId}.connecting`, (_, now: boolean) => {
      // (newer than the answer to the question below)
      current = false;
      setConnecting(now);
    });
    window.main[protocol].readyState.isConnecting({ requestId }).then(now => {
      if (current) {
        setConnecting(now);
      }
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [protocol, requestId]);
  return connecting;
}

// A connection opened elsewhere (an MCP client's connect_websocket or
// connect_event_stream) starts a new response: load it when the connection
// opens, as connecting here does. For the request's own pane, not every
// indicator of the state.
export function useShowConnectionWhenOpened(readyState: boolean) {
  const { revalidate } = useRevalidator();
  const wasOpen = useRef(readyState);
  useEffect(() => {
    if (readyState && !wasOpen.current) {
      revalidate();
    }
    wasOpen.current = readyState;
  }, [readyState, revalidate]);
}
