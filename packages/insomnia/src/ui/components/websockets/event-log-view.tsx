import { useVirtualizer } from '@tanstack/react-virtual';
import React, { type FC, useRef } from 'react';
import { useMeasure } from 'react-use';
import styled from 'styled-components';

import type { CurlEvent } from '../../../main/network/curl';
import type { WebSocketEvent, WebSocketMessageEvent } from '../../../main/network/websocket';
import { loggedBytes } from '../../../main/network/websocket-frames';
import { SvgIcon, type SvgIconProps } from '../svg-icon';
import { Timestamp } from '../timestamp';

interface Props {
  events: (WebSocketEvent | CurlEvent)[];
  selectionId?: string;
  onSelect: (event: WebSocketEvent | CurlEvent) => void;
}

const Divider = styled('div')({
  height: '100%',
  width: '1px',
  backgroundColor: 'var(--hl-md)',
});

const AutoSize = styled.div({
  flex: '1 0',
  overflow: 'hidden',
});

const Scrollable = styled.div({
  overflowY: 'scroll',
});

const HeadingRow = styled('div')({
  flex: '0 0 30px',
  display: 'flex',
  width: '100%',
  alignItems: 'center',
  borderBottom: '1px solid var(--hl-md)',
  paddingRight: 'var(--scrollbar-width)',
  boxSizing: 'border-box',
});

const Row = styled('div')<{ isActive: boolean }>(({ isActive }) => ({
  position: 'absolute',
  top: 0,
  left: 0,
  height: '30px',
  display: 'flex',
  width: '100%',
  alignItems: 'center',
  borderBottom: '1px solid var(--hl-md)',
  boxSizing: 'border-box',
  backgroundColor: isActive ? 'var(--hl-lg)' : 'transparent',
}));

const List = styled('div')({
  width: '100%',
  position: 'relative',
});

const EventLog = styled('div')({
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%',
  overflow: 'hidden',
  borderTop: '1px solid var(--hl-md)',
});

const EventIconCell = styled('div')({
  flex: '0 0 15px',
  height: '100%',
  display: 'flex',
  alignItems: 'center',
  boxSizing: 'border-box',
  padding: 'var(--padding-xs)',
});

function getIcon(event: WebSocketEvent | CurlEvent): SvgIconProps['icon'] {
  switch (event.type) {
    case 'message': {
      if (event.direction === 'OUTGOING') {
        return 'sent';
      } else {
        return 'receive';
      }
    }
    case 'open': {
      return 'checkmark-circle';
    }
    case 'close': {
      return 'disconnected';
    }
    case 'error': {
      return 'error';
    }
    default: {
      return 'bug';
    }
  }
}

const EventMessageCell = styled('div')({
  flex: '1 0',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  padding: 'var(--padding-xs)',
});

// more than the widest window's row holds
const MAX_ROW_TEXT = 1000;

const getMessage = (event: WebSocketEvent | CurlEvent): string => {
  switch (event.type) {
    case 'message': {
      // a binary frame: its size and first bytes
      const bytes = loggedBytes(event as WebSocketMessageEvent);
      if (bytes) {
        const first = [...bytes.subarray(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
        return `Binary, ${bytes.length} bytes: ${first}${bytes.length > 16 ? ' …' : ''}`;
      }
      // the start of it: a row shows no more, and a whole one of 1 MB is slow to lay out
      // (one with nothing in it was logged by older versions)
      return (event.data ?? '').toString().slice(0, MAX_ROW_TEXT);
    }
    case 'open': {
      return 'Connected successfully';
    }
    case 'close': {
      return 'Disconnected';
    }
    case 'error': {
      return event.message;
    }
    default: {
      return 'Unknown event';
    }
  }
};

const EventTimestampCell = styled('div')({
  flex: '0 0 80px',
  padding: 'var(--padding-xs)',
});

export const EventLogView: FC<Props> = ({ events, onSelect, selectionId }) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    getScrollElement: () => parentRef.current,
    count: events.length,
    estimateSize: React.useCallback(() => 30, []),
    overscan: 30,
    getItemKey: index => events[index]._id,
  });

  const [autoSizeRef, { height }] = useMeasure<HTMLDivElement>();

  return (
    <EventLog>
      <HeadingRow>
        <EventIconCell>
          <div style={{ width: '13px' }} />
        </EventIconCell>
        <Divider />
        <EventMessageCell>Data</EventMessageCell>
        <Divider />
        <EventTimestampCell>Time</EventTimestampCell>
      </HeadingRow>
      <AutoSize ref={autoSizeRef}>
        <Scrollable style={{ height }} ref={parentRef}>
          <List
            style={{
              height: `${virtualizer.getTotalSize()}px`,
            }}
          >
            {virtualizer.getVirtualItems().map(item => {
              const event = events[item.index];

              return (
                <Row
                  key={item.key}
                  onClick={() => onSelect(event)}
                  isActive={event._id === selectionId}
                  style={{
                    height: `${item.size}px`,
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  <EventIconCell>
                    <SvgIcon icon={getIcon(event)} />
                  </EventIconCell>
                  <Divider />

                  <EventMessageCell>{getMessage(event)}</EventMessageCell>
                  <Divider />
                  <EventTimestampCell>
                    <Timestamp time={event.timestamp} />
                  </EventTimestampCell>
                </Row>
              );
            })}
          </List>
        </Scrollable>
      </AutoSize>
    </EventLog>
  );
};
