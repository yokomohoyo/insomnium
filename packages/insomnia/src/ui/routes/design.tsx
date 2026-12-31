import type { IRuleResult } from '@stoplight/spectral-core';
import CodeMirror from 'codemirror';
import path from 'path';
import React, { createRef, type FC, Fragment, useCallback, useEffect, useMemo } from 'react';
import {
  type LoaderFunction,
  useFetcher,
  useLoaderData,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { useToggle } from 'react-use';
import styled from 'styled-components';

import { parseApiSpec } from '../../common/api-specs';
import { selectFileOrFolder } from '../../common/select-file-or-folder';
import { isOwaspCode, type RulesetSource, spectralRulesetFor } from '../../common/spectral-ruleset-path';
import type { ApiSpec } from '../../models/api-spec';
import * as models from '../../models/index';
import { guard } from '../../utils/guard';
import { Dropdown, DropdownButton, DropdownItem, ItemContent } from '../components/base/dropdown';
import {
  CodeEditor,
  type CodeEditorHandle,
} from '../components/codemirror/code-editor';
import { DesignEmptyState } from '../components/design-empty-state';
import { WorkspaceSyncDropdown } from '../components/dropdowns/workspace-sync-dropdown';
import { ErrorBoundary } from '../components/error-boundary';
import { showAlert } from '../components/modals';
import { type Notice, NoticeTable } from '../components/notice-table';
import { SidebarLayout } from '../components/sidebar-layout';
import { AsyncApiPreview } from '../components/spec-editor/asyncapi-preview';
import { SpecEditorSidebar } from '../components/spec-editor/spec-editor-sidebar';
import { SwaggerPreview } from '../components/spec-editor/swagger-preview';
import {
  useActiveApiSpecSyncVCSVersion,
  useGitVCSVersion,
} from '../hooks/use-vcs-version';
import { debounceEdit } from '../pending-edits';
import { debugPath, designPath, workspacePath } from './paths';
const EmptySpaceHelper = styled.div({
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  padding: '2em',
  textAlign: 'center',
  opacity: 'calc(var(--opacity-subtle) * 0.8)',
});

export const Toolbar = styled.div({
  boxSizing: 'content-box',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  backgroundColor: 'var(--color-bg)',
  display: 'flex',
  justifyContent: 'space-between',
  flexDirection: 'row',
  borderTop: '1px solid var(--hl-md)',
  height: 'var(--line-height-sm)',
  fontSize: 'var(--font-size-sm)',
  '& > button': {
    color: 'var(--hl)',
    padding: 'var(--padding-xs) var(--padding-xs)',
    height: '100%',
  },
});

const RulesetLabel = styled.div({
  display: 'flex',
  alignItems: 'center',
  padding: 'var(--padding-md)',
  height: '100%',
  boxSizing: 'border-box',
  gap: 'var(--padding-sm)',
  color: 'var(--hl)',
});

interface LoaderData {
  lintMessages: LintMessage[];
  apiSpec: ApiSpec;
  rulesetPath: string;
  rulesetSource: RulesetSource;
  owasp: boolean;
}

export const loader: LoaderFunction = async ({
  params,
}): Promise<LoaderData> => {
  const { workspaceId } = params;
  guard(workspaceId, 'Workspace ID is required');
  const workspace = await models.workspace.getById(workspaceId);
  guard(workspace, 'Workspace not found');
  // a design doc made without one (by MCP before it made them) gets its spec here
  const apiSpec = await models.apiSpec.getOrCreateForParentId(workspaceId);

  let lintMessages: LintMessage[] = [];
  const { rulesetPath, source: rulesetSource, owasp } = await spectralRulesetFor(workspaceId);

  if (apiSpec.contents?.trim()) {
    try {
      lintMessages = (await window.main.spectralRun({
        contents: apiSpec.contents,
        rulesetPath,
        owasp,
      }))
        .map(({ severity, code, message, range }) => ({
          type: (['error', 'warning'][severity] ?? 'info') as Notice['type'],
          message: `${code} ${message}`,
          line: range.start.line,
          owasp: isOwaspCode(code),
          // Attach range that will be returned to our click handler
          range,
        }));
    } catch (e) {
      console.log('Error linting spec', e);
    }
  }

  return {
    lintMessages,
    apiSpec,
    rulesetPath,
    rulesetSource,
    owasp,
  };
};

// Swagger UI for OpenAPI and Swagger; AsyncAPI documents have their own
const SpecPreview = ({ text }: { text: string }) => {
  const parsed = useMemo(() => {
    try {
      return parseApiSpec(text);
    } catch {
      return null;
    }
  }, [text]);
  if (parsed?.format === 'asyncapi' && parsed.contents) {
    return <AsyncApiPreview contents={parsed.contents} />;
  }
  return <SwaggerPreview text={text} />;
};

interface LintMessage extends Notice {
  range: IRuleResult['range'];
  // an OWASP rule's finding, which doesn't hold up generating requests
  owasp: boolean;
}

const Design: FC = () => {
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
  };
  const { apiSpec, lintMessages, rulesetPath, rulesetSource, owasp } = useLoaderData() as LoaderData;
  const editor = createRef<CodeEditorHandle>();

  const updateApiSpecFetcher = useFetcher();
  const generateRequestCollectionFetcher = useFetcher();
  // a ruleset file for this document, kept on this computer
  const rulesetFetcher = useFetcher();
  const updateRuleset = (patch: { spectralRulesetPath: string } | { spectralOwasp: boolean }) => rulesetFetcher.submit(
    patch,
    { action: workspacePath({ organizationId, projectId, workspaceId }, 'update-meta'), method: 'post', encType: 'application/json' },
  );
  const setRulesetPath = (spectralRulesetPath: string) => updateRuleset({ spectralRulesetPath });
  const chooseRuleset = async () => {
    const { canceled, filePath } = await selectFileOrFolder({ itemTypes: ['file'], extensions: ['yaml', 'yml', 'json'] });
    if (!canceled && filePath) {
      setRulesetPath(filePath);
    }
  };
  // once generated: what changed, when it changed requests made before, and the requests
  const navigate = useNavigate();
  const generated = generateRequestCollectionFetcher.data as { summary: string } | undefined;
  useEffect(() => {
    if (generateRequestCollectionFetcher.state !== 'idle' || !generated) {
      return;
    }
    if (generated.summary) {
      showAlert({ title: 'Request Collection Updated', message: generated.summary });
    }
    navigate(debugPath({ organizationId, projectId, workspaceId }));
  }, [generateRequestCollectionFetcher.state, generated, navigate, organizationId, projectId, workspaceId]);
  const [showRightPane, toggleRightPane] = useToggle(true);
  const isAsyncApi = useMemo(() => {
    try {
      return parseApiSpec(apiSpec?.contents || '').format === 'asyncapi';
    } catch {
      return false;
    }
  }, [apiSpec?.contents]);

  useEffect(() => {
    CodeMirror.registerHelper('lint', 'openapi', async (contents: string) => {
      // nothing to lint yet, as the loader skips it: Spectral would say it isn't OpenAPI
      if (!contents.trim()) {
        return [];
      }
      const diagnostics = await window.main.spectralRun({
        contents,
        rulesetPath,
        owasp,
      });

      return diagnostics.map(result => ({
        from: CodeMirror.Pos(result.range.start.line, result.range.start.character),
        to: CodeMirror.Pos(result.range.end.line, result.range.end.character),
        message: result.message,
        severity: ['error', 'warning'][result.severity] ?? 'info',
      }));
    });
    // CodeMirror keeps its helpers for good: this one, left, kept the page
    // (the spec's text and all) once it had gone
    return () => CodeMirror.registerHelper('lint', 'openapi', () => []);
  }, [rulesetPath, owasp]);

  const { submit } = updateApiSpecFetcher;
  const specEdit = useMemo(() => {
    const { call, flush } = debounceEdit((contents: string) => {
      submit(
        { contents },
        {
          action: designPath({ organizationId, projectId, workspaceId }, 'update'),
          method: 'post',
        }
      );
    }, 500);
    let left = false;
    return {
      change: (contents: string) => {
        call(contents);
        if (left) {
          flush();
        }
      },
      leave: () => {
        left = true;
        flush();
      },
    };
  }, [organizationId, projectId, submit, workspaceId]);
  // Saved at once on leaving, with what the editor hands over as it goes: come
  // back to before it was saved, the page had the old text, and typing in that
  // wrote over the edit
  useEffect(() => specEdit.leave, [specEdit]);

  const handleScrollToSelection = useCallback(
    (chStart: number, chEnd: number, lineStart: number, lineEnd: number) => {
      if (!editor.current) {
        return;
      }
      editor.current.scrollToSelection(chStart, chEnd, lineStart, lineEnd);
    },
    [editor]
  );

  const handleScrollToLintMessage = useCallback(
    (notice: LintMessage) => {
      if (!editor.current) {
        return;
      }
      if (!notice.range) {
        return;
      }
      const { start, end } = notice.range;
      editor.current.scrollToSelection(
        start.character,
        end.character,
        start.line,
        end.line
      );
    },
    [editor]
  );

  const gitVersion = useGitVCSVersion();
  const syncVersion = useActiveApiSpecSyncVCSVersion();
  const uniquenessKey = `${apiSpec?._id}::${apiSpec?.created}::${gitVersion}::${syncVersion}`;

  return (
    <SidebarLayout
      renderPageSidebar={
        apiSpec.contents ? (
          <ErrorBoundary
            invalidationKey={apiSpec.contents}
            renderError={() => (
              <div className="text-left margin pad">
                <h4>
                  An error occurred while trying to render your spec's
                  navigation.
                </h4>
                <p>
                  This navigation will automatically refresh, once you have a
                  valid specification that can be rendered.
                </p>
              </div>
            )}
          >
            <SpecEditorSidebar
              apiSpec={apiSpec}
              handleSetSelection={handleScrollToSelection}
            />
            <div
              style={{
                gridRowStart: 6,
              }}
            >
              <WorkspaceSyncDropdown />
            </div>
          </ErrorBoundary>
        ) : (
          <Fragment>
            <EmptySpaceHelper>A spec navigator will render here</EmptySpaceHelper>
            <div
              style={{
                gridRowStart: 6,
              }}
            >
                <WorkspaceSyncDropdown />
            </div>
          </Fragment>
        )
      }
      renderPaneTwo={showRightPane && <ErrorBoundary invalidationKey={apiSpec.contents}><SpecPreview text={apiSpec.contents} /></ErrorBoundary>}
      renderPaneOne={
        apiSpec ? (
          <div className="column tall theme--pane__body">
            <div className="tall relative overflow-hidden">
              <CodeEditor
                id="spec-editor"
                key={uniquenessKey}
                showPrettifyButton
                ref={editor}
                lintOptions={{ delay: 1000 }}
                mode="openapi"
                defaultValue={apiSpec.contents || ''}
                onChange={specEdit.change}
                uniquenessKey={uniquenessKey}
              />
              {apiSpec.contents ? null : (
                <DesignEmptyState
                  onImport={value => {
                    updateApiSpecFetcher.submit(
                      {
                        contents: value,
                        fromSync: 'true',
                      },
                      {
                        action: designPath({ organizationId, projectId, workspaceId }, 'update'),
                        method: 'post',
                      }
                    );
                  }}
                />
              )}
            </div>
            {lintMessages.length > 0 && (
              <NoticeTable
                notices={lintMessages}
                onClick={handleScrollToLintMessage}
                toggleRightPane={toggleRightPane}
              />
            )}
            {apiSpec.contents ? (
              <Toolbar>
                <Dropdown
                  aria-label="Ruleset"
                  triggerButton={
                    <DropdownButton>
                      <RulesetLabel title={`${rulesetPath || 'The built-in OpenAPI rules'}${owasp ? ', with the OWASP API Security Top 10 rules' : ''}`}>
                        <i className={rulesetSource === 'built-in' ? 'fa fa-file-circle-xmark' : 'fa fa-file-circle-check'} />
                        {rulesetSource === 'built-in' ? 'Ruleset: built-in' : `Ruleset: ${path.basename(rulesetPath)}${rulesetSource === 'git' ? ' (git)' : ''}`}
                        {owasp ? ' + OWASP' : ''}
                      </RulesetLabel>
                    </DropdownButton>
                  }
                >
                  <DropdownItem aria-label="Choose a Ruleset File">
                    <ItemContent icon="file-circle-plus" label="Choose a Ruleset File…" onClick={chooseRuleset} />
                  </DropdownItem>
                  <DropdownItem aria-label="Clear the Chosen Ruleset">
                    <ItemContent
                      icon="xmark"
                      label={rulesetSource === 'chosen' ? 'Clear the Chosen Ruleset' : 'No Ruleset Chosen'}
                      isDisabled={rulesetSource !== 'chosen'}
                      onClick={() => setRulesetPath('')}
                    />
                  </DropdownItem>
                  <DropdownItem aria-label="OWASP API Security Rules">
                    <ItemContent
                      icon="shield-halved"
                      label="OWASP API Security Rules"
                      isSelected={owasp}
                      onClick={() => updateRuleset({ spectralOwasp: !owasp })}
                    />
                  </DropdownItem>
                </Dropdown>
                <button
                  disabled={isAsyncApi || lintMessages.some(message => message.type === 'error' && !message.owasp) || generateRequestCollectionFetcher.state !== 'idle'}
                  title={isAsyncApi ? 'Requests are generated from OpenAPI and Swagger documents' : undefined}
                  className="btn btn--compact"
                  onClick={() => {
                    generateRequestCollectionFetcher.submit(
                      {},
                      {
                        action: designPath({ organizationId, projectId, workspaceId }, 'generate-request-collection'),
                        method: 'post',
                      }
                    );
                  }}
                >
                  {generateRequestCollectionFetcher.state === 'loading' ? (
                    <i className="fa fa-spin fa-spinner" />
                  ) : (
                    <i className="fa fa-file-import" />
                  )} Generate Request Collection
                </button>
              </Toolbar>
            ) : null}
          </div>
        ) : null
      }
    />
  );
};

export default Design;
