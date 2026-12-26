import Ajv from 'ajv';
import YAML from 'yaml';

// JSON Schema checks on a response: against a schema given with the
// assertion, or the response schema of the matching operation in the
// workspace's API spec.
//
// A schema can come with an imported or synced collection, so its own regular
// expressions (pattern, patternProperties) are left out: a crafted pattern
// could hang the app, which is why assertions have no regex operator either.
// Formats aren't checked.

type Json = unknown;

// The schema without regular expressions, and with what OpenAPI 3.0 and older
// JSON Schema drafts write another way as Ajv knows it: nullable, a boolean
// exclusiveMinimum or exclusiveMaximum, and a schema's id
const SCHEMAS_BY_NAME = new Set(['properties', 'definitions', '$defs']);

const prepared = (schema: Json): Json => {
  if (Array.isArray(schema)) {
    return schema.map(prepared);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  const result: Record<string, Json> = {};
  const source = schema as Record<string, Json>;
  for (const [key, value] of Object.entries(source)) {
    if (key === 'pattern' && typeof value === 'string') {
      continue;
    }
    if (key === 'patternProperties') {
      // what the patterns allowed is then allowed to any name
      if (source.additionalProperties === false) {
        result.additionalProperties = true;
      }
      continue;
    }
    if (key === 'additionalProperties' && value === false && 'patternProperties' in source) {
      continue;
    }
    // schemas by name, whatever the names: a field can be called id or const
    if (SCHEMAS_BY_NAME.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, prepared(item as Json)]));
      continue;
    }
    // values, not schemas
    if ((key === 'enum' && Array.isArray(value)) || key === 'const') {
      result[key] = value;
      continue;
    }
    if ((key === 'nullable' && typeof value === 'boolean') || (key === 'id' && typeof value === 'string')) {
      continue;
    }
    if ((key === 'exclusiveMinimum' || key === 'exclusiveMaximum') && typeof value === 'boolean') {
      const limit = source[key === 'exclusiveMinimum' ? 'minimum' : 'maximum'];
      if (value && typeof limit === 'number') {
        result[key] = limit;
      }
      continue;
    }
    result[key] = prepared(value);
  }
  if (source.nullable === true) {
    if (typeof result.type === 'string') {
      result.type = [result.type, 'null'];
    } else if (result.type === undefined) {
      // with no type of its own (a $ref, an allOf): null, or what it says
      return { anyOf: [{ type: 'null' }, result] };
    }
  }
  return result;
};

const newAjv = () => new Ajv({ strict: false, allErrors: true, validateFormats: false, validateSchema: false });

// The ways the data doesn't match: none when it does
export const schemaErrors = (schema: Json, data: Json): string[] => {
  const validate = newAjv().compile(prepared(schema) as object);
  return validate(data) ? [] : describe(validate.errors);
};

const describe = (errors: Ajv['errors']) => (errors || []).map(({ instancePath, message }) => `${instancePath || 'the value'} ${message || 'is not valid'}`);

const pointer = (...parts: string[]) => `#/${parts.map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/')}`;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// the base path of each of the spec's servers (OpenAPI 3) or its basePath (Swagger 2)
const basePaths = (spec: Record<string, any>): string[] => {
  if (spec.swagger) {
    return [typeof spec.basePath === 'string' ? spec.basePath.replace(/\/$/, '') : ''];
  }
  const servers: { url?: string; variables?: Record<string, { default?: string }> }[] = Array.isArray(spec.servers) && spec.servers.length ? spec.servers : [{ url: '/' }];
  return servers.map(({ url = '/', variables = {} }) => {
    const filled = url.replace(/{([^}]+)}/g, (_match, name) => variables[name]?.default ?? '');
    try {
      return new URL(filled, 'http://localhost').pathname.replace(/\/$/, '');
    } catch {
      return '';
    }
  });
};

// What's in the spec at a path of keys, following a $ref to elsewhere in it,
// and the keys it's really at
const follow = (spec: Record<string, any>, keys: string[], depth = 0): { value: any; keys: string[] } => {
  const value = keys.reduce<any>((node, key) => node && typeof node === 'object' && Object.prototype.hasOwnProperty.call(node, key) ? node[key] : undefined, spec);
  if (typeof value?.$ref !== 'string' || !value.$ref.startsWith('#/') || depth > 8) {
    return { value, keys };
  }
  let ref = value.$ref.slice(2);
  try {
    ref = decodeURIComponent(ref);
  } catch {
    // as it is
  }
  return follow(spec, ref.split('/').map((part: string) => part.replace(/~1/g, '/').replace(/~0/g, '~')), depth + 1);
};

// stands for a slash inside a path's value (%2F), which doesn't end the segment
const INNER_SLASH = '\uE000';

interface SpecOperation {
  // e.g. GET /pets/{id} 200
  label: string;
  // a JSON pointer to the response's schema in the spec
  schemaPointer: string;
}

// The operation a request was for, and the schema the spec gives its
// response: by method, path (under one of the servers) and status code
export const findSpecOperation = (specText: string, method: string, url: string, statusCode: number): SpecOperation | { error: string } => {
  let spec: Record<string, any>;
  try {
    spec = YAML.parse(specText);
  } catch {
    return { error: "the workspace's API spec can't be read" };
  }
  if (!spec || typeof spec !== 'object' || !spec.paths) {
    return { error: 'the workspace has no API spec with paths' };
  }
  let pathname: string;
  try {
    pathname = new URL(url).pathname.split('/').map(segment => decodeURIComponent(segment).replace(/\//g, INNER_SLASH)).join('/');
  } catch {
    return { error: `can't read the URL ${url}` };
  }
  const lowerMethod = method.toLowerCase();
  // templates with fewer parameters first, so /pets/mine wins over /pets/{id}
  const templates = Object.keys(spec.paths).sort((a, b) => (a.match(/{/g) || []).length - (b.match(/{/g) || []).length);
  for (const base of basePaths(spec)) {
    if (!pathname.startsWith(base)) {
      continue;
    }
    const path = pathname.slice(base.length) || '/';
    for (const template of templates) {
      const matches = new RegExp(`^${escapeRegExp(template).replace(/\\{[^}]*\\}/g, '[^/]+')}/?$`).test(path);
      if (!matches) {
        continue;
      }
      // the path's own operation, or that of the path item it refers to
      const own = ['paths', template];
      const operationKeys = [...(spec.paths[template]?.[lowerMethod] ? own : follow(spec, own).keys), lowerMethod];
      const operation = follow(spec, operationKeys).value;
      if (!operation) {
        continue;
      }
      const label = `${method.toUpperCase()} ${template} ${statusCode}`;
      const responses = operation.responses || {};
      const code = [String(statusCode), `${String(statusCode)[0]}XX`, `${String(statusCode)[0]}xx`, 'default'].find(key => key in responses);
      if (!code) {
        return { error: `the spec has no ${statusCode} response for ${method.toUpperCase()} ${template}` };
      }
      const { value: response, keys } = follow(spec, [...operationKeys, 'responses', code]);
      if (spec.swagger) {
        return response?.schema ? { label, schemaPointer: pointer(...keys, 'schema') } : { error: `the spec gives no schema for ${label}` };
      }
      const content = response?.content || {};
      const mediaType = Object.keys(content).find(type => /json/i.test(type));
      if (!mediaType || !content[mediaType].schema) {
        return { error: `the spec gives no JSON schema for ${label}` };
      }
      return { label, schemaPointer: pointer(...keys, 'content', mediaType, 'schema') };
    }
  }
  return { error: `the spec has no operation for ${method.toUpperCase()} ${pathname.replaceAll(INNER_SLASH, '%2F')}` };
};

// The ways the data doesn't match the schema the spec points at, whose
// references ($ref) are resolved in the spec
export const specSchemaErrors = (specText: string, schemaPointer: string, data: Json): string[] => {
  const ajv = newAjv();
  ajv.addSchema(prepared(YAML.parse(specText)) as object, 'spec');
  const validate = ajv.compile({ $ref: `spec${schemaPointer}` });
  return validate(data) ? [] : describe(validate.errors);
};
