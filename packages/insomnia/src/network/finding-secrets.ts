// What a finding must not say (common/mask-exchange.ts): the credentials a
// kept response was sent with, from its timeline, and those the collection has
// for the request now. In memory only, for as long as it takes to mask.
import { database as db } from '../common/database';
import { withSecretValues } from '../common/environment-secrets';
import { holdsSecret, type SentExchange } from '../common/mask-exchange';
import { sentRequest } from '../common/response-audit';
import * as models from '../models';
import type { Environment } from '../models/environment';
import { isEnvironment } from '../models/environment';
import { getAuthStrategies, type Request, type RequestAuthentication } from '../models/request';
import { getBoundedBodyBuffer, getTimeline, type Response } from '../models/response';

const BODY_BYTES = 256 * 1024;

// a value that's rendered isn't the secret: what it's rendered from is, and
// that's in an environment
const isTemplate = (text: string) => /\{\{|\{%/.test(text);

// the texts under the names that hold a secret, and under secret ones all
const secretTexts = (value: unknown, isSecret: (name: string, value: string) => boolean, name = '', isUnder = false): string[] => {
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => secretTexts(item, isSecret, Array.isArray(value) ? name : key, isUnder || isSecret(name, '')));
  }
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return text.trim() && !isTemplate(text) && (isUnder || isSecret(name, text)) ? [text] : [];
};

const AUTH_SECRET = /password|secret|token$|key$|^value$|json$/i;
const authTexts = (authentication: RequestAuthentication | undefined) => getAuthStrategies(authentication).flatMap(strategy => secretTexts(strategy, name => AUTH_SECRET.test(name)));

const environmentTexts = async (environment: Environment) => {
  const { data } = await withSecretValues(environment);
  return [
    ...(environment.secretKeys || []).flatMap(key => secretTexts(data[key], () => true, key)),
    ...secretTexts(data, holdsSecret),
  ];
};

/**
 * The secrets a request may be sent with: its own and its folders' auth and
 * headers, its tokens, and the environments' and the cookies of every user
 * the collection has.
 */
export async function collectionSecrets(workspaceId: string, requestId: string): Promise<string[]> {
  const workspace = await models.workspace.getById(workspaceId);
  const request = await models.request.getById(requestId);
  // (the collection's requests aren't needed, which can be thousands)
  const base = workspace && await models.environment.getByParentId(workspace._id);
  const environments = base ? [base, ...(await db.findDescendants<Environment>(base._id, [models.environment.type])).filter(isEnvironment)] : [];
  const jars = await db.find<models.BaseModel & { cookies: { value: string }[] }>(models.cookieJar.type, { parentId: { $in: [workspaceId, ...environments.map(({ _id }) => _id)] } });
  const owners = request ? await db.withAncestors<models.BaseModel>(request, [models.requestGroup.type]) : [];
  const tokens = (await Promise.all(owners.map(({ _id }) => models.oAuth2Token.findByParentId(_id)))).flat();
  const found = [
    ...(await Promise.all(environments.map(environmentTexts))).flat(),
    ...jars.flatMap(({ cookies }) => (cookies || []).map(({ value }) => String(value ?? ''))),
    ...(owners as unknown as Pick<Request, 'authentication' | 'headers'>[]).flatMap(({ authentication, headers }) => [
      ...authTexts(authentication),
      ...(headers || []).filter(({ name, value }) => value && !isTemplate(value) && holdsSecret(name || '', value)).map(({ value }) => value),
    ]),
    ...tokens.flatMap(({ accessToken, refreshToken, identityToken }) => [accessToken, refreshToken, identityToken]),
  ];
  // (an empty cookie, or one that's true or 1, says nothing of anyone)
  return [...new Set(found.filter(text => text && text.trim().length > 3))];
}

/** A kept response as an exchange, with the credentials it was sent with: from its timeline, as the environment may have changed since */
export async function storedExchange(response: Response, method: string): Promise<{ exchange: SentExchange; secrets: string[] | null }> {
  const timeline = getTimeline(response);
  const { headers: sent, url, method: sentMethod } = sentRequest(timeline);
  // every line of every request that went, redirects' too: `sent` has one
  // value for a name
  const linesOf = ({ value }: { value: string }) => value.split(/\r?\n/).slice(1).flatMap(line => {
    const colon = line.indexOf(':');
    return colon > 0 ? [{ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }] : [];
  });
  const went = timeline.filter(({ name }) => name === 'HeaderOut');
  const exchange: SentExchange = {
    method: sentMethod || method,
    url: url || response.url,
    sent,
    ...(went.length ? { sentHeaders: linesOf(went[went.length - 1]) } : {}),
    statusCode: response.statusCode || 0,
    headers: response.headers || [],
    body: (await getBoundedBodyBuffer(response, BODY_BYTES)).buffer.toString('utf8'),
    ...(response.error ? { error: response.error } : {}),
  };
  return {
    exchange,
    // with no timeline (it was deleted, or logging is off) nobody knows what went
    secrets: went.length ? went.flatMap(linesOf).filter(({ name, value }) => holdsSecret(name, value)).map(({ value }) => value) : null,
  };
}
