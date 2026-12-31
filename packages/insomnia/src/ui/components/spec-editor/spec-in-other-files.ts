import { t } from '../../../common/i18n';

// a part of a document that another file has
interface PartElsewhere {
  // where in the document, as a JSON pointer
  at: string;
  ref: string;
}

// what a part of the document is, for what stands in for it
type Kind =
  | 'path'
  | 'callback'
  | 'parameter'
  | 'response'
  | 'header'
  | 'example'
  | 'requestBody'
  | 'schema'
  | 'other';

// keys whose value holds parts of a kind by name, where a name can be anything ($ref too)
const NAMED = new Map<string, Kind>(Object.entries({
  paths: 'path',
  webhooks: 'path',
  pathItems: 'path',
  callbacks: 'callback',
  parameters: 'parameter',
  responses: 'response',
  headers: 'header',
  examples: 'example',
  requestBodies: 'requestBody',
  schemas: 'schema',
  definitions: 'schema',
  $defs: 'schema',
  properties: 'schema',
  patternProperties: 'schema',
  dependentSchemas: 'schema',
  content: 'other',
  mediaTypes: 'other',
  encoding: 'other',
  links: 'other',
  variables: 'other',
  securitySchemes: 'other',
  securityDefinitions: 'other',
}));

const SCHEMA_KEYS = new Set(['schema', 'itemSchema']);

// keys whose value is the author's own data, in which $ref is a name like any other
const DATA = new Set(['example', 'default', 'enum', 'const', 'mapping', 'scopes']);

const isObject = (value: unknown): value is Record<string, unknown> => Object.prototype.toString.call(value) === '[object Object]';
const isElsewhere = (ref: unknown): ref is string => typeof ref === 'string' && ref !== '' && !ref.startsWith('#');
const pointer = (path: string[]) => `#/${path.map(key => key.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;

function standIn(kind: Kind, ref: string, rest: Record<string, unknown>): Record<string, unknown> {
  const note = t('In another file, not loaded: {file}', { file: ref });
  const description = typeof rest.description === 'string' ? `${rest.description}\n\n${note}` : note;
  const name = ref.split(/[/#]/).filter(Boolean).pop() || ref;
  switch (kind) {
    case 'parameter':
      // in no part of a request, so Try it out leaves it out
      return { name, in: t('another file'), ...rest, description };
    case 'example':
      return { summary: name, ...rest, value: note };
    case 'requestBody':
      return { content: {}, ...rest, description };
    case 'schema':
      return { title: name, ...rest, description };
    default:
      return { ...rest, description };
  }
}

/**
 * A copy of an OpenAPI or Swagger document in which each part that's in
 * another file says so in its place, and a list of those parts. Swagger UI
 * would load them, and showing a document mustn't load anything.
 */
export function withoutOtherFiles(contents: Record<string, any>) {
  const elsewhere: PartElsewhere[] = [];
  // YAML aliases are one object in many places: copied once for each kind, and cut where one holds itself
  const copies = new Map<object, Map<string, unknown>>();

  const copy = (node: unknown, kind: Kind, named: boolean, path: string[]): unknown => {
    if (!Array.isArray(node) && !isObject(node)) {
      return node;
    }
    const as = `${kind} ${named}`;
    const made = copies.get(node) || new Map<string, unknown>();
    copies.set(node, made);
    if (made.has(as)) {
      return made.get(as);
    }
    made.set(as, Array.isArray(node) ? [] : {});
    const result = Array.isArray(node)
      ? node.map((item, index) => copy(item, kind, false, [...path, String(index)]))
      : copyObject(node, kind, named, path);
    made.set(as, result);
    return result;
  };

  const copyObject = (node: Record<string, unknown>, kind: Kind, named: boolean, path: string[]) => {
    const ref = isElsewhere(node.$ref) ? node.$ref : undefined;
    const entries: [string, unknown][] = [];
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && ref !== undefined) {
        elsewhere.push({ at: pointer(path), ref });
        continue;
      }
      if (kind === 'example' && !named && key === 'externalValue' && ref === undefined) {
        // an example in a file of its own
        if (typeof value === 'string' && node.value === undefined) {
          elsewhere.push({ at: pointer(path), ref: value });
          entries.push(['value', t('In another file, not loaded: {file}', { file: value })]);
        }
        continue;
      }
      if (key === 'openIdConnectUrl' && node.type === 'openIdConnect' && typeof value === 'string') {
        // Authorize can't offer its flows without the configuration at that URL
        elsewhere.push({ at: pointer(path), ref: value });
      }
      entries.push([key, child(key, value, kind, named, [...path, key])]);
    }
    // fromEntries, as a key may be __proto__
    const rest = Object.fromEntries(entries);
    // a list by name (a callback is one) keeps what else it has: a stand-in would be one more of them
    return ref === undefined || named || kind === 'callback' ? rest : standIn(kind, ref, rest);
  };

  const child = (key: string, value: unknown, kind: Kind, named: boolean, path: string[]) => {
    if (named) {
      return copy(value, kind, false, path);
    }
    // a callback is paths by the expression that gives their URL
    if (kind === 'callback') {
      return copy(value, 'path', false, path);
    }
    if (DATA.has(key) || (kind === 'example' && key === 'value') || (key === 'examples' && (kind === 'schema' || kind === 'response'))) {
      return value;
    }
    const byName = NAMED.get(key);
    if (byName) {
      return copy(value, byName, !Array.isArray(value), path);
    }
    if (key === 'requestBody') {
      return copy(value, 'requestBody', false, path);
    }
    return copy(value, kind === 'schema' || SCHEMA_KEYS.has(key) ? 'schema' : 'other', false, path);
  };

  return { spec: copy(contents, 'other', false, []) as Record<string, any>, elsewhere };
}
