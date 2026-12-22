import { describe, expect, it } from '@jest/globals';

import { queryXPath } from './query';

describe('queryXPath()', () => {
  it('handles missing query', () => {
    expect(() => {
      queryXPath('<foo><bar></bar></foo>');
    }).toThrowError('Must pass an XPath query.');
  });

  it('handles basic query', () => {
    expect(queryXPath('<x><y>foo</y><y>bar</y></x>', '//y')).toEqual([
      { inner: 'foo', outer: '<y>foo</y>' },
      { inner: 'bar', outer: '<y>bar</y>' },
    ]);
  });

  it('handles attribute query', () => {
    expect(queryXPath('<x><y foo="bar">foo</y><y hi="there">bar</y></x>', '//*[@foo="bar"]')).toEqual([
      { inner: 'foo', outer: '<y foo="bar">foo</y>' },
    ]);
  });

  it('handles string query', () => {
    expect(queryXPath('<x><y>foo</y><y>bar</y></x>', 'substring(//y[1], 2)')).toEqual([
      { inner: 'oo', outer: 'oo' },
    ]);
  });

  it('handles text() query', () => {
    expect(queryXPath('<book><title>Harry</title><title>Potter</title></book>', 'local-name(/book)'))
      .toEqual([{ 'inner': 'book', 'outer': 'book' }]);
    expect(queryXPath('<book><title>Harry</title><title>Potter</title></book>', '//title/text()'))
      .toEqual([{ 'inner': 'Harry', 'outer': 'Harry' }, { 'inner': 'Potter', 'outer': 'Potter' }]);
  });

  it('handles invalid query', () => {
    expect(() => {
      queryXPath('<hi>there</hi>', '//[]');
    }).toThrowError('Invalid XPath query: //[]');
  });

  it('gives a number or boolean as text', () => {
    const xml = '<x><y>1</y><y>2</y></x>';
    expect(queryXPath(xml, 'count(//y)')).toEqual([{ inner: '2', outer: '2' }]);
    expect(queryXPath(xml, 'sum(//y)')).toEqual([{ inner: '3', outer: '3' }]);
    expect(queryXPath(xml, 'boolean(//z)')).toEqual([{ inner: 'false', outer: 'false' }]);
  });

  it('takes CDATA as text', () => {
    expect(queryXPath('<y><![CDATA[a < b]]></y>', '//y/text()')).toEqual([{ inner: 'a < b', outer: '<![CDATA[a < b]]>' }]);
  });
});
