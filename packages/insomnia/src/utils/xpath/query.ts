import { DOMParser } from '@xmldom/xmldom';
import xpath, { type SelectedValue } from 'xpath';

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
    .filter(sv => sv.nodeType === Node.ATTRIBUTE_NODE
      || sv.nodeType === Node.ELEMENT_NODE
      || sv.nodeType === Node.TEXT_NODE
      || sv.nodeType === Node.CDATA_SECTION_NODE)
    .map(selectedValue => {
      const outer = selectedValue.toString().trim();
      if (selectedValue.nodeType === Node.ATTRIBUTE_NODE) {
        return { outer, inner: selectedValue.nodeValue };
      }
      if (selectedValue.nodeType === Node.ELEMENT_NODE) {
        return { outer, inner: selectedValue.childNodes.toString() };
      }
      if (selectedValue.nodeType === Node.TEXT_NODE) {
        return { outer, inner: selectedValue.toString().trim() };
      }
      if (selectedValue.nodeType === Node.CDATA_SECTION_NODE) {
        return { outer, inner: selectedValue.nodeValue };
      }
      return { outer, inner: null };
    });

};
