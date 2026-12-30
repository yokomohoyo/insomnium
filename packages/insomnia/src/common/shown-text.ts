// Text from a collection or an MCP client, for a question the user answers:
// shown so it can't pass for the app's own words, or hide part of itself.

// What isn't seen, breaks the line or changes the order text is read in
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu;
const escapeUnseen = (text: string) => text.replace(UNSEEN, char => `\\u{${char.codePointAt(0)?.toString(16)}}`);

// A command as it runs: the program, then each argument, one to a line and in quotes
export const commandLines = (command: string, args: string[]) => [command.trim(), ...args].map(part => `"${escapeUnseen(part)}"`);

// Code, on its own lines
export const codeText = (code: string) => code.replace(/\r\n?/g, '\n').split(/([\n\t])/).map(part => (part === '\n' || part === '\t' ? part : escapeUnseen(part))).join('');

const LINE_BREAKERS = /[\s\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/gu;
// A name or other short text, on one line
export const oneLine = (text: string, most = 80) => {
  const line = Array.from(text.replace(LINE_BREAKERS, ' ').trim());
  return line.length > most ? `${line.slice(0, most).join('')}…` : line.join('');
};

// The first few of a list, by name
export const someOf = (items: string[], most = 6, longest = 80) => items.slice(0, most).map(item => oneLine(item, longest)).join(', ') + (items.length > most ? ` and ${items.length - most} more` : '');
