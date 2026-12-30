import { changeEnvironmentData, withSecretValues } from '../common/environment-secrets';
import * as models from '../models';
import type { Environment } from '../models/environment';
import { asLiteral, templatesIn, writtenTemplates } from '../templating/literal';

// Up to 0.18 a script saved a response's text as it was, so what looks like a
// template in it is rendered as one. Scripts mark it now (request-scripts.ts),
// but not what's saved already. This finds those values: an environment's
// variable that a script sets, with a template in it that no script has.

export interface SavedTemplate {
  environment: Environment;
  // the collection or project it's in
  parentName: string;
  key: string;
  value: unknown;
  // the templates, to show; none for a secret variable
  templates: string[];
}

const SET = /\.(?:environment|baseEnvironment|collectionVariables|globals)\s*\.\s*set\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/g;

const scriptsOf = async (workspaceId: string) => {
  const parents = [workspaceId];
  const scripts: string[] = [];
  for (let parentId = parents.pop(); parentId; parentId = parents.pop()) {
    parents.push(...(await models.requestGroup.findByParentId(parentId)).map(group => group._id));
    for (const { preRequestScript, afterResponseScript } of await models.request.findByParentId(parentId)) {
      scripts.push(...[preRequestScript, afterResponseScript].filter((script): script is string => !!script?.trim()));
    }
  }
  return scripts;
};

const savedIn = async (environments: Environment[], parentName: string, scripts: string[]) => {
  const keys = new Set(scripts.flatMap(script => [...script.matchAll(SET)].map(match => match[2])));
  // (with a quote in their strings written as it's read)
  const written = new Set(writtenTemplates([scripts, scripts.map(script => script.replace(/\\(['"`\\])/g, '$1'))], []));
  const found: SavedTemplate[] = [];
  for (const environment of keys.size ? environments : []) {
    const { data } = await withSecretValues(environment);
    for (const key of keys) {
      const value = Object.hasOwn(data, key) ? data[key] : undefined;
      const templates = templatesIn(value).filter(template => !written.has(template));
      if (templates.length) {
        found.push({ environment, parentName, key, value, templates: environment.secretKeys?.includes(key) ? [] : templates });
      }
    }
  }
  return found;
};

const environmentsOf = async (parentId: string) => {
  const bases = await models.environment.findByParentId(parentId);
  return [...bases, ...(await Promise.all(bases.map(base => models.environment.findByParentId(base._id)))).flat()];
};

export async function findSavedTemplates(): Promise<SavedTemplate[]> {
  const found: SavedTemplate[] = [];
  for (const project of await models.project.all()) {
    const all: string[] = [];
    for (const workspace of await models.workspace.findByParentId(project._id)) {
      const scripts = await scriptsOf(workspace._id);
      all.push(...scripts);
      found.push(...await savedIn(await environmentsOf(workspace._id), workspace.name, scripts));
    }
    // its global environments, which any of its collections' scripts can set
    found.push(...await savedIn(await environmentsOf(project._id), project.name, all));
  }
  return found;
}

/** Makes them text, as a script saves them now: those that haven't changed since they were found */
export async function makeSavedTemplatesText(found: SavedTemplate[]) {
  for (const { environment, key, value } of found) {
    const current = await withSecretValues(await models.environment.getById(environment._id));
    if (current && JSON.stringify(current.data[key]) === JSON.stringify(value)) {
      await changeEnvironmentData(current, { set: { [key]: asLiteral(value) } });
    }
  }
}
