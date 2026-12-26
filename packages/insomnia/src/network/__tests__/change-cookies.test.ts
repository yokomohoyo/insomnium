import { beforeEach, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import { changeCookies, storeResponseCookies } from '../set-cookie-util';

const cookie = (key: string) => ({ id: key, key, value: 'v', domain: 'x.example.com', path: '/' } as Cookie);

beforeEach(globalBeforeEach);

it('changes the jar as it is stored, though a response sets a cookie at the same time', async () => {
  const jar = await models.cookieJar.getOrCreateForParentId('wrk_1');
  await models.cookieJar.update(jar, { cookies: [cookie('a'), cookie('b')] });
  const opened = (await models.cookieJar.getById(jar._id))!;

  await Promise.all([
    storeResponseCookies(opened, [{ setCookieStrings: ['c=1; Path=/'], currentUrl: 'https://x.example.com/' }]),
    changeCookies(jar._id, cookies => cookies.filter(({ key }) => key !== 'a')),
  ]);
  const keys = (await models.cookieJar.getById(jar._id))!.cookies.map(({ key }) => key).sort();
  expect(keys).toEqual(['b', 'c']);
});
