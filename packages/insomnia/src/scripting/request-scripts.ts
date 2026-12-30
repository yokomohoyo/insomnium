import { database as db } from '../common/database';
import { changeEnvironmentData, changesBetween, withSecretValues } from '../common/environment-secrets';
import { getGlobalEnvironments } from '../common/global-environments';
import { MAX_VISUALIZATION_LENGTH, type Visualization } from '../common/visualizer';
import type { ResponsePatch } from '../main/network/libcurl-promise';
import * as models from '../models';
import type { Environment } from '../models/environment';
import { isProject } from '../models/project';
import type { Request, RequestBodyParameter, RequestHeader, RequestParameter } from '../models/request';
import { isWorkspace } from '../models/workspace';
import type { AssertionResult } from '../network/assertions';
import { asLiteralExcept, unmarked, withoutTags, writtenTemplates } from '../templating/literal';
import { runInSandbox, type ScriptLog } from './sandbox';

// A request's scripts: the pre-request one before it's rendered (it can change
// the request and set variables the render then uses), the after-response one
// on the response (it can check it with tests, which join the assertions, and
// keep values from it in the environment).

interface ScriptRequest {
  id: string;
  name: string;
  url: string;
  method: string;
  headers: { name: string; value: string; disabled?: boolean }[];
  parameters: { name: string; value: string; disabled?: boolean }[];
  body: { mimeType?: string | null; text?: string; params?: RequestBodyParameter[] };
}

interface ScriptOutput {
  request: ScriptRequest;
  environment: Record<string, unknown>;
  baseEnvironment: Record<string, unknown>;
  globals: Record<string, unknown>;
  variables: Record<string, unknown>;
  tests: { name: string; passed: boolean; error?: string }[];
  // set with visualizer.set
  visualization?: Visualization | null;
}

const hasScript = (script?: string) => !!script?.trim();

// (as text: a script sees no marks)
const toScriptRequest = (request: Request): ScriptRequest => unmarked({
  id: request._id,
  name: request.name,
  url: request.url,
  method: request.method,
  headers: request.headers.map(({ name, value, disabled }) => ({ name, value, ...(disabled ? { disabled } : {}) })),
  parameters: request.parameters.map(({ name, value, disabled }) => ({ name, value, ...(disabled ? { disabled } : {}) })),
  body: { mimeType: request.body.mimeType, text: request.body.text, params: request.body.params },
});

// What a script set may be from a response, or a data file: no template in it is
// rendered, but one the user wrote, in the script, the request or an environment
type AsText = <T>(value: T) => T;

// The request as the script left it, for this send; the saved one is unchanged
const fromScriptRequest = (request: Request, changed: ScriptRequest, asText: AsText): Request => {
  const given = toScriptRequest(request);
  const pairs = (name: 'headers' | 'parameters') => changed[name].map(pair => {
    // (one the script left alone is as it was)
    const index = given[name].findIndex(({ name, value, disabled }) => name === pair.name && value === pair.value && !!disabled === !!pair.disabled);
    return index < 0 ? asText(pair) : { ...pair, name: request[name][index].name, value: request[name][index].value };
  });
  return {
    ...request,
    url: changed.url === given.url ? request.url : asText(changed.url),
    method: changed.method === given.method ? request.method : asText(changed.method),
    headers: pairs('headers') as RequestHeader[],
    parameters: pairs('parameters') as RequestParameter[],
    body: changed.body.text === given.body.text ? request.body : { ...request.body, text: asText(changed.body.text) },
  };
};

// The environments a script sees: the base one, and the sub environment in
// use when there is one; otherwise `environment` is the base one too. Its
// globals are the project's global environment in use, or its global base.
async function environmentsFor(request: Request, environmentId?: string | null) {
  const ancestors = await db.withAncestors(request, [models.requestGroup.type, models.workspace.type, models.project.type]);
  const workspace = ancestors.find(isWorkspace);
  if (!workspace) {
    throw new Error('Could not find the workspace to run the script in');
  }
  // with their secret variables' values, which a script can read and set
  const base = await withSecretValues(await models.environment.getOrCreateForParentId(workspace._id));
  const chosen = environmentId ? await withSecretValues(await models.environment.getById(environmentId)) : null;
  const projectId = ancestors.find(isProject)?._id || null;
  const found = await getGlobalEnvironments(projectId, workspace._id);
  const globals = { base: await withSecretValues(found.base), active: await withSecretValues(found.active) };
  const asRead = (environment: Environment | null) => environment && { ...environment, data: unmarked(environment.data) };
  return {
    base: asRead(base)!,
    active: chosen && chosen._id !== base._id ? asRead(chosen) : null,
    projectId,
    globals: { base: asRead(globals.base), active: asRead(globals.active) },
    // as stored, with what isn't a template marked
    stored: [base, chosen, globals.base, globals.active].map(environment => environment?.data),
  };
}

type Environments = Awaited<ReturnType<typeof environmentsFor>>;

const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function saveEnvironments({ base, active, projectId, globals }: Environments, output: ScriptOutput, asText: AsText) {
  // (only what the script changed: another send's may have changed the rest.
  // A secret variable's value goes back to its secrets, not the data. No tag in
  // it runs, not even one the user wrote)
  const changes = (before: Record<string, unknown>, after: Record<string, unknown>) => {
    const { set, unset } = changesBetween(before, after);
    return { set: withoutTags(asText(set)), unset };
  };
  if (active && !sameData(active.data, output.environment)) {
    await changeEnvironmentData(active, changes(active.data, output.environment));
  }
  const baseData = active ? output.baseEnvironment : output.environment;
  if (!sameData(base.data, baseData)) {
    await changeEnvironmentData(base, changes(base.data, baseData));
  }
  const global: Environment | null = globals.active || globals.base;
  if (!sameData(global?.data || {}, output.globals) && projectId) {
    await changeEnvironmentData(global || await models.environment.getOrCreateForParentId(projectId), changes(global?.data || {}, output.globals));
  }
}

interface ScriptContext {
  environmentId?: string | null;
  iterationData?: Record<string, unknown>;
  iteration?: number;
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

async function run(event: 'prerequest' | 'test', script: string, request: Request, context: ScriptContext, response?: { body: string; [name: string]: unknown }) {
  const environments = await environmentsFor(request, context.environmentId);
  // worked out for the first text that needs it
  let templates: string[] | undefined;
  const asText: AsText = value => asLiteralExcept(value, () => {
    templates ??= writtenTemplates([
      // the script, with a quote in its strings written as it's read
      script, script.replace(/\\(['"`\\])/g, '$1'),
      environments.stored,
      // (no tag in a data row runs)
      withoutTags(context.iterationData),
      // an after-response script's request is rendered, so isn't as the user wrote it
      event === 'prerequest' ? [request.url, request.method, request.headers, request.parameters, request.body] : [],
    ], [response, response && parsed(response.body)]);
    return templates;
  });
  const { base, active, globals } = environments;
  const result = await runInSandbox<ScriptOutput>(script, {
    event,
    request: toScriptRequest(request),
    response,
    environment: (active || base).data,
    baseEnvironment: base.data,
    environmentIsBase: !active,
    globals: (globals.active || globals.base)?.data || {},
    // read under the globals in use, as the render does
    globalBase: globals.active ? globals.base?.data : undefined,
    variables: {},
    iterationData: unmarked(context.iterationData || {}),
    iteration: context.iteration || 0,
    tests: [],
  });
  if (result.output) {
    await saveEnvironments(environments, result.output, asText);
  }
  return { ...result, asText };
}

interface PreRequestResult {
  request: Request;
  // set with insomnia.variables: rendered above everything else
  variables: Record<string, unknown>;
  logs: ScriptLog[];
}

// A failed pre-request script stops the send: the request may not be what it
// should be
export async function runPreRequestScript(request: Request, context: ScriptContext = {}): Promise<PreRequestResult> {
  if (!hasScript(request.preRequestScript)) {
    return { request, variables: {}, logs: [] };
  }
  const result = await run('prerequest', request.preRequestScript!, request, context);
  if (result.error || !result.output) {
    throw Object.assign(new Error(`The pre-request script failed: ${result.error}`), { scriptLogs: result.logs });
  }
  return { request: fromScriptRequest(request, result.output.request, result.asText), variables: result.asText(result.output.variables), logs: result.logs };
}

// the body as text, and its size in bytes
const bodyOf = (response: ResponsePatch) => {
  const body = models.response.getBodyBuffer(response, '');
  return { body: body ? body.toString() : '', size: body ? body.length : 0 };
};

interface AfterResponseResult {
  results: AssertionResult[];
  logs: ScriptLog[];
  visualization?: Visualization;
}

// The after-response script's tests (those before it failed, if it did),
// its failure as a failed one, and what it set to visualize the response
export async function runAfterResponseScript(request: Request, response: ResponsePatch, context: ScriptContext = {}): Promise<AfterResponseResult> {
  if (!hasScript(request.afterResponseScript) || response.error) {
    return { results: [], logs: [] };
  }
  // (one that can't run, such as over a response too big for the script's memory,
  // is a failed test: the response is still kept)
  const result: Omit<Awaited<ReturnType<typeof run>>, 'asText'> = await run('test', request.afterResponseScript!, request, context, {
    code: response.statusCode || 0,
    status: response.statusMessage || '',
    headers: (response.headers || []).map(({ name, value }) => ({ name, value })),
    ...bodyOf(response),
    responseTime: response.elapsedTime,
  }).catch(err => ({ error: err instanceof Error ? err.message : String(err), logs: [] }));
  const results: AssertionResult[] = ((result.output || result.partial)?.tests || []).map((test, index) => ({
    id: `script_test_${index + 1}`,
    passed: test.passed,
    message: test.passed ? test.name : `${test.name}: ${test.error}`,
  }));
  if (result.error) {
    results.push({ id: 'script_error', passed: false, message: `The after-response script failed: ${result.error}` });
  }
  const visualization = result.output?.visualization;
  if (visualization && JSON.stringify(visualization).length > MAX_VISUALIZATION_LENGTH) {
    results.push({ id: 'script_visualization', passed: false, message: `The visualization is larger than ${MAX_VISUALIZATION_LENGTH / 1024 / 1024} MB: visualize less of the response` });
    return { results, logs: result.logs };
  }
  return { results, logs: result.logs, ...(visualization ? { visualization } : {}) };
}
