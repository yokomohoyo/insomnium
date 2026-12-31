import React, { type FC } from 'react';
import {
  isRouteErrorResponse,
  useNavigate,
  useNavigation,
  useRouteError,
} from 'react-router-dom';
import styled from 'styled-components';

import { bugReportUrl } from '../../common/feedback';
import { t } from '../../common/i18n';
import { DEFAULT_ORGANIZATION_ID } from '../../models/organization';
import { Button } from '../components/themed-button';
import { tx } from '../tx';
import { organizationPath } from './paths';

const Container = styled.div({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  height: '100%',
  width: '100%',
});

const Spinner = () => <i className="fa fa-spin fa-refresh" />;

export const ErrorRoute: FC = () => {
  const error = useRouteError();
  const getErrorMessage = (err: any) => {
    if (isRouteErrorResponse(err)) {
      return err.data;
    }
    if (err instanceof Error) {
      return err.message;
    }

    return err?.message || 'Unknown error';
  };
  const getErrorStack = (err: any) => {
    if (isRouteErrorResponse(err)) {
      return (err as any).error?.stack;
    }
    return err?.stack;
  };

  const navigate = useNavigate();
  const navigation = useNavigation();
  const errorMessage = getErrorMessage(error);

  return (
    <Container>
      <h1 style={{ color: 'var(--color-font)' }}>Application Error</h1>
      <p style={{ color: 'var(--color-font)' }}>
        {tx('Failed to render. Please {link}.', { link: <a href={bugReportUrl()}>{t('report it')}</a> })}
      </p>
      <span style={{ color: 'var(--color-font)' }}>
        <code className="selectable" style={{ wordBreak: 'break-word', margin: 'var(--padding-sm)' }}>{errorMessage}</code>
      </span>
      <Button onClick={() => navigate(organizationPath(DEFAULT_ORGANIZATION_ID))}>
        Try to reload the app{' '}
        <span>{navigation.state === 'loading' ? <Spinner /> : null}</span>
      </Button>
      <code className="selectable" style={{ wordBreak: 'break-word', margin: 'var(--padding-sm)' }}>{getErrorStack(error)}</code>
    </Container>
  );
};
