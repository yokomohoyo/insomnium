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

/** The same for all of a request's field: nothing before or after it can finish an opening */
export const asLiteralField = <T>(value: T): T => mapStrings(value, text => text.replace(/\{(?=[{%#])/g, `$&${MARK}`));

// a whole template, whose end isn't one in a quoted string
const INSIDE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^"'])*?`;
const TEMPLATE = new RegExp(`{{${INSIDE}}}|{%${INSIDE}%}|{#[\\s\\S]*?#}`, 'g');

const stringsIn = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];

/** The templates in these values, but for those marked */
export const templatesIn = (value: unknown): string[] => [...new Set(stringsIn(value).flatMap(text => text.match(TEMPLATE) || []))];

/**
 * The templates the user wrote, in these values: those that stand in `written`
 * unmarked. One that's in `given` too, or marked, may be from there, so isn't.
 */
export const writtenTemplates = (written: unknown, given: unknown): string[] => {
  const texts = stringsIn(written);
  const templates = new Set(texts.flatMap(text => text.match(TEMPLATE) || []));
  if (!templates.size) {
    return [];
  }
  const others = [...stringsIn(given), ...texts.filter(text => text.includes(MARK)).map(text => unmarked(text.replace(TEMPLATE, ' ')))];
  return [...templates].filter(template => !others.some(text => text.includes(template)));
};

/** Nothing in it is rendered but these templates, word for word */
export const asLiteralExcept = <T>(value: T, templates: () => string[]): T => mapStrings(value, text => {
  let result = '';
  let from = 0;
  for (const { 0: opening, index } of text.matchAll(OPENING)) {
    if (index < from) {
      continue;
    }
    const kept = templates().find(template => text.startsWith(template, index));
    const end = index + (kept || opening).length;
    result += text.slice(from, end) + (kept ? '' : MARK);
    from = end;
  }
  return result + text.slice(from);
});

/** Its variables are, but no tag runs */
export const withoutTags = <T>(value: T): T => mapStrings(value, text => text.replace(TAG_OPENING, `$&${MARK}`));

/** As it was */
export const unmarked = <T>(value: T): T => mapStrings(value, text => (text.includes(MARK) ? text.replace(MARKED, '') : text));
