import { asLiteralField, withoutTags } from '../../templating/literal';
import type { ImportRequest } from './entities';

export const setDefaults = (obj: ImportRequest | null) => {
  if (!obj || !obj._type) {
    return obj;
  }

  switch (obj._type) {
    case 'request': {
      const merged: any = {
        parentId: '__WORKSPACE_ID__',
        name: 'Imported',
        url: '',
        body: '',
        parameters: [],
        headers: [],
        authentication: [],
        ...obj,
        method: (obj.method || 'GET').toUpperCase(),
      };
      // Multi-auth: importers may still emit legacy single-object auth.
      // Wrap as a 1-element array; treat empty/all-undefined as [].
      const auth = merged.authentication;
      if (auth && !Array.isArray(auth)) {
        const hasMeaningfulFields = Object.values(auth).some(v => v !== undefined && v !== null);
        merged.authentication = hasMeaningfulFields ? [auth] : [];
      }
      return merged;
    }

    case 'request_group':
      return {
        parentId: '__WORKSPACE_ID__',
        name: 'Imported',
        environment: {},
        ...obj,
      };

    case 'environment':
      return {
        parentId: '__BASE_ENVIRONMENT_ID__',
        name: 'Imported Environment',
        data: {},
        ...obj,
      };

    default:
      return obj;
  }
};

// Every string in a value, all the way down, but under the key left out
export function mapStrings<T>(value: T, map: (text: string) => string, skip?: string): T {
  if (typeof value === 'string') {
    return map(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => mapStrings(item, map, skip)) as T;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === skip ? item : mapStrings(item, map, skip)])) as T;
  }
  return value;
}

const tagsAsText = <T>(value: T): T => mapStrings(value, text => text.replace(/\{%/g, opening => asLiteralField(opening)));

// {% %} is only text in other apps' formats, so it mustn't run here: a file
// someone else wrote could put one of this computer's in a request. Their
// {{ variables }} are left as they are. An importer adds tags of its own after.
export const withTagsAsText = (resources: ImportRequest[]): ImportRequest[] => resources.map(resource => {
  // (an example is only rendered in its body)
  if ((resource._type as string) === 'response_example') {
    return { ...resource, body: tagsAsText(resource.body) };
  }
  return Object.fromEntries(Object.entries(resource).map(([key, value]) => {
    switch (key) {
      // code, not templates
      case 'preRequestScript':
      case 'afterResponseScript':
        return [key, value];
      // variables can be put together, so no part of a tag is one either
      case 'environment':
      case 'variable':
      case 'data':
        return [key, withoutTags(value)];
      default:
        return [key, tagsAsText(value)];
    }
  }));
});

export const unthrowableParseJson = (rawData: string) => {
  try {
    return JSON.parse(rawData);
  } catch (err) {
    return null;
  }
};
