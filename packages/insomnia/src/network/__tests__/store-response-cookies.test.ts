/** @jest-environment node */
import { beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import { storeResponseCookies } from '../set-cookie-util';

const cookie = (key: string, value: string, id = key) => ({ id, key, value, domain: 'example.com', path: '/', hostOnly: true }) as unknown as Cookie;
const currentUrl = 'https://example.com/';

describe('storeResponseCookies()', () => {
  beforeEach(globalBeforeEach);

  const stored = async () => Object.fromEntries((await models.cookieJar.getById('jar_1'))!.cookies.map(({ key, value }) => [key, value]));

  it('keeps a cookie\'s template, and what changed while the request was under way', async () => {
    const jar = await models.cookieJar.create({ _id: 'jar_1', parentId: 'wrk_1', cookies: [cookie('tag', '{% uuid %}'), cookie('gone', '1'), cookie('old', '1')] });
    // as rendered for the request
    const sent = { ...jar, cookies: [cookie('tag', 'a-uuid'), cookie('gone', '1'), cookie('old', '1')] };
    await models.cookieJar.update(jar, { cookies: [cookie('tag', '{% uuid %}'), cookie('old', '1'), cookie('added', '1')] });

    await storeResponseCookies(sent, [{ currentUrl, setCookieStrings: ['old=2', 'new=1'] }]);
    expect(await stored()).toEqual({ tag: '{% uuid %}', old: '2', added: '1', new: '1' });
  });

  it('replaces one the response sets, though its name is a template', async () => {
    const jar = await models.cookieJar.create({ _id: 'jar_1', parentId: 'wrk_1', cookies: [cookie('{{ name }}', '1', 'one')] });
    await storeResponseCookies({ ...jar, cookies: [cookie('session', '1', 'one')] }, [{ currentUrl, setCookieStrings: ['session=2'] }]);
    expect(await stored()).toEqual({ session: '2' });
  });

  it('keeps the cookies of responses that come at once', async () => {
    const jar = await models.cookieJar.create({ _id: 'jar_1', parentId: 'wrk_1', cookies: [] });
    await Promise.all(['a', 'b', 'c'].map(key => storeResponseCookies(jar, [{ currentUrl, setCookieStrings: [`${key}=1`] }])));
    expect(await stored()).toEqual({ a: '1', b: '1', c: '1' });
  });
});
