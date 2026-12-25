import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';

import { globalBeforeEach } from '../../../__jest__/before-each';
import { database } from '../../../common/database';
import * as models from '../../../models';
import type { Request } from '../../../models/request';
import { asOwnEdit } from '../../own-edits';
import { useOutsideChanges } from '../use-outside-changes';

const settled = () => act(async () => {
  await new Promise(resolve => setTimeout(resolve, 20));
});

describe('useOutsideChanges()', () => {
  beforeEach(globalBeforeEach);

  const open = async () => {
    const request = await models.request.create({ _id: 'req_1', parentId: 'wrk_1', url: '/first', name: 'One' });
    const hook = renderHook(({ doc }) => useOutsideChanges(doc), { initialProps: { doc: request } });
    const load = async () => {
      await settled();
      hook.rerender({ doc: await models.request.getById('req_1') as Request });
      await settled();
    };
    return { request, load, key: (field: string) => hook.result.current(field), hook };
  };

  it('has an editor start again for a change from elsewhere, once the loader has it', async () => {
    const { request, load, key } = await open();
    const [url, body] = [key('url'), key('body')];

    await models.request.update(request, { url: '/outside' });
    await settled();
    // (its text would still be the old one)
    expect(key('url')).toBe(url);

    await load();
    expect(key('url')).not.toBe(url);
    expect(key('body')).toBe(body);
  });

  it("leaves an editor alone for this window's own edits, and for the rest of a send", async () => {
    const { request, load, key } = await open();
    const url = key('url');

    await asOwnEdit('req_1', () => models.request.update(request, { url: '/typed' }));
    await models.environment.create({ parentId: 'wrk_1', data: { a: 1 } });
    await models.response.create({ parentId: 'req_1' });
    await load();
    expect(key('url')).toBe(url);
  });

  it('starts again for a pull', async () => {
    const { request, load, key } = await open();
    const url = key('url');
    await database.update({ ...request, url: '/pulled', modified: Date.now() + 1 }, true);
    await load();
    expect(key('url')).not.toBe(url);
  });

  it('listens for one request at a time, and not once it has gone', async () => {
    const added = jest.spyOn(database, 'onChange');
    const removed = jest.spyOn(database, 'offChange');
    const { hook, request } = await open();
    for (const _id of ['req_2', 'req_3']) {
      hook.rerender({ doc: { ...request, _id } });
    }
    expect(added).toHaveBeenCalledTimes(3);
    expect(removed).toHaveBeenCalledTimes(2);

    hook.unmount();
    expect(removed.mock.calls.map(([listener]) => listener)).toEqual(added.mock.calls.map(([listener]) => listener));
  });
});
