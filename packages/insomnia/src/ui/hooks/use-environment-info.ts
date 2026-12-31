import { useEffect, useState } from 'react';

import { saveSecretValues, secretValuesOf } from '../../common/environment-secrets';
import { createQueue } from '../../common/one-at-a-time';
import * as models from '../../models';
import type { RequestGroup } from '../../models/request-group';
import type { EnvironmentInfo } from '../components/editors/environment-variables';

// The saves of one environment (or folder), and the reads its editor starts
// from, run in turn. A dialog saves as it closes: opened again at once, it
// showed the variables from before, and the next edit put those back.
const inTurn = createQueue();

// An environment's variables and secret values as they're stored, for its
// editor, which starts from them: null until they're read
export function useEnvironmentInfo(environmentId: string | undefined) {
  const [read, setRead] = useState<{ id: string; info: EnvironmentInfo } | null>(null);
  useEffect(() => {
    let mounted = true;
    if (environmentId) {
      inTurn(environmentId, async () => {
        const environment = await models.environment.getById(environmentId);
        const secrets = await secretValuesOf(environmentId);
        if (mounted && environment) {
          const { data, dataPropertyOrder, secretKeys } = environment;
          setRead({ id: environmentId, info: { object: data, propertyOrder: dataPropertyOrder, secretKeys, secrets } });
        }
      });
    }
    return () => {
      mounted = false;
      // (shown again later, it's read again)
      setRead(null);
    };
  }, [environmentId]);
  return read && read.id === environmentId ? read.info : null;
}

// Saves what the editor gave, in the environment as it's stored now, with its
// secret values apart. secretKeys is only written once there are, or were,
// some, so an environment without any isn't changed for Git Sync.
export const saveEnvironmentInfo = (environmentId: string, info: EnvironmentInfo) => inTurn(environmentId, async () => {
  const environment = await models.environment.getById(environmentId);
  if (!environment) {
    return;
  }
  const secretKeys = info.secretKeys || [];
  const hasSecrets = secretKeys.length > 0 || Array.isArray(environment.secretKeys);
  if (hasSecrets) {
    await saveSecretValues(environmentId, info.secrets || {});
  }
  await models.environment.update(environment, {
    data: info.object,
    dataPropertyOrder: info.propertyOrder,
    ...(hasSecrets ? { secretKeys } : {}),
  });
});

// The same for a folder's overrides, which have no secrets
export const readFolder = (folderId: string) => inTurn(folderId, () => models.requestGroup.getById(folderId));

export const saveFolderInfo = (folder: RequestGroup, info: EnvironmentInfo) => inTurn(folder._id, async () => {
  // the folder as it's stored now: the rest of it may have changed since
  const current = await models.requestGroup.getById(folder._id);
  if (current) {
    await models.requestGroup.update(current, {
      environment: info.object,
      environmentPropertyOrder: info.propertyOrder,
    });
  }
});
