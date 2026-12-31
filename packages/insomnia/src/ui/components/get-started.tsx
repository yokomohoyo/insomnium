import React, { type FC, useState } from 'react';
import { useNavigate, useParams, useRouteLoaderData } from 'react-router-dom';
import styled from 'styled-components';

import { docsBase } from '../../common/documentation';
import { EXAMPLE_ID, openExample } from '../../common/example-collection';
import { t } from '../../common/i18n';
import { isMcpRequest } from '../../models/mcp-request';
import { isRequestGroup } from '../../models/request-group';
import { debugPath, requestPath } from '../routes/paths';
import type { Child, WorkspaceLoaderData } from '../routes/workspace';
import { showError } from './modals';
import { ImportModal } from './modals/import-modal';
import { Pane, PaneBody, PaneHeader } from './panes/pane';
import { AsyncButton } from './themed-button/async-button';
import { Button } from './themed-button/button';

const Choices = styled.div({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  // over the pane's shortcuts, where they are
  '&:not(:last-child)': {
    marginBottom: 'var(--padding-lg)',
  },
  // (a placeholder pane's own is fainter)
  '&&&, &&& *': {
    color: 'var(--color-font)',
  },
});

const Row = styled.div({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'center',
  gap: 'var(--padding-sm)',
  marginTop: 'var(--padding-sm)',
});

const look = { style: { gap: 'var(--padding-xs)', flex: 1 }, variant: 'outlined', bg: 'default', radius: 'var(--radius-md)' } as const;

// Makes the example collection, or finds the one that's there, and opens it
export const OpenExampleButton: FC = () => {
  const { organizationId, projectId } = useParams();
  const navigate = useNavigate();
  const open = async () => {
    try {
      const example = await openExample(projectId || '', window.main.mockServer);
      const ids = { organizationId, projectId: example.projectId, workspaceId: EXAMPLE_ID };
      navigate(example.requestId ? requestPath(ids, example.requestId) : debugPath(ids));
    } catch (error) {
      showError({ title: t('The example could not be opened'), message: (error as Error).message, error: error as Error });
    }
  };
  return (
    <AsyncButton {...look} onClick={open}>
      <i className="fa fa-flask" /> {t('Open an Example')}
    </AsyncButton>
  );
};

export const DocumentationButton: FC = () => (
  <Button {...look} onClick={() => window.main.openInBrowser(docsBase)}>
    <i className="fa fa-book" /> {t('Documentation')}
  </Button>
);

// a request that goes somewhere: the user has started
export const hasStarted = (collection: Pick<Child, 'doc'>[]) => collection.some(({ doc }) =>
  !isRequestGroup(doc) && Boolean(doc.url?.trim() || (isMcpRequest(doc) && doc.command.trim())));

const Centred = styled.div({
  maxHeight: '100%',
  overflowY: 'auto',
  '&&&': {
    minWidth: 0,
  },
});

// the response side of a collection with no request open
export const GetStartedPane: FC = () => (
  <Pane type="response">
    <PaneHeader />
    <PaneBody placeholder>
      <Centred>
        <GetStarted />
      </Centred>
    </PaneBody>
  </Pane>
);

// Ways to start, in a collection with nothing to send yet. They go by
// themselves once it has a request with a URL.
export const GetStarted: FC = () => {
  const workspaceData = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData | undefined;
  const { organizationId, projectId, workspaceId } = useParams();
  const [importing, setImporting] = useState(false);
  if (!workspaceData?.collection || !organizationId || !projectId) {
    return null;
  }
  const { collection, activeProject, activeWorkspace } = workspaceData;
  return (
    <>
      {!hasStarted(collection) && (
        <Choices role="group" aria-label={t('Get started')}>
          <span>{t('Nothing to send yet? Bring in what you have, or look around:')}</span>
          <Row>
            <Button {...look} onClick={() => setImporting(true)}>
              <i className="fa fa-file-import" /> {t('Import')}
            </Button>
            <OpenExampleButton />
            <DocumentationButton />
          </Row>
        </Choices>
      )}
      {/* (outlives the choices, which what it imports takes away) */}
      {importing && (
        <ImportModal
          onHide={() => setImporting(false)}
          from={{ type: 'file' }}
          projectName={activeProject.name}
          workspaceName={activeWorkspace.name}
          organizationId={organizationId}
          defaultProjectId={projectId}
          defaultWorkspaceId={workspaceId}
        />
      )}
    </>
  );
};
