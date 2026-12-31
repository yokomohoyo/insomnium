import { quoteVariableNames, translateDynamicVariables } from '../../../templating/faker-functions';
import { type Converter, GLOBAL_ENVIRONMENT_IMPORT_ID, type ImportRequest } from '../entities';
import { reporter } from '../left-out';
import { withTagsAsText } from '../utils';

export const id = 'postman-environment';
export const name = 'Postman Environment';
export const description = 'Importer for Postman environments and globals';

interface EnvVar {
  enabled: boolean;
  key: string;
  value: string;
}

interface Environment {
  name: string;
  values: EnvVar[];
  _postman_variable_scope: 'environment' | 'globals' | string;
}

type Data = {
  [key in EnvVar['key']]: EnvVar['value'];
};

export const convert: Converter<Data> = (rawData, report) => {
  const leaveOut = reporter(report);
  try {
    const { _postman_variable_scope, name, values } = JSON.parse(
      rawData,
    ) as Environment;

    if (_postman_variable_scope !== 'environment' && _postman_variable_scope !== 'globals') {
      return null;
    }
    // globals join the project's global environment (common/global-environments.ts)
    const globals = _postman_variable_scope === 'globals';

    return quoteVariableNames(translateDynamicVariables(withTagsAsText([
      {
        _id: '__ENV_1__',
        _type: 'environment',
        ...(globals ? { parentId: GLOBAL_ENVIRONMENT_IMPORT_ID } : {}),
        name: name || (globals ? 'Postman Globals' : 'Postman Environment'),
        data: values.reduce((accumulator, { enabled, key, value }) => {
          if (!enabled) {
            leaveOut('Variable', key, 'It was turned off in Postman');
            return accumulator;
          }
          return {
            ...accumulator,
            [key]: value,
          };
        }, {}),
      },
    ]))) as ImportRequest<Data>[];
  } catch (error) {
    // Nothing
  }

  return null;
};
