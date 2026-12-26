// Text that came from somewhere else (a server's answer, what a tag gave, a
// data file) isn't a template: what looks like a tag in it mustn't run, or a
// server could have {% file %} put a file of this computer in the next
// request. A mark, which nothing shows, after each opening keeps Nunjucks from
// seeing it, through however many renders, until the last one takes it out.
const MARK = '\u2063';

const OPENING = /\{(?=[{%#]|$)|^(?=[{%#])/g;
const TAG_OPENING = /\{(?=%|$)|^(?=%)/g;
const MARKED = /(?<=\{)\u2063|\u2063(?=[{%#])/g;

const mapStrings = <T>(value: T, change: (text: string) => string): T => {
  if (typeof value === 'string') {
    return change(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => mapStrings(item, change)) as T;
  }
  if (Object.prototype.toString.call(value) === '[object Object]') {
    return Object.fromEntries(Object.entries(value as object).map(([key, item]) => [key, mapStrings(item, change)])) as T;
  }
  return value;
};

/** Nothing in it is rendered: no tag, no variable */
export const asLiteral = <T>(value: T): T => mapStrings(value, text => text.replace(OPENING, `$&${MARK}`));

/** Its variables are, but no tag runs */
export const withoutTags = <T>(value: T): T => mapStrings(value, text => text.replace(TAG_OPENING, `$&${MARK}`));

/** As it was */
export const unmarked = <T>(value: T): T => mapStrings(value, text => (text.includes(MARK) ? text.replace(MARKED, '') : text));
