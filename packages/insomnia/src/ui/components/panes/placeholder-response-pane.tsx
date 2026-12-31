import React, { type FC, type PropsWithChildren } from 'react';
import { useRouteLoaderData } from 'react-router-dom';
import styled from 'styled-components';

import { t } from '../../../common/i18n';
import type { KeyboardShortcut } from '../../../common/settings';
import type { RootLoaderData } from '../../routes/root';
import { GetStarted } from '../get-started';
import { Hotkey } from '../hotkey';
import { Pane, PaneBody, PaneHeader } from './pane';

// as wide as the pane, so a low one scrolls at its edge
const Scroller = styled.div({
  width: '100%',
  maxHeight: '100%',
  overflowY: 'auto',
  // (over what a placeholder pane gives its content, which a narrow one cuts off)
  '&&&': {
    minWidth: 0,
  },
});

const Wrapper = styled.div({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  width: 'fit-content',
  minWidth: 'min(20em, 100%)',
  maxWidth: '100%',
  margin: '0 auto',
});

const Item = styled.div({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  width: '100%',
  margin: 'var(--padding-sm) 0',
});

const Description = styled.div({
  marginRight: '2em',
});

export const PlaceholderResponsePane: FC<PropsWithChildren> = ({ children }) => {
  const {
    settings,
  } = useRouteLoaderData('root') as RootLoaderData;
  const { hotKeyRegistry } = settings;
  return (
    <Pane type="response">
      <PaneHeader />
      <PaneBody placeholder>
        <Scroller>
          <Wrapper>
            {/* (first, as a low pane scrolls) */}
            <GetStarted />
            {[
              ['request_send', t('Send Request')],
              ['request_focusUrl', t('Focus URL')],
              ['showCookiesEditor', t('Edit Cookies')],
              ['environment_showEditor', t('Show Environment Editor')],
              ['preferences_showKeyboardShortcuts', t('Show Keyboard Shortcuts')],
            ].map(([shortcut, description]) => (
              <Item key={shortcut}>
                <Description>{description}</Description>
                <code>
                  <Hotkey
                    keyBindings={hotKeyRegistry[shortcut as KeyboardShortcut]}
                    useFallbackMessage
                  />
                </code>

              </Item>
            ))}
          </Wrapper>
        </Scroller>
      </PaneBody>
      {children}
    </Pane>
  );
};
