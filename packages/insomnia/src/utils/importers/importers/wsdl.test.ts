import { describe, expect, it } from '@jest/globals';
import fs from 'fs';
import path from 'path';

import { convert } from './wsdl';

const prefixed = fs.readFileSync(path.join(__dirname, 'fixtures/wsdl/calculator-input.wsdl'), 'utf8');

describe('WSDL import', () => {
  it("reads WSDL that's the default namespace, or has another prefix, as it does wsdl:", async () => {
    const urls = async (text: string) => (await convert(text) as any[])?.map(resource => [resource.name, resource.url]);
    const expected = await urls(prefixed);
    expect(expected.length).toBeGreaterThan(1);
    const unprefixed = prefixed.replace('xmlns:wsdl=', 'xmlns=').replace(/(<\/?)wsdl:/g, '$1');
    expect(unprefixed).not.toContain('wsdl:');
    expect(await urls(unprefixed)).toEqual(expected);
    expect(await urls(prefixed.replace('xmlns:wsdl=', 'xmlns:w=').replace(/(<\/?)wsdl:/g, '$1w:'))).toEqual(expected);
  });

  it('leaves other definitions alone', async () => {
    expect(await convert('<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"></definitions>')).toBeNull();
  });
});
