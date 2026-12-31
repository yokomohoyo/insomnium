// What the OpenAPI 3 and Swagger 2.0 importers share: example values from
// schemas, a path's parameters over its operations', and variables in a path.

import { asLiteralField, unmarked } from '../../templating/literal';
import type { LeaveOut } from './left-out';

type Doc = Record<string, any>;

export const isObject = (value: unknown): value is Doc => !!value && typeof value === 'object' && !Array.isArray(value);

// A parsed specification, changed so that nothing in it is a template: a {{ }}
// or {% %} in one is text, and the importers add variables of their own.
// (each object once: YAML's aliases can share them, or make a loop)
export const asLiteralDocument = (document: Doc) => {
  const nodes = new Set<Doc>([document]);
  for (const node of nodes) {
    for (const [key, value] of Object.entries(node)) {
      const literalKey = asLiteralField(key);
      if (literalKey !== key) {
        delete node[key];
        node[literalKey] = value;
      }
      if (typeof value === 'string') {
        node[literalKey] = asLiteralField(value);
      } else if (value && typeof value === 'object') {
        nodes.add(value);
      }
    }
  }
};

const decodePointer = (part: string) => {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    // (a % that encodes nothing)
  }
  return decoded.replace(/~1/g, '/').replace(/~0/g, '~');
};

// what each $ref was found to mean, so that it's the same object each time
const resolvedRefs = new WeakMap<object, unknown>();

// A local $ref, followed, with what's written beside it. The importers follow
// each as they come to it: with all of them resolved at once, schemas that refer
// to each other grow without end. One to a file or a URL never is.
export const resolveRef = (value: any, document?: Doc): any => {
  if (!isObject(value) || typeof value.$ref !== 'string') {
    return value;
  }
  if (!document || !value.$ref.startsWith('#/')) {
    return undefined;
  }
  if (!resolvedRefs.has(value)) {
    // (until it's known: one that leads back to itself means nothing)
    resolvedRefs.set(value, undefined);
    const { $ref, ...beside } = value;
    const target = resolveRef($ref.slice(2).split('/').reduce((node: any, part: string) => {
      const parent = resolveRef(node, document);
      const key = decodePointer(part);
      return parent && typeof parent === 'object' && Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
    }, document), document);
    resolvedRefs.set(value, isObject(target) && Object.keys(beside).length ? { ...target, ...beside } : target);
  }
  return resolvedRefs.get(value);
};

const TYPE_EXAMPLES: Record<string, () => unknown> = {
  string: () => 'string',
  string_email: () => 'user@example.com',
  'string_date-time': () => new Date().toISOString(),
  string_byte: () => 'ZXhhbXBsZQ==',
  number: () => 0,
  integer: () => 0,
  boolean: () => true,
};

// a schema can expand to far more than itself, so an example has this many
// values at most
const MAX_VALUES = 2000;

// An example as it's given, with its own $refs followed, as far as that goes
export const givenValue = (given: unknown, document?: Doc): unknown => {
  let values = 0;
  const next = (value: unknown, followed: unknown[]): unknown => {
    if (!value || typeof value !== 'object' || ++values > MAX_VALUES) {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map(item => next(item, followed));
    }
    const target = resolveRef(value, document);
    if (target !== value) {
      return target === undefined || followed.includes(target) ? value : next(target, [...followed, target]);
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, next(item, followed)]));
  };
  return next(given, []);
};

interface ExampleOptions {
  document?: Doc;
  // leave out what only a response has
  skipReadOnly?: boolean;
  // called for a $ref to what isn't in the document
  onMissing?: (ref: unknown) => void;
}

// The type a schema says or implies; of several (OpenAPI 3.1), the first
// that isn't null
export const typeOf = (schema: Doc): string | undefined => {
  const type = Array.isArray(schema.type) ? schema.type.find((each: unknown) => each !== 'null') ?? schema.type[0] : schema.type;
  return type ?? (isObject(schema.properties) ? 'object' : schema.items ? 'array' : undefined);
};

// An example of what a schema describes: the example, default or first enum
// value it gives, or else one made from its type
export const exampleOfSchema = (root: unknown, { document, skipReadOnly, onMissing }: ExampleOptions = {}): unknown => {
  let values = 0;
  const next = (unresolved: unknown, ancestors: unknown[]): unknown => {
    const schema = resolveRef(unresolved, document);
    if (!isObject(schema)) {
      // (a circular $ref, one to another file, or no schema at all)
      if (isObject(unresolved)) {
        onMissing?.(unresolved);
      }
      return isObject(unresolved) ? null : undefined;
    }
    if (skipReadOnly && schema.readOnly) {
      return undefined;
    }
    // (null and undefined as a value mean there's none, false and 0 don't)
    const given = [schema.example, Array.isArray(schema.examples) ? schema.examples[0] : undefined, schema.const, schema.default]
      .find(value => value !== undefined && value !== null);
    if (given !== undefined) {
      return givenValue(given, document);
    }
    if (Array.isArray(schema.enum) && schema.enum.length) {
      return schema.enum.find((value: unknown) => value !== null) ?? null;
    }
    if (ancestors.includes(schema)) {
      return {};
    }
    if (++values > MAX_VALUES) {
      return null;
    }
    const inside = [...ancestors, schema];

    const alternatives = [schema.oneOf, schema.anyOf].flatMap(options => {
      const option = Array.isArray(options) ? options.find((each: unknown) => resolveRef(each, document)?.type !== 'null') : undefined;
      return option ? [option] : [];
    });
    const parts = [...(Array.isArray(schema.allOf) ? schema.allOf : []), ...alternatives];
    const type = typeOf(schema);
    const own = type === 'object' || !parts.length ? ownExample(schema, type, inside) : undefined;
    if (!parts.length) {
      return own;
    }
    const examples = [...parts.map(part => next(part, inside)), own].filter(value => value !== undefined && value !== null);
    // objects together have all their properties; anything else is one of them
    return examples.length && examples.every(isObject) ? Object.assign({}, ...examples) : examples[0] ?? null;
  };

  const ownExample = (schema: Doc, type: string | undefined, inside: unknown[]): unknown => {
    if (type === 'object') {
      return Object.fromEntries(Object.entries(resolveRef(schema.properties, document) || {})
        .map(([name, property]) => [name, next(property, inside)]));
    }
    if (type === 'array') {
      const item = next(schema.items, inside);
      return schema.collectionFormat === 'csv' ? item : [item];
    }
    return (TYPE_EXAMPLES[`${type}_${schema.format}`] || TYPE_EXAMPLES[type || ''])?.() ?? null;
  };

  return next(root, []);
};

// an example as the text of a parameter or a form field
export const exampleText = (value: unknown): string =>
  value === undefined || value === null ? '' : isObject(value) ? JSON.stringify(value) : String(value);

// An object schema's properties, with those of the schemas it's made of, and
// which of them it requires: a form's fields
export const propertiesOf = (unresolved: unknown, document?: Doc, seen = new Set<unknown>()): { properties: Doc; required: string[] } => {
  const schema = resolveRef(unresolved, document);
  // (each once: a schema can be made of itself, several times over)
  if (!isObject(schema) || seen.has(schema)) {
    return { properties: {}, required: [] };
  }
  seen.add(schema);
  const parts = [
    ...(Array.isArray(schema.allOf) ? schema.allOf : []),
    ...[schema.oneOf, schema.anyOf].flatMap(options => Array.isArray(options) ? options.slice(0, 1) : []),
  ].map(part => propertiesOf(part, document, seen));
  return {
    properties: Object.assign({}, ...parts.map(part => part.properties), resolveRef(schema.properties, document) || {}),
    required: [...parts.flatMap(part => part.required), ...(Array.isArray(schema.required) ? schema.required : [])],
  };
};

// The parameters of an operation: its own, and those of its path that it
// doesn't replace
export const parametersOf = (pathItem: Doc, operation: Doc, document?: Doc): any[] => {
  const listed = (list: unknown) => (Array.isArray(list) ? list : []).map(parameter => resolveRef(parameter, document)).filter(isObject);
  const own = listed(operation.parameters);
  return [
    ...listed(pathItem.parameters).filter(shared => !own.some(parameter => parameter.name === shared.name && parameter.in === shared.in)),
    ...own,
  ];
};

// "/foo/{bar}" => "/foo/{{ _.bar }}"; a name that isn't an identifier needs
// brackets, or {{ _.user-id }} would be a subtraction
export const pathWithParamsAsVariables = (path = '') =>
  path.replace(/{([^}]+)}/g, (_match, name: string) => /^[A-Za-z_$][\w$]*$/.test(name) ? `{{ _.${name} }}` : `{{ _['${unmarked(name).replace(/['\\]/g, '\\$&')}'] }}`);

// a specification's extension, x-anything, where it lists paths or methods
export const isSpecExtension = (key: string) => key.startsWith('x-');

// Whether a $ref that means nothing here leads to another file, itself or by way
// of others, and not to what this one should have
const isElsewhere = (ref: unknown, document: Doc, seen = new Set<unknown>()): boolean => {
  if (!isObject(ref) || typeof ref.$ref !== 'string' || seen.has(ref)) {
    return false;
  }
  if (!ref.$ref.startsWith('#')) {
    return true;
  }
  seen.add(ref);
  let node: any = document;
  for (const part of ref.$ref.slice(2).split('/')) {
    const parent = resolveRef(node, document);
    if (parent === undefined) {
      break;
    }
    const key = decodePointer(part);
    node = parent && typeof parent === 'object' && Object.prototype.hasOwnProperty.call(parent, key) ? parent[key] : undefined;
  }
  return isElsewhere(node, document, seen);
};

// What a specification's requests come in without: a sign-in the importer has
// nothing for (said once, by the scheme's name), and what's in another file: a
// path, a parameter or a body
export const leaveOutOfSpec = (document: Doc, schemes: Doc, isImported: (scheme: Doc) => boolean, missingInBody: (operation: Doc) => unknown[], leaveOut: LeaveOut) => {
  const leftOut = new Set<string>();
  const schemeOf = (name: string) => Object.prototype.hasOwnProperty.call(schemes, name) ? resolveRef(schemes[name], document) : undefined;
  const isUsable = (name: string) => {
    const scheme = schemeOf(name);
    return isObject(scheme) && isImported(scheme);
  };
  // (each of the list is another way to sign in: one that's imported will do)
  const addSecurity = (security: unknown) => {
    const alternatives = (Array.isArray(security) ? security : []).filter(isObject).map(requirement => Object.keys(requirement));
    if (!alternatives.some(names => names.every(isUsable))) {
      alternatives.flat().filter(name => isObject(schemeOf(name)) && !isUsable(name)).forEach(name => leftOut.add(name));
    }
  };
  const isMissing = (value: unknown) => isObject(value) && resolveRef(value, document) === undefined;
  // (once for each reason)
  const leaveOutMissing = (what: string, name: unknown, refs: unknown[], elsewhere = "It's in another file") =>
    new Set(refs.map(ref => isElsewhere(ref, document) ? elsewhere : "The file doesn't have it")).forEach(why => leaveOut(what, name, why));
  const leaveOutParameters = (parameters: unknown, name: unknown) =>
    leaveOutMissing('Parameter', name, Array.isArray(parameters) ? parameters.filter(isMissing) : []);
  for (const [path, pathItem] of Object.entries(isObject(document.paths) ? document.paths : {})) {
    if (isSpecExtension(path)) {
      continue;
    }
    const resolved = resolveRef(pathItem, document);
    if (resolved === undefined && isObject(pathItem)) {
      leaveOutMissing('Path', path, [pathItem], "It's in another file: put it in this one, and import it again");
      continue;
    }
    leaveOutParameters(resolved?.parameters, path);
    for (const [method, operation] of Object.entries(isObject(resolved) ? resolved : {})) {
      if (!isObject(operation) || isSpecExtension(method)) {
        continue;
      }
      addSecurity(operation.security ?? document.security);
      const name = operation.summary || operation.operationId || path;
      leaveOutParameters(operation.parameters, name);
      leaveOutMissing('Request body', name, isMissing(operation.requestBody)
        ? [operation.requestBody]
        : missingInBody({ ...operation, parameters: parametersOf(resolved, operation, document) }));
    }
  }
  leftOut.forEach(name => leaveOut('Auth', name, 'The requests come in without it: set it on them'));
};
