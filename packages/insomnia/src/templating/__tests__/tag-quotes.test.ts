import { beforeEach, describe, expect, it } from '@jest/globals';
import electron from 'electron';

import { globalBeforeEach } from '../../__jest__/before-each';
import * as templating from '../index';
import { tokenizeTag, unTokenizeTag } from '../utils';

window.app = electron.app;

beforeEach(globalBeforeEach);

describe('a quote in a tag', () => {
  it.each(["'quoted'", "it''s", "it's", '"', "\\'", 'C:\\temp\\', "a\\\\'b"])('%s is read back as it was typed', async typed => {
    for (const quotedBy of ["'", '"'] as const) {
      // as the tag editor hands it over: with its backslashes escaped
      const value = typed.replace(/\\/g, '\\\\');
      const tag = unTokenizeTag({ name: 'base64', args: [
        { type: 'string', value: 'encode', quotedBy },
        { type: 'string', value: 'normal', quotedBy },
        { type: 'string', value, quotedBy },
      ] });
      expect(tokenizeTag(tag).args[2].value).toBe(typed);
      expect(await templating.render(tag)).toBe(Buffer.from(typed).toString('base64'));
    }
  });
});

it('says which line a render error is on, past the ninth', async () => {
  await expect(templating.render(`${'\n'.repeat(11)}{{ nope }}`)).rejects.toMatchObject({ location: { line: 12 } });
});
