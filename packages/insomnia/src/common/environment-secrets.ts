// Secret environment variables: an environment names them (secretKeys, which
// syncs), keeps an empty value for each in its data (which syncs and exports),
// and their values live in an EnvironmentSecret on this computer only,
// encrypted at rest. Rendering lays the values over the data.
import * as models from '../models';
import type { Environment } from '../models/environment';
import { createQueue } from './one-at-a-time';

const secretKeysOf = (environment: Pick<Environment, 'secretKeys'>) =>
  Array.isArray(environment.secretKeys) ? environment.secretKeys.filter(key => typeof key === 'string') : [];

// the environment as requests see it: its secret variables' values in its data
export async function withSecretValues<T extends Environment | null | undefined>(environment: T): Promise<T> {
  if (!environment) {
    return environment;
  }
  const keys = secretKeysOf(environment);
  if (!keys.length) {
    return environment;
  }
  const values = (await models.environmentSecret.getByParentId(environment._id))?.values || {};
  const data = { ...environment.data };
  for (const key of keys) {
    if (typeof values[key] === 'string') {
      data[key] = values[key];
    }
  }
  return { ...environment, data };
}

// What an environment's variables become: its data with each secret's value
// emptied, and the secrets kept to the variables still in the data. A value in
// the data is a new one, typed in the JSON view, so it goes to the secrets; an
// empty one leaves the secret as it was.
export function splitSecrets(data: Record<string, any>, secretKeys: string[], secrets: Record<string, string>) {
  const keys = secretKeys.filter((key, index) => secretKeys.indexOf(key) === index && Object.prototype.hasOwnProperty.call(data, key));
  const nextData = { ...data };
  const nextSecrets: Record<string, string> = {};
  for (const key of keys) {
    const inData = data[key];
    const typed = inData == null || inData === '' ? null : typeof inData === 'string' ? inData : JSON.stringify(inData);
    nextSecrets[key] = typed ?? (typeof secrets[key] === 'string' ? secrets[key] : '');
    nextData[key] = '';
  }
  return { data: nextData, secretKeys: keys, secrets: nextSecrets };
}

const inTurn = createQueue();

interface DataChange {
  set?: Record<string, any>;
  unset?: string[];
}

// Sets and removes some of an environment's variables, as a script, the MCP
// server or insomnium-server does, in the environment as it's stored now: the
// others may have changed since it was read. A secret variable's value goes to
// its secrets, not the data; an empty one clears it.
export const changeEnvironmentData = (environment: Environment, { set = {}, unset = [] }: DataChange, patch: Partial<Environment> = {}) => inTurn(environment._id, async () => {
  const current = await models.environment.getById(environment._id);
  if (!current) {
    return environment;
  }
  const secretKeys = secretKeysOf(current);
  const data = { ...current.data };
  const secrets = { ...await secretValuesOf(current._id) };
  for (const key of unset) {
    delete data[key];
    delete secrets[key];
  }
  for (const [key, value] of Object.entries(set)) {
    if (secretKeys.includes(key)) {
      data[key] = '';
      secrets[key] = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    } else {
      // (not data[key] =, which a key of __proto__ would make something else)
      Object.defineProperty(data, key, { value, enumerable: true, configurable: true, writable: true });
    }
  }
  if (secretKeys.length) {
    await saveSecretValues(current._id, secrets);
  }
  return models.environment.update(current, { ...patch, data, ...(secretKeys.length ? { secretKeys: secretKeys.filter(key => !unset.includes(key)) } : {}) });
});

/** What changed between an environment's data as a script got it and as it left it */
export const changesBetween = (before: Record<string, any>, after: Record<string, any>): DataChange => ({
  set: Object.fromEntries(Object.entries(after).filter(([key, value]) => !Object.hasOwn(before, key) || JSON.stringify(before[key]) !== JSON.stringify(value))),
  unset: Object.keys(before).filter(key => !Object.hasOwn(after, key)),
});

// Keeps an environment's secret values, as the editor gives them
export const saveSecretValues = (environmentId: string, secrets: Record<string, string>) =>
  models.environmentSecret.setValues(environmentId, secrets);

export const secretValuesOf = async (environmentId: string) =>
  (await models.environmentSecret.getByParentId(environmentId))?.values || {};
