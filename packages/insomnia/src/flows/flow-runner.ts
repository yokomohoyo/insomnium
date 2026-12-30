// The app's side of a flow's run: a request is sent as the collection runner
// sends one (its scripts, assertions and cookies, and its response stored),
// with the flow's variables over the environment's, as the runner's data rows
// are; and a variable's value is rendered in the workspace's environment. Once
// set it's as it is, not a template: it may be from a response.
import { t } from '../common/i18n';
import { getRenderContext, getRenderContextAncestors, render, RENDER_PURPOSE_SEND } from '../common/render';
import * as models from '../models';
import { cancelCurlAndWriteTimeline } from '../network/network';
import { sendForRun } from '../network/runner';
import { asLiteral } from '../templating/literal';
import type { FlowRunner } from './run-flow';

export const appFlowRunner = ({ workspaceId, environmentId }: { workspaceId: string; environmentId?: string }): FlowRunner => ({
  async send(requestId, variables, signal) {
    const request = await models.request.getById(requestId);
    // one of this workspace's: a flow copied without its requests keeps the old ids
    const workspace = request && (await getRenderContextAncestors(request)).find(models.workspace.isWorkspace);
    if (!request || workspace?._id !== workspaceId) {
      throw new Error(t('The request it sends is no longer in this collection: choose another.'));
    }
    // Stop cancels it and ends the step at once, as the runner's Stop does: a
    // send cancelled in the main process (a run over MCP) never settles
    let cancel = () => {};
    const stopped = new Promise<never>((_resolve, reject) => {
      cancel = () => {
        cancelCurlAndWriteTimeline(request._id);
        reject(new Error(t('Stopped')));
      };
    });
    // (stopped while the request was being read: there's no event to come)
    if (signal.aborted) {
      throw new Error(t('Stopped'));
    }
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const { stored, url } = await Promise.race([sendForRun(request, { environmentId, iterationData: asLiteral(variables), signal }), stopped]);
      if (signal.aborted) {
        throw new Error(t('Stopped'));
      }
      if (stored.error) {
        throw new Error(stored.error);
      }
      return {
        statusCode: stored.statusCode,
        statusMessage: stored.statusMessage,
        headers: stored.headers,
        elapsedTime: stored.elapsedTime,
        body: String(models.response.getBodyBuffer(stored) ?? ''),
        method: request.method,
        url,
        // for a condition that checks the response against the API spec
        spec: (await models.apiSpec.getByParentId(workspaceId))?.contents || undefined,
      };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  },
  async render(text, variables) {
    const workspace = await models.workspace.getById(workspaceId);
    if (!workspace) {
      return text;
    }
    const context = await getRenderContext({
      ancestors: await getRenderContextAncestors(workspace),
      environmentId,
      purpose: RENDER_PURPOSE_SEND,
      iterationData: asLiteral(variables),
    });
    return render(text, context);
  },
});
