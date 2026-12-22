import { JSONPath } from 'jsonpath-plus';

import { parseJson } from './precise-json';

// What a path finds in JSON text. A number past what a double holds is found
// as its own text (precise-json.ts), not rounded
export const findInJson = (path: string, text: string): unknown[] => {
  const found: { value: unknown; pointer: string }[] = JSONPath({ path, json: JSON.parse(text), wrap: true, resultType: 'all' }) || [];
  // most have no number that long
  if (!/[\d.]{16}|\de\+?\d{3}/i.test(text)) {
    return found.map(({ value }) => value);
  }
  const precise = parseJson(text);
  return found.map(({ value, pointer }) => typeof value === 'number' || (value && typeof value === 'object')
    ? pointer.split('/').slice(1).reduce<any>((at, key) => at?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], precise) ?? value
    : value);
};
