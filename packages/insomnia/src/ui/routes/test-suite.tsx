import React, { useRef } from 'react';
import {
  type LoaderFunction,
  redirect,
  useFetcher,
  useParams,
  useRouteLoaderData,
} from 'react-router-dom';
import styled from 'styled-components';

import { database } from '../../common/database';
import { documentationLinks } from '../../common/documentation';
import * as models from '../../models';
import { isRequest, type Request } from '../../models/request';
import { isUnitTest, type UnitTest } from '../../models/unit-test';
import type { UnitTestSuite } from '../../models/unit-test-suite';
import { guard } from '../../utils/guard';
import { Editable } from '../components/base/editable';
import { CodeEditor, type CodeEditorHandle } from '../components/codemirror/code-editor';
import { ListGroup, UnitTestItem } from '../components/list-group';
import { showPrompt } from '../components/modals';
import { EmptyStatePane } from '../components/panes/empty-state-pane';
import { SvgIcon } from '../components/svg-icon';
import { Button } from '../components/themed-button';
import { UnitTestEditable } from '../components/unit-test-editable';
import { useOutsideChanges } from '../hooks/use-outside-changes';
import { settleEdits, trackSave } from '../pending-edits';
import { testSuitePath, unitTestPath } from './paths';

const HeaderButton = styled(Button)({
  '&&': {
    marginRight: 'var(--padding-md)',
  },
});

const UnitTestItemView = ({
  unitTest,
  testsRunning,
}: {
  unitTest: UnitTest;
  testsRunning: boolean;
}) => {
  const editorRef = useRef<CodeEditorHandle>(null);
  const { projectId, workspaceId, testSuiteId, organizationId } = useParams() as {
    workspaceId: string;
    projectId: string;
    testSuiteId: string;
    organizationId: string;
  };
  const { unitTestSuite, requests } = useRouteLoaderData(
    ':testSuiteId'
  ) as LoaderData;

  const deleteUnitTestFetcher = useFetcher();
  const outsideChanges = useOutsideChanges(unitTest);
  const runTestFetcher = useFetcher();
  const updateUnitTestFetcher = useFetcher();

  const lintOptions = {
    globals: {
      // https://jshint.com/docs/options/
      insomnia: true,
      expect: true,
      chai: true,
      debugger: true,
    },
    asi: true,
    // Don't require semicolons
    undef: true,
    // Prevent undefined usages
    node: true,
    // Enable NodeJS globals
    esversion: 8, // ES8 syntax (async/await, etc)
  };

  return (
    <UnitTestItem
      key={unitTest._id}
      item={unitTest}
      onSetActiveRequest={event =>
        updateUnitTestFetcher.submit(
          {
            requestId:
              event.currentTarget.value === '__NULL__'
                ? ''
                : event.currentTarget.value,
          },
          {
            action: unitTestPath({ organizationId, projectId, workspaceId }, unitTestSuite._id, unitTest._id, 'update'),
            method: 'post',
          }
        )
      }
      onDeleteTest={() =>
        deleteUnitTestFetcher.submit(
          {},
          {
            action: unitTestPath({ organizationId, projectId, workspaceId }, testSuiteId, unitTest._id, 'delete'),
            method: 'post',
          }
        )
      }
      onRunTest={async () => {
        // the code as it's typed now
        await settleEdits();
        runTestFetcher.submit(
          {},
          {
            action: unitTestPath({ organizationId, projectId, workspaceId }, testSuiteId, unitTest._id, 'run'),
            method: 'post',
          }
        );
      }}
      testsRunning={testsRunning || runTestFetcher.state === 'submitting'}
      selectedRequestId={unitTest.requestId}
      selectableRequests={requests}
      testNameEditable={
        <UnitTestEditable
          onSubmit={name =>
            name &&
            trackSave(updateUnitTestFetcher.submit(
              { name },
              {
                action: unitTestPath({ organizationId, projectId, workspaceId }, unitTestSuite._id, unitTest._id, 'update'),
                method: 'post',
              }
            ))
          }
          value={`${updateUnitTestFetcher.formData?.get('name') ?? ''}` || unitTest.name}
        />
      }
    >
      <CodeEditor
        id="unit-test-editor"
        key={outsideChanges('code')}
        ref={editorRef}
        dynamicHeight
        showPrettifyButton
        defaultValue={unitTest ? unitTest.code : ''}
        getAutocompleteSnippets={() => {
          const value = editorRef.current?.getValue() || '';
          const variableName = nextResponseName(value);
          return [
            {
              name: 'Send Current Request',
              displayValue: '',
              value:
                `const ${variableName} = await insomnia.send();\n` +
                `expect(${variableName}.status).to.equal(200);`,
            },
            ...requests.map(({ name, _id }) => ({
              name: `Send: ${name}`,
              displayValue: '',
              value:
                `const ${variableName} = await insomnia.send('${_id}');\n` +
                `expect(${variableName}.status).to.equal(200);`,
            })),
          ];
        }}
        lintOptions={lintOptions}
        onChange={code =>
          // (a run waits for it: settleEdits)
          trackSave(updateUnitTestFetcher.submit(
            { code },
            {
              action: unitTestPath({ organizationId, projectId, workspaceId }, unitTestSuite._id, unitTest._id, 'update'),
              method: 'post',
            }
          ))
        }
        mode="javascript"
        placeholder=""
      />
    </UnitTestItem>
  );
};

// the name for a snippet's response: numbered after the ones in the test
export const nextResponseName = (code: string) => {
  const variables = code.split('const ').filter(x => x).map(x => x.split(' ')[0]);
  const numbers = variables.map(x => parseInt(x.match(/(\d+)/)?.[0] || '')).filter(x => !isNaN(x));
  return `response${Math.max(0, ...numbers) + 1}`;
};

export const indexLoader: LoaderFunction = async ({ params }) => {
  const { organizationId, projectId, workspaceId } = params;
  guard(organizationId, 'organizationId is required');
  guard(projectId, 'projectId is required');
  guard(workspaceId, 'workspaceId is required');

  const workspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);
  if (workspaceMeta?.activeUnitTestSuiteId) {
    const unitTestSuite = await models.unitTestSuite.getById(workspaceMeta.activeUnitTestSuiteId);

    if (unitTestSuite) {
      return redirect(
        testSuitePath({ organizationId, projectId, workspaceId }, unitTestSuite._id)
      );
    }
  }

  const unitTestSuites = await models.unitTestSuite.findByParentId(workspaceId);
  if (unitTestSuites.length > 0) {
    return redirect(
      testSuitePath({ organizationId, projectId, workspaceId }, unitTestSuites[0]._id)
    );
  }
  return null;
};

interface LoaderData {
  unitTests: UnitTest[];
  unitTestSuite: UnitTestSuite;
  requests: Request[];
}
export const loader: LoaderFunction = async ({ params }): Promise<LoaderData> => {
  const { workspaceId, testSuiteId } = params;

  guard(workspaceId, 'Workspace ID is required');
  guard(testSuiteId, 'Test Suite ID is required');

  const workspace = await models.workspace.getById(workspaceId);
  guard(workspace, 'Workspace not found');
  // (stopping at the requests: their responses and versions can be many times as much)
  const workspaceEntities = await database.withDescendants(workspace, models.request.type);
  const requests: Request[] = workspaceEntities.filter(isRequest);

  const unitTestSuite = await database.getWhere(models.unitTestSuite.type, {
    _id: testSuiteId,
  });

  const workspaceMeta = await models.workspaceMeta.getByParentId(workspaceId);

  if (workspaceMeta && workspaceMeta?.activeUnitTestSuiteId !== testSuiteId) {
    await models.workspaceMeta.update(workspaceMeta, {
      activeUnitTestSuiteId: testSuiteId,
    });
  }

  guard(unitTestSuite, 'Test Suite not found');

  const unitTests = (await database.withDescendants(unitTestSuite)).filter(
    isUnitTest
  );

  return {
    unitTests,
    unitTestSuite,
    requests,
  };
};

const TestSuiteRoute = () => {
  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId: string;
    workspaceId: string;
    testSuiteId: string;
  };
  const { unitTestSuite, unitTests } = useRouteLoaderData(':testSuiteId') as LoaderData;

  const createUnitTestFetcher = useFetcher();
  const runAllTestsFetcher = useFetcher();
  const renameTestSuiteFetcher = useFetcher();

  const testsRunning = runAllTestsFetcher.state === 'submitting';

  const testSuiteName = renameTestSuiteFetcher.formData?.get('name')?.toString() ?? unitTestSuite.name;
  return (
    <div className="unit-tests theme--pane__body">
      <div className="unit-tests__top-header">
        <h2>
          <Editable
            singleClick
            onSubmit={name => name && renameTestSuiteFetcher.submit(
              { name },
              {
                action: testSuitePath({ organizationId, projectId, workspaceId }, unitTestSuite._id, 'rename'),
                method: 'post',
              }
            )
            }
            value={testSuiteName}
          />
        </h2>
        <HeaderButton
          variant="outlined"
          onClick={() => {
            showPrompt({
              title: 'New Test',
              defaultValue: 'Returns 200',
              submitName: 'New Test',
              label: 'Test Name',
              selectText: true,
              onComplete: name => {
                createUnitTestFetcher.submit(
                  {
                    name,
                  },
                  {
                    method: 'post',
                    action: testSuitePath({ organizationId, projectId, workspaceId }, unitTestSuite._id, 'test/new'),
                  }
                );
              },
            });
          }}
        >
          New Test
        </HeaderButton>
        <HeaderButton
          variant="contained"
          bg="surprise"
          onClick={async () => {
            await settleEdits();
            runAllTestsFetcher.submit(
              {},
              {
                method: 'post',
                action: testSuitePath({ organizationId, projectId, workspaceId }, unitTestSuite._id, 'run-all-tests'),
              }
            );
          }}
          size="default"
          disabled={testsRunning || unitTests.length === 0}
        >
          {testsRunning ? 'Running... ' : 'Run Tests'}
          <i className="fa fa-play space-left" />
        </HeaderButton>
      </div>
      {unitTests.length === 0 ? (
        <div style={{ height: '100%' }}>
          <EmptyStatePane
            icon={<SvgIcon icon="vial" />}
            documentationLinks={[
              documentationLinks.unitTesting,
              documentationLinks.runInCI,
            ]}
            title="Add unit tests to verify your API"
            secondaryAction="To check requests in CI, give them assertions or after-response scripts and run them with insomnium-server run"
          />
        </div>
      ) : null}
      <ListGroup>
        {unitTests.map(unitTest => (
          <UnitTestItemView
            key={unitTest._id}
            unitTest={unitTest}
            testsRunning={testsRunning}
          />
        ))}
      </ListGroup>
    </div>
  );
};

export default TestSuiteRoute;
