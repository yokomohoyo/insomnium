// A {% response %} tag names its request by id, so an import, which gives
// every resource a new id, points the tags in its strings at the new ones, as
// it does a flow's requests, and so does a copy of a collection or a folder.
// Only quoted ids inside {% %} tags change.
export const remapTemplateIds = <T>(value: T, ids: Map<string, string>): T => {
  if (typeof value === 'string') {
    return value.replace(/{%[\s\S]*?%}/g, tag => tag.replace(/(['"])([a-z]+_[\w-]+)\1/g, (quoted, quote, id) => (ids.has(id) ? `${quote}${ids.get(id)}${quote}` : quoted))) as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => remapTemplateIds(item, ids)) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remapTemplateIds(item, ids)])) as T;
  }
  return value;
};
