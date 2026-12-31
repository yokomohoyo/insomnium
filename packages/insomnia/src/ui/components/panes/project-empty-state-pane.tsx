import React, { type FC } from 'react';
import styled from 'styled-components';

import { t } from '../../../common/i18n';
import { DocumentationButton, OpenExampleButton } from '../get-started';
import { Button } from '../themed-button';

const Wrapper = styled.div({
  minHeight: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
});

// two buttons, as wide as each other and as the rows above and below; one
// over the other where the pane is narrow
const Row = styled.div({
  width: '100%',
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(12rem, 100%), 1fr))',
  gap: 'var(--padding-md)',
});

const Divider = styled.div({
  color: 'var(--color-font)',
  maxWidth: 500,
  width: '100%',
  margin: 'var(--padding-md) 0',
  display: 'flex',
  alignItems: 'center',
  fontSize: 'var(--text-sm)',
  '&::before': {
    content: '""',
    height: '1px',
    backgroundColor: 'var(--color-font)',
    flexGrow: '1',
    opacity: 'calc(var(--opacity-subtle) * 0.8)',
    marginRight: '1rem',
  },
  '&::after': {
    content: '""',
    height: '1px',
    backgroundColor: 'var(--color-font)',
    flexGrow: '1',
    opacity: 'calc(var(--opacity-subtle) * 0.8)',
    marginLeft: '1rem',
  },
});

const Title = styled.div({
  fontWeight: 'bold',
});

interface Props {
  createRequestCollection: () => void;
  createDesignDocument: () => void;
  importFrom: () => void;
  cloneFromGit: () => void;
}

export const EmptyStatePane: FC<Props> = ({ createRequestCollection, createDesignDocument, importFrom, cloneFromGit }) => {
  return (
    <Wrapper>
      <Title>{t('This is an empty project, to get started create your first resource:')}</Title>
      <div style={{ width: '26rem', maxWidth: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', marginTop: 'var(--padding-md)' }}>
        <Row style={{ marginTop: 'var(--padding-md)' }}>
          <Button
            style={{
              gap: 'var(--padding-xs)',
              flex: 1,
            }}
            onClick={createRequestCollection}
          >
            <i className='fa fa-bars' /> {t('New Collection')}
          </Button>
          <Button
            style={{
              gap: 'var(--padding-xs)',
              flex: 1,
            }}
            onClick={createDesignDocument}
          >
            <i className='fa fa-file-o' /> {t('New Document')}
          </Button>
        </Row>
        <Divider>{t('or')}</Divider>
        <Row>
          <Button
            style={{
              gap: 'var(--padding-xs)',
              flex: 1,
            }}
            onClick={importFrom}
          >
            <i className='fa fa-file-import' /> {t('Import')}
          </Button>
          <Button
            style={{
              gap: 'var(--padding-xs)',
              flex: 1,
            }}
            onClick={cloneFromGit}
          >
            <i className='fa fa-code-fork' /> {t('Git Clone')}
          </Button>
        </Row>
        <Divider>{t('or')}</Divider>
        <Row>
          <OpenExampleButton />
          <DocumentationButton />
        </Row>
      </div>
    </Wrapper>
  );
};
