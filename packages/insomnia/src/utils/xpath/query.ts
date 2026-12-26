import { DOMParser } from '@xmldom/xmldom';
import xpath, { type SelectedValue } from 'xpath';

// (the main process and the servers have no Node to take these from)
const ELEMENT_NODE = 1;
const ATTRIBUTE_NODE = 2;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;

/**
 * Query an XML blob with XPath
 */
export const queryXPath = (xml: string, query?: string) => {
  const dom = new DOMParser().parseFromString(xml);
  let selectedValues: SelectedValue[] = [];
  if (query === undefined) {
    throw new Error('Must pass an XPath query.');
  }
  try {
    selectedValues = xpath.select(query, dom);
  } catch (err) {
    throw new Error(`Invalid XPath query: ${query}`);
  }
  // Functions return a plain string, number or boolean
  if (!Array.isArray(selectedValues)) {
    const value = String(selectedValues);
    return [{ outer: value, inner: value }];
  }

  return (selectedValues as Node[])
    .filter(sv => sv.nodeType === ATTRIBUTE_NODE
      || sv.nodeType === ELEMENT_NODE
      || sv.nodeType === TEXT_NODE
      || sv.nodeType === CDATA_SECTION_NODE)
    .map(selectedValue => {
      const outer = selectedValue.toString().trim();
      if (selectedValue.nodeType === ATTRIBUTE_NODE) {
        return { outer, inner: selectedValue.nodeValue };
      }
      if (selectedValue.nodeType === ELEMENT_NODE) {
        return { outer, inner: selectedValue.childNodes.toString() };
      }
      if (selectedValue.nodeType === TEXT_NODE) {
        return { outer, inner: selectedValue.toString().trim() };
      }
      if (selectedValue.nodeType === CDATA_SECTION_NODE) {
        return { outer, inner: selectedValue.nodeValue };
      }
      return { outer, inner: null };
    });

};
