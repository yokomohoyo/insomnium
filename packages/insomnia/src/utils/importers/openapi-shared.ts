// What the OpenAPI 3 and Swagger 2.0 importers share: example values from
// schemas, a path's parameters over its operations', and variables in a path.

type Doc = Record<string, any>;

export const isObject = (value: unknown): value is Doc => !!value && typeof value === 'object' && !Array.isArray(value);

// A local $ref, followed. A document that passes validation comes with its
// $refs resolved, except circular ones; one that doesn't keeps them all.
export const resolveRef = (value: any, document?: Doc, depth = 0): any => {
  if (!isObject(value) || typeof value.$ref !== 'string') {
    return value;
  }
  if (!document || !value.$ref.startsWith('#/') || depth > 8) {
    return undefined;
  }
  const target = value.$ref.slice(2).split('/').reduce<any>((node, part) => {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    return isObject(node) && Object.prototype.hasOwnProperty.call(node, key) ? node[key] : undefined;
  }, document);
  return resolveRef(target, document, depth + 1);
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

interface ExampleOptions {
  document?: Doc;
  // leave out what only a response has
  skipReadOnly?: boolean;
}

// The type a schema says or implies; of several (OpenAPI 3.1), the first
// that isn't null
export const typeOf = (schema: Doc): string | undefined => {
  const type = Array.isArray(schema.type) ? schema.type.find((each: unknown) => each !== 'null') ?? schema.type[0] : schema.type;
  return type ?? (isObject(schema.properties) ? 'object' : schema.items ? 'array' : undefined);
};

// An example of what a schema describes: the example, default or first enum
// value it gives, or else one made from its type
export const exampleOfSchema = (root: unknown, { document, skipReadOnly }: ExampleOptions = {}): unknown => {
  let values = 0;
  const next = (unresolved: unknown, ancestors: unknown[]): unknown => {
    const schema = resolveRef(unresolved, document);
    if (!isObject(schema)) {
      // (a circular $ref, or no schema at all)
      return isObject(unresolved) ? null : undefined;
    }
    if (skipReadOnly && schema.readOnly) {
      return undefined;
    }
    // (null and undefined as a value mean there's none, false and 0 don't)
    const given = [schema.example, Array.isArray(schema.examples) ? schema.examples[0] : undefined, schema.const, schema.default]
      .find(value => value !== undefined && value !== null);
    if (given !== undefined) {
      return given;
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
      return Object.fromEntries(Object.entries(isObject(schema.properties) ? schema.properties : {})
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
    properties: Object.assign({}, ...parts.map(part => part.properties), isObject(schema.properties) ? schema.properties : {}),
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
  path.replace(/{([^}]+)}/g, (_match, name: string) => /^[A-Za-z_$][\w$]*$/.test(name) ? `{{ _.${name} }}` : `{{ _['${name.replace(/['\\]/g, '\\$&')}'] }}`);

// a specification's extension, x-anything, where it lists paths or methods
export const isSpecExtension = (key: string) => key.startsWith('x-');
