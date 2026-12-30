import { codeText, oneLine } from '../../common/shown-text';
import { askInApp } from './ask-in-app';
import type { TestRunRequest } from './tools/test-run';

// Asks the user, in the app, before an MCP client runs unit tests: their code
// runs with the app's full access, and the client may have just written it, so
// it's there to read. Declining is the default, and so is a request the client
// gives up on.
export async function confirmTestRun({ suite, workspace, tests }: TestRunRequest, signal?: AbortSignal): Promise<boolean> {
  return askInApp({
    type: 'warning',
    title: 'Run unit tests?',
    message: `An MCP client wants to run ${tests.length === 1 ? 'the 1 unit test' : `the ${tests.length} unit tests`} in "${oneLine(suite)}"${workspace ? ` (${oneLine(workspace)})` : ''}.`,
    detail: "Unit tests are JavaScript that runs with this app's full access to your computer. Run them only if you know where they came from: a client can write tests as well as run them.",
    code: tests.map(({ name, code }) => ({ name: oneLine(name), text: codeText(code) })),
    buttons: ['Run the Tests', "Don't Run"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }, signal);
}
