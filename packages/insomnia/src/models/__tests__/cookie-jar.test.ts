import { beforeEach, describe, expect, it } from '@jest/globals';
import YAML from 'yaml';

import { globalBeforeEach } from '../../__jest__/before-each';
import { _fixDBShape, _pruneRemovedBySync, database as db } from '../../common/database';
import { exportWorkspacesData } from '../../common/export-data';
import { listTestUsers, testUserIdentity, testUserOf } from '../../common/test-users';
import { storeResponseCookies } from '../../network/set-cookie-util';
import type { Cookie } from '../cookie-jar';
import type { Environment } from '../environment';
import * as models from '../index';
import type { Workspace } from '../workspace';

const cookie = (value: string) => ({ id: value, key: 'sid', value, domain: 'a.test', path: '/', secure: false, httpOnly: false, expires: null }) as Cookie;

describe('test users and their cookie jars', () => {
  let workspace: Workspace;
  let base: Environment;
  let user: Environment;
  let plain: Environment;

  beforeEach(async () => {
    await globalBeforeEach();
    await models.project.all();
    workspace = await models.workspace.create({ name: 'Shop' });
    base = await models.environment.getOrCreateForParentId(workspace._id);
    user = await models.environment.create({ parentId: base._id, name: 'Ana', testUser: { role: 'Admin' } });
    plain = await models.environment.create({ parentId: base._id, name: 'Staging' });
  });

  const jarFor = (environmentId?: string | null) => models.cookieJar.getForSending(workspace._id, environmentId);
  const fill = async (environmentId: string | null, value: string) => models.cookieJar.update(await jarFor(environmentId), { cookies: [cookie(value)] });
  const jars = async () => (await db.all<any>(models.cookieJar.type)).map(({ _id }) => _id).sort();

  it("is the collection's for every environment that isn't a test user", async () => {
    for (const id of [undefined, null, '', base._id, plain._id, 'env_deleted']) {
      expect((await jarFor(id))._id).toBe(`jar_${workspace._id}`);
    }
    expect(await jars()).toEqual([`jar_${workspace._id}`]);
  });

  it("is a test user's own, one of it", async () => {
    const [first, second] = await Promise.all([jarFor(user._id), jarFor(user._id)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ _id: `jar_${user._id}`, parentId: user._id });
    expect(await jars()).toEqual([`jar_${user._id}`]);
  });

  it("is not that of another collection's user, nor of a base environment a file marks", async () => {
    const other = await models.workspace.create({ name: 'Other' });
    expect((await models.cookieJar.getForSending(other._id, user._id))._id).toBe(`jar_${other._id}`);
    await models.environment.update(base, { testUser: { role: 'Admin' } });
    expect((await jarFor(base._id))._id).toBe(`jar_${workspace._id}`);
  });

  it.each([true, 'Admin', [], {}, { role: 5 }, { role: ' ' }, null])('takes %j as no mark', async mark => {
    const odd = await models.environment.create({ parentId: base._id, name: 'Odd', testUser: mark as any });
    expect(testUserOf(odd)).toBeNull();
    expect((await jarFor(odd._id))._id).toBe(`jar_${workspace._id}`);
    expect((await listTestUsers(workspace._id)).map(({ _id }) => _id)).toEqual([user._id]);
  });

  it('reads a mark without what is malformed in it', () => {
    expect(testUserOf({ testUser: { role: ' Admin ', signInRequestId: 7, checkRequestId: 'req_1', other: 1 } as any })).toEqual({ role: 'Admin', checkRequestId: 'req_1' });
  });

  it('is deleted when the mark goes or the role changes, and not for another change', async () => {
    await fill(user._id, 'a');
    await models.environment.update(user, { name: 'Ana 2', data: { a: 1 } });
    await models.environment.update(user, { testUser: { role: 'Admin', checkRequestId: 'req_1' } });
    expect((await jarFor(user._id)).cookies).toHaveLength(1);

    await models.environment.update(user, { testUser: { role: 'Customer' } });
    expect((await jarFor(user._id)).cookies).toHaveLength(0);

    await fill(user._id, 'b');
    // (as it comes through a route's action)
    const unmarked = await models.environment.update(user, JSON.parse(JSON.stringify({ testUser: null })));
    expect('testUser' in unmarked).toBe(false);
    expect('testUser' in (await models.environment.getById(user._id))!).toBe(false);
    expect(await models.cookieJar.getById(`jar_${user._id}`)).toBeNull();
  });

  // as Git, folder sync and the team server write it
  const write = async (testUser?: object) => {
    const { testUser: _old, ...rest } = (await models.environment.getById(user._id))!;
    await db.batchModifyDocs({ upsert: [{ ...rest, ...(testUser ? { testUser } : {}) } as Environment], remove: [] });
  };

  it('is another once a sync or a pull changed the role, one for all who ask at once', async () => {
    await fill(user._id, 'admin');
    const before = [await jarFor(user._id), await testUserIdentity(user._id)] as const;
    await write({ role: 'Admin', checkRequestId: 'req_1' });
    expect([await jarFor(user._id), await testUserIdentity(user._id)]).toEqual(before);
    const response = await models.response.create({ parentId: 'req_1', environmentId: user._id });

    await write({ role: 'Customer' });
    const [identity, ...found] = await Promise.all([testUserIdentity(user._id), jarFor(user._id), jarFor(user._id), jarFor(user._id)]);
    expect(found[0]).toMatchObject({ _id: `jar_${user._id}`, cookies: [], testUserRole: 'Customer' });
    expect(found).toEqual([found[0], found[0], found[0]]);
    expect(identity).not.toBe(before[1]);
    expect(await models.response.getLatestForTestUser('req_1', found[0])).toBeNull();
    expect(await models.response.getLatestForTestUser('req_1', before[0])).toMatchObject({ _id: response._id });

    await fill(user._id, 'customer');
    expect((await jarFor(user._id)).cookies).toHaveLength(1);
  });

  it('goes with a mark that a sync or a pull took off, even when the same is put back', async () => {
    await fill(user._id, 'admin');
    await write();
    expect((await jarFor(user._id))._id).toBe(`jar_${workspace._id}`);
    expect(await jars()).toEqual([`jar_${workspace._id}`]);
    await write({ role: 'Admin' });
    expect((await jarFor(user._id)).cookies).toEqual([]);
  });

  it("doesn't take the cookies of an answer to the last user", async () => {
    const sent = await fill(user._id, 'admin');
    const answer = [{ setCookieStrings: ['late=1; Path=/'], currentUrl: 'http://a.test/' }];
    await write({ role: 'Customer' });
    await jarFor(user._id);
    await storeResponseCookies(sent, answer);
    expect((await jarFor(user._id)).cookies).toEqual([]);
    await storeResponseCookies(await jarFor(user._id), answer);
    expect((await jarFor(user._id)).cookies.map(({ key }) => key)).toEqual(['late']);
  });

  it("starts anew where it doesn't say whose it is, and says so only for a test user", async () => {
    await models.cookieJar.create({ _id: `jar_${user._id}`, parentId: user._id, cookies: [cookie('old')] });
    expect((await jarFor(user._id)).cookies).toEqual([]);
    expect(await jarFor(plain._id)).not.toHaveProperty('testUserRole');
  });

  it('leaves an environment that was never one as it was', async () => {
    expect(YAML.stringify(await models.environment.getById(plain._id))).not.toContain('testUser');
    await models.environment.update(plain, { testUser: null, name: 'Staging 2' });
    expect(YAML.stringify(await models.environment.getById(plain._id))).not.toContain('testUser');
  });

  it("goes with its environment, stays through a sync, and isn't mixed into the collection's", async () => {
    await fill(null, 'shared');
    await fill(user._id, 'ana');
    await _fixDBShape();
    expect((await jarFor(null)).cookies.map(({ value }) => value)).toEqual(['shared']);
    expect((await jarFor(user._id)).cookies.map(({ value }) => value)).toEqual(['ana']);

    await db.remove(user, true);
    expect(await models.cookieJar.getById(`jar_${user._id}`)).not.toBeNull();
    await _pruneRemovedBySync(Date.now() + 31 * 24 * 60 * 60 * 1000);
    expect(await jars()).toEqual([`jar_${workspace._id}`]);

    const next = await models.environment.create({ parentId: base._id, name: 'Ben', testUser: { role: 'User' } });
    await fill(next._id, 'ben');
    await models.environment.remove(next);
    expect(await jars()).toEqual([`jar_${workspace._id}`]);
  });

  it("isn't copied with the environment or the collection, whose copy signs in with its own requests", async () => {
    const signIn = await models.request.create({ parentId: workspace._id, name: 'Sign in' });
    await models.environment.update(user, { testUser: { role: 'Admin', signInRequestId: signIn._id, checkRequestId: signIn._id } });
    await fill(null, 'shared');
    await fill(user._id, 'ana');

    const twin = await models.environment.duplicate((await models.environment.getById(user._id))!);
    expect(testUserOf(twin)?.signInRequestId).toBe(signIn._id);
    expect((await jarFor(twin._id)).cookies).toEqual([]);

    const copy = await db.duplicate(workspace, { name: 'Copy' });
    const [copiedRequest] = await models.request.findByParentId(copy._id);
    const [copied] = await listTestUsers(copy._id);
    expect(testUserOf(copied)).toEqual({ role: 'Admin', signInRequestId: copiedRequest._id, checkRequestId: copiedRequest._id });
    expect((await models.cookieJar.getForSending(copy._id, copied._id)).cookies).toEqual([]);
    expect((await models.cookieJar.getOrCreateForParentId(copy._id)).cookies.map(({ value }) => value)).toEqual(['shared']);
  });

  it.each(['json', 'yaml'] as const)("isn't in an export (%s), private environments or not", async format => {
    await fill(null, 'shared-value');
    await fill(user._id, 'ana-value');
    const hidden = await models.environment.create({ parentId: base._id, name: 'Hidden', isPrivate: true, testUser: { role: 'Hidden' } });
    await fill(hidden._id, 'hidden-value');
    for (const includePrivate of [true, false]) {
      const exported = await exportWorkspacesData([workspace], includePrivate, format);
      expect(exported).toContain('shared-value');
      expect(exported).not.toMatch(/ana-value|hidden-value/);
      expect(exported).toContain('Admin');
    }
  });

  it('keeps the hosts that may be tested, and the pause, on this computer', async () => {
    const meta = await models.workspaceMeta.getOrCreateByParentId(workspace._id);
    expect(meta).toMatchObject({ testHosts: [], testPause: 0 });
    await models.workspaceMeta.update(meta, { testHosts: ['secret.test'] });
    expect(models.canSync(meta)).toBe(false);
    expect(await exportWorkspacesData([workspace], true, 'json')).not.toContain('secret.test');
  });
});
