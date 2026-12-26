/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as models from '../../models';
import type { Cookie } from '../../models/cookie-jar';
import { storeResponseCookies } from '../../network/set-cookie-util';
import { runPreRequestScript } from '../../scripting/request-scripts';
import { asLiteral, unmarked, withoutTags } from '../../templating/literal';
import { getRenderedRequestAndContext, render } from '../render';

// text from a server that would put a file of this computer in a request
describe("what a server's answer holds isn't a template", () => {
  let dir: string;
  let attack: string;
  let request: models.BaseModel & Record<string, any>;
  const send = async (header: string, options: Record<string, unknown> = {}) => {
    const { request: sent } = await getRenderedRequestAndContext({ request: { ...request, headers: [{ name: 'X', value: header }] } as any, ...options });
    return sent.headers[0].value;
  };

  beforeEach(async () => {
    await globalBeforeEach();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-literal-'));
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'hunter2');
    attack = `{% file '${path.join(dir, 'secret.txt').replace(/\\/g, '/')}' %}`;
    await models.workspace.create({ _id: 'wrk_1', name: 'Shop', parentId: 'proj_1' });
    request = await models.request.create({ _id: 'req_1', parentId: 'wrk_1', url: 'https://example.com' });
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const environment = async (data: Record<string, unknown>) => models.environment.update(await models.environment.getOrCreateForParentId('wrk_1'), { data });
  const encoded = () => `{% base64 'decode', 'normal', '${Buffer.from(attack).toString('base64')}' %}`;

  it('runs the tag when the user wrote it (control)', async () => {
    expect(await send(attack)).toBe('hunter2');
    await environment({ token: attack });
    expect(await send('{{ token }}')).toBe('hunter2');
  });

  it("doesn't run one a tag gave, in a request or an environment", async () => {
    expect(await send(encoded())).toBe(attack);
    await environment({ token: encoded(), nested: { token: encoded() }, both: '{{ token }}!' });
    expect(await send('{{ token }}')).toBe(attack);
    expect(await send('{{ _.nested.token }} {{ both }}')).toBe(`${attack} ${attack}!`);
  });

  it("doesn't run one put together from two", async () => {
    const [first, rest] = ['{', attack.slice(1)].map(part => `{% base64 'decode', 'normal', '${Buffer.from(part).toString('base64')}' %}`);
    expect(await send(first + rest)).toBe(attack);
    await environment({ first, rest, token: '{{ first }}{{ rest }}' });
    expect(await send('{{ token }}')).toBe(attack);
  });

  it('gives another tag the text itself', async () => {
    await environment({ token: encoded() });
    expect(await send("{% base64 'encode', 'normal', token %}")).toBe(Buffer.from(attack).toString('base64'));
  });

  it("doesn't run one in a data row, whose variables still stand for theirs", async () => {
    await environment({ host: 'example.com' });
    expect(await send('{{ token }} {{ url }}', { iterationData: { token: attack, url: 'https://{{ host }}' } })).toBe(`${attack} https://example.com`);
  });

  it("doesn't run one a script saved, and gives it back to a script as it was", async () => {
    const script = (preRequestScript: string) => runPreRequestScript({ ...request, preRequestScript } as any);
    await script(`insomnia.environment.set('token', ${JSON.stringify(attack)});`);
    expect(await send('{{ token }}')).toBe(attack);
    const { logs } = await script("console.log(insomnia.environment.get('token'));");
    expect(logs[0].message).toBe(attack);
  });

  it('nor anything in a cookie a response set', async () => {
    await environment({ password: 'hunter2' });
    const jar = await models.cookieJar.getOrCreateForParentId('wrk_1');
    await storeResponseCookies(jar, [{ currentUrl: 'https://example.com', setCookieStrings: [`a=${attack}`, 'b={{ password }}'] }]);
    const { request: sent } = await getRenderedRequestAndContext({ request: request as any });
    expect(sent.cookieJar.cookies.map(({ key, value }: Cookie) => [key, value])).toEqual([['a', attack], ['b', '{{ password }}']]);
  });
});

describe('literal text', () => {
  it('is as it was once unmarked, and no template meanwhile', async () => {
    const values = ['{{ a }}', '{% b %}', '{# c #}', '{', '{}', '% d %}', '{"a":{"b":1}}', 'plain', ''];
    for (const value of values) {
      expect(unmarked(asLiteral(value))).toBe(value);
      expect(unmarked(withoutTags(value))).toBe(value);
      expect(unmarked(asLiteral(asLiteral(value)))).toBe(value);
      expect(await render('{{ value }}', { value: asLiteral(value) })).toBe(value);
    }
    expect(asLiteral({ a: ['{{ a }}', 1, null] })).not.toEqual({ a: ['{{ a }}', 1, null] });
    expect(unmarked(asLiteral({ a: ['{{ a }}', 1, null] }))).toEqual({ a: ['{{ a }}', 1, null] });
  });
});
