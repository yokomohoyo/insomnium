import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import { database as db } from '../../common/database';
import { compressObject, decompressObject } from '../../common/misc';
import * as models from '../index';

describe('request versions', () => {
  beforeEach(globalBeforeEach);

  const send = async (requestId: string, url: string) => {
    await models.request.update((await models.request.getById(requestId))!, { url });
    return models.response.create({ parentId: requestId, statusCode: 200 }, 3);
  };

  it('keeps only the versions the kept responses refer to', async () => {
    const workspace = await models.workspace.create();
    const request = await models.request.create({ parentId: workspace._id, url: 'https://example.com/0' });

    for (let i = 1; i <= 10; i++) {
      await send(request._id, `https://example.com/${i}`);
    }

    const responses = await models.response.findByParentId(request._id);
    const versions = await models.requestVersion.findByParentId(request._id);
    // the last 3 and the new one, of 10
    expect(responses).toHaveLength(4);
    expect(versions.map(({ _id }) => _id).sort()).toEqual(responses.map(({ requestVersionId }) => requestVersionId).sort());
  });

  it('can still restore the request a kept response was sent with', async () => {
    const workspace = await models.workspace.create();
    const request = await models.request.create({ parentId: workspace._id, url: 'https://example.com/0' });
    const sent = [];
    for (let i = 1; i <= 5; i++) {
      sent.push(await send(request._id, `https://example.com/${i}`));
    }
    await models.request.update((await models.request.getById(request._id))!, { url: 'https://example.com/edited' });

    // the oldest response still kept
    await models.requestVersion.restore(sent[2].requestVersionId!);

    expect((await models.request.getById(request._id))!.url).toBe('https://example.com/3');
  });

  it("leaves another request's versions alone", async () => {
    const workspace = await models.workspace.create();
    const one = await models.request.create({ parentId: workspace._id });
    const other = await models.request.create({ parentId: workspace._id });
    await send(other._id, 'https://example.com/other');

    for (let i = 1; i <= 5; i++) {
      await send(one._id, `https://example.com/${i}`);
    }

    expect(await models.requestVersion.findByParentId(other._id)).toHaveLength(1);
  });

  it("keeps the versions of a WebSocket request's kept responses", async () => {
    const workspace = await models.workspace.create();
    const request = await models.webSocketRequest.create({ parentId: workspace._id, url: 'ws://example.com/0' });
    for (let i = 1; i <= 5; i++) {
      await models.webSocketRequest.update((await models.webSocketRequest.getById(request._id))!, { url: `ws://example.com/${i}` });
      await models.webSocketResponse.create({ parentId: request._id }, 2);
    }

    const responses = await models.webSocketResponse.findByParentId(request._id);
    const versions = await models.requestVersion.findByParentId(request._id);
    // the last 2 and the new one, of 5
    expect(responses).toHaveLength(3);
    expect(versions.map(({ _id }) => _id).sort()).toEqual(responses.map(({ requestVersionId }) => requestVersionId).sort());
  });
});

describe('fields a request gains or loses', () => {
  beforeEach(globalBeforeEach);

  const send = async (requestId: string, patch: object = {}) => {
    await models.request.update((await models.request.getById(requestId))!, patch);
    return (await models.response.create({ parentId: requestId, statusCode: 200 }, 10)).requestVersionId!;
  };

  it('makes a version when a script, assertions or a timeout are added, and only then', async () => {
    const { _id } = await models.request.create({ parentId: (await models.workspace.create())._id });
    const first = await send(_id);
    expect(await send(_id)).toBe(first);
    const second = await send(_id, { preRequestScript: 'x()' });
    expect(second).not.toBe(first);
    expect(await send(_id, { settingTimeout: 5 })).not.toBe(second);

    await models.requestVersion.restore(second);
    expect(await models.request.getById(_id)).toMatchObject({ preRequestScript: 'x()' });
    expect((await models.request.getById(_id))!.settingTimeout).toBeUndefined();
    await models.requestVersion.restore(first);
    expect((await models.request.getById(_id))!.preRequestScript).toBeUndefined();
  });

  it("keeps the script when the version is from before they were compared, and what isn't part of a send", async () => {
    const { _id } = await models.request.create({ parentId: (await models.workspace.create())._id, url: 'https://old' });
    const old = await db.docCreate<any>(models.requestVersion.type, { parentId: _id, compressedRequest: compressObject(await models.request.getById(_id)) });
    await models.request.update((await models.request.getById(_id))!, { url: 'https://new', preRequestScript: 'x()', securityRestricted: true, specRequestId: 'op' });
    await models.requestVersion.restore(old._id);
    expect(await models.request.getById(_id)).toMatchObject({ url: 'https://old', preRequestScript: 'x()', securityRestricted: true, specRequestId: 'op' });
  });

  it('has nothing to do with who may make the request', async () => {
    const { _id } = await models.request.create({ parentId: (await models.workspace.create())._id, url: 'https://old' });
    // a version from before there was `access`
    const old = await models.requestVersion.create((await models.request.getById(_id))!);
    expect(decompressObject(old.compressedRequest)).not.toHaveProperty('access');
    expect(await models.requestVersion.hasUnsentEdits((await models.request.getById(_id))!)).toBe(false);
    expect((await models.requestVersion.create((await models.request.getById(_id))!))._id).toBe(old._id);

    const marked = await models.request.update((await models.request.getById(_id))!, { access: { Admin: 'allowed' } });
    expect(await models.requestVersion.hasUnsentEdits(marked)).toBe(false);
    expect((await models.requestVersion.create(marked))._id).toBe(old._id);
    await models.request.update(marked, { url: 'https://new' });
    await models.requestVersion.restore(old._id);
    expect(await models.request.getById(_id)).toMatchObject({ url: 'https://old', access: { Admin: 'allowed' } });
  });
});
