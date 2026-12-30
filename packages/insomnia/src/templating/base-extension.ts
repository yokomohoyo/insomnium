import { AUTH_OAUTH_2 } from '../common/constants';
import { database as db } from '../common/database';
import { withFolderSettings } from '../common/folder-inheritance';
import type { SendScope } from '../common/render';
import { isTestUserOf, testUserIdentity } from '../common/test-users';
import type { BaseModel } from '../models';
import * as models from '../models/index';
import { getAuthStrategies } from '../models/request';
import { findToken } from '../network/o-auth-2/token-source';
import * as pluginContexts from '../plugins/context';
import type { PluginTemplateTag } from './extensions';
import * as templating from './index';
import { asLiteral, unmarked } from './literal';
import { decodeEncoding } from './utils';

const EMPTY_ARG = '__EMPTY_NUNJUCKS_ARG__';

// whether a tag may run in this render (main/restricted-renders.ts says which
// for the mock server's answers)
let tagAllowed = (_name: string) => true;
export const setTagAllowed = (allowed: (name: string) => boolean) => {
  tagAllowed = allowed;
};
export interface HelperContext {
  context: any;
  meta: any;
  renderPurpose: any;
  util: any;
  // false where a prompt has no window to ask in, and gives its default back
  asksUser?: boolean;
}
export default class BaseExtension {
  _ext: PluginTemplateTag | null = null;
  _plugin: Plugin | null = null;
  tags: PluginTemplateTag['name'][] = [];

  constructor(ext: PluginTemplateTag, plugin: Plugin) {
    this._ext = ext;
    this._plugin = plugin;
    const tag = this.getTag();
    this.tags = [
      ...(tag === null ? [] : [tag]),
    ];
  }

  getTag() {
    return this._ext?.name || null;
  }

  getPriority() {
    return this._ext?.priority || -1;
  }

  getName() {
    return typeof this._ext?.displayName === 'string' ? this._ext?.displayName : this.getTag();
  }

  getDescription() {
    return this._ext?.description || 'no description';
  }

  getLiveDisplayName() {
    return (
      // @ts-expect-error -- TSCONVERSION
      this._ext?.liveDisplayName ||
      function() {
        return '';
      }
    );
  }

  getDisablePreview() {
    return this._ext?.disablePreview || (() => false);
  }

  getArgs() {
    return this._ext?.args || [];
  }

  getActions() {
    return this._ext?.actions || [];
  }

  isDeprecated() {
    return this._ext?.deprecated || false;
  }

  run(...args: any[]) {
    // @ts-expect-error -- TSCONVERSION
    return this._ext?.run(...args);
  }

  parse(parser: any, nodes: any, lexer: any) {
    const tok = parser.nextToken();
    let args;

    if (parser.peekToken().type !== lexer.TOKEN_BLOCK_END) {
      args = parser.parseSignature(null, true);
    } else {
      // Not sure why this is needed, but it fails without it
      args = new nodes.NodeList(tok.lineno, tok.colno);
      args.addChild(new nodes.Literal(0, 0, EMPTY_ARG));
    }

    parser.advanceAfterBlockEnd(tok.value);
    return new nodes.CallExtensionAsync(this, 'asyncRun', args);
  }

  asyncRun({ ctx: renderContext }: any, ...runArgs: any[]) {
    // Pull the callback off the end
    const callback = runArgs[runArgs.length - 1];
    // Pull out the meta helper
    const renderMeta = renderContext.getMeta ? renderContext.getMeta() : {};
    // Pull out the purpose
    const renderPurpose = renderContext.getPurpose ? renderContext.getPurpose() : null;
    // Extract the rest of the args
    const args = runArgs
      .slice(0, runArgs.length - 1)
      .filter(a => a !== EMPTY_ARG)
      .map(arg => decodeEncoding(unmarked(arg)));
    const appContext = pluginContexts.app.init(renderPurpose);
    // a load test's answers: each prompt is asked once for all its sends
    const prompts: Map<string, Promise<string>> | null = renderContext.getExtraInfo?.('prompts') || null;
    if (prompts) {
      const ask = appContext.app.prompt;
      appContext.app.prompt = (title, options) => {
        const key = JSON.stringify([renderMeta.requestId, title, options?.label]);
        const answer = prompts.get(key) || ask(title, options);
        prompts.set(key, answer);
        return answer;
      };
    }
    const scope: SendScope | undefined = renderContext.getSendScope?.();
    const environmentId: string | undefined = renderContext.getEnvironmentId?.();
    // a test user's tags read its own cookies, tokens and responses
    const isTestUser = () => isTestUserOf(renderMeta.workspaceId, environmentId);
    // Define a helper context with utils
    const helperContext: HelperContext = {
      ...appContext,
      // @ts-expect-error -- TSCONVERSION
      ...pluginContexts.store.init(this._plugin),
      ...pluginContexts.network.init(renderContext.getEnvironmentId?.(), scope),
      context: renderContext,
      meta: renderMeta,
      renderPurpose,
      util: {
        render: (str: string) =>
          templating.render(str, {
            context: renderContext,
          }),
        models: {
          request: {
            getById: models.request.getById,
            getAncestors: async (request: any) => {
              const ancestors = await db.withAncestors(request, [
                models.requestGroup.type,
                models.workspace.type,
              ]);
              return ancestors.filter(doc => doc._id !== request._id);
            },
          },
          workspace: {
            getById: models.workspace.getById,
          },
          oAuth2Token: {
            getByRequestId: async (requestId: string) => {
              // the one for this environment, not the last one another got
              const request = await models.request.getById(requestId);
              // (its own, or its folder's, as it's sent)
              const ancestors = request ? await db.withAncestors<BaseModel>(request, [models.requestGroup.type]) : [];
              const auth = getAuthStrategies(request && withFolderSettings(request, ancestors).authentication).find(({ type }) => type === AUTH_OAUTH_2);
              if (!auth) {
                return models.oAuth2Token.getByParentId(requestId);
              }
              const rendered = await Promise.all(Object.entries(auth).map(async ([key, value]) =>
                [key, typeof value === 'string' && value.includes('{') ? await templating.render(value, { context: renderContext }) : value]));
              return findToken(requestId, Object.fromEntries(rendered), await isTestUser() ? await testUserIdentity(environmentId!) : undefined);
            },
          },
          cookieJar: {
            getOrCreateForWorkspace: async (workspace: any) => {
              return scope?.cookieJar ?? models.cookieJar.getForSending(workspace._id, environmentId);
            },
          },
          response: {
            getLatestForRequestId: async (requestId: string, from: string | null) => await isTestUser()
              ? models.response.getLatestForTestUser(requestId, await models.cookieJar.getForTestUser(environmentId!))
              : models.response.getLatestForRequest(requestId, from),
            getBodyBuffer: models.response.getBodyBuffer,
          },
        },
      },
    };
    let result;

    const name = this.getTag();
    if (name && !tagAllowed(name)) {
      callback(new Error(`The ${name} tag doesn't run here`));
      return;
    }
    try {
      result = this.run(helperContext, ...args);
    } catch (err) {
      // Catch sync errors
      callback(err);
      return;
    }

    // FIX THIS: this is throwing unhandled exceptions
    // If the result is a promise, resolve it async
    if (result instanceof Promise) {
      result
        .then(r => {
          callback(null, asLiteral(r));
        })
        .catch(err => {
          callback(err);
        });
      return;
    }

    // If the result is not a Promise, return it synchronously
    callback(null, asLiteral(result));
  }
}
