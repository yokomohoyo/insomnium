import { database } from '../../../common/database';
import { filesOfBody, filesOfRequest } from '../../../common/request-files';
import { ignoredRules, withoutIgnored } from '../../../common/security-rules';
import { listTestUsers, testUserOf } from '../../../common/test-users';
import type { BaseModel } from '../../../models';
import * as models from '../../../models';
import { isGrpcRequest } from '../../../models/grpc-request';
import { isMcpRequest } from '../../../models/mcp-request';
import { isEventStreamRequest, isRequest } from '../../../models/request';
import { isWebSocketRequest } from '../../../models/websocket-request';
import type { Workspace } from '../../../models/workspace';
import { isMetadataHost } from '../../../network/metadata-hosts';
import { checkRequestPolicy } from '../../../network/request-policy';

// A request's type as the tools name it: an Event Stream is an HTTP request
// that accepts text/event-stream
export const requestTypeLabel = (req: Pick<BaseModel, 'type'>) =>
  isGrpcRequest(req) ? 'gRPC'
    : isWebSocketRequest(req) ? 'WebSocket'
      : isMcpRequest(req) ? 'MCP'
        : isEventStreamRequest(req) ? 'Event Stream'
          : isRequest(req) ? 'HTTP' : 'unknown';

// Re-exported from the network layer so gRPC metadata can reuse it.
export { assertSafeHeaders } from '../../../network/header-injection';

// Restrict an LLM-driven request URL to http(s) (or the schemes given, ws(s)
// for a WebSocket) and block cloud-metadata hosts. Loopback/private hosts stay
// allowed (local dev). Throws if disallowed.
export function assertSafeRequestUrl(rawUrl: string, schemes: string[] = ['http:', 'https:']): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Refusing to send: '${rawUrl}' is not a valid absolute URL.`);
  }
  if (!schemes.includes(parsed.protocol)) {
    throw new Error(`Refusing to send: scheme '${parsed.protocol}' is not allowed (only ${schemes.map(scheme => scheme.slice(0, -1)).join(' and ')}).`);
  }
  if (isMetadataHost(parsed.hostname)) {
    throw new Error(`Refusing to send: '${parsed.hostname}' is a cloud-metadata endpoint and is blocked.`);
  }
  checkRequestPolicy(rawUrl);
}

// Normalized field names masked anywhere they appear (lowercased, separators stripped).
const SECRET_KEYS = new Set([
  'password', 'passphrase', 'secret', 'clientsecret', 'privatekey', 'privatekeyid',
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'apikey', 'sessionid', 'salt',
  'credentials',
]);
// Substrings that always mark a secret (clientSecret, consumerSecret, ...).
const SECRET_SUBSTRINGS = ['secret', 'password', 'passphrase'];
// Secrets too generically named to mask globally, keyed by auth type: apikey's
// is `value` (key = header name), hawk's is `key`, oauth's the transient `code`.
const AUTH_SECRET_FIELDS: Record<string, string[]> = {
  apikey: ['value'],
  hawk: ['key'],
  oauth2: ['code'],
  oauth1: ['code'],
};
const SECRET_HEADER = /^(set-cookie|authorization|proxy-authorization|cookie|x-api-key|x-auth-token|api-key)$/i;
const REDACTED = '***REDACTED***';

function isSecretKey(normalized: string, authFields: string[] | undefined): boolean {
  return SECRET_KEYS.has(normalized)
    || SECRET_SUBSTRINGS.some(s => normalized.includes(s))
    || (authFields ? authFields.includes(normalized) : false);
}

function redactWalk(value: any, seen: WeakSet<object>): any {
  if (Array.isArray(value)) {
    return value.map(v => redactWalk(v, seen));
  }
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) {
      return undefined; // defensive cycle guard
    }
    seen.add(value);
    // Mask a header/param value when its name is sensitive.
    const sensitiveHeader = typeof value.name === 'string' && SECRET_HEADER.test(value.name) && 'value' in value;
    const authFields = typeof value.type === 'string' ? AUTH_SECRET_FIELDS[value.type.toLowerCase()] : undefined;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      const normalized = k.replace(/[_-]/g, '').toLowerCase();
      if (k === 'value' && sensitiveHeader && v) {
        out[k] = REDACTED;
      } else if (isSecretKey(normalized, authFields) && v !== null && v !== undefined && v !== '') {
        out[k] = REDACTED; // mask the whole value (incl. nested SA-JSON)
      } else if ((k === 'url' || k === 'uri') && typeof v === 'string') {
        out[k] = redactUrl(v); // a user name and password, or an API key in the query
      } else {
        out[k] = redactWalk(v, seen);
      }
    }
    return out;
  }
  return value;
}

// Deep-copy with credential values masked; structure preserved so the model
// sees which fields are set but can't read the secrets back.
export function redactSecrets<T>(value: T): T {
  return redactWalk(value, new WeakSet<object>()) as T;
}

// query parameters that carry a credential, by name: an API key's, a
// signature's, a code's
const SECRET_PARAM = /^(key|apikey|sig|signature|code|auth|session|x-amz-signature|x-amz-credential|x-amz-security-token)$/i;

const isSecretParam = (name: string) => SECRET_PARAM.test(name) || isSecretKey(name.replace(/[_-]/g, '').toLowerCase(), undefined);

// a query parameter's name, from how it's written in the URL
const paramName = (written: string) => {
  try {
    return decodeURIComponent(written);
  } catch {
    return written;
  }
};

// The same for what isn't a whole URL: it starts with a {{ variable }}, or has
// no scheme. A value that is only a variable or a tag says nothing, and stays
const redactUrlText = (url: string) => url
  .replace(/^((?:[^/?#]*:)?\/\/)?[^/?#@]*:[^/?#]*@/, '$1')
  .replace(/([?&])([^=&#?]+)=([^&#]*)/g, (match, joiner, name, value) => {
    return value && isSecretParam(paramName(name)) && !/^\s*({{[^}]*}}|{%[^%]*%})\s*$/.test(value) ? `${joiner}${name}=${REDACTED}` : match;
  });

// A URL as a client may see it: no user name or password in it, and the
// values of query parameters that look like credentials masked
export function redactUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return redactUrlText(url);
  }
  // user:password@host, whose user reads as a scheme
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return redactUrlText(url);
  }
  let changed = false;
  if (parsed.username || parsed.password) {
    parsed.username = '';
    parsed.password = '';
    changed = true;
  }
  for (const [name] of [...parsed.searchParams]) {
    if (isSecretParam(name)) {
      parsed.searchParams.set(name, REDACTED);
      changed = true;
    }
  }
  // as it was written when there's nothing to mask
  return changed ? parsed.toString() : url;
}

// The value of a query parameter as it's written in a URL, by name
const rawParam = (url: string, name: string) =>
  [...url.matchAll(/[?&]([^=&#?]+)=([^&#]*)/g)].find(([, key]) => paramName(key) === paramName(name))?.[2];

// What a client writes back after reading it through redactSecrets, with the
// secrets it saw masked as they're stored: or the mask would be saved over
// them. Items of a list go by their name (a header's, a parameter's), or
// else their type (an auth strategy's). Throws for a mask with nothing behind it.
export function restoreRedacted<T>(value: T, stored: unknown): T {
  return restoreWalk(value, stored, '') as T;
}

function restoreWalk(value: any, stored: any, key: string): any {
  if (typeof value === 'string') {
    if (typeof stored === 'string' && (key === 'url' || key === 'uri') && value === redactUrl(stored)) {
      return stored;
    }
    if (!value.includes(REDACTED)) {
      return value;
    }
    if (value === REDACTED && stored !== undefined && stored !== null && stored !== '') {
      return stored;
    }
    const restored = typeof stored !== 'string' ? value : value.replace(/([?&])([^=&#?]+)=([^&#]*)/g, (match, joiner, name, masked) =>
      masked === REDACTED ? `${joiner}${name}=${rawParam(stored, name) ?? masked}` : match);
    if (restored.includes(REDACTED)) {
      throw new Error(`${key || 'a value'} is ${REDACTED}, which stands for a secret you can't read, and there is no stored one to keep: give the real value, or leave it out`);
    }
    return restored;
  }
  if (Array.isArray(value)) {
    const candidates: any[] = Array.isArray(stored) ? stored : stored ? [stored] : [];
    const used = new Set<number>();
    return value.map((item, index) => {
      const same = (other: any) => other && typeof other === 'object' && item && typeof item === 'object'
        && (typeof item.name === 'string' ? other.name === item.name : other.type === item.type);
      const at = same(candidates[index]) && !used.has(index) ? index : candidates.findIndex((other, place) => !used.has(place) && same(other));
      used.add(at);
      return restoreWalk(item, candidates[at], key);
    });
  }
  if (value !== null && typeof value === 'object') {
    // one auth strategy for a list of them; and never another type's, whose
    // secret can be in a field that isn't masked in this one
    const from = Array.isArray(stored) ? stored.find(other => other?.type === value.type)
      : key === 'authentication' && stored?.type !== value.type ? undefined : stored;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, restoreWalk(item, from?.[name], name)]));
  }
  return value;
}

// The secret values a request was sent with (its auth's, and its secret
// headers' and query parameters'), to mask wherever they turn up in text
export function secretValuesOf(request: { authentication?: unknown; headers?: { name: string; value: string }[]; parameters?: { name: string; value: string }[] }) {
  const values = new Set<string>();
  const collect = (value: unknown, authFields?: string[]) => {
    if (Array.isArray(value)) {
      value.forEach(item => collect(item, authFields));
    } else if (value && typeof value === 'object') {
      const fields = typeof (value as { type?: unknown }).type === 'string' ? AUTH_SECRET_FIELDS[(value as { type: string }).type.toLowerCase()] : authFields;
      for (const [key, item] of Object.entries(value)) {
        if (typeof item === 'string' && isSecretKey(key.replace(/[_-]/g, '').toLowerCase(), fields)) {
          values.add(item);
        } else {
          collect(item, fields);
        }
      }
    }
  };
  collect(request.authentication);
  request.headers?.filter(({ name }) => SECRET_HEADER.test(name)).forEach(({ value }) => values.add(value));
  request.parameters?.filter(({ name }) => isSecretParam(name)).forEach(({ value }) => values.add(value));
  // too short to mask without masking everything else
  return [...values].filter(value => value.length >= 6);
}

export const maskValues = (text: string, values: string[]) => values.reduce((masked, value) => masked.split(value).join(REDACTED), text);

// An environment a client names for a send: the workspace's base environment
// or one of its sub environments, not another workspace's, whose values would
// go with the request. An error to return, or null when it's one of them.
export async function foreignEnvironment(workspaceId: string | undefined, environmentId: string | null | undefined): Promise<string | null> {
  if (!environmentId) {
    return null;
  }
  const env = await models.environment.getById(environmentId);
  const base = workspaceId && await models.workspace.getById(workspaceId) ? await models.environment.getOrCreateForParentId(workspaceId) : null;
  return env && base && (env._id === base._id || env.parentId === base._id)
    ? null
    : `environment ${environmentId} does not belong to ${workspaceId ? `workspace ${workspaceId}` : "the request's workspace"}`;
}

// Walk parentId links up through folders to the owning workspace; cycle-safe.
// The Security tab's rules a request's collection ignores (common/security-rules.ts),
// and a set of findings without them: what a tool reports is what the tab shows
export async function withoutIgnoredSecurityRules<T extends { id: string }>(requestId: string, findings: T[]) {
  const request = await models.request.getById(requestId);
  const workspace = request ? await findWorkspaceForRequest(request.parentId) : null;
  const ignored = ignoredRules(workspace?.securityIgnoredRules);
  return { findings: withoutIgnored(findings, ignored), ...(ignored.length ? { ignoredRules: ignored } : {}) };
}

export async function findWorkspaceForRequest(parentId: string): Promise<Workspace | null> {
  let cur: string | null = parentId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const workspace = await models.workspace.getById(cur);
    if (workspace) {
      return workspace;
    }
    const group = await models.requestGroup.getById(cur);
    cur = group ? group.parentId : null;
  }
  return null;
}

// A tool's result, as the MCP SDK takes it
const result = (body: string, isError: boolean) => ({ content: [{ type: 'text' as const, text: body }], ...(isError ? { isError } : {}) });

// A result that is a string as it stands, or anything else as indented JSON
export const text = (value: unknown, isError = false) => result(typeof value === 'string' ? value : JSON.stringify(value, null, 2), isError);

// A result that is always indented JSON: a string comes out quoted
export const json = (value: unknown, isError = false) => result(JSON.stringify(value, null, 2), isError);

// A result that is JSON on one line, as the first tools wrote theirs
export const compact = (value: unknown, isError = false) => result(JSON.stringify(value), isError);

// An error on one line: {"error":"..."}
export const fail = (message: string) => compact({ error: message }, true);

// A client can read what it has sent, so the files a request sends are the
// user's to choose: it can keep one that's there, not name another. Nor use one
// for something else: a service account's key is read to sign with, and as the
// body it would go out.
export function assertNoNewFiles(next: object, stored: object = {}) {
  const bodyOf = (doc: object) => filesOfBody('body' in doc ? doc.body : undefined);
  const keysOf = (doc: object) => filesOfRequest({ authentication: 'authentication' in doc ? doc.authentication : undefined });
  const addedOf = (files: string[], had: string[]) => files.filter(file => !had.includes(file) && file !== REDACTED);
  const added = [...addedOf(bodyOf(next), bodyOf(stored)), ...addedOf(keysOf(next), keysOf(stored))];
  if (added.length) {
    throw new Error(`an MCP client can't choose a file of this computer to send (${added.join(', ')}): choose it in the app`);
  }
}

// What decides what these requests send, and where: when each of them, their
// folders and the environments last changed, and which environment is active.
// Taken before the user is asked about a run and again once they've answered: a
// client could change them meanwhile, and another request would run.
export async function sendStateOf(requestIds: string[], workspaceId?: string): Promise<string> {
  const stamp = ({ _id, modified }: BaseModel) => `${_id}:${modified}`;
  // (those that sign the test users in, and check that they are)
  const users = (workspaceId ? await listTestUsers(workspaceId) : []).map(testUserOf);
  const theirs = users.flatMap(user => [user?.signInRequestId, user?.checkRequestId]).filter((id): id is string => !!id);
  const ids = new Set([...requestIds, ...theirs]);
  const requests: string[][] = [];
  // (it goes on to those added on the way)
  for (const id of ids) {
    const request = await models.request.getById(id);
    const docs = await database.withAncestors<BaseModel>(request, [models.request.type, models.requestGroup.type, models.workspace.type]);
    requests.push(docs.map(stamp));
    // and those their response tags may send
    (JSON.stringify(docs).match(/\breq_\w+/g) || []).forEach(other => ids.add(other));
  }
  // (made now if it wasn't there, so that rendering for the question doesn't count as a change)
  if (workspaceId && await models.workspace.getById(workspaceId)) {
    await models.environment.getOrCreateForParentId(workspaceId);
  }
  const environments = (await database.find<BaseModel>(models.environment.type)).map(stamp).sort();
  const meta = workspaceId ? await models.workspaceMeta.getByParentId(workspaceId) : null;
  return JSON.stringify([requests, environments, meta?.activeEnvironmentId ?? null, meta?.activeGlobalEnvironmentId ?? null]);
}
export const CHANGED_WHILE_ASKED = 'what would be sent changed while the user was asked, so nothing was sent: ask again';

// The error for an id that names nothing: "not found", or "<what> not found"
export const notFound = (what?: string) => fail(what ? `${what} not found` : 'not found');
